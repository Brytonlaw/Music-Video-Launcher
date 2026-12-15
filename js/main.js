import * as THREE from 'three';
import { VaporScene, PALETTES, hash } from './scene.js';
import { Post } from './post.js';
import { Signals, SOURCES, EVENT_SOURCES } from './signals.js';
import { analyze, makeDemoTrack, findDownbeat, findDrop } from './audio.js';
import { FORMATS, formatById } from './formats.js';
import { exportVideo, sliceAudio } from './export.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

// ---------- settings ----------
const TARGETS = [
  { id: 'speed', name: 'Camera speed', def: { src: 'volume', amt: 0.5 } },
  { id: 'shake', name: 'Camera shake', def: { src: 'kick', amt: 0.35 } },
  { id: 'zoom', name: 'Zoom punch', def: { src: 'kick', amt: 0.45 } },
  { id: 'grid', name: 'Grid glow', def: { src: 'beat', amt: 0.7 } },
  { id: 'sun', name: 'Sun pulse', def: { src: 'bass', amt: 0.6 } },
  { id: 'edges', name: 'Building glow', def: { src: 'hats', amt: 0.5 } },
  { id: 'crumble', name: 'Crumbling', def: { src: 'snare', amt: 0.6 }, events: true },
  { id: 'bloom', name: 'Bloom', def: { src: 'volume', amt: 0.45 } },
  { id: 'ca', name: 'Color split', def: { src: 'kick', amt: 0.3 } },
  { id: 'glitch', name: 'Glitch', def: { src: 'drop', amt: 0.8 } },
];
const SHOTS = ['cruise', 'low', 'drone', 'side', 'skyline', 'rear'];
const DEFAULTS = {
  palette: 'sunset', seed: 7, speed: 24, density: 0.75, fog: 0.45, sun: 1,
  skyline: true, palms: true, mountains: true, cuts: 'bar4',
  bloomBase: 0.4, grain: 0.35, scan: 0.25, vignette: 0.55,
  format: 'vertical', fps: 30, quality: 'high', half: false, safe: true, snap: true,
  length: 15,
  map: Object.fromEntries(TARGETS.map((t) => [t.id, { ...t.def }])),
};
const LS = 'mvl.settings.v1', LSP = 'mvl.presets.v1';
const clone = (o) => JSON.parse(JSON.stringify(o));
function merge(base, over) {
  const out = clone(base);
  if (!over) return out;
  for (const k of Object.keys(base)) {
    if (k === 'map') for (const t of TARGETS) { if (over.map?.[t.id]) out.map[t.id] = { ...out.map[t.id], ...over.map[t.id] }; }
    else if (over[k] !== undefined) out[k] = over[k];
  }
  return out;
}
function loadJSON(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } }
function saveJSON(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch {} }

let S = merge(DEFAULTS, loadJSON(LS));
let saveTimer = 0;
const persist = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => saveJSON(LS, S), 300); };

// ---------- song / grid state ----------
const song = { buffer: null, name: null, analysis: null };
let signals = new Signals(null);
const grid = { bpm: 120, downbeat: 0, drop: 8 };
const clip = { start: 0 };
const fmt = () => formatById(S.format);
const clipLen = () => Math.min(fmt().max, Math.max(fmt().min, S.length));
const songDur = () => (song.buffer ? song.buffer.duration : 32);

