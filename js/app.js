// 배멀미지수 — 화면과 센서 연결
import { SeasickMeter, msiLevel, turbLevel, VERT_LEVELS, TILT_LEVELS, TURB_LEVELS } from './meter.js';
import { ShipSim } from './sim.js';

const VERSION = '2 (12-21)';
const $ = (id) => document.getElementById(id);
const LS = { trip: 'seasick.trip', sessions: 'seasick.sessions', current: 'seasick.current', vehicle: 'seasick.vehicle' };

// 탈것별 문구
const V = {
  ship: {
    title: '배멀미지수', name: '배',
    place: '배 위에서 <b>측정 시작</b>을 누르고 휴대폰을 바닥이나 좌석에 내려놓으세요.',
    handling: '휴대폰이 크게 움직여요. 바닥이나 좌석, 가방 위처럼 배와 같이 움직이는 곳에 내려놓아 주세요. 이 동안은 계산에서 빼고 직전 흔들림으로 채워요.',
    tilt: '롤·피치 기울기',
  },
  plane: {
    title: '비행기 멀미지수', name: '비행기',
    place: '비행기에서 <b>측정 시작</b>을 누르고 휴대폰을 좌석 테이블이나 좌석, 무릎 위 가방에 내려놓으세요. 비행기 모드여도 돼요.',
    handling: '휴대폰이 크게 움직여요. 좌석 테이블이나 좌석처럼 기체와 같이 움직이는 곳에 내려놓아 주세요. 이 동안은 계산에서 빼고 직전 흔들림으로 채워요.',
    tilt: '기체 기울기 (선회 포함)',
  },
};

const S = {
  meter: null,
  running: false,
  mode: null,            // 'sensor' | 'sim'
  startedAt: null,
  lastEventAt: 0,
  wakeLock: null,
  sim: null, simTimer: null, simT: 0, simSpeed: 1, simPreset: 'mid',
  trip: +(localStorage.getItem(LS.trip) || 4),
  vehicle: localStorage.getItem(LS.vehicle) === 'plane' ? 'plane' : 'ship',
  lastSnap: null,
  uiTimer: null,
};
S.meter = new SeasickMeter({ mode: S.vehicle });

// ───────── 센서 ─────────
async function requestSensorPermission() {
  const results = [];
  try {
    if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
      results.push(await DeviceMotionEvent.requestPermission());
    }
  } catch (e) { return { ok: false, error: e.message || String(e) }; }
  return { ok: results.every((r) => r === 'granted'), results };
}

function onMotion(e) {
  if (!S.running || S.mode !== 'sensor') return;
  const t = (e.timeStamp || performance.now()) / 1000;
  S.lastEventAt = performance.now();
  S.meter.push({ t, acc: e.acceleration, accG: e.accelerationIncludingGravity, rot: e.rotationRate });
}

async function keepAwake() {
  try { S.wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* 지원 안 함 */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && S.running && (!S.wakeLock || S.wakeLock.released)) keepAwake();
  if (document.visibilityState === 'hidden' && S.running) saveCurrent();
});

async function start(mode) {
  if (S.running) return;
  if (mode === 'sensor') {
    if (!window.isSecureContext) {
      toast('아이폰에서는 HTTPS 주소로 열어야 센서를 쓸 수 있어요.');
    }
    const p = await requestSensorPermission();
    if (!p.ok) { toast('동작 센서 권한이 없어요. 설정 → Safari → 동작 및 방향 접근을 켜 주세요.'); return; }
    window.addEventListener('devicemotion', onMotion);
    S.lastEventAt = performance.now();
    setTimeout(() => {
      if (S.running && S.mode === 'sensor' && S.meter.samples === 0) {
        showHint('센서 값이 오지 않아요. 아이폰 Safari에서 HTTPS 주소로 열었는지, 동작 센서 권한을 허용했는지 확인해 주세요.');
      }
    }, 2500);
  } else {
    startSim();
  }
  S.meter = new SeasickMeter({ mode: S.vehicle });
  S.mode = mode; S.running = true; S.startedAt = new Date();
  keepAwake();
  $('btnStart').textContent = mode === 'sim' ? '시험 끝내기' : '정지하고 저장';
  $('btnStart').classList.add('stop');
  $('btnSim').disabled = true;
  document.querySelectorAll('#modeSeg button').forEach((b) => { b.disabled = true; });
  S.uiTimer = setInterval(render, 1000);
  render();
}

