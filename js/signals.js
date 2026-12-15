// Turns an analysis + beat grid into reactive values at any moment in the song.
// Every value is a pure function of time, so the preview and the export match exactly.

export const SOURCES = [
  ['none', 'Off'],
  ['beat', 'Every beat'],
  ['bar', 'Every bar'],
  ['kick', 'Kick drum'],
  ['snare', 'Snare / clap'],
  ['hats', 'Hi-hats'],
  ['volume', 'Volume'],
  ['bass', 'Bass level'],
  ['mids', 'Mids level'],
  ['highs', 'Highs level'],
  ['drop', 'Drop hit'],
  ['afterDrop', 'After the drop'],
];
export const EVENT_SOURCES = ['beat', 'bar', 'kick', 'snare', 'hats', 'drop'];

const TAU = { kick: 0.16, snare: 0.2, hats: 0.07, beat: 0.18, bar: 0.42 };

function lastIndexAtOrBefore(arr, t) {
  let lo = 0, hi = arr.length - 1, r = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (arr[m].t <= t) { r = m; lo = m + 1; } else hi = m - 1;
  }
  return r;
}

function interp(arr, x) {
  if (!arr || !arr.length) return 0;
  if (x <= 0) return arr[0];
  const i = Math.floor(x);
  if (i >= arr.length - 1) return arr[arr.length - 1];
  const f = x - i;
  return arr[i] * (1 - f) + arr[i + 1] * f;
}

export class Signals {
  constructor(analysis = null) {
    this.a = analysis;
    if (analysis) {
      this.setGrid({ bpm: analysis.bpm, beatTime: analysis.beatTime, downbeat: analysis.downbeat, drop: analysis.drop });
    } else {
      this.setGrid({ bpm: 120, beatTime: 0, downbeat: 0, drop: 8 });
    }
  }

  setGrid({ bpm, beatTime, downbeat, drop }) {
    this.bpm = bpm;
    this.period = 60 / bpm;
    // Keep the beat grid aligned to the downbeat so beats and bars agree.
    this.downbeat = downbeat ?? beatTime ?? 0;
    this.drop = drop ?? null;
  }

  beatsIn(t0, t1) {
    const p = this.period, out = [];
    let k = Math.ceil((t0 - this.downbeat) / p - 1e-9);
    for (let t = this.downbeat + k * p; t < t1; t = this.downbeat + ++k * p) {
      out.push({ t, s: 1, bar: ((k % 4) + 4) % 4 === 0 });
    }
    return out;
  }

  barsIn(t0, t1) {
    return this.beatsIn(t0, t1).filter((b) => b.bar);
  }

  hits(name) {
    if (!this.a) return null;
    return { kick: this.a.kickHits, snare: this.a.snareHits, hats: this.a.hatHits }[name] || null;
  }

  // Synthetic hits used before a song is loaded, so the scene still moves.
  synthHits(name, t0, t1) {
    const beats = this.beatsIn(t0 - 1, t1 + 1);
    const p = this.period;
    if (name === 'kick') return beats.map((b) => ({ t: b.t, s: 1 }));
    if (name === 'snare') return beats.filter((b, i) => Math.round((b.t - this.downbeat) / p) % 2 === 1).map((b) => ({ t: b.t, s: 0.9 }));
    if (name === 'hats') return beats.map((b) => ({ t: b.t + p / 2, s: 0.6 }));
    return [];
  }

  events(name, t0, t1) {
    if (name === 'beat') return this.beatsIn(t0, t1);
    if (name === 'bar') return this.barsIn(t0, t1);
    if (name === 'drop') return this.drop != null && this.drop >= t0 && this.drop < t1 ? [{ t: this.drop, s: 1 }] : [];
    const h = this.hits(name);
    const list = h || this.synthHits(name, t0, t1);
    return list.filter((e) => e.t >= t0 && e.t < t1);
  }

  hitEnv(name, t) {
    const h = this.hits(name);
    const list = h || this.synthHits(name, t - 1, t + 0.01);
    const tau = TAU[name];
    let i = lastIndexAtOrBefore(list, t), v = 0;
    while (i >= 0) {
      const dt = t - list[i].t;
      if (dt > tau * 5) break;
      v = Math.max(v, list[i].s * Math.exp(-dt / tau));
      i--;
    }
    return v;
  }

  gridEnv(t, every, tau) {
    const p = this.period * every;
    const ph = (((t - this.downbeat) % p) + p) % p;
    return Math.exp(-ph / tau);
  }

  sample(t) {
    const a = this.a;
    const x = a ? (t - (a.t0 || 0)) * a.fr : 0;
    const synthLevel = 0.55 + 0.25 * this.gridEnv(t, 1, 0.25);
    const s = {
      beat: this.gridEnv(t, 1, TAU.beat),
      bar: this.gridEnv(t, 4, TAU.bar),
      kick: this.hitEnv('kick', t),
      snare: this.hitEnv('snare', t),
      hats: this.hitEnv('hats', t),
      volume: a ? interp(a.volume, x) : synthLevel,
      bass: a ? interp(a.bass, x) : this.hitEnv('kick', t) * 0.8,
      mids: a ? interp(a.mids, x) : synthLevel * 0.8,
      highs: a ? interp(a.highs, x) : this.hitEnv('hats', t),
      drop: 0,
      afterDrop: 0,
      none: 0,
    };
    if (this.drop != null && t >= this.drop) {
      s.drop = Math.exp(-(t - this.drop) / 0.9);
      s.afterDrop = 1;
    }
    return s;
  }
}