// ---------- rendering ----------
const canvas = $('#view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.NoToneMapping;
const vs = new VaporScene();
const post = new Post(renderer, vs.scene, vs.camera);
vs.configure(S);

let distTable = new Float32Array(2), cuts = [], shotSeq = ['cruise'];
const DT = 1 / 240;

function mapValue(id, sm) {
  const m = S.map[id];
  if (!m || m.src === 'none') return 0;
  return (sm[m.src] || 0) * m.amt;
}

function prepare() {
  const len = clipLen();
  // Camera travel distance, integrated ahead of time so any frame can be computed directly.
  const n = Math.ceil(len / DT) + 2;
  distTable = new Float32Array(n);
  let d = 0;
  for (let i = 0; i < n; i++) {
    distTable[i] = d;
    const sm = signals.sample(clip.start + i * DT);
    d += S.speed * (1 + mapValue('speed', sm) * 1.4) * DT;
  }
  // Camera cuts on musical boundaries.
  cuts = [];
  const barLen = signals.period * 4;
  const every = { bar1: 1, bar2: 2, bar4: 4, bar8: 8 }[S.cuts];
  if (every) {
    for (const b of signals.barsIn(clip.start + 0.05, clip.start + len - 0.3)) {
      const k = Math.round((b.t - signals.downbeat) / barLen);
      if (((k % every) + every) % every === 0) cuts.push(b.t - clip.start);
    }
  }
  if (S.cuts !== 'off' && grid.drop != null) {
    const dt = grid.drop - clip.start;
    if (dt > 0.05 && dt < len - 0.3 && !cuts.some((c) => Math.abs(c - dt) < 0.1)) cuts.push(dt);
  }
  cuts.sort((a, b) => a - b);
  shotSeq = ['cruise'];
  for (let i = 1; i <= cuts.length; i++) {
    const prev = shotSeq[i - 1];
    const options = SHOTS.filter((s) => s !== prev);
    shotSeq.push(options[Math.floor(hash(S.seed, 55, i) * options.length)]);
  }
  // Crumbling events.
  const cm = S.map.crumble;
  let events = [];
  if (cm.src !== 'none' && cm.amt > 0) {
    let last = -1;
    for (const e of signals.events(cm.src, clip.start, clip.start + len)) {
      const t = e.t - clip.start, s = Math.min(1, e.s * cm.amt * 1.25);
      if (s < 0.08 || t - last < 0.2) continue;
      events.push({ t, s }); last = t;
    }
  }
  vs.prepareCrumble(events, distanceAt);
  needsDraw = true;
  drawClipStrip.dirty = true;
}

function distanceAt(t) {
  const x = Math.max(0, t / DT), i = Math.floor(x);
  if (i >= distTable.length - 1) return distTable[distTable.length - 1];
  return distTable[i] + (distTable[i + 1] - distTable[i]) * (x - i);
}

function frameAt(t) {
  const sm = signals.sample(clip.start + t);
  let ci = 0;
  while (ci < cuts.length && cuts[ci] <= t) ci++;
  return {
    t, sm,
    camZ: -distanceAt(t),
    shot: shotSeq[ci] || 'cruise',
    sinceCut: t - (ci ? cuts[ci - 1] : 0),
    shake: mapValue('shake', sm), zoom: mapValue('zoom', sm), grid: mapValue('grid', sm),
    sun: mapValue('sun', sm), edges: mapValue('edges', sm), bloom: mapValue('bloom', sm),
    ca: mapValue('ca', sm), glitch: mapValue('glitch', sm),
  };
}

function renderAt(t) {
  const f = frameAt(t);
  vs.update(f);
  post.render(f, S);
  return f;
}

// ---------- preview layout ----------
let previewSize = { w: 0, h: 0 };
function layout() {
  const box = $('#viewport').getBoundingClientRect();
  const F = fmt();
  const maxW = box.width - 36, maxH = box.height - 36;
  let h = maxH, w = (h * F.w) / F.h;
  if (w > maxW) { w = maxW; h = (w * F.h) / F.w; }
  w = Math.max(80, Math.floor(w)); h = Math.max(80, Math.floor(h));
  const frame = $('#frame');
  frame.style.width = w + 'px'; frame.style.height = h + 'px';
  previewSize = { w, h };
  const pr = Math.min(window.devicePixelRatio || 1, 1.5);
  renderer.setPixelRatio(pr);
  renderer.setSize(w, h, true);
  post.setSize(w, h, pr);
  vs.setSize(w * pr, h * pr);
  drawSafe();
  drawClipStrip.dirty = true; drawWave.dirty = true;
  needsDraw = true;
}

function drawSafe() {
  const el = $('#safe'), z = fmt().safe;
  el.classList.toggle('on', !!S.safe);
  el.innerHTML = `
    <i style="left:0;right:0;top:0;height:${z.top * 100}%"></i>
    <i style="left:0;right:0;bottom:0;height:${z.bottom * 100}%"></i>
    <i style="right:0;top:${z.top * 100}%;bottom:${z.bottom * 100}%;width:${z.right * 100}%"></i>
    <i style="left:0;top:${z.top * 100}%;bottom:${z.bottom * 100}%;width:${z.left * 100}%"></i>
    <span style="left:0;bottom:0">Captions and buttons cover the shaded areas</span>`;
}

// ---------- audio playback ----------
let actx = null, master = null;
function audioCtx() {
  if (!actx) {
    actx = new AudioContext();
    master = actx.createGain();
    master.gain.value = 0.9;
    master.connect(actx.destination);
  }
  return actx;
}
const player = { playing: false, t: 0, src: null, start: 0, metro: null, idleStart: performance.now() };

function now() {
  if (!player.playing) return player.t;
  return actx.currentTime - player.start;
}

async function play() {
  if (exporting) return;
  const c = audioCtx();
  await c.resume();
  stopSources();
  const len = clipLen();
  if (player.t >= len - 0.02) player.t = 0;
  const when = c.currentTime + 0.05;
  if (song.buffer) {
    const src = c.createBufferSource();
    src.buffer = song.buffer;
    src.connect(master);
    src.start(when, clip.start + player.t, len - player.t);
    player.src = src;
  }
  player.start = when - player.t;
  if ($('#metro').checked) {
    const g = c.createGain(); g.gain.value = 0.5; g.connect(master); player.metro = g;
    for (const b of signals.beatsIn(clip.start + player.t, clip.start + len)) {
      const at = when + (b.t - clip.start - player.t);
      const o = c.createOscillator(), e = c.createGain();
      o.frequency.value = b.bar ? 1760 : 1100;
      e.gain.setValueAtTime(0.0001, at); e.gain.exponentialRampToValueAtTime(0.6, at + 0.002);
      e.gain.exponentialRampToValueAtTime(0.0001, at + 0.05);
      o.connect(e).connect(g); o.start(at); o.stop(at + 0.06);
    }
  }
  player.playing = true;
  setPlayIcon();
}

function stopSources() {
  if (player.src) { try { player.src.stop(); } catch {} player.src.disconnect(); player.src = null; }
  if (player.metro) { player.metro.disconnect(); player.metro = null; }
}
function pause() {
  if (!player.playing) return;
  player.t = Math.min(now(), clipLen());
  stopSources();
  player.playing = false;
  setPlayIcon();
  needsDraw = true;
}
function seek(t) {
  const was = player.playing;
  if (was) { stopSources(); player.playing = false; }
  player.t = Math.max(0, Math.min(clipLen() - 0.01, t));
  needsDraw = true;
  if (was) play();
}
function setPlayIcon() {
  $('#playIcon').innerHTML = player.playing ? '<path d="M3.5 2.5h3.2v11H3.5zM9.3 2.5h3.2v11H9.3z"/>' : '<path d="M4 2.5v11l9.5-5.5z"/>';
}

// ---------- main loop ----------
let needsDraw = true, exporting = false, restarting = false;
function loop() {
  requestAnimationFrame(loop);
  if (exporting) return;
  let t;
  if (!song.buffer && !player.playing) {
    t = ((performance.now() - player.idleStart) / 1000) % clipLen(); // idle preview
  } else {
    t = now();
    if (player.playing && t >= clipLen() && !restarting) {
      restarting = true;
      stopSources(); player.playing = false; player.t = 0;
      play().finally(() => { restarting = false; });
      return;
    }
    if (!player.playing && !needsDraw) return;
  }
  t = Math.max(0, Math.min(t, clipLen()));
  const f = renderAt(t);
  needsDraw = false;
  updateHud(t, f);
}

function fmtTime(s) {
  const m = Math.floor(s / 60), r = s - m * 60;
  return `${m}:${r.toFixed(1).padStart(4, '0')}`;
}
let lastBeatIdx = -1;
function updateHud(t, f) {
  $('#time').textContent = `${fmtTime(t)} / ${fmtTime(clipLen())}`;
  const st = clip.start + t;
  const k = Math.floor((st - signals.downbeat) / signals.period + 1e-6);
  const beatInBar = ((k % 4) + 4) % 4;
  if (k !== lastBeatIdx) {
    lastBeatIdx = k;
    $$('#beatDot b').forEach((b, i) => { b.className = i === beatInBar ? (i === 0 ? 'on one' : 'on') : ''; });
  }
  drawClipStrip(t);
  drawWave(st);
}

// ---------- timeline drawing ----------
function fitCanvas(cv) {
  const r = cv.getBoundingClientRect(), pr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(r.width * pr)), h = Math.max(1, Math.round(r.height * pr));
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  return { w, h, pr };
}
const cache = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };

