// Shared engine for the set page (experience/world).
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
export { THREE };

export const REDUCE = matchMedia('(prefers-reduced-motion: reduce)').matches;
// light path for phones, tablets and low-memory / low-core machines (see createApp)
export const LOW = !!(matchMedia('(pointer: coarse)').matches || (navigator.deviceMemory && navigator.deviceMemory <= 4) || (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4));
export const lerp = (a, b, t) => a + (b - a) * t;
export const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export const easeIO = t => { t = clamp(t); return t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
export const damp = (a, b, l, dt) => lerp(a, b, 1 - Math.exp(-l * dt));

export const GLSL = {
  noise: `
    float hash(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
    float noise(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
      return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y); }
    float fbm(vec2 p){ float v=0.,a=.5; for(int i=0;i<5;i++){ v+=a*noise(p); p*=2.03; a*=.5; } return v; }`,
  util: `
    vec2 cover(vec2 uv, vec2 s){ return (uv-.5)*s+.5; }
    float lum(vec3 c){ return dot(c,vec3(.299,.587,.114)); }`,
};

export const FS_VERT = `varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.,1.); }`;

// scale to pass into cover(): makes an image fill the view like CSS background-size: cover
export function coverScale(imgAspect, viewAspect, out = new THREE.Vector2()) {
  return viewAspect > imgAspect ? out.set(1, imgAspect / viewAspect) : out.set(viewAspect / imgAspect, 1);
}

const loader = new THREE.TextureLoader();
export function loadTex(url) {
  return new Promise((res, rej) => loader.load(url, t => {
    // mipmaps + anisotropy keep images clean (no shimmer or jagged edges) when drawn small or at an angle
    t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
    t.userData.aspect = t.image.width / t.image.height; res(t);
  }, undefined, rej));
}

export function fsQuad(material) {
  material.depthWrite = false; material.depthTest = false;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  m.frustumCulled = false; m.renderOrder = -10; return m;
}

export function createApp(o = {}) {
  const opt = { fov: 45, bloom: null, grain: .045, vignette: .45, tone: false, dpr: 1.75, bg: 0x000000, ...o };
  const canvas = document.getElementById('gl');
  // resolution: start at the tier's ceiling (1 on the light path) and adapt to the measured frame rate
  const maxPR = Math.min(devicePixelRatio || 1, LOW ? Math.min(opt.dpr, 1.25) : opt.dpr);
  const minPR = Math.min(maxPR, .7);
  let pr = LOW ? Math.min(1, maxPR) : maxPR;
  // the canvas's own antialias is unused once a composer draws into a target, so MSAA goes on the target instead
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(pr);
  renderer.setSize(innerWidth, innerHeight);
  renderer.toneMapping = opt.tone ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
  const scene = new THREE.Scene(); scene.background = new THREE.Color(opt.bg);
  const camera = new THREE.PerspectiveCamera(opt.fov, innerWidth / innerHeight, .1, 600);
  camera.position.set(0, 0, 10);
  const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: renderer.capabilities.isWebGL2 ? 4 : 0 });
  const composer = new EffectComposer(renderer, target);
  composer.setPixelRatio(pr);
  composer.addPass(new RenderPass(scene, camera));
  let bloom = null;
  if (opt.bloom) { bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), ...opt.bloom); composer.addPass(bloom); }
  composer.addPass(new OutputPass());
  const film = new ShaderPass({
    uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uGrain: { value: opt.grain }, uVig: { value: opt.vignette }, uFlash: { value: 0 } },
    vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `uniform sampler2D tDiffuse; uniform float uTime,uGrain,uVig,uFlash; varying vec2 vUv;
      float rnd(vec2 c){ return fract(sin(dot(c,vec2(12.9898,78.233)))*43758.5453); }
      void main(){ vec2 d=vUv-.5;
        vec3 c=texture2D(tDiffuse,vUv).rgb;
        c*=mix(1.-uVig,1.,smoothstep(.9,.25,length(d*vec2(1.,.9))));
        c+=(rnd(vUv*vec2(1733.,977.)+fract(uTime*7.))-.5)*uGrain;
        c=mix(c,vec3(1.),uFlash);
        gl_FragColor=vec4(c,1.); }`
  });
  composer.addPass(film);

  const mouse = { x: 0, y: 0, sx: 0, sy: 0, px: innerWidth / 2, py: innerHeight / 2, u: .5, v: .5, down: false, active: false };
  addEventListener('pointermove', e => {
    mouse.px = e.clientX; mouse.py = e.clientY; mouse.active = true;
    mouse.x = e.clientX / innerWidth * 2 - 1; mouse.y = -(e.clientY / innerHeight * 2 - 1);
    mouse.u = e.clientX / innerWidth; mouse.v = 1 - e.clientY / innerHeight;
  });
  addEventListener('pointerdown', () => mouse.down = true);
  addEventListener('pointerup', () => mouse.down = false);

  const scroll = { y: 0, sy: 0, vel: 0, p: 0, max: 1 };
  const frames = [], resizes = [];
  function resize() {
    renderer.setSize(innerWidth, innerHeight); composer.setSize(innerWidth, innerHeight);
    camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
    scroll.max = Math.max(1, document.documentElement.scrollHeight - innerHeight);
    resizes.forEach(f => f());
  }
  addEventListener('resize', resize);
  document.fonts && document.fonts.ready.then(resize);
  // adaptive resolution: every 2 s, drop the pixel ratio below ~40 fps and raise it back above ~57 fps,
  // never back up to a level that was already too slow. Hitches over 200 ms (shader compiles, tab switches) are ignored.
  let acc = 0, n = 0, checkAt = 4, ceil = maxPR;
  function adapt(t, raw) {
    if (raw > .2) return;
    acc += raw; n++;
    if (t < checkAt || n < 30) return;
    const avg = acc / n; acc = 0; n = 0; checkAt = t + 2;
    let next = pr;
    if (avg > 1 / 40 && pr > minPR) { ceil = pr - .05; next = Math.max(minPR, pr - .15); }
    else if (avg < 1 / 57 && pr < ceil) next = Math.min(ceil, pr + .1);
    if (Math.abs(next - pr) < .01) return;
    pr = next; renderer.setPixelRatio(pr); composer.setPixelRatio(pr); resize();
  }

  const T0 = performance.now(); let last = 0, running = false;
  function loop() {
    requestAnimationFrame(loop);
    const t = (performance.now() - T0) / 1000, raw = t - last, dt = Math.min(.05, raw); last = t;
    adapt(t, raw);
    mouse.sx = damp(mouse.sx, mouse.x, 4, dt); mouse.sy = damp(mouse.sy, mouse.y, 4, dt);
    scroll.y = scrollY;
    const ny = REDUCE ? scroll.y : damp(scroll.sy, scroll.y, 6, dt);
    scroll.vel = scroll.y - ny; scroll.sy = ny; scroll.p = clamp(ny / scroll.max);
    film.uniforms.uTime.value = t; film.uniforms.uFlash.value *= .9;
    const st = { t, dt, mouse, scroll };
    for (const f of frames) f(st);
    composer.render(dt);
  }
  return {
    renderer, scene, camera, composer, film, bloom, mouse, scroll, get pixelRatio() { return pr; },
    onFrame: f => frames.push(f), onResize: f => resizes.push(f),
    viewSize(dist) { const h = 2 * dist * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2); return { w: h * camera.aspect, h }; },
    flash(v = .4) { film.uniforms.uFlash.value = Math.max(film.uniforms.uFlash.value, v); },
    start() { if (running) return; running = true; resize(); loop(); requestAnimationFrame(() => document.body.classList.add('ready')); },
  };
}
