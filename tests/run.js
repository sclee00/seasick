// 멀미지수 계산 자체 시험 (node tests/run.js). 인터넷·의존성 필요 없음.
import { wfMagnitude, makeWf } from '../js/filters.js';
import { SeasickMeter, periodByZeroCross, msiLevel, turbLevel } from '../js/meter.js';
import { readFileSync, readdirSync } from 'node:fs';
import { ShipSim } from '../js/sim.js';

let fails = 0;
const ok = (c, msg) => { console.log(`${c ? '✓' : '✗'} ${msg}`); if (!c) fails++; };
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const f3 = (x) => (x == null ? 'null' : x.toFixed(3));

// 1) Wf 가중 곡선: ISO 2631-1 표의 값과 비교
const table = { 0.1: 0.695, 0.125: 0.895, 0.16: 1.006, 0.2: 0.992, 0.25: 0.854, 0.315: 0.619, 0.4: 0.384, 0.5: 0.224, 0.63: 0.116 };
for (const [f, v] of Object.entries(table)) ok(near(wfMagnitude(+f), v, 0.003), `Wf(${f} Hz) = ${f3(wfMagnitude(+f))} (표 ${v})`);
let peakF = 0, peak = 0;
for (let f = 0.05; f < 1; f += 0.001) { const m = wfMagnitude(f); if (m > peak) { peak = m; peakF = f; } }
ok(peakF > 0.15 && peakF < 0.19, `Wf 최대 ${f3(peakF)} Hz (멀미가 가장 잘 나는 약 0.16 Hz)`);
const dig = makeWf(20);
ok(near(dig.magnitude(0.16), wfMagnitude(0.16), 0.01) && near(dig.magnitude(0.5), wfMagnitude(0.5), 0.01), '20 Hz 디지털 필터가 아날로그 곡선과 일치');

// 시뮬레이션 실행 도우미 (iOS처럼 60 Hz)
function run(simOpts, seconds, meterOpts = {}, hook) {
  const sim = new ShipSim(simOpts);
  const m = new SeasickMeter(meterOpts);
  const hz = 60;
  for (let i = 0; i <= seconds * hz; i++) {
    const t = i / hz;
    let s = sim.sample(t);
    if (hook) s = hook(s, t);
    if (s) m.push(s);
  }
  return m;
}

// 2) 순수 상하 사인파 0.16 Hz, 진폭 1 m/s², 30분
{
  const m = run({ heaveAcc: 1, heaveHz: 0.16, rollDeg: 0, pitchDeg: 0 }, 1800);
  const s = m.snapshot({ tripHours: 2 });
  const expRms = wfMagnitude(0.16) / Math.SQRT2;
  ok(near(s.awRms, expRms, 0.02), `가중 RMS ${f3(s.awRms)} (예상 ${f3(expRms)})`);
  const expMsdv = expRms * Math.sqrt(1800);
  ok(near(s.msdv, expMsdv, expMsdv * 0.03), `MSDVz ${f3(s.msdv)} (예상 ${f3(expMsdv)})`);
  ok(near(s.msiSoFar, expMsdv / 3, 0.5), `30분 구토 예상률 ${s.msiSoFar.toFixed(1)}% = MSDV/3`);
  ok(near(s.msiTrip, (expRms * Math.sqrt(7200)) / 3, 0.5), `2시간 이어질 때 ${s.msiTrip.toFixed(1)}%`);
  ok(s.heavePeriod && near(s.heavePeriod, 6.25, 0.3), `상하 주기 ${f3(s.heavePeriod)}초 (예상 6.25)`);
  ok(s.tiltAmp < 0.3, `롤·피치 없음 → 기울기 ${f3(s.tiltAmp)}°`);
  globalThis.base = s;
}

// 3) 휴대폰을 비스듬히 놓아도 결과가 같아야 함
{
  const m = run({ heaveAcc: 1, heaveHz: 0.16, rollDeg: 0, pitchDeg: 0, phone: { yaw: 40, pitch: 35, roll: -60 } }, 1800);
  const s = m.snapshot();
  ok(near(s.awRms, globalThis.base.awRms, 0.01), `휴대폰 방향과 무관 (가중 RMS ${f3(s.awRms)})`);
}