function drawWave(playSongT) {
  const cv = $('#waveCanvas');
  const { w, h, pr } = fitCanvas(cv);
  if (drawWave.dirty || !drawWave.bg || drawWave.bg.width !== w || drawWave.bg.height !== h) {
    const bg = cache(w, h), g = bg.getContext('2d');
    const dur = songDur(), a = song.analysis;
    g.fillStyle = '#0c0911'; g.fillRect(0, 0, w, h);
    // bar lines
    const barLen = signals.period * 4;
    if (w / (dur / barLen) > 4 * pr) {
      g.fillStyle = '#ffffff0e';
      for (const b of signals.barsIn(0, dur)) g.fillRect(Math.round((b.t / dur) * w), 0, 1, h);
    }
    // waveform
    const wave = a ? a.wave : null;
    g.fillStyle = '#6f6483';
    for (let x = 0; x < w; x++) {
      const v = wave ? wave[Math.floor((x / w) * wave.length)] : 0.15 + 0.1 * Math.sin(x * 0.05);
      const bh = Math.max(1, v * (h - 8));
      g.fillRect(x, (h - bh) / 2, 1, bh);
    }
    // clip region
    const x0 = (clip.start / dur) * w, x1 = ((clip.start + clipLen()) / dur) * w;
    g.fillStyle = '#ff4fa32e'; g.fillRect(x0, 0, x1 - x0, h);
    g.save(); g.beginPath(); g.rect(x0, 0, x1 - x0, h); g.clip();
    g.fillStyle = '#ff8cc4';
    for (let x = Math.floor(x0); x < x1; x++) {
      const v = wave ? wave[Math.floor((x / w) * wave.length)] : 0.15 + 0.1 * Math.sin(x * 0.05);
      const bh = Math.max(1, v * (h - 8));
      g.fillRect(x, (h - bh) / 2, 1, bh);
    }
    g.restore();
    g.fillStyle = '#ff4fa3'; g.fillRect(x0, 0, 2 * pr, h); g.fillRect(x1 - 2 * pr, 0, 2 * pr, h);
    if (grid.drop != null) {
      const xd = (grid.drop / dur) * w;
      g.fillStyle = '#ffcf5c'; g.fillRect(xd - pr, 0, 2 * pr, h);
      g.beginPath(); g.moveTo(xd - 5 * pr, 0); g.lineTo(xd + 5 * pr, 0); g.lineTo(xd, 7 * pr); g.fill();
    }
    drawWave.bg = bg; drawWave.dirty = false;
  }
  const g = cv.getContext('2d');
  g.drawImage(drawWave.bg, 0, 0);
  if (song.buffer) {
    const x = (playSongT / songDur()) * w;
    g.fillStyle = '#ffffff'; g.fillRect(x, 0, pr, h);
  }
}

