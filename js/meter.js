// 배멀미 측정기 — 센서 값(가속도·자이로)을 받아 멀미지수를 계산 (화면·브라우저와 무관, 시험 가능)
//
// 1) 상하 흔들림: 휴대폰이 어느 방향으로 놓여 있든, 중력 방향(iOS가 자이로와 가속도계를 섞어 계산)으로
//    순수 가속도를 투영해 "배의 상하 가속도"를 얻습니다.
//    → ISO 2631-1 Wf 가중 → 멀미량(MSDVz = √∫aw² dt) → 구토 예상률 MSI(%) = Km × MSDVz, Km = 1/3
// 2) 롤·피치(자이로): 회전 속도에서 수평축 성분(= 롤·피치 각속도)을 뽑고,
//    중력 방향이 평소(30초 평균) 자세에서 얼마나 기우는지로 기울기 진폭과 주기를 셉니다.
// 3) 비행기 모드(mode: 'plane'): 상하 기준을 "진짜 수직" 대신 "기체 바닥에 수직인 방향"
//    (몸이 느끼는 힘의 10초 평균 방향)으로 잡습니다. 선회할 때 기체가 기울어도 승객은 바닥 쪽으로
//    눌리므로, 난기류의 위아래 흔들림을 기체 기준으로 재기 위해서입니다.

import { makeWf, makeBand } from './filters.js';

const G = 9.80665;
const DEG = 180 / Math.PI;

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const norm = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => { const n = norm(a) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** 고정 길이 링 버퍼 */
class Ring {
  constructor(n) { this.n = n; this.buf = new Float64Array(n); this.len = 0; this.pos = 0; }
  push(v) { this.buf[this.pos] = v; this.pos = (this.pos + 1) % this.n; if (this.len < this.n) this.len++; }
  /** 가장 최근 m개 (오래된 것부터) */
  last(m = this.len) {
    m = Math.min(m, this.len);
    const out = new Array(m);
    for (let i = 0; i < m; i++) out[i] = this.buf[(this.pos - m + i + this.n) % this.n];
    return out;
  }
  clear() { this.len = 0; this.pos = 0; }
}

/** 히스테리시스를 둔 영점 통과로 주기(초) 추정 */
export function periodByZeroCross(xs, fs) {
  if (xs.length < fs * 10) return null;
  let mean = 0; for (const x of xs) mean += x; mean /= xs.length;
  let ms = 0; for (const x of xs) ms += (x - mean) ** 2; ms /= xs.length;
  const th = 0.25 * Math.sqrt(ms);
  if (!(th > 0)) return null;
  let state = 0, first = -1, last = -1, n = 0;
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i] - mean;
    const s = x > th ? 1 : x < -th ? -1 : 0;
    if (s !== 0 && s !== state) {
      if (state !== 0) { if (first < 0) first = i; last = i; n++; }
      state = s;
    }
  }
  if (n < 3) return null;
  // 반주기 (n-1)개가 first~last 사이
  return (2 * (last - first)) / ((n - 1) * fs);
}

export const DEFAULTS = {
  fs: 20,            // 내부 처리 주기(Hz) — Wf는 0.63 Hz 위를 거의 버리므로 20 Hz로 충분
  Km: 1 / 3,         // ISO 2631-1: 남녀 섞인 성인 집단
  windowSec: 300,    // "지금" 지표를 낼 최근 구간
  minWindowSec: 30,  // 이보다 짧으면 아직 계산하지 않음
  refTauSec: 30,     // 평소 자세(기준 중력 방향) 평균 시간
  gravityTauSec: 8,  // 순수 가속도가 없는 기기에서 중력을 따로 뽑을 때
  handleRateDps: 45, // 이보다 빠르게 돌면 손에 든 것으로 봄 (배 롤은 보통 이보다 느림)
  holdSec: 3,        // 손에 든 뒤 유지 시간
  settleSec: 10,     // 내려놓은 뒤 필터가 안정될 때까지
  gapSec: 2,         // 센서 값이 이만큼 끊기면 측정이 멈췄던 것으로 봄 (화면 꺼짐 등)
  mode: 'ship',      // 'ship' 배 | 'plane' 비행기
  cabinTauSec: 10,   // 비행기: 기체 바닥 방향(느끼는 힘의 평균 방향)을 잡는 시간
  reorientDeg: null, // 기준 자세를 새로 잡는 기울기 (배 30°, 비행기 50° — 선회 25~30°를 넘도록)
  peakSec: 60,       // 비행기: 난기류 최대 흔들림을 보는 구간
};

