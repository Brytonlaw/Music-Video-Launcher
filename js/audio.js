// Audio decoding, analysis (beats, hits, envelopes, drop) and a built-in demo track.

class FFT {
  constructor(n) {
    this.n = n;
    this.rev = new Uint32Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cos = new Float32Array(n / 2);
    this.sin = new Float32Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = -Math.sin((2 * Math.PI * i) / n);
    }
  }
  transform(re, im) {
    const n = this.n, rev = this.rev;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const a = i + j, b = a + half;
          const tr = re[b] * this.cos[k] - im[b] * this.sin[k];
          const ti = re[b] * this.sin[k] + im[b] * this.cos[k];
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
      }
    }
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0));

function percentile(arr, p) {
  const s = Float32Array.from(arr).sort();
  return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))] || 1e-9;
}

function normalize(arr, p = 0.98) {
  const ref = percentile(arr, p) || 1e-9;
  const out = new Float32Array(arr.length);
  for (let i = 0; i < arr.length; i++) out[i] = Math.min(1, arr[i] / ref);
  return out;
}

function envelope(arr, attack, release) {
  const out = new Float32Array(arr.length);
  let e = 0;
  for (let i = 0; i < arr.length; i++) {
    const x = arr[i];
    e += (x > e ? attack : release) * (x - e);
    out[i] = e;
  }
  return out;
}

function boxSmooth(arr, radius) {
  const n = arr.length, out = new Float32Array(n), pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + arr[i];
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - radius), b = Math.min(n, i + radius + 1);
    out[i] = (pre[b] - pre[a]) / (b - a);
  }
  return out;
}

// Adaptive-threshold peak picking on an onset/flux curve.
function pickPeaks(flux, fr, { minGap = 0.1, k = 1.4, win = 0.4, floor = 0.12, t0 = 0 } = {}) {
  const n = flux.length, w = Math.max(2, Math.round(win * fr));
  const pre = new Float64Array(n + 1), pre2 = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) { pre[i + 1] = pre[i] + flux[i]; pre2[i + 1] = pre2[i] + flux[i] * flux[i]; }
  const ref = percentile(flux, 0.99);
  const hits = [];
  const gap = Math.round(minGap * fr);
  for (let i = 1; i < n - 1; i++) {
    const v = flux[i];
    if (v < floor || v < flux[i - 1] || v < flux[i + 1]) continue;
    const a = Math.max(0, i - w), b = Math.min(n, i + w + 1), c = b - a;
    const mean = (pre[b] - pre[a]) / c;
    const sd = Math.sqrt(Math.max(0, (pre2[b] - pre2[a]) / c - mean * mean));
    if (v < mean + k * sd) continue;
    const s = Math.min(1, v / ref);
    const last = hits[hits.length - 1];
    if (last && i - last.i < gap) {
      if (s > last.s) { last.i = i; last.s = s; }
      continue;
    }
    hits.push({ i, s });
  }
  return hits.map((h) => ({ t: h.i / fr + t0, s: Math.max(0.25, h.s) }));
}

function interp(arr, x) {
  if (x <= 0) return arr[0] || 0;
  const i = Math.floor(x);
  if (i >= arr.length - 1) return arr[arr.length - 1] || 0;
  const f = x - i;
  return arr[i] * (1 - f) + arr[i + 1] * f;
}

function gridScore(onset, period, phase) {
  let s = 0, c = 0;
  for (let x = phase; x < onset.length - 1; x += period) { s += interp(onset, x); c++; }
  return c ? s / c : 0;
}

function bestPhase(onset, period) {
  let best = 0, bestS = -1;
  for (let ph = 0; ph < period; ph += 0.5) {
    const s = gridScore(onset, period, ph);
    if (s > bestS) { bestS = s; best = ph; }
  }
  return { phase: best, score: bestS };
}