function drawClipStrip(t) {
  const cv = $('#clipCanvas');
  const { w, h, pr } = fitCanvas(cv);
  const len = clipLen();
  if (drawClipStrip.dirty || !drawClipStrip.bg || drawClipStrip.bg.width !== w || drawClipStrip.bg.height !== h) {
    const bg = cache(w, h), g = bg.getContext('2d');
    g.fillStyle = '#0c0911'; g.fillRect(0, 0, w, h);
    const X = (st) => ((st - clip.start) / len) * w;
    for (const b of signals.beatsIn(clip.start, clip.start + len)) {
      g.fillStyle = b.bar ? '#ffffff38' : '#ffffff14';
      g.fillRect(Math.round(X(b.t)), 0, b.bar ? 2 * pr : pr, h);
    }
    const hits = (name, color, y0, y1) => {
      g.fillStyle = color;
      for (const e of signals.events(name, clip.start, clip.start + len)) {
        const hh = (y1 - y0) * h * e.s;
        g.fillRect(Math.round(X(e.t)), y1 * h - hh, 2 * pr, hh);
      }
    };
    hits('kick', '#3fe0ff', 0.08, 0.48);
    hits('snare', '#ff4fa3', 0.52, 0.92);
    g.fillStyle = '#ffffffb0';
    for (const c of cuts) {
      const x = (c / len) * w;
      g.beginPath(); g.moveTo(x - 4 * pr, h); g.lineTo(x + 4 * pr, h); g.lineTo(x, h - 6 * pr); g.fill();
    }
    if (grid.drop != null && grid.drop >= clip.start && grid.drop <= clip.start + len) {
      g.fillStyle = '#ffcf5c'; g.fillRect(X(grid.drop) - pr, 0, 2 * pr, h);
    }
    drawClipStrip.bg = bg; drawClipStrip.dirty = false;
  }
  const g = cv.getContext('2d');
  g.drawImage(drawClipStrip.bg, 0, 0);
  g.fillStyle = '#fff'; g.fillRect((t / len) * w - pr, 0, 2 * pr, h);
}

// ---------- timeline interaction ----------
function snapStart(t) {
  const dur = songDur(), len = clipLen();
  let s = Math.max(0, Math.min(dur - len, t));
  if (S.snap) {
    const bar = signals.period * 4;
    const k = Math.round((s - signals.downbeat) / bar);
    s = signals.downbeat + k * bar;
    if (s < 0) s += bar;
    if (s > dur - len) s -= bar;
    s = Math.max(0, s);
  }
  return s;
}
function setClipStart(t) {
  clip.start = snapStart(t);
  player.t = Math.min(player.t, clipLen() - 0.01);
  drawWave.dirty = true;
  schedulePrepare();
}
let prepTimer = 0;
function schedulePrepare() { cancelAnimationFrame(prepTimer); prepTimer = requestAnimationFrame(prepare); }