export class SeasickMeter {
  constructor(opts = {}) {
    this.o = { ...DEFAULTS, ...opts };
    if (this.o.reorientDeg == null) this.o.reorientDeg = this.o.mode === 'plane' ? 50 : 30;
    this.reset();
  }

  reset() {
    const { fs, windowSec } = this.o;
    this.wf = makeWf(fs);
    this.band = makeBand(fs);
    this.bandU = makeBand(fs); this.bandV = makeBand(fs);
    this.fSlow = null;      // 비행기: 느끼는 힘의 평균 (기체 바닥 방향)
    const n = Math.round(windowSec * fs);
    this.r = {
      aw2: new Ring(n), ab: new Ring(n), wh2: new Ring(n), dx: new Ring(n), dy: new Ring(n), ok: new Ring(n), aw: new Ring(n),
      lat2: new Ring(n), raw: new Ring(n),
    };
    this.dose = 0;          // ∫aw² dt (m²/s³)
    this.totalSec = 0;      // 센서가 돌아간 시간
    this.imputedSec = 0;    // 손에 들었거나 안정 중이라 최근 값으로 채운 시간
    this.pausedSec = 0;     // 화면 꺼짐 등으로 값이 없던 시간
    this.binT0 = null;      // 지금 묶는 칸의 시작 시각
    this.acc = null;        // 칸 누적값
    this.lastT = null;
    this.gRef = null;       // 평소 자세의 중력 방향 (단위벡터)
    this.axis = null;       // 기울기 성분을 나눌 기준 축
    this.gLow = null;       // 순수 가속도가 없을 때 쓰는 저역 중력
    this.handleUntil = -1;
    this.settleUntil = -1;
    this.degraded = false;  // 순수 가속도(acceleration) 없이 계산함
    this.samples = 0;
    this.handling = false;
    this.series = [];       // 1초 요약 (CSV 내보내기용)
    this._sec = null;
  }