export function estimateTempo(onset, fr) {
  const n = onset.length;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += onset[i];
  mean /= n || 1;
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) o[i] = Math.max(0, onset[i] - mean);
  const minLag = Math.floor((fr * 60) / 200), maxLag = Math.ceil((fr * 60) / 60);
  const ac = new Float32Array(maxLag * 2 + 2);
  for (let L = minLag; L <= Math.min(maxLag * 2 + 1, n - 1); L++) {
    let s = 0;
    for (let i = 0; i + L < n; i++) s += o[i] * o[i + L];
    ac[L] = s / (n - L);
  }
  let bestL = minLag, bestS = -1;
  for (let L = minLag; L <= maxLag; L++) {
    const bpm = (60 * fr) / L;
    const w = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 118) / 0.9, 2));
    const s = (ac[L] + 0.5 * (ac[2 * L] || 0)) * w;
    if (s > bestS) { bestS = s; bestL = L; }
  }
  let coarse = (60 * fr) / bestL;
  // Fine search around the coarse tempo using beat-grid alignment.
  let best = { bpm: coarse, phase: 0, score: -1 };
  for (let b = coarse - 2; b <= coarse + 2; b += 0.02) {
    const period = (60 * fr) / b;
    const r = bestPhase(onset, period);
    if (r.score > best.score) best = { bpm: b, phase: r.phase, score: r.score };
  }
  // Prefer a whole-number tempo when it's essentially as good.
  const round = Math.round(best.bpm);
  if (Math.abs(round - best.bpm) < 0.25) {
    const r = bestPhase(onset, (60 * fr) / round);
    if (r.score >= best.score * 0.985) best = { bpm: round, phase: r.phase, score: r.score };
  }
  return { bpm: Math.round(best.bpm * 100) / 100, beatTime: best.phase / fr };
}

export function findDownbeat(analysis, bpm, beatTime) {
  const period = 60 / bpm, fr = analysis.fr;
  const scores = [0, 0, 0, 0];
  let k = 0;
  for (let t = beatTime; t < analysis.duration; t += period, k++) {
    const x = (t - (analysis.t0 || 0)) * fr;
    scores[k % 4] += interp(analysis.kickFlux, x) - 0.7 * interp(analysis.snareFlux, x);
  }
  let j = 0;
  for (let i = 1; i < 4; i++) if (scores[i] > scores[j]) j = i;
  const bar = period * 4;
  let d = beatTime + j * period;
  d = ((d % bar) + bar) % bar;
  return d;
}

export function findDrop(analysis, bpm, downbeat) {
  const fr = analysis.fr, bar = (60 / bpm) * 4;
  const loud = boxSmooth(analysis.rawVolume, Math.round(fr * 0.5));
  const bass = boxSmooth(analysis.rawBass, Math.round(fr * 0.5));
  const win = Math.round(fr * 4);
  const p60 = percentile(loud, 0.6);
  let best = null, bestS = 0;
  for (let t = downbeat; t < analysis.duration - 4; t += bar) {
    if (t < 4) continue;
    const i = Math.round((t - (analysis.t0 || 0)) * fr);
    let before = 0, after = 0, bb = 0, ba = 0;
    for (let k = 1; k <= win; k++) {
      before += loud[i - k] || 0; after += loud[i + k] || 0;
      bb += bass[i - k] || 0; ba += bass[i + k] || 0;
    }
    before /= win; after /= win; bb /= win; ba /= win;
    if (after < p60) continue;
    const s = (after - before) + 0.6 * (ba - bb);
    if (s > bestS) { bestS = s; best = t; }
  }
  return bestS > 0.08 ? best : null;
}