(function waveDrag() {
  const box = $('#waveBox');
  let drag = null;
  const timeAt = (e) => { const r = box.getBoundingClientRect(); return ((e.clientX - r.left) / r.width) * songDur(); };
  box.addEventListener('pointerdown', (e) => {
    if (!song.buffer) return;
    const t = timeAt(e);
    const inside = t >= clip.start && t <= clip.start + clipLen();
    drag = { off: inside ? t - clip.start : clipLen() / 2, was: player.playing };
    if (drag.was) pause();
    box.setPointerCapture(e.pointerId);
    setClipStart(t - drag.off);
  });
  box.addEventListener('pointermove', (e) => { if (drag) setClipStart(timeAt(e) - drag.off); });
  const end = () => { if (!drag) return; const was = drag.was; drag = null; player.t = 0; if (was) play(); };
  box.addEventListener('pointerup', end); box.addEventListener('pointercancel', end);
})();

(function stripScrub() {
  const box = $('#clipStrip');
  let down = false;
  const tAt = (e) => { const r = box.getBoundingClientRect(); return ((e.clientX - r.left) / r.width) * clipLen(); };
  box.addEventListener('pointerdown', (e) => { down = true; box.setPointerCapture(e.pointerId); seek(tAt(e)); });
  box.addEventListener('pointermove', (e) => { if (down && !player.playing) { player.t = Math.max(0, Math.min(clipLen(), tAt(e))); needsDraw = true; } });
  box.addEventListener('pointerup', () => { down = false; });
})();

// ---------- grid controls ----------
function applyGrid() {
  signals.setGrid({ bpm: grid.bpm, downbeat: grid.downbeat, drop: grid.drop });
  $('#bpm').value = grid.bpm;
  $('#bpmBig').innerHTML = `${+grid.bpm.toFixed(2)} <small>BPM</small>`;
  $('#bpmSummary').textContent = `${Math.round(grid.bpm)} BPM`;
  const a = song.analysis;
  const off = a ? Math.round((grid.downbeat - a.downbeat) * 1000) : 0;
  $('#offsetOut').textContent = `${off > 0 ? '+' : ''}${off} ms`;
  $('#dropOut').textContent = grid.drop == null ? 'none' : fmtTime(grid.drop);
  $('#gridSource').textContent = song.analysis ? (song.analysis.bpm === grid.bpm ? 'Detected' : 'Adjusted') : 'Placeholder grid';
  drawWave.dirty = true;
  schedulePrepare();
}
function setBpm(b) {
  if (!(b >= 30 && b <= 300)) return;
  // Keep the bar line nearest the playhead fixed while the tempo changes.
  const anchor = clip.start + now();
  const oldBar = signals.period * 4;
  const k = Math.round((anchor - grid.downbeat) / oldBar);
  const fixed = grid.downbeat + k * oldBar;
  grid.bpm = Math.round(b * 100) / 100;
  const bar = (60 / grid.bpm) * 4;
  grid.downbeat = ((fixed % bar) + bar) % bar;
  applyGrid();
}
$('#bpm').addEventListener('change', (e) => setBpm(parseFloat(e.target.value)));
$('#half').onclick = () => setBpm(grid.bpm / 2);
$('#double').onclick = () => setBpm(grid.bpm * 2);
const nudge = (ms) => { grid.downbeat += ms / 1000; applyGrid(); };
$('#nudgeL').onclick = () => nudge(-10);
$('#nudgeR').onclick = () => nudge(10);
$('#shiftBar').onclick = () => { grid.downbeat += 60 / grid.bpm; applyGrid(); };
$('#redetect').onclick = () => {
  const a = song.analysis; if (!a) return;
  grid.bpm = a.bpm; grid.downbeat = a.downbeat; grid.drop = a.drop; applyGrid();
};
const taps = [];
function tap() {
  const tNow = performance.now() / 1000;
  if (taps.length && tNow - taps[taps.length - 1] > 2) taps.length = 0;
  taps.push(tNow);
  if (taps.length > 8) taps.shift();
  $('#tap').textContent = taps.length < 4 ? `Tap ${4 - taps.length} more` : 'Tap tempo';
  if (taps.length >= 4) {
    const iv = (taps[taps.length - 1] - taps[0]) / (taps.length - 1);
    grid.bpm = Math.round((60 / iv) * 10) / 10;
    if (player.playing) {
      // Line a beat up with the last tap (minus a little reaction time).
      const tapSong = clip.start + now() - 0.03;
      const p = 60 / grid.bpm;
      const k = Math.round((tapSong - grid.downbeat) / p);
      grid.downbeat += tapSong - (grid.downbeat + k * p);
    }
    applyGrid();
  }
}
$('#tap').onclick = tap;
$('#dropHere').onclick = () => { grid.drop = clip.start + now(); applyGrid(); };
$('#dropAuto').onclick = () => { if (song.analysis) { grid.drop = findDrop(song.analysis, grid.bpm, grid.downbeat); applyGrid(); } };
$('#dropClear').onclick = () => { grid.drop = null; applyGrid(); };
$('#startAtDrop').onclick = () => {
  if (grid.drop == null) return;
  pause(); player.t = 0;
  setClipStart(grid.drop - signals.period * 4);
};