  /**
   * 센서 값 하나 넣기
   * @param {{t:number, acc?:{x,y,z}|null, accG:{x,y,z}, rot?:{alpha,beta,gamma}|null}} s
   *   t: 초, acc: 중력 뺀 가속도(m/s²), accG: 중력 포함 가속도(m/s²), rot: 회전 속도(°/s)
   */
  push(s) {
    if (!s || !s.accG || s.accG.x == null) return;
    const t = s.t;
    if (this.lastT != null) {
      const gap = t - this.lastT;
      if (gap <= 0) return;
      if (gap > this.o.gapSec) {
        // 측정이 끊겼던 구간은 시간에 넣지 않음. 다시 시작하면 필터가 안정될 때까지 채워 넣음
        this.pausedSec += gap;
        this.binT0 = null; this.acc = null;
        this.settleUntil = t + this.o.settleSec;
      }
    }
    this.lastT = t;
    this.samples++;

    const fG = [s.accG.x, s.accG.y, s.accG.z];
    let lin, gv;
    if (s.acc && s.acc.x != null) {
      lin = [s.acc.x, s.acc.y, s.acc.z];
      gv = sub(fG, lin);
    } else {
      // 순수 가속도가 없는 기기: 중력을 저역 통과로 추정 (정확도 낮음)
      this.degraded = true;
      if (!this.gLow) this.gLow = fG.slice();
      const dt = this.lastDt || 1 / 60;
      const k = Math.min(1, dt / this.o.gravityTauSec);
      this.gLow = this.gLow.map((v, i) => v + k * (fG[i] - v));
      gv = this.gLow; lin = sub(fG, gv);
    }
    const gHat = unit(gv);
    // 상하 기준축(vA)과 흔들림 가속도(dyn)
    let vA = gHat, dyn = lin;
    if (this.o.mode === 'plane') {
      const dtS = Math.min(0.1, this.lastDt || 1 / 60);
      if (!this.fSlow) this.fSlow = fG.slice();
      const k = Math.min(1, dtS / this.o.cabinTauSec);
      this.fSlow = this.fSlow.map((v, i) => v + k * (fG[i] - v));
      vA = unit(this.fSlow);
      dyn = sub(fG, this.fSlow);
    }
    const av = dot(dyn, vA);            // 상하 가속도 (부호는 기기에 따라 다르나 제곱해서 씀)
    const lat = sub(dyn, scale(vA, av)); // 좌우·앞뒤 가속도

    let wh2 = 0, wMag = 0;
    if (s.rot && s.rot.beta != null) {
      const w = [s.rot.beta || 0, s.rot.gamma || 0, s.rot.alpha || 0]; // 기기 x, y, z축 (°/s)
      wMag = norm(w);
      const wh = sub(w, scale(vA, dot(w, vA)));                           // 수평축 성분 = 롤·피치
      wh2 = dot(wh, wh);
    }
    if (wMag > this.o.handleRateDps) this.handleUntil = t + this.o.holdSec;

    // 내부 주기(fs) 칸으로 묶기: 칸이 바뀌면 앞 칸의 평균을 처리
    const dt = 1 / this.o.fs;
    if (this.binT0 == null) { this.binT0 = t; this.binIdx = 0; this.acc = null; }
    const idx = Math.floor((t - this.binT0) / dt);
    if (this.acc && idx > this.binIdx) {
      const a = this.acc, g = unit(a.g);
      const la = scale(a.lat, 1 / a.n);
      for (let k = this.binIdx; k < idx; k++) this._step(a.av / a.n, a.wh2 / a.n, g, this.binT0 + k * dt, la);
      this.acc = null;
    }
    this.binIdx = idx;
    if (!this.acc) this.acc = { av: 0, wh2: 0, g: [0, 0, 0], lat: [0, 0, 0], n: 0 };
    const a = this.acc;
    a.av += av; a.wh2 += wh2; a.g[0] += gHat[0]; a.g[1] += gHat[1]; a.g[2] += gHat[2];
    a.lat[0] += lat[0]; a.lat[1] += lat[1]; a.lat[2] += lat[2]; a.n++;
    if (this.prevT != null) this.lastDt = t - this.prevT;
    this.prevT = t;
  }

  _step(av, wh2, gHat, t, lat = [0, 0, 0]) {
    const { fs, refTauSec } = this.o;
    const dt = 1 / fs;
    const handling = t < this.handleUntil;
    if (handling) this.settleUntil = Math.max(this.settleUntil, this.handleUntil + this.o.settleSec);
    this.handling = handling;
    const excluded = handling || t < this.settleUntil;

    // 평소 자세(기준 중력 방향)
    if (!this.gRef) this.gRef = gHat.slice();
    else if (!handling) {
      const k = Math.min(1, dt / refTauSec);
      this.gRef = unit(this.gRef.map((v, i) => v + k * (gHat[i] - v)));
    }
    // 내려놓는 방향이 크게 바뀌었으면 기준을 새로 잡음
    if (dot(this.gRef, gHat) < Math.cos(this.o.reorientDeg / DEG)) {
      this.gRef = gHat.slice();
      this.settleUntil = Math.max(this.settleUntil, t + this.o.settleSec);
    }
    // 기준 중력에 수직인 평면의 두 축
    // (기준 축은 한 번 정하면 유지 — 축이 바뀌면 두 성분이 뒤바뀌어 진폭이 섞임)
    const g = this.gRef;
    if (!this.axis || Math.abs(dot(this.axis, g)) > 0.9) {
      this.axis = Math.abs(g[0]) <= Math.abs(g[1]) && Math.abs(g[0]) <= Math.abs(g[2]) ? [1, 0, 0]
        : Math.abs(g[1]) <= Math.abs(g[2]) ? [0, 1, 0] : [0, 0, 1];
    }
    const ax = this.axis;
    const u = unit(sub(ax, scale(g, dot(ax, g))));
    const v = cross(g, u);
    const dx = Math.asin(Math.max(-1, Math.min(1, dot(gHat, u)))) * DEG;
    const dy = Math.asin(Math.max(-1, Math.min(1, dot(gHat, v)))) * DEG;

    const aw = this.wf.process(av);
    const ab = this.band.process(av);
    const bu = this.bandU.process(dot(lat, u)), bv = this.bandV.process(dot(lat, v));

    this.totalSec += dt;
    if (excluded) {
      // 손에 든 동안은 최근 흔들림이 이어졌다고 보고 채움
      const recent = this._meanSq(this.r.aw2, this.r.ok);
      this.dose += (recent ?? 0) * dt;
      this.imputedSec += dt;
    } else {
      this.dose += aw * aw * dt;
    }
    const r = this.r;
    r.aw2.push(aw * aw); r.aw.push(aw); r.ab.push(ab); r.wh2.push(wh2); r.dx.push(dx); r.dy.push(dy); r.ok.push(excluded ? 0 : 1);
    r.lat2.push(bu * bu + bv * bv); r.raw.push(av);

    // 1초 요약
    const sec = Math.floor(this.totalSec + 1e-9);
    if (sec !== this._sec) {
      this._sec = sec;
      if (sec > 0 && sec % 1 === 0) {
        this.series.push({ t: sec, aw: +aw.toFixed(4), av: +av.toFixed(4), tilt: +Math.hypot(dx, dy).toFixed(2), wh: +Math.sqrt(wh2).toFixed(2), lat: +Math.hypot(bu, bv).toFixed(4), ok: excluded ? 0 : 1 });
        if (this.series.length > 6 * 3600) this.series.shift();
      }
    }
  }