export async function analyze(buffer, onProgress = () => {}) {
  const sr0 = buffer.sampleRate, chs = buffer.numberOfChannels;
  const dec = sr0 > 32000 ? 2 : 1;
  const sr = sr0 / dec;
  const len = Math.floor(buffer.length / dec);
  const data = [];
  for (let c = 0; c < chs; c++) data.push(buffer.getChannelData(c));
  const mono = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    let s = 0;
    for (let c = 0; c < chs; c++) {
      const d = data[c];
      s += dec === 2 ? 0.5 * (d[2 * i] + (d[2 * i + 1] || 0)) : d[i];
    }
    mono[i] = s / chs;
  }

  const N = 1024, hop = 256, fr = sr / hop;
  const frames = Math.max(1, Math.floor((len - N) / hop) + 1);
  const fft = new FFT(N);
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  const binHz = sr / N;
  const bin = (hz) => Math.max(1, Math.min(N / 2 - 1, Math.round(hz / binHz)));
  const B = {
    low: [bin(30), bin(150)],
    snare: [bin(1000), bin(4500)],
    hats: [bin(6000), bin(Math.min(11000, sr / 2 - 200))],
    mids: [bin(250), bin(2500)],
    highs: [bin(4000), bin(Math.min(11000, sr / 2 - 200))],
  };

  const re = new Float32Array(N), im = new Float32Array(N);
  let prev = new Float32Array(N / 2), cur = new Float32Array(N / 2);
  const rawVolume = new Float32Array(frames), rawBass = new Float32Array(frames),
    rawMids = new Float32Array(frames), rawHighs = new Float32Array(frames),
    onset = new Float32Array(frames), kickFlux = new Float32Array(frames),
    snareFlux = new Float32Array(frames), hatFlux = new Float32Array(frames);

  for (let f = 0; f < frames; f++) {
    const off = f * hop;
    let sq = 0;
    for (let i = 0; i < N; i++) {
      const x = mono[off + i] || 0;
      sq += x * x;
      re[i] = x * win[i]; im[i] = 0;
    }
    rawVolume[f] = Math.sqrt(sq / N);
    fft.transform(re, im);
    let fl = 0, fk = 0, fs = 0, fh = 0, eb = 0, em = 0, eh = 0;
    for (let k = 1; k < N / 2; k++) {
      const m = Math.hypot(re[k], im[k]);
      const lm = Math.log1p(m);
      cur[k] = lm;
      const d = lm - prev[k];
      if (d > 0) {
        fl += d;
        if (k >= B.low[0] && k <= B.low[1]) fk += d;
        if (k >= B.snare[0] && k <= B.snare[1]) fs += d;
        if (k >= B.hats[0] && k <= B.hats[1]) fh += d;
      }
      const p = m * m;
      if (k >= B.low[0] && k <= B.low[1]) eb += p;
      if (k >= B.mids[0] && k <= B.mids[1]) em += p;
      if (k >= B.highs[0] && k <= B.highs[1]) eh += p;
    }
    onset[f] = fl; kickFlux[f] = fk; snareFlux[f] = fs; hatFlux[f] = fh;
    rawBass[f] = Math.sqrt(eb); rawMids[f] = Math.sqrt(em); rawHighs[f] = Math.sqrt(eh);
    const t = prev; prev = cur; cur = t;
    if (f % 3000 === 0) { onProgress(f / frames); await tick(); }
  }
  onset[0] = kickFlux[0] = snareFlux[0] = hatFlux[0] = 0;

  const a = {
    duration: buffer.duration, fr, frames, t0: N / 2 / sr,
    rawVolume, rawBass,
    onset: normalize(onset, 0.99),
    kickFlux: normalize(kickFlux, 0.99),
    snareFlux: normalize(snareFlux, 0.99),
    hatFlux: normalize(hatFlux, 0.99),
  };
  const att = 0.55, rel = 0.07;
  a.volume = envelope(normalize(rawVolume, 0.97), att, rel);
  a.bass = envelope(normalize(rawBass, 0.97), att, rel);
  a.mids = envelope(normalize(rawMids, 0.97), att, rel);
  a.highs = envelope(normalize(rawHighs, 0.97), att, rel);

  a.kickHits = pickPeaks(a.kickFlux, fr, { minGap: 0.12, k: 1.3, floor: 0.15, t0: a.t0 });
  const snareOnly = a.snareFlux.map((v, i) => Math.max(0, v - 0.6 * a.kickFlux[i]));
  a.snareHits = pickPeaks(snareOnly, fr, { minGap: 0.12, k: 1.5, floor: 0.18, t0: a.t0 });
  a.hatHits = pickPeaks(a.hatFlux, fr, { minGap: 0.06, k: 1.2, floor: 0.12, t0: a.t0 });

  onProgress(0.95); await tick();
  const tempo = estimateTempo(a.onset, fr);
  a.bpm = tempo.bpm;
  a.beatTime = tempo.beatTime + a.t0;
  a.downbeat = findDownbeat(a, a.bpm, a.beatTime);
  a.drop = findDrop(a, a.bpm, a.downbeat);

  // Waveform overview for drawing.
  const buckets = 1600, per = Math.max(1, Math.floor(len / buckets));
  a.wave = new Float32Array(buckets);
  for (let b = 0; b < buckets; b++) {
    let m = 0;
    for (let i = b * per, e = Math.min(len, (b + 1) * per); i < e; i += 4) m = Math.max(m, Math.abs(mono[i]));
    a.wave[b] = m;
  }
  onProgress(1);
  return a;
}