// ---------- settings UI ----------
function setRangeFill(el) {
  const p = ((el.value - el.min) / (el.max - el.min)) * 100;
  el.style.setProperty('--p', p + '%');
}
function showValue(el) {
  const out = el.closest('.field')?.querySelector('output');
  if (!out || el.type !== 'range') return;
  const k = el.dataset.k;
  out.textContent = k === 'speed' ? el.value : k === 'sun' ? `${(+el.value).toFixed(2)}×` : `${Math.round(el.value * 100)}%`;
}
const SCENE_KEYS = ['palette', 'fog', 'skyline', 'palms', 'mountains', 'sun'];
const PREP_KEYS = ['seed', 'speed', 'density', 'cuts', 'skyline'];

function bindSettings() {
  for (const el of $$('[data-k]')) {
    const k = el.dataset.k;
    el.addEventListener('input', () => {
      let v = el.type === 'checkbox' ? el.checked : el.type === 'range' || el.type === 'number' ? parseFloat(el.value) : el.value;
      if (k === 'fps') v = parseInt(v, 10);
      if (Number.isNaN(v)) return;
      S[k] = v;
      if (el.type === 'range') { setRangeFill(el); showValue(el); }
      onSettingChanged(k);
    });
  }
}
function onSettingChanged(k) {
  persist();
  vs.configure(S);
  if (k === 'safe') drawSafe();
  if (PREP_KEYS.includes(k) || k === 'density') schedulePrepare();
  if (k === 'snap') setClipStart(clip.start);
  needsDraw = true;
}

function renderSwatches() {
  $('#swatches').innerHTML = Object.entries(PALETTES).map(([id, p]) => `
    <button class="swatch${S.palette === id ? ' on' : ''}" data-pal="${id}" aria-label="${p.name}"
      style="background:linear-gradient(180deg, ${p.skyTop} 0%, ${p.skyMid} 35%, ${p.horizon} 58%, ${p.grid} 60%, ${p.ground} 100%)">
      <span>${p.name}</span></button>`).join('');
  for (const b of $$('.swatch')) b.onclick = () => { S.palette = b.dataset.pal; renderSwatches(); onSettingChanged('palette'); };
}

function renderMapRows() {
  $('#mapRows').innerHTML = TARGETS.map((t) => {
    const opts = SOURCES.filter(([id]) => !t.events || id === 'none' || EVENT_SOURCES.includes(id))
      .map(([id, name]) => `<option value="${id}"${S.map[t.id].src === id ? ' selected' : ''}>${name}</option>`).join('');
    return `<div class="maprow" data-t="${t.id}">
      <span class="name">${t.name}</span>
      <select aria-label="${t.name} reacts to">${opts}</select>
      <input type="range" min="0" max="1" step="0.05" value="${S.map[t.id].amt}" aria-label="${t.name} strength">
    </div>`;
  }).join('');
  for (const row of $$('.maprow')) {
    const id = row.dataset.t, sel = row.querySelector('select'), rg = row.querySelector('input');
    setRangeFill(rg);
    const update = () => {
      S.map[id] = { src: sel.value, amt: parseFloat(rg.value) };
      setRangeFill(rg);
      persist();
      if (id === 'speed' || id === 'crumble') schedulePrepare();
      needsDraw = true;
    };
    sel.addEventListener('input', update); rg.addEventListener('input', update);
  }
}

function renderFormats() {
  $('#formats').innerHTML = FORMATS.map((f) => {
    const sw = f.w > f.h ? 24 : Math.round(24 * (f.w / f.h)), sh = f.w > f.h ? Math.round(24 * (f.h / f.w)) : 24;
    return `<button class="fmt${S.format === f.id ? ' on' : ''}" data-f="${f.id}">
      <span class="shape" style="width:${sw}px;height:${sh}px"></span>
      <span>${f.name}<br><small>${f.ratio} · ${f.w}×${f.h} · ${f.min}–${f.max}s${f.audio ? '' : ' · silent'}</small></span>
      <small>${f.ratio}</small></button>`;
  }).join('');
  for (const b of $$('.fmt')) b.onclick = () => {
    const prev = fmt();
    S.format = b.dataset.f;
    const F = fmt();
    if (F.max !== prev.max || S.length > F.max || S.length < F.min) S.length = Math.min(F.max, Math.max(F.min, F.def));
    persist(); renderFormats(); syncLength(); layout(); setClipStart(clip.start);
  };
}