// 4) 순수 롤 ±5°, 0.1 Hz → 기울기 진폭·주기, 상하 멀미량은 거의 0
{
  const m = run({ heaveAcc: 0, rollDeg: 5, rollHz: 0.1, pitchDeg: 0, phone: { yaw: 25, pitch: 10, roll: 0 } }, 600);
  const s = m.snapshot();
  ok(near(s.tiltAmp, 5, 0.4), `롤 ±5° → 기울기 진폭 ±${f3(s.tiltAmp)}°`);
  ok(s.tiltPeriod && near(s.tiltPeriod, 10, 0.5), `롤 주기 ${f3(s.tiltPeriod)}초 (예상 10)`);
  const expRate = (5 * 2 * Math.PI * 0.1) / Math.SQRT2;
  ok(near(s.rollPitchRateRms, expRate, 0.15), `롤 각속도 RMS ${f3(s.rollPitchRateRms)}°/s (예상 ${f3(expRate)})`);
  ok(s.awRms < 0.01, `롤만 있으면 상하 가중 RMS ${f3(s.awRms)} ≈ 0`);
}

// 5) 롤과 피치가 함께 — 주축은 큰 쪽
{
  const m = run({ heaveAcc: 0.5, rollDeg: 6, rollHz: 0.12, pitchDeg: 2, pitchHz: 0.2 }, 900);
  const s = m.snapshot();
  ok(near(s.tiltAmp, 6, 0.6) && near(s.tiltAmpMinor, 2, 0.5), `롤 ±6°·피치 ±2° → 주축 ±${f3(s.tiltAmp)}°, 직각 ±${f3(s.tiltAmpMinor)}°`);
}

// 6) 불규칙 파도 + 잡음
{
  const m = run({ heaveAcc: 1.2, heaveHz: 0.18, rollDeg: 8, rollHz: 0.12, pitchDeg: 3, irregular: 8, noise: 0.05, seed: 3 }, 1200);
  const s = m.snapshot({ tripHours: 4 });
  ok(s.ready && s.awRms > 0.4 && s.awRms < 1.2, `불규칙 파도: 가중 RMS ${f3(s.awRms)}, 4시간 ${s.msiTrip.toFixed(1)}% (${msiLevel(s.msiTrip).label})`);
  ok(s.heavePeriod > 4 && s.heavePeriod < 7.5, `불규칙 파도 상하 주기 ${f3(s.heavePeriod)}초`);
}

// 7) 손에 들고 흔든 3초는 제외하고 최근 값으로 채움
{
  const m = run({ heaveAcc: 1, rollDeg: 0, pitchDeg: 0 }, 900, {}, (s, t) => {
    if (t > 400 && t < 403) {
      return { ...s, acc: { x: 3 * Math.sin(t * 20), y: 2, z: 1 }, rot: { alpha: 120, beta: 80, gamma: 30 } };
    }
    return s;
  });
  const s = m.snapshot();
  const ref = run({ heaveAcc: 1, rollDeg: 0, pitchDeg: 0 }, 900).snapshot();
  ok(s.imputedSec >= 12 && s.imputedSec < 25, `손에 든 구간 ${s.imputedSec.toFixed(1)}초 제외`);
  ok(near(s.msdv, ref.msdv, ref.msdv * 0.05), `제외해도 MSDV ${f3(s.msdv)} ≈ ${f3(ref.msdv)}`);
}

// 8) 화면이 꺼져 60초 끊김 → 시간에서 빠짐
{
  const m = run({ heaveAcc: 1, rollDeg: 0, pitchDeg: 0 }, 600, {}, (s, t) => (t > 200 && t < 260 ? null : s));
  const s = m.snapshot();
  ok(near(s.pausedSec, 60, 0.5), `끊긴 시간 ${s.pausedSec.toFixed(1)}초`);
  ok(near(s.totalSec, 540, 1), `측정 시간 ${s.totalSec.toFixed(1)}초 (끊김 제외)`);
}

// 9) 순수 가속도(acceleration)가 없는 기기: 근사로라도 계산
{
  const m = run({ heaveAcc: 1, rollDeg: 0, pitchDeg: 0 }, 900, {}, (s) => ({ ...s, acc: null }));
  const s = m.snapshot();
  ok(s.degraded && near(s.awRms, globalThis.base.awRms, globalThis.base.awRms * 0.2), `중력 추정 방식 가중 RMS ${f3(s.awRms)} (±20%)`);
}

// 10) 영점 통과 주기 함수
{
  const xs = Array.from({ length: 2000 }, (_, i) => Math.sin(2 * Math.PI * 0.25 * i / 20));
  ok(near(periodByZeroCross(xs, 20), 4, 0.05), `사인파 주기 ${f3(periodByZeroCross(xs, 20))}초`);
}

// 11) 시작 직후에는 아직 지수를 내지 않음
{
  const s = run({ heaveAcc: 1 }, 10).snapshot();
  ok(!s.ready && s.awRms === undefined, '10초만으로는 "측정 중"');
}

