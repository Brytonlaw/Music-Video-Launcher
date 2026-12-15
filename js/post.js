// Whole-frame finishing effects: bloom, color split, glitch, grain, scanlines, vignette.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const FinalShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uCA: { value: 0 },
    uGlitch: { value: 0 },
    uGrain: { value: 0.3 },
    uScan: { value: 0.2 },
    uVignette: { value: 0.5 },
    uAspect: { value: 9 / 16 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse; uniform float uTime, uCA, uGlitch, uGrain, uScan, uVignette, uAspect;
    varying vec2 vUv;
    float h(float n){ return fract(sin(n) * 43758.5453123); }
    float h2(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main(){
      vec2 uv = vUv;
      float frame = floor(uTime * 24.0);
      if (uGlitch > 0.01) {
        float band = floor(uv.y * 28.0);
        float r = h(band * 13.7 + frame * 1.31);
        if (r < uGlitch * 0.45) uv.x += (h(band + frame * 7.1) - 0.5) * 0.16 * uGlitch;
        if (h(frame * 3.3) < uGlitch * 0.25) uv.y += (h(frame) - 0.5) * 0.03 * uGlitch;
      }
      vec2 dir = uv - 0.5;
      float ca = 0.002 + uCA * 0.016 + uGlitch * 0.01;
      vec3 col;
      col.r = texture2D(tDiffuse, uv + dir * ca).r;
      col.g = texture2D(tDiffuse, uv).g;
      col.b = texture2D(tDiffuse, uv - dir * ca).b;
      float lines = 0.5 + 0.5 * sin(vUv.y * 3.14159 * 700.0);
      col *= 1.0 - uScan * 0.28 * lines;
      vec2 gp = floor(vUv * vec2(720.0 * uAspect, 720.0));
      float g = h2(gp + frame * 17.0) - 0.5;
      col += g * uGrain * 0.09;
      vec2 v = (vUv - 0.5) * vec2(uAspect, 1.0) * 1.4;
      col *= mix(1.0, smoothstep(1.1, 0.25, length(v)), uVignette);
      gl_FragColor = vec4(max(col, 0.0), 1.0);
    }`,
};

export class Post {
  constructor(renderer, scene, camera) {
    this.renderer = renderer;
    const rt = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(renderer, rt);
    this.composer.addPass(new RenderPass(scene, camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.6, 0.4, 0.32);
    this.composer.addPass(this.bloom);
    this.final = new ShaderPass(FinalShader);
    this.composer.addPass(this.final);
    this.composer.addPass(new OutputPass());
  }

  setSize(w, h, pixelRatio) {
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(w, h);
    this.final.uniforms.uAspect.value = w / h;
  }

  render(f, s) {
    this.bloom.strength = 0.2 + s.bloomBase * 0.7 + f.bloom * 0.9;
    this.bloom.radius = 0.4;
    const u = this.final.uniforms;
    u.uTime.value = f.t;
    u.uCA.value = f.ca;
    u.uGlitch.value = Math.min(1, f.glitch);
    u.uGrain.value = s.grain;
    u.uScan.value = s.scan;
    u.uVignette.value = s.vignette;
    this.composer.render();
  }
}