function stop({ save = true } = {}) {
  if (!S.running) return;
  window.removeEventListener('devicemotion', onMotion);
  stopSim();
  clearInterval(S.uiTimer);
  S.running = false;
  S.wakeLock?.release?.(); S.wakeLock = null;
  const snap = S.meter.snapshot({ tripHours: S.trip });
  if (save && snap.totalSec >= 60) {
    const list = loadSessions();
    list.unshift(summary(snap));
    localStorage.setItem(LS.sessions, JSON.stringify(list.slice(0, 200)));
    toast(`저장했어요 (${fmtDur(snap.totalSec)})`);
  } else if (save) {
    toast('1분보다 짧아 저장하지 않았어요');
  }
  localStorage.removeItem(LS.current);
  S.lastSeries = S.meter.series.slice();
  $('btnStart').textContent = '측정 시작';
  $('btnStart').classList.remove('stop');
  $('btnSim').disabled = false;
  document.querySelectorAll('#modeSeg button').forEach((b) => { b.disabled = false; });
  S.mode = null;
  render();
}

function summary(snap) {
  return {
    id: Date.now(), start: S.startedAt?.toISOString(), sim: S.mode === 'sim', vehicle: S.vehicle,
    durationSec: Math.round(snap.totalSec), pausedSec: Math.round(snap.pausedSec),
    msdv: +snap.msdv.toFixed(2), msi: +snap.msiSoFar.toFixed(1),
    awRms: snap.awRms != null ? +snap.awRms.toFixed(3) : null,
    vertRmsG: snap.vertRmsG != null ? +snap.vertRmsG.toFixed(3) : null,
    heavePeriod: snap.heavePeriod != null ? +snap.heavePeriod.toFixed(1) : null,
    tiltAmp: snap.tiltAmp != null ? +snap.tiltAmp.toFixed(1) : null,
    tiltPeriod: snap.tiltPeriod != null ? +snap.tiltPeriod.toFixed(1) : null,
    msi4h: snap.awRms != null ? +(snap.msiPerHour * 2).toFixed(1) : null,
    latRmsG: snap.latRmsG != null ? +snap.latRmsG.toFixed(3) : null,
  };
}
function saveCurrent() {
  if (!S.running) return;
  const snap = S.meter.snapshot({ tripHours: S.trip });
  if (snap.totalSec >= 60) localStorage.setItem(LS.current, JSON.stringify(summary(snap)));
}
function loadSessions() { try { return JSON.parse(localStorage.getItem(LS.sessions) || '[]'); } catch { return []; } }

// 앱이 꺼졌다 켜졌을 때: 진행 중이던 측정 요약을 기록에 남김
(function recoverCurrent() {
  try {
    const cur = JSON.parse(localStorage.getItem(LS.current) || 'null');
    if (cur) {
      const list = loadSessions();
      cur.partial = true;
      list.unshift(cur);
      localStorage.setItem(LS.sessions, JSON.stringify(list.slice(0, 200)));
      localStorage.removeItem(LS.current);
    }
  } catch { /* 무시 */ }
})();

