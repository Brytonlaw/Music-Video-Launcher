// The vaporwave highway. Everything on screen is computed from the clip time `t`,
// so any frame can be rendered in any order and always looks the same.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const PALETTES = {
  sunset: {
    name: 'Sunset mall',
    skyTop: '#12031f', skyMid: '#4b0f5e', horizon: '#ff5d9e', fog: '#3b0b4c',
    sunTop: '#ffe04d', sunBottom: '#ff2f86', grid: '#ff3bd4', ground: '#07020e',
    road: '#0c0612', roadLine: '#ffd8f2', edge: '#35e3ff', body: '#0a0316', window: '#ff9ad9',
    mountain: '#b04dff', palmRim: '#ff4fa3', stars: '#ffd6f4',
  },
  miami: {
    name: 'Miami night',
    skyTop: '#01081a', skyMid: '#0b2a5c', horizon: '#20b8ff', fog: '#0a2147',
    sunTop: '#ffb347', sunBottom: '#ff2e88', grid: '#18f0ff', ground: '#01040c',
    road: '#060a14', roadLine: '#e6fbff', edge: '#ff4fd8', body: '#030817', window: '#7ff3ff',
    mountain: '#2fd3ff', palmRim: '#ff4fd8', stars: '#d9f4ff',
  },
  acid: {
    name: 'Acid rave',
    skyTop: '#020c05', skyMid: '#0b3d1f', horizon: '#3dff8a', fog: '#06301a',
    sunTop: '#f0ff3d', sunBottom: '#00c2a8', grid: '#7dff3d', ground: '#010703',
    road: '#030a05', roadLine: '#eaffd6', edge: '#ff3df2', body: '#020a05', window: '#c8ff6b',
    mountain: '#39ffb0', palmRim: '#ff3df2', stars: '#e8ffe0',
  },
  chrome: {
    name: 'Chrome dusk',
    skyTop: '#0b0a16', skyMid: '#2b2547', horizon: '#ff9f7a', fog: '#2a2240',
    sunTop: '#fff3c9', sunBottom: '#ff7aa8', grid: '#a8bcff', ground: '#06060c',
    road: '#0b0b12', roadLine: '#ffffff', edge: '#f2f4ff', body: '#0a0a14', window: '#ffd2a8',
    mountain: '#c2b8ff', palmRim: '#ffb3c7', stars: '#ffffff',
  },
};