// ───────── 비행기 모드 ─────────
const plane = { mode: 'plane' };
const still = { heaveAcc: 0, rollDeg: 0, pitchDeg: 0 };

// 12) 비행기 모드에서도 상하 흔들림은 배 모드와 같은 값
{
  const s = run({ heaveAcc: 1, heaveHz: 0.16, rollDeg: 0, pitchDeg: 0, heaveFrame: 'body', phone: { yaw: 30, pitch: 10, roll: 5 } }, 1800, plane).snapshot();
  ok(near(s.awRms, globalThis.base.awRms, 0.015), `비행기 모드 상하 가중 RMS ${f3(s.awRms)} (배 모드 ${f3(globalThis.base.awRms)})`);
}

// 13) 30° 기운 채 선회하며 기체 축으로 흔들릴 때: 비행기 모드는 기체 기준으로 온전히, 배 모드는 cos30°만큼만
{
  const sim = { heaveAcc: 1, heaveHz: 0.16, rollDeg: 0, pitchDeg: 0, heaveFrame: 'body', turn: { bankDeg: 30, everySec: 1e6, holdSec: 1e6 } };
  const sp = run(sim, 900, plane).snapshot();
  const ss = run(sim, 900).snapshot();
  ok(near(sp.awRms, globalThis.base.awRms, 0.02), `선회 중 비행기 모드 ${f3(sp.awRms)} ≈ ${f3(globalThis.base.awRms)}`);
  ok(near(ss.awRms, globalThis.base.awRms * Math.cos(Math.PI / 6), 0.03), `선회 중 배 모드 ${f3(ss.awRms)} ≈ ×cos30° (${f3(globalThis.base.awRms * Math.cos(Math.PI / 6))})`);
}

// 14) 흔들림 없이 25° 선회만 반복 → 멀미량은 거의 0, 기준 자세를 새로 잡지 않음
{
  const s = run({ ...still, heaveFrame: 'body', turn: { bankDeg: 25, everySec: 180, holdSec: 60 } }, 1200, plane).snapshot();
  ok(s.awRms < 0.05, `선회만 할 때 가중 RMS ${f3(s.awRms)} ≈ 0`);
  ok(s.imputedSec < 1, `선회 때문에 빠진 시간 ${s.imputedSec.toFixed(1)}초`);
}

// 15) 0.3 g 돌풍 한 번 → 최근 1분 최대 흔들림과 난기류 구간
{
  const s = run({ ...still, heaveFrame: 'body', gust: { atSec: 500, peakG: 0.3 } }, 530, plane).snapshot();
  ok(near(s.peakG, 0.3, 0.04), `돌풍 최대 ${f3(s.peakG)} g (예상 0.3)`);
  ok(turbLevel(s.peakG).label === '가벼운 난기류', `난기류 구간: ${turbLevel(s.peakG).label}`);
  ok(turbLevel(0.05).label === '거의 없음' && turbLevel(0.7).label === '보통 난기류', '난기류 구간 경계');
}

// 16) 좌우 흔들림 0.5 m/s², 0.25 Hz → 좌우·앞뒤 RMS
{
  const s = run({ ...still, latAcc: 0.5, latHz: 0.25 }, 900).snapshot();
  ok(near(s.latRms, 0.5 / Math.SQRT2 * 0.983, 0.02), `좌우 RMS ${f3(s.latRms)} m/s² (예상 약 0.348)`);
  ok(s.awRms < 0.02, `좌우만 흔들면 상하 가중 RMS ${f3(s.awRms)} ≈ 0`);
}

// 17) 비행기 모드(인터넷 없음)에서 열리도록: 앱 파일이 모두 서비스 워커 저장 목록에 있음
{
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  const js = readdirSync(new URL('../js/', import.meta.url)).filter((f) => f.endsWith('.js'));
  const need = ['./index.html', './style.css', './manifest.webmanifest', ...js.map((f) => `./js/${f}`), './icons/icon-180.png'];
  const missing = need.filter((f) => !sw.includes(`'${f}'`));
  ok(missing.length === 0, `오프라인 저장 목록 ${missing.length ? '빠짐: ' + missing.join(', ') : '모두 포함'}`);
  const swVer = sw.match(/VERSION = '([^']+)'/)[1];
  const appVer = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8').match(/SW_CACHE = '([^']+)'/)[1];
  ok(swVer === appVer, `저장소 이름 일치 (${swVer})`);
}

console.log(fails ? `\n실패 ${fails}개` : '\n모두 통과');
process.exit(fails ? 1 : 0);