// ───────── 가상 배 ─────────
const PRESETS = {
  ship: {
    calm: { name: '잔잔함', heaveAcc: 0.25, heaveHz: 0.2, rollDeg: 2, rollHz: 0.15, pitchDeg: 1, pitchHz: 0.25, latAcc: 0.1 },
    mid: { name: '보통', heaveAcc: 0.8, heaveHz: 0.17, rollDeg: 5, rollHz: 0.12, pitchDeg: 2, pitchHz: 0.2, latAcc: 0.3 },
    rough: { name: '거침', heaveAcc: 1.6, heaveHz: 0.16, rollDeg: 10, rollHz: 0.11, pitchDeg: 4, pitchHz: 0.18, latAcc: 0.6 },
  },
  plane: {
    calm: { name: '맑은 하늘', heaveAcc: 0.15, heaveHz: 0.5, spread: 0.8, rollDeg: 0.5, rollHz: 0.3, pitchDeg: 0.3, pitchHz: 0.3, latAcc: 0.08, latHz: 0.4, heaveFrame: 'body', turn: { bankDeg: 20, everySec: 300, holdSec: 40 } },
    mid: { name: '가벼운 난기류', heaveAcc: 1.0, heaveHz: 0.4, spread: 0.8, rollDeg: 1.5, rollHz: 0.25, pitchDeg: 0.8, pitchHz: 0.3, latAcc: 0.3, latHz: 0.35, heaveFrame: 'body', turn: { bankDeg: 25, everySec: 240, holdSec: 45 } },
    rough: { name: '보통 난기류', heaveAcc: 3.0, heaveHz: 0.3, spread: 0.8, rollDeg: 3, rollHz: 0.2, pitchDeg: 1.5, pitchHz: 0.25, latAcc: 0.8, latHz: 0.3, heaveFrame: 'body', turn: { bankDeg: 25, everySec: 240, holdSec: 45 } },
  },
};
function startSim() {
  const p = PRESETS[S.vehicle][S.simPreset];
  S.sim = new ShipSim({ ...p, irregular: 8, noise: 0.03, seed: Date.now() % 1000, phone: { yaw: 20, pitch: 8, roll: -5 } });
  S.simT = 0;
  const hz = 60, tick = 100; // 0.1초마다 (속도 배수만큼) 묶어서 넣음
  S.simTimer = setInterval(() => {
    const n = Math.round((hz * tick / 1000) * S.simSpeed);
    for (let i = 0; i < n; i++) { S.simT += 1 / hz; S.meter.push(S.sim.sample(S.simT)); }
  }, tick);
}
function stopSim() { clearInterval(S.simTimer); S.simTimer = null; S.sim = null; }