// ---- Demo track: 32 seconds, intro then a drop at bar 9 ----
export async function makeDemoTrack() {
  const sr = 44100, bpm = 118, beat = 60 / bpm, bars = 16, dur = bars * 4 * beat + 1;
  const ctx = new OfflineAudioContext(2, Math.ceil(dur * sr), sr);
  const master = ctx.createGain(); master.gain.value = 0.8; master.connect(ctx.destination);
  const noise = ctx.createBuffer(1, sr, sr);
  const nd = noise.getChannelData(0);
  let seed = 1;
  for (let i = 0; i < nd.length; i++) { seed = (seed * 16807) % 2147483647; nd[i] = (seed / 2147483647) * 2 - 1; }

  const kick = (t, g = 1) => {
    const o = ctx.createOscillator(), v = ctx.createGain();
    o.frequency.setValueAtTime(150, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.12);
    v.gain.setValueAtTime(0.0001, t); v.gain.exponentialRampToValueAtTime(g, t + 0.004);
    v.gain.exponentialRampToValueAtTime(0.001, t + 0.38);
    o.connect(v).connect(master); o.start(t); o.stop(t + 0.4);
  };
  const snare = (t) => {
    const s = ctx.createBufferSource(); s.buffer = noise;
    const bp = ctx.createBiquadFilter(); bp.type = 'highpass'; bp.frequency.value = 1200;
    const v = ctx.createGain(); v.gain.setValueAtTime(0.5, t); v.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    s.connect(bp).connect(v).connect(master); s.start(t, Math.random() * 0.5, 0.25);
    const o = ctx.createOscillator(), ov = ctx.createGain(); o.frequency.value = 190;
    ov.gain.setValueAtTime(0.35, t); ov.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
    o.connect(ov).connect(master); o.start(t); o.stop(t + 0.12);
  };
  const hat = (t, g = 0.12) => {
    const s = ctx.createBufferSource(); s.buffer = noise;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 7500;
    const v = ctx.createGain(); v.gain.setValueAtTime(g, t); v.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
    s.connect(hp).connect(v).connect(master); s.start(t, Math.random() * 0.5, 0.06);
  };
  const chords = [[65.41, 261.63, 329.63, 392.0, 493.88], [82.41, 246.94, 293.66, 392.0, 440.0],
    [73.42, 261.63, 349.23, 440.0, 523.25], [87.31, 261.63, 329.63, 440.0, 523.25]];
  const pad = (t, len, notes, g) => {
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1400;
    const v = ctx.createGain(); v.gain.setValueAtTime(0.0001, t);
    v.gain.linearRampToValueAtTime(g, t + 0.3); v.gain.linearRampToValueAtTime(0.0001, t + len);
    lp.connect(v).connect(master);
    notes.slice(1).forEach((f) => [-6, 6].forEach((det) => {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; o.detune.value = det;
      o.connect(lp); o.start(t); o.stop(t + len + 0.05);
    }));
  };
  const bass = (t, len, f) => {
    const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 300;
    const v = ctx.createGain(); v.gain.setValueAtTime(0.0001, t);
    v.gain.linearRampToValueAtTime(0.28, t + 0.01); v.gain.linearRampToValueAtTime(0.0001, t + len);
    o.connect(lp).connect(v).connect(master); o.start(t); o.stop(t + len + 0.02);
  };
  const t0 = 0.25;
  for (let bar = 0; bar < bars; bar++) {
    const tb = t0 + bar * 4 * beat, drop = bar >= 8;
    const ch = chords[bar % 4];
    pad(tb, 4 * beat, ch, drop ? 0.05 : 0.07);
    for (let b = 0; b < 4; b++) {
      const t = tb + b * beat;
      if (drop) { kick(t, 1); if (b % 2 === 1) snare(t); bass(t + beat / 2, beat / 2 - 0.02, ch[0]); }
      else if (b === 0 && bar >= 4) kick(t, 0.6);
      hat(t + beat / 2, drop ? 0.16 : 0.09);
      if (drop) hat(t, 0.06);
    }
  }
  return await ctx.startRendering();
}
