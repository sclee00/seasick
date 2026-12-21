// 가상 배·비행기 흔들림 — 육지에서 앱을 시험하거나 자동 시험(tests/run.js)에 씀
// 세계 좌표: z 위쪽. 배의 롤(x축)·피치(y축)·상하(heave)를 여러 사인파의 합으로 만들고,
// 갑판 위에 임의 방향으로 놓인 휴대폰이 받을 DeviceMotion 값(W3C 정의)을 계산합니다.

const G = 9.80665;
const RAD = Math.PI / 180;

const matMul = (A, B) => A.map((r) => [0, 1, 2].map((j) => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
const matT = (A) => [0, 1, 2].map((i) => [A[0][i], A[1][i], A[2][i]]);
const matVec = (A, v) => A.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
const Rx = (a) => [[1, 0, 0], [0, Math.cos(a), -Math.sin(a)], [0, Math.sin(a), Math.cos(a)]];
const Ry = (a) => [[Math.cos(a), 0, Math.sin(a)], [0, 1, 0], [-Math.sin(a), 0, Math.cos(a)]];
const Rz = (a) => [[Math.cos(a), -Math.sin(a), 0], [Math.sin(a), Math.cos(a), 0], [0, 0, 1]];

/** 간단한 난수 (시드 고정 → 시험 결과가 매번 같음) */
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

/** 한 성분: 중심 주파수 둘레에 n개 사인파 (불규칙 파도 흉내). amp는 전체 RMS×√2 (= 사인파 하나일 때 진폭) */
function waveSet(f0, amp, n, rand, spread) {
  if (!amp) return [];
  const comps = [];
  for (let i = 0; i < n; i++) {
    const f = n === 1 ? f0 : f0 * (1 + spread * (rand() * 2 - 1));
    comps.push({ w: 2 * Math.PI * f, a: amp / Math.sqrt(n), p: n === 1 ? 0 : rand() * 2 * Math.PI });
  }
  return comps;
}
const val = (cs, t) => cs.reduce((s, c) => s + c.a * Math.sin(c.w * t + c.p), 0);

/**
 * @param {object} o
 *  heaveAcc: 상하 가속도 진폭 (m/s²), heaveHz
 *  rollDeg / rollHz, pitchDeg / pitchHz: 기울기 진폭(°)과 주파수
 *  phone: 갑판에 놓인 휴대폰 자세 {yaw, pitch, roll} (°)
 *  irregular: 성분 개수 (1이면 순수 사인파)
 *  latAcc / latHz: 좌우 가속도 진폭(m/s²)과 주파수
 *  heaveFrame: 'world'(배: 진짜 수직) | 'body'(비행기: 기체 바닥에 수직)
 *  turn: { bankDeg, everySec, holdSec } 정해진 간격으로 균형 선회 (비행기)
 *  gust: { atSec, peakG } 한 번 덮치는 돌풍 (비행기 난기류 강도 시험용)
 */
export class ShipSim {
  constructor(o = {}) {
    this.o = {
      heaveAcc: 1.0, heaveHz: 0.16, rollDeg: 5, rollHz: 0.12, pitchDeg: 2, pitchHz: 0.2,
      phone: { yaw: 0, pitch: 0, roll: 0 }, irregular: 1, spread: 0.25, seed: 7, noise: 0,
      latAcc: 0, latHz: 0.25, heaveFrame: 'world', turn: null, gust: null, ...o,
    };
    const r = rng(this.o.seed);
    const n = this.o.irregular;
    this.heave = waveSet(this.o.heaveHz, this.o.heaveAcc, n, r, this.o.spread);
    this.roll = waveSet(this.o.rollHz, this.o.rollDeg * RAD, n, r, this.o.spread);
    this.pitch = waveSet(this.o.pitchHz, this.o.pitchDeg * RAD, n, r, this.o.spread);
    this.lat = waveSet(this.o.latHz, this.o.latAcc, n, r, this.o.spread);
    const p = this.o.phone;
    this.Rp = matMul(Rz(p.yaw * RAD), matMul(Ry(p.pitch * RAD), Rx(p.roll * RAD))); // 휴대폰→배
    this.rand = rng(this.o.seed + 1);
  }

  /** 선회 기울기 (rad): 0 → bank로 10초에 걸쳐 기울고 holdSec 유지 후 10초에 걸쳐 돌아옴 */
  bank(t) {
    const tr = this.o.turn;
    if (!tr) return 0;
    const ph = t % tr.everySec, ramp = 10, B = tr.bankDeg * RAD;
    const sm = (x) => 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, x)));
    if (ph < ramp) return B * sm(ph / ramp);
    if (ph < ramp + tr.holdSec) return B;
    if (ph < 2 * ramp + tr.holdSec) return B * (1 - sm((ph - ramp - tr.holdSec) / ramp));
    return 0;
  }
  gustAcc(t) {
    const gu = this.o.gust;
    if (!gu) return 0;
    const x = (t - gu.atSec) / 0.4; // 약 1초짜리 덜컹
    return Math.abs(x) < 3 ? gu.peakG * G * Math.exp(-x * x) : 0;
  }

  /** 기체(배) → 세계 회전 */
  Rs(t) { return matMul(Rx(val(this.roll, t) + this.bank(t)), Ry(val(this.pitch, t))); }
  /** 기기 → 세계 회전 */
  Rd(t) { return matMul(this.Rs(t), this.Rp); }

  /** 시각 t(초)의 DeviceMotion 값 */
  sample(t) {
    const R = this.Rd(t);
    const RT = matT(R);
    // 상하·좌우 성분은 가속도 자체를 사인파로 정의 (가속도 진폭을 바로 주기 위해)
    const h = val(this.heave, t) + this.gustAcc(t), ly = val(this.lat, t);
    let aw;
    if (this.o.heaveFrame === 'body') {
      // 비행기: 흔들림이 기체 축을 따라 옴. 균형 선회의 구심 가속도는 수평 (−g·tanφ)
      const Rs = this.Rs(t);
      const body = matVec(Rs, [0, ly, h]);
      aw = [body[0], body[1] - G * Math.tan(this.bank(t)), body[2]];
    } else {
      aw = [0, ly, h];
    }
    const lin = matVec(RT, aw);                          // 중력 뺀 가속도 (기기 좌표)
    const fG = matVec(RT, [aw[0], aw[1], aw[2] + G]);    // 중력 포함 (W3C: 정지·화면 위 → +g)
    // 회전 속도: R(t)ᵀ·R(t+h) ≈ I + [ω]× h
    const dh = 1e-3;
    const D = matMul(RT, this.Rd(t + dh));
    const w = [(D[2][1] - D[1][2]) / (2 * dh), (D[0][2] - D[2][0]) / (2 * dh), (D[1][0] - D[0][1]) / (2 * dh)];
    const nz = () => (this.o.noise ? (this.rand() * 2 - 1) * this.o.noise : 0);
    return {
      t,
      acc: { x: lin[0] + nz(), y: lin[1] + nz(), z: lin[2] + nz() },
      accG: { x: fG[0] + nz(), y: fG[1] + nz(), z: fG[2] + nz() },
      rot: { beta: w[0] / RAD, gamma: w[1] / RAD, alpha: w[2] / RAD },
    };
  }
}