function syncLength() {
  const F = fmt(), el = $('#length');
  el.min = F.min; el.max = F.max; el.value = clipLen();
  setRangeFill(el);
  $('#lengthOut').textContent = `${clipLen()} s · ${Math.round(clipLen() / (signals.period * 4) * 10) / 10} bars`;
}
$('#length').addEventListener('input', (e) => {
  S.length = parseFloat(e.target.value);
  persist(); syncLength();
  if (player.t > clipLen()) player.t = 0;
  setClipStart(clip.start);
});

function refreshControls() {
  for (const el of $$('[data-k]')) {
    const v = S[el.dataset.k];
    if (el.type === 'checkbox') el.checked = !!v; else el.value = v;
    if (el.type === 'range') { setRangeFill(el); showValue(el); }
  }
  renderSwatches(); renderMapRows(); renderFormats(); syncLength();
}

$('#dice').onclick = () => { S.seed = Math.floor(Math.random() * 99999); $('[data-k=seed]').value = S.seed; onSettingChanged('seed'); };

// ---------- presets ----------
function presets() { return loadJSON(LSP) || {}; }
function renderPresets() {
  const p = presets(), names = Object.keys(p).sort();
  $('#presetList').innerHTML = names.length ? names.map((n) => `<option>${n.replace(/</g, '&lt;')}</option>`).join('') : '<option value="">No saved presets yet</option>';
}
$('#savePreset').onclick = () => {
  const name = $('#presetName').value.trim();
  if (!name) { $('#presetName').focus(); return; }
  const p = presets(); p[name] = clone(S); saveJSON(LSP, p);
  $('#presetName').value = ''; renderPresets(); $('#presetList').value = name;
};
$('#loadPreset').onclick = () => {
  const p = presets()[$('#presetList').value]; if (!p) return;
  S = merge(DEFAULTS, p); persist(); vs.configure(S); refreshControls(); layout(); setClipStart(clip.start);
};
$('#deletePreset').onclick = () => {
  const p = presets(); delete p[$('#presetList').value]; saveJSON(LSP, p); renderPresets();
};
$('#resetAll').onclick = () => {
  S = clone(DEFAULTS); persist(); vs.configure(S); refreshControls(); layout(); setClipStart(clip.start);
};

// ---------- loading songs ----------
function busy(text, p) {
  $('#busy').classList.toggle('on', text != null);
  if (text != null) { $('#busyText').textContent = text; $('#busyBar').style.width = `${Math.round((p || 0) * 100)}%`; }
}
async function loadBuffer(buffer, name) {
  pause();
  busy('Finding the beat…', 0);
  try {
    const a = await analyze(buffer, (p) => busy('Finding the beat…', p));
    song.buffer = buffer; song.name = name; song.analysis = a;
    signals = new Signals(a);
    grid.bpm = a.bpm; grid.downbeat = a.downbeat; grid.drop = a.drop;
    $('#songName').innerHTML = `<b></b> · ${fmtTime(buffer.duration)}`;
    $('#songName b').textContent = name;
    $('#empty').classList.add('hidden');
    player.t = 0;
    const bar = (60 / a.bpm) * 4;
    const start = a.drop != null ? a.drop - bar : buffer.duration * 0.25;
    applyGrid();
    setClipStart(start);
    syncLength();
  } catch (e) {
    console.error(e);
    showError(`Couldn't analyze that file: ${e.message}`);
  } finally {
    busy(null);
  }
}
async function loadFile(file) {
  if (!file) return;
  busy('Reading audio…', 0.05);
  try {
    const data = await file.arrayBuffer();
    const buf = await audioCtx().decodeAudioData(data);
    await loadBuffer(buf, file.name.replace(/\.[^.]+$/, ''));
  } catch (e) {
    busy(null);
    showError("That file couldn't be decoded. Try an MP3 or WAV.");
  }
}
const openPicker = () => $('#file').click();
$('#openFile').onclick = openPicker; $('#openFile2').onclick = openPicker;
$('#file').addEventListener('change', (e) => { loadFile(e.target.files[0]); e.target.value = ''; });
$('#demoBtn').onclick = async () => { busy('Making the demo beat…', 0.1); const b = await makeDemoTrack(); await loadBuffer(b, 'Demo beat'); };
window.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dragging'); });
window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
window.addEventListener('drop', (e) => {
  e.preventDefault(); document.body.classList.remove('dragging');
  const f = [...(e.dataTransfer?.files || [])].find((x) => x.type.startsWith('audio') || /\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(x.name));
  if (f) loadFile(f);
});