  _meanSq(ring, okRing, m) {
    const xs = ring.last(m), ok = okRing.last(m);
    let s = 0, n = 0;
    for (let i = 0; i < xs.length; i++) if (ok[i]) { s += xs[i]; n++; }
    return n ? s / n : null;
  }

  /** 지금까지의 결과와 최근 구간 지표 */
  snapshot({ tripHours = 4 } = {}) {
    const { fs, Km, minWindowSec, windowSec } = this.o;
    const m = Math.round(windowSec * fs);
    const ok = this.r.ok.last(m);
    const validN = ok.reduce((s, v) => s + v, 0);
    const validSec = validN / fs;
    const msdv = Math.sqrt(this.dose);
    const out = {
      totalSec: this.totalSec, pausedSec: this.pausedSec, imputedSec: this.imputedSec,
      handling: this.handling, settling: this.lastT != null && this.lastT < this.settleUntil,
      degraded: this.degraded, samples: this.samples,
      msdv, msiSoFar: Km * msdv,
      windowSec: validSec, ready: validSec >= minWindowSec,
      tripHours,
    };
    if (!out.ready) return out;

    const pick = (ring) => { const xs = ring.last(m); const o = []; for (let i = 0; i < xs.length; i++) if (ok[i]) o.push(xs[i]); return o; };
    const rms = (xs) => Math.sqrt(xs.reduce((s, x) => s + x * x, 0) / xs.length);
    const aw = pick(this.r.aw), ab = pick(this.r.ab), wh2 = pick(this.r.wh2), dx = pick(this.r.dx), dy = pick(this.r.dy);

    out.awRms = rms(aw);                              // Wf 가중 상하 가속도 RMS (m/s²)
    out.vertRms = rms(ab);                            // 0.08~0.63 Hz 상하 가속도 RMS (m/s²)
    out.vertRmsG = out.vertRms / G;
    out.heavePeriod = periodByZeroCross(ab, fs);
    out.rollPitchRateRms = Math.sqrt(wh2.reduce((s, x) => s + x, 0) / wh2.length); // °/s
    const lat2 = pick(this.r.lat2);
    out.latRms = Math.sqrt(lat2.reduce((s, x) => s + x, 0) / lat2.length);   // 좌우·앞뒤 (0.08~0.63 Hz) m/s²
    out.latRmsG = out.latRms / G;

    // 최근 peakSec초 상하 가속도의 최대 변화 (비행기 난기류 강도 참고용)
    const pm = Math.round(this.o.peakSec * fs);
    const rawP = this.r.raw.last(pm), okP = ok.slice(-pm);
    let mu = 0, cnt = 0;
    for (let i = 0; i < rawP.length; i++) if (okP[i]) { mu += rawP[i]; cnt++; }
    mu = cnt ? mu / cnt : 0;
    let pk = 0;
    for (let i = 0; i < rawP.length; i++) if (okP[i]) pk = Math.max(pk, Math.abs(rawP[i] - mu));
    out.peakG = pk / G;

    // 기울기: 평균을 뺀 뒤 가장 크게 흔들리는 방향(주축)으로
    const mx = dx.reduce((s, x) => s + x, 0) / dx.length, my = dy.reduce((s, x) => s + x, 0) / dy.length;
    let sxx = 0, syy = 0, sxy = 0;
    for (let i = 0; i < dx.length; i++) { const a = dx[i] - mx, b = dy[i] - my; sxx += a * a; syy += b * b; sxy += a * b; }
    sxx /= dx.length; syy /= dx.length; sxy /= dx.length;
    const tr = sxx + syy, det = sxx * syy - sxy * sxy, disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
    const l1 = tr / 2 + disc, l2 = Math.max(0, tr / 2 - disc);
    const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    const proj = dx.map((x, i) => (x - mx) * Math.cos(ang) + (dy[i] - my) * Math.sin(ang));
    out.tiltRms = Math.sqrt(tr);                      // 전체 기울기 RMS (°)
    out.tiltAmp = Math.SQRT2 * Math.sqrt(l1);         // 주축 기울기 진폭 ±° (사인파 기준)
    out.tiltAmpMinor = Math.SQRT2 * Math.sqrt(l2);    // 직각 방향 진폭 ±°
    out.tiltPeriod = periodByZeroCross(proj, fs);

    // 멀미지수: 지금 흔들림이 tripHours 동안 이어질 때의 구토 예상률 (%)
    out.msiTrip = Km * out.awRms * Math.sqrt(tripHours * 3600);
    out.msiPerHour = Km * out.awRms * Math.sqrt(3600);
    return out;
  }
}

