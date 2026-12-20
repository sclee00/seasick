// ISO 2631-1 멀미 평가용 주파수 가중 Wf (수직 방향) — 의존성 없음
//
// Wf = 대역 제한(Hh·Hl) × 가속도-속도 전이(Ht) × 상향 계단(Hs)
//   대역 제한: 0.08 Hz 고역, 0.63 Hz 저역 (2차 버터워스)
//   Ht: f3 = ∞, f4 = 0.25 Hz, Q4 = 0.86
//   Hs: f5 = 0.0625 Hz, Q5 = 0.80, f6 = 0.1 Hz, Q6 = 0.80
// 이 값으로 계산한 응답은 약 0.16 Hz에서 최대(≈1)가 되며, 시험(tests/run.js)에서 확인합니다.

export const WF = { f1: 0.08, f2: 0.63, f4: 0.25, Q4: 0.86, f5: 0.0625, Q5: 0.80, f6: 0.1, Q6: 0.80 };
const Q1 = Math.SQRT1_2;
const TAU = 2 * Math.PI;

/** 아날로그 2차식 계수 목록: 각 항목 { b:[b2,b1,b0], a:[a2,a1,a0] } (s 영역) */
export function wfAnalogSections(p = WF, { weighting = true } = {}) {
  const w1 = TAU * p.f1, w2 = TAU * p.f2;
  const secs = [
    { b: [1, 0, 0], a: [1, w1 / Q1, w1 * w1] },          // Hh 고역
    { b: [0, 0, w2 * w2], a: [1, w2 / Q1, w2 * w2] },    // Hl 저역
  ];
  if (weighting) {
    const w4 = TAU * p.f4, w5 = TAU * p.f5, w6 = TAU * p.f6;
    secs.push({ b: [0, 0, w4 * w4], a: [1, w4 / p.Q4, w4 * w4] });           // Ht (f3 = ∞)
    secs.push({ b: [1, w5 / p.Q5, w5 * w5], a: [1, w6 / p.Q6, w6 * w6] });   // Hs
  }
  return secs;
}

/** 아날로그 응답 크기 |H(j2πf)| */
export function analogMagnitude(sections, f) {
  const w = TAU * f;
  let mag = 1;
  for (const { b, a } of sections) {
    // H(jw) = (b0 - b2 w² + j b1 w) / (a0 - a2 w² + j a1 w)
    const nr = b[2] - b[0] * w * w, ni = b[1] * w;
    const dr = a[2] - a[0] * w * w, di = a[1] * w;
    mag *= Math.hypot(nr, ni) / Math.hypot(dr, di);
  }
  return mag;
}

export function wfMagnitude(f) { return analogMagnitude(wfAnalogSections(), f); }

/** 쌍선형 변환으로 만든 디지털 2차 필터 (직접형 II 전치) */
export class Biquad {
  constructor({ b, a }, fs) {
    const K = 2 * fs, K2 = K * K;
    const [b2, b1, b0] = b, [a2, a1, a0] = a;
    const n0 = b2 * K2 + b1 * K + b0, n1 = 2 * (b0 - b2 * K2), n2 = b2 * K2 - b1 * K + b0;
    const d0 = a2 * K2 + a1 * K + a0, d1 = 2 * (a0 - a2 * K2), d2 = a2 * K2 - a1 * K + a0;
    this.b0 = n0 / d0; this.b1 = n1 / d0; this.b2 = n2 / d0;
    this.a1 = d1 / d0; this.a2 = d2 / d0;
    this.z1 = 0; this.z2 = 0;
  }
  process(x) {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
  reset() { this.z1 = 0; this.z2 = 0; }
  /** 디지털 응답 크기 (시험용) */
  magnitude(f, fs) {
    const w = TAU * f / fs;
    const c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
    const nr = this.b0 + this.b1 * c1 + this.b2 * c2, ni = -(this.b1 * s1 + this.b2 * s2);
    const dr = 1 + this.a1 * c1 + this.a2 * c2, di = -(this.a1 * s1 + this.a2 * s2);
    return Math.hypot(nr, ni) / Math.hypot(dr, di);
  }
}

/** 여러 2차 필터를 이어 붙인 필터 */
export class Cascade {
  constructor(sections, fs) { this.fs = fs; this.stages = sections.map((s) => new Biquad(s, fs)); }
  process(x) { for (const st of this.stages) x = st.process(x); return x; }
  reset() { for (const st of this.stages) st.reset(); }
  magnitude(f) { return this.stages.reduce((m, st) => m * st.magnitude(f, this.fs), 1); }
}

/** Wf 가중 필터 */
export function makeWf(fs) { return new Cascade(wfAnalogSections(), fs); }
/** 대역 제한만(0.08~0.63 Hz) — 배 흔들림 가속도 RMS용 */
export function makeBand(fs) { return new Cascade(wfAnalogSections(WF, { weighting: false }), fs); }