// ---------- export ----------
function showError(msg) { const el = $('#err'); el.textContent = msg; el.classList.toggle('on', !!msg); }
let abortCtl = null, lastUrl = null;
async function doExport() {
  if (exporting) return;
  showError('');
  if (!('VideoEncoder' in window)) { showError('Video export needs a recent version of Chrome or Edge on a computer.'); return; }
  pause();
  $('#outputPanel').open = true;
  const F = fmt(), scale = S.half ? 0.5 : 1;
  const even = (x) => Math.max(2, Math.round(x / 2) * 2);
  const W = even(F.w * scale), H = even(F.h * scale);
  exporting = true; abortCtl = new AbortController();
  $('#exportBox').hidden = false; $('#result').classList.remove('on');
  $('#exportBtn').disabled = $('#exportTop').disabled = true;
  const setProg = (p, text) => {
    $('#exportBar').style.width = `${Math.round(p * 100)}%`;
    $('#exportPct').textContent = `${Math.round(p * 100)}%`;
    if (text) $('#exportText').textContent = text;
  };
  setProg(0, 'Preparing…');
  const started = performance.now();
  try {
    renderer.setPixelRatio(1);
    renderer.setSize(W, H, false);
    post.setSize(W, H, 1);
    vs.setSize(W, H);
    const wantAudio = F.audio && song.buffer;
    const audio = wantAudio ? await sliceAudio(song.buffer, clip.start, clipLen()) : null;
    const res = await exportVideo({
      canvas, width: W, height: H, fps: S.fps, duration: clipLen(), renderFrame: renderAt, audio,
      quality: S.quality, signal: abortCtl.signal,
      onProgress: (p) => setProg(p, `Rendering frames · ${W}×${H}`),
    });
    if (lastUrl) URL.revokeObjectURL(lastUrl);
    lastUrl = URL.createObjectURL(res.blob);
    const base = (song.name || 'scene').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-');
    const file = `${base}-${F.id}-${W}x${H}.mp4`;
    const mb = (res.blob.size / 1048576).toFixed(1);
    const secs = ((performance.now() - started) / 1000).toFixed(0);
    let warn = '';
    if (res.videoCodec !== 'avc') warn += `<p class="note">Your browser used ${res.videoCodec.toUpperCase()} video instead of H.264, which some apps won't accept. Chrome on Mac or Windows normally uses H.264.</p>`;
    if (wantAudio && !res.audioCodec) warn += '<p class="note">This browser could not encode audio, so the video is silent.</p>';
    else if (wantAudio && res.audioCodec !== 'aac') warn += `<p class="note">Audio was saved as ${res.audioCodec.toUpperCase()}, not AAC. Some apps may not accept it.</p>`;
    $('#result').innerHTML = `<b>Done in ${secs}s · ${mb} MB</b><a href="${lastUrl}" download="${file}">Download ${file}</a>${warn}`;
    $('#result').classList.add('on');
    const a = document.createElement('a'); a.href = lastUrl; a.download = file; document.body.appendChild(a); a.click(); a.remove();
  } catch (e) {
    if (e.name !== 'AbortError') { console.error(e); showError(`Export failed: ${e.message}`); }
  } finally {
    exporting = false;
    $('#exportBox').hidden = true;
    $('#exportBtn').disabled = $('#exportTop').disabled = false;
    layout();
  }
}
$('#exportBtn').onclick = doExport;
$('#exportTop').onclick = doExport;
$('#cancelExport').onclick = () => abortCtl?.abort();

// ---------- transport & keys ----------
$('#play').onclick = () => (player.playing ? pause() : play());
$('#metro').addEventListener('change', () => { if (player.playing) { player.t = now(); stopSources(); player.playing = false; play(); } });
window.addEventListener('keydown', (e) => {
  if (e.target.matches('input[type=text], input[type=number], select')) return;
  if (e.code === 'Space') { e.preventDefault(); player.playing ? pause() : play(); }
  if (e.key === 't' || e.key === 'T') tap();
});

// ---------- start ----------
new ResizeObserver(layout).observe($('#viewport'));
window.addEventListener('resize', () => { drawWave.dirty = drawClipStrip.dirty = true; needsDraw = true; });
bindSettings();
refreshControls();
renderPresets();
applyGrid();
layout();
prepare();
requestAnimationFrame(loop);

// Hooks for automated testing.
window.__mvl = { renderAt, loadBuffer, makeDemoTrack, get grid() { return grid; }, get clip() { return clip; }, get S() { return S; }, prepare, layout, doExport, get song() { return song; } };