// Deterministic hash → [0,1)
export function hash(...n) {
  let h = 2166136261 >>> 0;
  for (const v of n) {
    h ^= Math.imul((v | 0) + 0x9e3779b9, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    h ^= h >>> 16;
  }
  return (h >>> 0) / 4294967296;
}
function rng(...seed) {
  let i = 0;
  return () => hash(...seed, i++);
}

const FOG = /* glsl */ `
uniform vec3 uFogColor; uniform float uFogDensity;
vec3 applyFog(vec3 col, float dist, float mul) {
  float f = 1.0 - exp(-pow(uFogDensity * mul * dist, 1.5));
  return mix(col, uFogColor, clamp(f, 0.0, 1.0));
}`;

const ROAD_HALF = 5;
const SEG = 16;           // building slot spacing along the road
const VIEW = 520;         // how far ahead buildings are placed
const GRAVITY = 22;

export class VaporScene {
  constructor() {
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(60, 9 / 16, 0.1, 5000);
    this.shared = {
      uFogColor: { value: new THREE.Color() },
      uFogDensity: { value: 0.003 },
      uTime: { value: 0 },
      uRes: { value: new THREE.Vector2(1080, 1920) },
    };
    this.u = {};
    this.buildSky();
    this.buildSun();
    this.buildStars();
    this.buildGround();
    this.buildMountains();
    this.buildBuildings();
    this.buildPalms();
    this.crumble = { events: [], chunks: [], damage: new Map() };
    this.settings = null;
  }

  // ---------- builders ----------
  mat(uniforms, vs, fs, extra = {}) {
    return new THREE.ShaderMaterial({
      uniforms: { ...this.shared, ...uniforms },
      vertexShader: vs,
      fragmentShader: fs,
      ...extra,
    });
  }

  buildSky() {
    this.u.sky = { uTop: { value: new THREE.Color() }, uMid: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() } };
    const m = this.mat(this.u.sky, /* glsl */ `
      varying vec3 vDir;
      void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    /* glsl */ `
      uniform vec3 uTop, uMid, uHorizon; varying vec3 vDir;
      void main(){
        float h = vDir.y;
        vec3 c = mix(uHorizon, uMid, smoothstep(-0.01, 0.16, h));
        c = mix(c, uTop, smoothstep(0.12, 0.55, h));
        if (h < 0.0) c = uHorizon * 0.5;
        gl_FragColor = vec4(c, 1.0);
      }`, { side: THREE.BackSide, depthWrite: false });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(3000, 32, 24), m);
    this.sky.renderOrder = -10;
    this.scene.add(this.sky);
  }

  buildSun() {
    this.u.sun = { uTop: { value: new THREE.Color() }, uBottom: { value: new THREE.Color() }, uPulse: { value: 0 } };
    const m = this.mat(this.u.sun, /* glsl */ `
      varying vec2 vUv;
      void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    /* glsl */ `
      uniform vec3 uTop, uBottom; uniform float uPulse, uTime; varying vec2 vUv;
      void main(){
        vec2 p = (vUv * 2.0 - 1.0) * 1.7;
        float r = length(p);
        float aa = fwidth(r) * 1.5;
        float disc = 1.0 - smoothstep(1.0 - aa, 1.0, r);
        float y = p.y * 0.5 + 0.5;
        vec3 col = mix(uBottom, uTop, smoothstep(0.05, 0.95, y));
        float band = 0.52 - y;
        if (band > 0.0) {
          float f = fract(y * 11.0 + uTime * 0.35);
          float gap = clamp(band * 1.6, 0.0, 0.85);
          float fw = fwidth(y * 11.0) * 1.5;
          disc *= smoothstep(gap - fw, gap + fw, f);
        }
        float glow = exp(-max(r - 1.0, 0.0) * 3.2) * (1.0 - disc);
        float bright = 0.85 + uPulse * 0.6;
        vec3 outc = col * bright * disc + mix(uBottom, uTop, 0.5) * glow * 0.55 * bright;
        gl_FragColor = vec4(outc, max(disc, glow * 0.6));
      }`, { transparent: true, depthWrite: false });
    this.sun = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m);
    this.sun.renderOrder = -9;
    this.scene.add(this.sun);
  }

  buildStars() {
    const n = 700, pos = new Float32Array(n * 3), seed = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const th = hash(1, i) * Math.PI * 2, y = 0.12 + hash(2, i) * 0.85;
      const r = Math.sqrt(1 - y * y);
      pos.set([Math.cos(th) * r * 2500, y * 2500, Math.sin(th) * r * 2500], i * 3);
      seed[i] = hash(3, i);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    this.u.stars = { uColor: { value: new THREE.Color() } };
    const m = this.mat(this.u.stars, /* glsl */ `
      uniform float uTime; uniform vec2 uRes; attribute float aSeed; varying float vA;
      void main(){
        vA = 0.35 + 0.65 * (0.5 + 0.5 * sin(uTime * (1.0 + aSeed * 3.0) + aSeed * 40.0));
        gl_PointSize = (1.0 + aSeed * 2.2) * uRes.y / 1080.0;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0);
      }`, /* glsl */ `
      uniform vec3 uColor; varying float vA;
      void main(){ vec2 c = gl_PointCoord - 0.5; float d = 1.0 - smoothstep(0.2, 0.5, length(c)); gl_FragColor = vec4(uColor * vA, d); }`,
    { transparent: true, depthWrite: false });
    this.stars = new THREE.Points(g, m);
    this.stars.renderOrder = -9;
    this.scene.add(this.stars);
  }

  buildGround() {
    this.u.ground = {
      uGround: { value: new THREE.Color() }, uGrid: { value: new THREE.Color() }, uRoad: { value: new THREE.Color() },
      uLine: { value: new THREE.Color() }, uEdge: { value: new THREE.Color() }, uGlow: { value: 0 },
    };
    const m = this.mat(this.u.ground, /* glsl */ `
      varying vec3 vWorld;
      void main(){ vec4 wp = modelMatrix * vec4(position,1.0); vWorld = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }`,
    /* glsl */ `
      ${FOG}
      uniform vec3 uGround, uGrid, uRoad, uLine, uEdge; uniform float uGlow;
      varying vec3 vWorld;
      float lineAA(float d, float w){ float aa = fwidth(d) * 1.2; return 1.0 - smoothstep(w, w + aa, d); }
      void main(){
        float dist = length(vWorld - cameraPosition);
        float ax = abs(vWorld.x);
        vec3 col;
        if (ax < ${ROAD_HALF.toFixed(1)}) {
          col = uRoad;
          float dash = step(fract(vWorld.z / 9.0), 0.45);
          col += uLine * lineAA(ax, 0.1) * dash * 0.9;
          col += uEdge * lineAA(abs(ax - ${(ROAD_HALF - 0.4).toFixed(2)}), 0.07) * (1.4 + uGlow * 2.0);
        } else {
          vec2 p = vWorld.xz / 6.0;
          vec2 g = abs(fract(p - 0.5) - 0.5) / fwidth(p);
          float l = 1.0 - min(min(g.x, g.y) / 1.3, 1.0);
          float fade = exp(-dist * 0.0018);
          col = uGround + uGrid * l * fade * (0.8 + uGlow * 2.4);
          col += uGrid * 0.05 * fade;
        }
        col = applyFog(col, dist, 1.0);
        gl_FragColor = vec4(col, 1.0);
      }`);
    const geo = new THREE.PlaneGeometry(6000, 6000);
    geo.rotateX(-Math.PI / 2);
    this.ground = new THREE.Mesh(geo, m);
    this.scene.add(this.ground);
  }

  buildMountains() {
    const W = 2400, D = 420, nx = 96, nz = 16;
    const geo = new THREE.PlaneGeometry(W, D, nx, nz);
    geo.rotateX(-Math.PI / 2);
    const p = geo.attributes.position;
    const noise = (x, z) => {
      let v = 0, a = 1, f = 1 / 90;
      for (let o = 0; o < 4; o++) {
        v += a * (Math.sin(x * f + o * 1.7) * Math.cos(z * f * 1.3 + o) + Math.sin((x + z) * f * 0.7 + o * 3.1)) * 0.5;
        a *= 0.5; f *= 2.1;
      }
      return v;
    };
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), z = p.getZ(i);
      const valley = THREE.MathUtils.smoothstep(Math.abs(x), 60, 380);
      const back = THREE.MathUtils.smoothstep(-z, -D / 2, D / 3);
      const h = Math.max(0, 0.6 + noise(x, z)) * 120 * valley * (0.35 + 0.65 * back);
      p.setY(i, h);
    }
    geo.computeVertexNormals();
    this.u.mountain = { uColor: { value: new THREE.Color() }, uBody: { value: new THREE.Color() } };
    const fillMat = this.mat(this.u.mountain, /* glsl */ `
      varying vec3 vWorld; void main(){ vec4 wp = modelMatrix * vec4(position,1.0); vWorld = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }`,
    /* glsl */ `${FOG} uniform vec3 uBody, uColor; varying vec3 vWorld;
      void main(){ vec3 c = uBody + uColor * 0.04 * clamp(vWorld.y / 80.0, 0.0, 1.0); gl_FragColor = vec4(applyFog(c, length(vWorld - cameraPosition), 0.35), 1.0); }`,
    { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    // Quad wireframe (no diagonals) for the classic look.
    const idx = [];
    for (let z = 0; z <= nz; z++) for (let x = 0; x < nx; x++) idx.push(z * (nx + 1) + x, z * (nx + 1) + x + 1);
    for (let x = 0; x <= nx; x++) for (let z = 0; z < nz; z++) idx.push(z * (nx + 1) + x, (z + 1) * (nx + 1) + x);
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', geo.attributes.position);
    lineGeo.setIndex(idx);
    const lineMat = this.mat(this.u.mountain, /* glsl */ `
      varying vec3 vWorld; void main(){ vec4 wp = modelMatrix * vec4(position,1.0); vWorld = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }`,
    /* glsl */ `${FOG} uniform vec3 uColor; varying vec3 vWorld;
      void main(){ float k = 0.35 + 0.65 * clamp(vWorld.y / 60.0, 0.0, 1.0); gl_FragColor = vec4(applyFog(uColor * k, length(vWorld - cameraPosition), 0.35), 1.0); }`);
    this.mountains = new THREE.Group();
    this.mountains.add(new THREE.Mesh(geo, fillMat), new THREE.LineSegments(lineGeo, lineMat));
    this.scene.add(this.mountains);
  }

  buildingMaterial() {
    this.u.build = {
      uBody: { value: new THREE.Color() }, uEdge: { value: new THREE.Color() }, uWindow: { value: new THREE.Color() },
      uEdgeGlow: { value: 0 }, uWindows: { value: 0.3 },
    };
    return this.mat(this.u.build, /* glsl */ `
      attribute float aSeed; attribute float aFlash;
      varying vec3 vLocal; varying vec3 vScale; varying vec3 vWorld; varying float vSeed; varying float vFlash;
      void main(){
        mat4 im = instanceMatrix;
        vScale = vec3(length(im[0].xyz), length(im[1].xyz), length(im[2].xyz));
        vLocal = position; vSeed = aSeed; vFlash = aFlash;
        vec4 wp = modelMatrix * im * vec4(position, 1.0); vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`, /* glsl */ `
      ${FOG}
      uniform vec3 uBody, uEdge, uWindow; uniform float uEdgeGlow, uWindows;
      varying vec3 vLocal; varying vec3 vScale; varying vec3 vWorld; varying float vSeed; varying float vFlash;
      float h2(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      void main(){
        vec3 a = abs(vLocal);
        vec3 w = (0.5 - a) * vScale;
        float e; vec2 uv; float side = 1.0;
        float yb = (vLocal.y + 0.5) * vScale.y;
        if (a.x >= a.y && a.x >= a.z) { e = min(w.y, w.z); uv = vec2(vLocal.z * vScale.z, yb); }
        else if (a.y >= a.z) { e = min(w.x, w.z); side = 0.0; uv = vLocal.xz * vScale.xz; }
        else { e = min(w.x, w.y); uv = vec2(vLocal.x * vScale.x, yb); }
        float dist = length(vWorld - cameraPosition);
        float width = 0.07 + dist * 0.0009;
        float aa = fwidth(e) * 1.5;
        float line = 1.0 - smoothstep(width, width + aa, e);
        float halo = exp(-e * 1.8) * 0.18;
        vec3 col = uBody;
        if (side > 0.5) {
          vec2 cell = vec2(2.0, 3.0);
          vec2 id = floor(uv / cell); vec2 f = fract(uv / cell);
          float win = step(0.28, f.x) * step(f.x, 0.72) * step(0.3, f.y) * step(f.y, 0.7);
          float lit = step(1.0 - uWindows, h2(id + vSeed * 31.0));
          col += uWindow * win * lit * (0.35 + 0.5 * h2(id.yx + vSeed));
        }
        float glow = 1.0 + uEdgeGlow * 2.2 + vFlash * 3.5;
        col += uEdge * (line + halo) * glow;
        gl_FragColor = vec4(applyFog(col, dist, 1.0), 1.0);
      }`);
  }

  buildBuildings() {
    const mat = this.buildingMaterial();
    const box = new THREE.BoxGeometry(1, 1, 1);
    const mk = (n) => {
      const g = box.clone();
      const seed = new THREE.InstancedBufferAttribute(new Float32Array(n), 1);
      const flash = new THREE.InstancedBufferAttribute(new Float32Array(n), 1);
      seed.setUsage(THREE.DynamicDrawUsage); flash.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute('aSeed', seed); g.setAttribute('aFlash', flash);
      const m = new THREE.InstancedMesh(g, mat, n);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false;
      m.count = 0;
      this.scene.add(m);
      return m;
    };
    this.buildings = mk(400);
    this.debris = mk(1500);
  }

  buildPalms() {
    const parts = [];
    let x = 0;
    const segs = 9;
    for (let i = 0; i < segs; i++) {
      const c = new THREE.CylinderGeometry(0.17 - i * 0.008, 0.2 - i * 0.008, 1.25, 6);
      const nx = 0.02 * i * i;
      c.translate(nx, 0.625 + i * 1.2, 0);
      parts.push(c);
      x = nx;
    }
    const topY = segs * 1.2 + 0.2;
    for (let f = 0; f < 8; f++) {
      const leaf = new THREE.PlaneGeometry(0.9, 5.5, 1, 8);
      const p = leaf.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const along = (p.getY(i) + 2.75) / 5.5; // 0..1 from base to tip
        const w = Math.sin(along * Math.PI) * (p.getX(i) / 0.45) * 0.45;
        p.setXYZ(i, w, -along * along * 2.4, along * 5.5);
      }
      leaf.rotateX(-0.25);
      leaf.rotateY((f / 8) * Math.PI * 2 + 0.3);
      leaf.translate(x, topY, 0);
      parts.push(leaf);
    }
    const geo = mergeGeometries(parts.map((g) => g.toNonIndexed()));
    geo.computeVertexNormals();
    this.u.palm = { uRim: { value: new THREE.Color() }, uBody: { value: new THREE.Color() }, uGlow: { value: 0 } };
    const mat = this.mat(this.u.palm, /* glsl */ `
      varying vec3 vN; varying vec3 vWorld;
      void main(){
        mat4 m = modelMatrix * instanceMatrix;
        vec4 wp = m * vec4(position, 1.0); vWorld = wp.xyz;
        vN = normalize(mat3(m) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`, /* glsl */ `
      ${FOG} uniform vec3 uRim, uBody; uniform float uGlow; varying vec3 vN; varying vec3 vWorld;
      void main(){
        vec3 v = normalize(cameraPosition - vWorld);
        float rim = pow(1.0 - abs(dot(normalize(vN), v)), 2.2);
        vec3 c = uBody + uRim * rim * (1.1 + uGlow * 1.5);
        gl_FragColor = vec4(applyFog(c, length(vWorld - cameraPosition), 1.0), 1.0);
      }`, { side: THREE.DoubleSide });
    this.palms = new THREE.InstancedMesh(geo, mat, 120);
    this.palms.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.palms.frustumCulled = false;
    this.palms.count = 0;
    this.scene.add(this.palms);
  }

  // ---------- settings / preparation ----------
  setPalette(name) {
    const P = PALETTES[name] || PALETTES.sunset;
    const c = (u, hex) => u.value.set(hex);
    c(this.shared.uFogColor, P.fog);
    c(this.u.sky.uTop, P.skyTop); c(this.u.sky.uMid, P.skyMid); c(this.u.sky.uHorizon, P.horizon);
    c(this.u.sun.uTop, P.sunTop); c(this.u.sun.uBottom, P.sunBottom);
    c(this.u.stars.uColor, P.stars);
    const g = this.u.ground;
    c(g.uGround, P.ground); c(g.uGrid, P.grid); c(g.uRoad, P.road); c(g.uLine, P.roadLine); c(g.uEdge, P.edge);
    c(this.u.mountain.uColor, P.mountain); c(this.u.mountain.uBody, P.body);
    const b = this.u.build;
    c(b.uBody, P.body); c(b.uEdge, P.edge); c(b.uWindow, P.window);
    c(this.u.palm.uRim, P.palmRim); c(this.u.palm.uBody, P.body);
  }

  configure(s) {
    this.settings = s;
    this.setPalette(s.palette);
    this.shared.uFogDensity.value = 0.0005 + s.fog * 0.003;
    this.mountains.visible = s.mountains;
    this.palms.visible = s.palms;
  }

  setSize(w, h) {
    this.shared.uRes.value.set(w, h);
    const aspect = w / h;
    this.camera.aspect = aspect;
    this.baseFov = aspect < 0.8 ? 64 : aspect < 1.1 ? 56 : 42;
    this.camera.updateProjectionMatrix();
  }

  building(row, side, i) {
    const s = this.settings, seed = s.seed;
    const r = rng(seed, row, side < 0 ? 0 : 1, i);
    const exists = r() < (row === 0 ? s.density : Math.min(1, s.density + 0.15));
    const w = row === 0 ? 7 + r() * 9 : 12 + r() * 18;
    const d = row === 0 ? 7 + r() * 9 : 12 + r() * 18;
    const h = row === 0 ? 10 + Math.pow(r(), 1.6) * 55 : 45 + Math.pow(r(), 1.3) * 110;
    const x = side * (row === 0 ? ROAD_HALF + 8 + w / 2 + r() * 14 : ROAD_HALF + 48 + r() * 50);
    const z = -i * SEG + (r() - 0.5) * 6;
    return { exists: exists && (row === 0 || s.skyline), w, d, h, x, z, seed: r() };
  }

  // Crumbling hits are precomputed from the event list so the result is deterministic.
  prepareCrumble(events, distanceAt) {
    const s = this.settings;
    const damage = new Map(), chunks = [];
    const heights = new Map();
    events.forEach((ev, k) => {
      const camZ = -distanceAt(ev.t);
      const iMin = Math.ceil(-(camZ - 45) / SEG), iMax = Math.floor(-(camZ - 190) / SEG);
      const r = rng(s.seed, 99, k);
      const picks = ev.s > 0.55 ? 2 : 1;
      for (let p = 0; p < picks; p++) {
        let b = null, key = null;
        for (let tries = 0; tries < 8 && !b; tries++) {
          const i = iMin + Math.floor(r() * Math.max(1, iMax - iMin + 1));
          const side = r() < 0.5 ? -1 : 1;
          const cand = this.building(0, side, i);
          if (cand.exists) { b = cand; key = `${side}:${i}`; }
        }
        if (!b) continue;
        const hBefore = heights.get(key) ?? b.h;
        const frac = Math.min(0.45, 0.07 + 0.2 * ev.s);
        const lost = hBefore * frac;
        const hAfter = Math.max(3, hBefore - lost);
        heights.set(key, hAfter);
        if (!damage.has(key)) damage.set(key, []);
        damage.get(key).push({ t: ev.t, h: hAfter });
        const n = Math.round(4 + 16 * ev.s);
        for (let c = 0; c < n; c++) {
          const size = 0.6 + r() * 2.4 * (0.5 + ev.s);
          const toRoad = -Math.sign(b.x);
          chunks.push({
            t0: ev.t, size,
            p: [b.x + (r() - 0.5) * b.w, hAfter + r() * lost, b.z + (r() - 0.5) * b.d],
            v: [toRoad * (1 + r() * 7) + (r() - 0.5) * 4, 2 + r() * 10, (r() - 0.5) * 8],
            axis: new THREE.Vector3(r() - 0.5, r() - 0.5, r() - 0.5).normalize(),
            spin: (r() - 0.5) * 9,
            seed: r(),
          });
        }
      }
    });
    this.crumble = { damage, chunks };
  }

  // ---------- per-frame ----------
  update(f) {
    const s = this.settings;
    const t = f.t;
    this.shared.uTime.value = t;
    const cam = this.camera;

    // Camera shot
    const shot = f.shot;
    const z = f.camZ;
    const drift = f.sinceCut;
    const sway = Math.sin(t * 0.45) * 0.6;
    let pos, look, roll = 0;
    switch (shot) {
      case 'low': pos = [-1.4 + sway * 0.3, 0.55, z]; look = [0.4, 3.2, z - 40]; roll = 0.04; break;
      case 'drone': pos = [Math.sin(t * 0.2) * 3, 26 - drift * 0.6, z + 12]; look = [0, 0, z - 70]; break;
      case 'side': pos = [ROAD_HALF - 1.2, 3.2, z + 2]; look = [-3 + sway, 2.6, z - 45]; roll = -0.05; break;
      case 'skyline': pos = [-1, 21 + drift * 0.4, z]; look = [3, 12, z - 80]; roll = 0.03; break;
      case 'rear': pos = [sway * 0.5, 4.5, z - 26 + drift * 1.5]; look = [0, 2.5, z + 25]; break;
      default: pos = [sway * 0.8, 2.1, z]; look = [sway * 0.3, 2.0, z - 50]; roll = Math.sin(t * 0.37) * 0.02;
    }
    const amp = f.shake * 0.55;
    const sx = amp * (Math.sin(t * 37.1 + 1.3) * 0.6 + Math.sin(t * 21.7 + 0.4) * 0.4);
    const sy = amp * (Math.sin(t * 29.3 + 2.1) * 0.6 + Math.sin(t * 17.9 + 1.1) * 0.4);
    cam.position.set(pos[0] + sx, Math.max(0.3, pos[1] + sy), pos[2]);
    cam.up.set(0, 1, 0);
    cam.lookAt(look[0] + sx * 0.5, look[1] + sy * 0.5, look[2]);
    cam.rotateZ(roll + amp * 0.04 * Math.sin(t * 23.7));
    cam.fov = this.baseFov * (1 - Math.min(0.35, f.zoom * 0.2));
    cam.updateProjectionMatrix();

    // Things that follow the camera
    this.sky.position.copy(cam.position);
    this.stars.position.copy(cam.position);
    this.ground.position.set(cam.position.x, 0, cam.position.z);
    this.mountains.position.set(0, -2, z - 900);
    const sunSize = 420 * s.sun * (1 + f.sun * 0.12);
    this.sun.scale.set(sunSize, sunSize, 1);
    this.sun.position.set(0, 60 + sunSize * 0.18, z - 1500);
    this.sun.lookAt(cam.position.x, this.sun.position.y, cam.position.z);

    // Uniforms
    this.u.sun.uPulse.value = f.sun;
    this.u.ground.uGlow.value = f.grid;
    this.u.build.uEdgeGlow.value = f.edges;
    this.u.build.uWindows.value = 0.25 + f.edges * 0.25;
    this.u.palm.uGlow.value = f.edges;

    this.layoutBuildings(t, z);
    this.layoutDebris(t);
    if (s.palms) this.layoutPalms(t, z);
  }

  layoutBuildings(t, camZ) {
    const m = this.buildings, M = new THREE.Matrix4(), seedA = m.geometry.attributes.aSeed, flashA = m.geometry.attributes.aFlash;
    const iStart = Math.floor(-(camZ + 40) / SEG), iEnd = Math.ceil(-(camZ - VIEW) / SEG);
    let n = 0;
    for (let row = 0; row < 2; row++) {
      for (let i = iStart; i <= iEnd + (row ? 8 : 0); i++) {
        for (const side of [-1, 1]) {
          const b = this.building(row, side, i);
          if (!b.exists || n >= m.instanceMatrix.count) continue;
          let h = b.h, flash = 0;
          if (row === 0) {
            const dmg = this.crumble.damage.get(`${side}:${i}`);
            if (dmg) for (const d of dmg) {
              if (d.t <= t) { h = d.h; flash = Math.max(flash, Math.exp(-(t - d.t) / 0.3)); }
            }
          }
          M.makeScale(b.w, h, b.d).setPosition(b.x, h / 2, b.z);
          m.setMatrixAt(n, M);
          seedA.array[n] = b.seed;
          flashA.array[n] = flash;
          n++;
        }
      }
    }
    m.count = n;
    m.instanceMatrix.needsUpdate = true;
    seedA.needsUpdate = true; flashA.needsUpdate = true;
  }

  layoutDebris(t) {
    const m = this.debris, M = new THREE.Matrix4(), Q = new THREE.Quaternion(), S = new THREE.Vector3(), P = new THREE.Vector3();
    const seedA = m.geometry.attributes.aSeed, flashA = m.geometry.attributes.aFlash;
    let n = 0;
    for (const c of this.crumble.chunks) {
      const dt0 = t - c.t0;
      if (dt0 < 0 || dt0 > 9) continue;
      if (n >= 1500) break;
      // Time when it hits the ground: y(t) = p + v t - g t^2 / 2 = size/2
      const y0 = c.p[1] - c.size / 2;
      const land = (c.v[1] + Math.sqrt(c.v[1] * c.v[1] + 2 * GRAVITY * Math.max(0, y0))) / GRAVITY;
      const dt = Math.min(dt0, land);
      P.set(c.p[0] + c.v[0] * dt, c.p[1] + c.v[1] * dt - 0.5 * GRAVITY * dt * dt, c.p[2] + c.v[2] * dt);
      P.y = Math.max(c.size / 2, P.y);
      Q.setFromAxisAngle(c.axis, c.spin * dt);
      S.setScalar(c.size);
      M.compose(P, Q, S);
      m.setMatrixAt(n, M);
      seedA.array[n] = c.seed;
      flashA.array[n] = Math.exp(-dt0 / 0.5) * 0.8;
      n++;
    }
    m.count = n;
    m.instanceMatrix.needsUpdate = true;
    seedA.needsUpdate = true; flashA.needsUpdate = true;
  }

  layoutPalms(t, camZ) {
    const m = this.palms, M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(), P = new THREE.Vector3(), S = new THREE.Vector3();
    const gap = 18;
    const iStart = Math.floor(-(camZ + 40) / gap), iEnd = Math.ceil(-(camZ - 360) / gap);
    let n = 0;
    for (let i = iStart; i <= iEnd; i++) {
      for (const side of [-1, 1]) {
        if (n >= 120) break;
        const r = rng(this.settings.seed, 7, side, i);
        if (r() > 0.8) continue;
        const sc = 0.8 + r() * 0.5;
        P.set(side * (ROAD_HALF + 2.2 + r() * 1.5), 0, -i * gap + (r() - 0.5) * 4);
        E.set(0, r() * Math.PI * 2, side * 0.05 + Math.sin(t * 1.1 + i) * 0.025);
        Q.setFromEuler(E);
        S.setScalar(sc);
        M.compose(P, Q, S);
        m.setMatrixAt(n++, M);
      }
    }
    m.count = n;
    m.instanceMatrix.needsUpdate = true;
  }
}