/** 멀미지수(구토 예상률 %) 구간 — 표시용. 20%는 함정 운용 기준으로 널리 쓰는 MSI 한계 */
export function msiLevel(p) {
  if (p == null) return { key: 'none', label: '측정 중', color: '#8a94a6' };
  if (p < 5) return { key: 'calm', label: '거의 없음', color: '#1e9e5a' };
  if (p < 10) return { key: 'low', label: '낮음', color: '#6bb33a' };
  if (p < 20) return { key: 'mid', label: '주의', color: '#e0a100' };
  if (p < 40) return { key: 'high', label: '높음', color: '#e8641b' };
  return { key: 'severe', label: '매우 높음', color: '#d62e2e' };
}

/** 상하 가속도 RMS(g) 비교 기준 (Odabaşı 외 1991, Sarıöz·Narlı 2005 표 2) */
export const VERT_LEVELS = [
  { g: 0.02, label: '크루즈선 승객·노약자 기준' },
  { g: 0.05, label: '여객선 승객 기준 (ISO 2시간 한계)' },
  { g: 0.10, label: '머리 쓰는 일 · 선원 장기 허용' },
  { g: 0.15, label: '힘든 손일 (어선·보급선)' },
  { g: 0.20, label: '가벼운 손일 · 오래 못 버팀' },
];

/** 난기류 강도 (호주 기상청 항공 교육자료의 G 하중 구간 — 측정 방식이 명시되지 않아 대략적인 참고값) */
export const TURB_LEVELS = [
  { g: 0.15, label: '가벼운 난기류', desc: '물건이 살짝 밀림, 걷기·기내 서비스는 가능' },
  { g: 0.5, label: '보통 난기류', desc: '좌석벨트에 몸이 당겨짐, 걷기·서비스 어려움' },
  { g: 1.0, label: '심한 난기류', desc: '물건이 날아다님, 걷기·서비스 불가' },
  { g: 2.0, label: '극심한 난기류', desc: '기체가 크게 요동' },
];
export function turbLevel(peakG) {
  if (peakG == null) return null;
  let lv = { g: 0, label: '거의 없음', desc: '' };
  for (const l of TURB_LEVELS) if (peakG >= l.g) lv = l;
  return lv;
}

/** 롤·피치 기울기 비교 (Joseph·Griffin 2008, 0.2 Hz 30분 실험) */
export const TILT_LEVELS = [
  { deg: 1.83, label: '±1.8°: 실험에서 멀미가 가장 적었던 크기' },
  { deg: 3.66, label: '±3.7°: 멀미가 뚜렷이 늘어난 크기' },
  { deg: 7.32, label: '±7.3°: ±3.7°와 비슷한 수준' },
];