// ───────── 화면 ─────────
const fmt = (x, d = 1) => (x == null || !isFinite(x) ? '–' : x.toFixed(d));
const sec = (x) => (x == null || !isFinite(x) ? '–' : `${x.toFixed(1)}초`);
function fmtDur(sec) {
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}시간 ${m}분` : m ? `${m}분 ${s}초` : `${s}초`;
}

function render() {
  const snap = S.running || S.meter.samples ? S.meter.snapshot({ tripHours: S.trip }) : null;
  S.lastSnap = snap;
  const ready = snap?.ready;
  const msi = ready ? Math.min(100, snap.msiTrip) : null;
  const lv = msiLevel(msi);

  $('msiNum').textContent = ready ? (msi < 10 ? msi.toFixed(1) : Math.round(msi)) : '–';
  $('msiLevel').textContent = S.running && !ready ? '측정 중' : ready ? lv.label : '측정 전';
  $('msiLevel').style.background = lv.color;
  const arc = $('gaugeArc');
  const L = 251.3; // 반원 길이
  const frac = ready ? Math.min(1, msi / 60) : 0;
  arc.style.strokeDasharray = `${frac * L} 999`;
  arc.style.stroke = lv.color;

  const vt = V[S.vehicle];
  $('title').textContent = vt.title;
  document.title = `${vt.title}`;
  document.querySelectorAll('#modeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.m === S.vehicle));
  $('tiltTitle').textContent = vt.tilt;
  $('btnSim').textContent = `가상 ${vt.name}로 시험`;
  const tl = S.vehicle === 'plane' && ready ? turbLevel(snap.peakG) : null;
  $('turbLine').hidden = !tl;
  if (tl) $('turbLine').innerHTML = `난기류: ${tl.label} <small>최근 1분 최대 ${fmt(snap.peakG, 2)} g</small>`;
  if (!snap) {
    $('msiText').innerHTML = vt.place;
  } else if (!ready) {
    const left = Math.max(0, 30 - Math.round(snap.windowSec));
    $('msiText').textContent = `흔들림을 모으는 중이에요. ${left}초쯤 뒤부터 보여 드려요 (5분이 지나면 더 정확해져요).`;
  } else {
    $('msiText').innerHTML = `최근 ${fmtDur(snap.windowSec)} 흔들림이 <b>${S.trip}시간</b> 이어지면, 흔들림에 익숙하지 않은 사람 중 약 <b>${fmt(msi, msi < 10 ? 1 : 0)}%</b>가 토할 수 있는 정도예요.`;
  }
  document.querySelectorAll('#tripChips button').forEach((b) => b.classList.toggle('on', +b.dataset.h === S.trip));

  // 지금까지
  if (snap) {
    $('soFar').textContent = `${fmt(Math.min(100, snap.msiSoFar))}%`;
    $('soFarSub').textContent = `측정 ${fmtDur(snap.totalSec)} · MSDV ${fmt(snap.msdv)}`;
  }
  if (ready) {
    $('vert').textContent = `${fmt(snap.vertRmsG, 3)} g`;
    $('vertSub').textContent = `주기 ${sec(snap.heavePeriod)} · ${fmt(snap.vertRms, 2)} m/s²`;
    $('tilt').textContent = `±${fmt(snap.tiltAmp)}°`;
    $('tiltSub').textContent = `주기 ${sec(snap.tiltPeriod)} · 옆 방향 ±${fmt(snap.tiltAmpMinor)}°`;
    $('rate').textContent = `${fmt(snap.rollPitchRateRms)}°/s`;
    $('lat').textContent = `${fmt(snap.latRmsG, 3)} g`;
    $('latSub').textContent = `${fmt(snap.latRms, 2)} m/s² · 멀미%에는 안 넣음`;
    $('rateSub').textContent = '최근 5분 RMS';
  } else if (!snap) {
    for (const id of ['soFar', 'vert', 'tilt', 'rate', 'lat']) $(id).textContent = '–';
  }
  renderRefs(snap);
  renderHint(snap);
  drawChart();
}

function renderRefs(snap) {
  const ready = snap?.ready;
  const g = ready ? snap.vertRmsG : null;
  const vRows = VERT_LEVELS.map((l, i) => {
    const hit = g != null && g >= l.g && (i === VERT_LEVELS.length - 1 || g < VERT_LEVELS[i + 1].g);
    return `<div class="row${hit ? ' hit' : ''}"><b>${l.g.toFixed(2)} g</b><span>${l.label}</span></div>`;
  }).join('');
  $('refVert').innerHTML = `<div class="now">상하 흔들림 지금 ${g != null ? `${g.toFixed(3)} g` : '–'}</div>${vRows}`;
  const a = ready ? snap.tiltAmp : null;
  const tRows = TILT_LEVELS.map((l, i) => {
    const hit = a != null && a >= l.deg && (i === TILT_LEVELS.length - 1 || a < TILT_LEVELS[i + 1].deg);
    return `<div class="row${hit ? ' hit' : ''}"><b>±${l.deg}°</b><span>${l.label.replace(/^±[\d.]+°: /, '')}</span></div>`;
  }).join('');
  if (S.vehicle === 'plane') {
    const pg = ready ? snap.peakG : null;
    const cur = turbLevel(pg);
    const rows = TURB_LEVELS.map((l) => `<div class="row${cur && cur.g === l.g ? ' hit' : ''}"><b>${l.g.toFixed(2)} g~</b><span>${l.label}: ${l.desc}</span></div>`).join('');
    $('refTurb').innerHTML = `<div class="now">난기류 지금 ${pg != null ? `최근 1분 최대 ${pg.toFixed(2)} g` : '–'}</div>${rows}<div class="row"><span>호주 기상청 항공 교육자료의 G 하중 구간 (대략적인 참고)</span></div>`;
    $('refTurb').style.marginBottom = '10px';
  } else {
    $('refTurb').innerHTML = '';
  }
  $('refTilt').innerHTML = `<div class="now" style="margin-top:10px">롤·피치 지금 ${a != null ? `±${a.toFixed(1)}°` : '–'}</div>${tRows}`;
}

function showHint(text) { const h = $('hint'); h.textContent = text; h.hidden = !text; }
function renderHint(snap) {
  if (!S.running) { showHint(''); return; }
  if (snap?.handling) return showHint(V[S.vehicle].handling);
  if (snap?.settling && snap.totalSec > 15) return showHint('내려놓은 자세를 다시 잡는 중이에요 (10초).');
  if (snap?.pausedSec > 5) return showHint(`화면이 꺼졌거나 앱을 벗어나 ${fmtDur(snap.pausedSec)} 동안 측정이 멈췄어요. 측정 중에는 화면을 켜 두세요.`);
  if (snap?.degraded) return showHint('이 기기는 중력을 뺀 가속도를 주지 않아 근사값으로 계산하고 있어요.');
  if (S.mode === 'sim') return showHint(`가상 ${V[S.vehicle].name}(${PRESETS[S.vehicle][S.simPreset].name}, ${S.simSpeed}배속)로 시험 중이에요. 기록에는 "시험"으로 표시돼요.`);
  showHint('');
}

function drawChart() {
  const c = $('chart');
  const dpr = window.devicePixelRatio || 1;
  const w = c.clientWidth, h = c.clientHeight;
  if (!w) return;
  if (c.width !== w * dpr) { c.width = w * dpr; c.height = h * dpr; }
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const fs = S.meter.o.fs;
  const n = 120 * fs;
  const aw = S.meter.r.aw.last(n), dx = S.meter.r.dx.last(n), dy = S.meter.r.dy.last(n);
  const style = getComputedStyle(document.documentElement);
  ctx.strokeStyle = style.getPropertyValue('--line'); ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(0, h / 2); ctx.lineTo(w, h / 2); ctx.stroke();
  if (aw.length < 2) return;
  const step = 4;
  const draw = (arr, color, scale) => {
    ctx.strokeStyle = color; ctx.lineWidth = 1.6; ctx.beginPath();
    for (let i = 0; i < arr.length; i += step) {
      const x = w - ((arr.length - 1 - i) / n) * w;
      const y = h / 2 - (arr[i] / scale) * (h / 2 - 4);
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.stroke();
  };
  const maxAbs = (arr) => arr.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
  // 기울기: 평균 자세와의 차 (부호 있는 값 = 주축 근사로 dx, dy 중 큰 쪽)
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const mx = mean(dx), my = mean(dy);
  const vx = dx.reduce((s, x) => s + (x - mx) ** 2, 0), vy = dy.reduce((s, y) => s + (y - my) ** 2, 0);
  const tilt = vx >= vy ? dx.map((x) => x - mx) : dy.map((y) => y - my);
  draw(aw, style.getPropertyValue('--vert'), Math.max(0.3, maxAbs(aw) * 1.1));
  draw(tilt, style.getPropertyValue('--tilt'), Math.max(2, maxAbs(tilt) * 1.1));
}

// ───────── 시트 (기록·설명·시험 설정) ─────────
function openSheet(title, html) {
  $('sheetTitle').textContent = title; $('sheetBody').innerHTML = html;
  $('sheet').hidden = false; $('sheetBackdrop').hidden = false;
}
function closeSheet() { $('sheet').hidden = true; $('sheetBackdrop').hidden = true; }
$('sheetClose').onclick = closeSheet;
$('sheetBackdrop').onclick = closeSheet;

function showHistory() {
  const list = loadSessions();
  const rows = list.map((s) => {
    const d = s.start ? new Date(s.start) : null;
    const when = d ? `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : '';
    const lv = msiLevel(s.msi4h);
    return `<div class="hist"><span class="dot" style="background:${lv.color}"></span><div class="main">
      <b>${s.vehicle === 'plane' ? '✈️' : '🚢'} ${when}</b> ${s.sim ? '(시험)' : ''}${s.partial ? '(중간 저장)' : ''} · ${fmtDur(s.durationSec)}
      <small>그동안 ${fmt(s.msi)}% · 4시간이면 ${fmt(s.msi4h)}% · 상하 ${fmt(s.vertRmsG, 3)} g, ${sec(s.heavePeriod)} · 좌우·앞뒤 ${fmt(s.latRmsG, 3)} g · 기울기 ±${fmt(s.tiltAmp)}°, ${sec(s.tiltPeriod)}</small>
    </div><button data-del="${s.id}" aria-label="지우기">🗑</button></div>`;
  }).join('');
  openSheet('측정 기록', `
    <div class="btnRow"><button id="csvNow">방금 측정한 1초 기록 CSV</button><button id="csvAll">요약 기록 CSV</button></div>
    ${rows || '<p class="muted">아직 저장된 측정이 없어요. 1분 넘게 잰 측정만 저장돼요.</p>'}
    <p class="muted">기록은 이 휴대폰의 Safari 저장소에만 있어요. 앱 버전 ${VERSION}</p>`);
  $('sheetBody').querySelectorAll('[data-del]').forEach((b) => b.onclick = () => {
    const id = +b.dataset.del;
    localStorage.setItem(LS.sessions, JSON.stringify(loadSessions().filter((s) => s.id !== id)));
    showHistory();
  });
  $('csvNow').onclick = () => {
    const series = S.running ? S.meter.series : S.lastSeries;
    if (!series?.length) return toast('내보낼 측정이 없어요');
    const csv = 'sec,aw_mps2,vertical_mps2,lateral_mps2,tilt_deg,rollpitch_rate_dps,used\n' + series.map((r) => `${r.t},${r.aw},${r.av},${r.lat ?? ''},${r.tilt},${r.wh},${r.ok}`).join('\n');
    download(`seasick-${stamp()}.csv`, csv);
  };
  $('csvAll').onclick = () => {
    const l = loadSessions();
    if (!l.length) return toast('저장된 기록이 없어요');
    const keys = ['start', 'vehicle', 'sim', 'durationSec', 'pausedSec', 'msdv', 'msi', 'msi4h', 'awRms', 'vertRmsG', 'latRmsG', 'heavePeriod', 'tiltAmp', 'tiltPeriod'];
    download(`seasick-sessions-${stamp()}.csv`, keys.join(',') + '\n' + l.map((s) => keys.map((k) => s[k] ?? '').join(',')).join('\n'));
  };
}
function stamp() { const d = new Date(); return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`; }
async function download(name, text) {
  const file = new File([text], name, { type: 'text/csv' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch { /* 취소 */ }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function showInfo() {
  openSheet('멀미지수 계산 방법', `
    <p><b>멀미지수</b>는 "지금 흔들림이 정한 시간 동안 이어지면, 흔들림에 익숙하지 않은 성인 중 몇 %가 토할 수 있는지"를 국제 표준 ISO 2631-1의 방식으로 계산한 값이에요.</p>
    <h3>1. 상하 흔들림 (가속도계 + 자이로)</h3>
    <p>아이폰이 자이로와 가속도계를 섞어 계산한 중력 방향으로 흔들림을 나눠, 휴대폰을 어느 방향으로 놓아도 탈것의 위아래 움직임만 뽑아요. 이것을 멀미가 가장 잘 나는 0.1~0.5 Hz(주기 2~10초)에 무게를 둔 Wf 곡선으로 걸러요.</p>
    <p class="muted">멀미량 MSDV = √(∫ 가중 가속도² dt), 구토 예상률(%) = MSDV ÷ 3</p>
    <h3>2. 롤·피치 (자이로)</h3>
    <p>자이로의 회전 속도에서 수평축 성분만 뽑아 롤·피치 각속도를 내고, 평소 자세(30초 평균)에서 얼마나 기우는지로 기울기 진폭과 주기를 보여 줘요. 표준에는 롤·피치를 멀미 %로 바꾸는 식이 없어서, 실험 결과와 견주는 참고값으로만 보여 줘요.</p>
    <h3>3. 비행기 모드</h3>
    <p>위아래 기준을 "진짜 수직" 대신 "기체 바닥에 수직인 방향"(몸이 느끼는 힘의 10초 평균 방향)으로 잡아요. 선회할 때 기체가 기울어도 몸은 바닥 쪽으로 눌리므로, 난기류를 기체 기준으로 재요. 멀미 %는 배와 같은 ISO 식이에요.</p>
    <p>최근 1분 동안 위아래 가속도가 가장 크게 튄 값으로 난기류 강도(가벼움·보통·심함)를 참고로 보여 줘요. 비행기 기울기 카드에는 선회도 들어가요.</p>
    <p>인터넷 없이도 열려요. 단, 비행 전에 인터넷이 될 때 앱을 한 번 열어 두세요. <b id="offlineState">저장 상태 확인 중…</b></p>
    <h3>잘 재는 법</h3>
    <ul>
      <li>바닥, 좌석, 좌석 테이블, 가방 위처럼 탈것과 같이 움직이는 곳에 내려놓으세요. 손에 들면 그 구간은 빼고 직전 값으로 채워요.</li>
      <li>앉아 있을 자리에 두세요. 배는 가운데보다 뱃머리·꼬리가 더 크게 흔들려요.</li>
      <li>화면을 켜 두세요. 화면이 꺼지면 아이폰이 센서 값을 주지 않아요.</li>
      <li>5분 넘게 재면 값이 안정돼요. 표준의 예상식은 20분~6시간 노출을 기준으로 해요.</li>
    </ul>
    <h3>주의</h3>
    <p class="muted">집단 평균을 낸 예상치예요. 사람마다, 컨디션·시야·경험에 따라 크게 달라요. 실제 배나 비행기에서 검증한 앱은 아니에요. 비행기에서는 좌우 흔들림도 멀미와 관련이 있어서, 상하만 쓰는 %가 실제보다 낮게 나올 수 있어요.</p>
    <h3>가상 ${V[S.vehicle].name}로 시험</h3>
    <div class="btnRow" id="presetRow">${Object.entries(PRESETS[S.vehicle]).map(([k, p]) => `<button data-p="${k}" class="${k === S.simPreset ? 'on' : ''}">${p.name}</button>`).join('')}</div>
    <div class="btnRow" id="speedRow">${[1, 10, 30].map((v) => `<button data-s="${v}" class="${v === S.simSpeed ? 'on' : ''}">${v}배속</button>`).join('')}</div>
    <p class="muted">앱 버전 ${VERSION}</p>`);
  $('sheetBody').querySelectorAll('[data-p]').forEach((b) => b.onclick = () => { S.simPreset = b.dataset.p; showInfo(); });
  $('sheetBody').querySelectorAll('[data-s]').forEach((b) => b.onclick = () => { S.simSpeed = +b.dataset.s; showInfo(); });
  checkOffline();
}

async function checkOffline() {
  const el = $('offlineState');
  if (!el) return;
  try {
    const ok = 'caches' in window && (await caches.has(SW_CACHE)) && (await (await caches.open(SW_CACHE)).match('./js/meter.js'));
    el.textContent = ok ? '이 휴대폰에 앱이 저장되어 있어요.' : '아직 저장되지 않았어요. 인터넷이 될 때 한 번 더 열어 주세요.';
  } catch { el.textContent = ''; }
}
const SW_CACHE = 'seasick-v2';

let toastTimer;
function toast(text) {
  const t = $('toast'); t.textContent = text; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}

// ───────── 버튼 ─────────
$('btnStart').onclick = () => (S.running ? stop() : start('sensor'));
$('btnSim').onclick = () => start('sim');
$('btnHistory').onclick = showHistory;
document.querySelectorAll('#modeSeg button').forEach((b) => b.onclick = () => {
  if (S.running) return;
  S.vehicle = b.dataset.m; localStorage.setItem(LS.vehicle, S.vehicle);
  S.meter = new SeasickMeter({ mode: S.vehicle });
  render();
});
$('btnInfo').onclick = showInfo;
document.querySelectorAll('#tripChips button').forEach((b) => b.onclick = () => {
  S.trip = +b.dataset.h; localStorage.setItem(LS.trip, S.trip); render();
});
setInterval(saveCurrent, 30000);
window.addEventListener('resize', drawChart);
render();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => { /* 무시 */ });
}
// 시험용
window.__seasick = S;
