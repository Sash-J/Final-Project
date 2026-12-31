/* eslint-disable no-loop-func */
// Vision Division — "The Building": real-time 3D walk-through used as the public landing page.
// Everything three.js lives here;
// the React overlay (BuildingLanding.jsx) talks to it through the small API returned below.
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { createRenderer } from './webgl';

// Light path for phones, tablets and low-memory / low-core machines: lower starting resolution,
// smaller shadow map and floor reflection. Everyone also gets automatic resolution scaling (createApp).
const LOW = (() => {
  const n = window.navigator;
  return !!(window.matchMedia?.('(pointer: coarse)').matches || (n.deviceMemory && n.deviceMemory <= 4) || (n.hardwareConcurrency && n.hardwareConcurrency <= 4));
})();

const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const easeIO = t => { t = clamp(t); return t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
const damp = (a, b, l, dt) => lerp(a, b, 1 - Math.exp(-l * dt));
const GLSL = {
  noise: `
    float hash(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
    float noise(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
      return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y); }
    float fbm(vec2 p){ float v=0.,a=.5; for(int i=0;i<5;i++){ v+=a*noise(p); p*=2.03; a*=.5; } return v; }`,
};

// renderer + post (bloom, grain, vignette, flash) + mouse + frame loop
function createApp(canvas, o, listen) {
  const opt = { fov: 45, bloom: null, grain: .045, vignette: .45, dpr: 1.75, ...o };
  // resolution: start at the tier's ceiling (1 on the light path) and adapt to the measured frame rate
  const maxPR = Math.min(window.devicePixelRatio || 1, LOW ? Math.min(opt.dpr, 1.25) : opt.dpr);
  const minPR = Math.min(maxPR, LOW ? .6 : .7);
  let pr = LOW ? Math.min(1, maxPR) : maxPR;
  // the canvas's own antialias is unused once a composer draws into a target, so MSAA goes on the target instead
  const renderer = createRenderer({ canvas, antialias: false });
  renderer.setPixelRatio(pr);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(opt.fov, window.innerWidth / window.innerHeight, .1, 600);
  const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: renderer.capabilities.isWebGL2 && !LOW ? 4 : 0 });
  const composer = new EffectComposer(renderer, target);
  composer.setPixelRatio(pr);
  composer.addPass(new RenderPass(scene, camera));
  if (opt.bloom) composer.addPass(new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), ...opt.bloom));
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
        gl_FragColor=vec4(c,1.); }`,
  });
  composer.addPass(film);

  const mouse = { x: 0, y: 0, sx: 0, sy: 0, px: window.innerWidth / 2, py: window.innerHeight / 2, active: false };
  listen(window, 'pointermove', e => {
    mouse.px = e.clientX; mouse.py = e.clientY; mouse.active = true;
    mouse.x = e.clientX / window.innerWidth * 2 - 1; mouse.y = -(e.clientY / window.innerHeight * 2 - 1);
  });
  const frames = [], resizes = [];
  function resize() {
    renderer.setSize(window.innerWidth, window.innerHeight, false); composer.setSize(window.innerWidth, window.innerHeight);
    camera.aspect = window.innerWidth / window.innerHeight; camera.updateProjectionMatrix();
    resizes.forEach(f => f());
  }
  listen(window, 'resize', resize);
  // adaptive resolution: every 2 s, drop the pixel ratio below ~40 fps and raise it back above ~57 fps,
  // never back up to a level that was already too slow. Hitches over 200 ms (shader compiles, tab switches) are ignored.
  let acc = 0, n = 0, checkAt = 4, ceil = maxPR;
  function adapt(t, raw) {
    if (raw > .2) return;
    acc += raw; n++;
    if (t < checkAt || n < 30) return;
    const avg = acc / n; acc = 0; n = 0; checkAt = t + 2;
    let next = pr;
    if (avg > 1 / 40 && pr > minPR) { ceil = pr - .05; next = Math.max(minPR, pr - (avg > 1 / 25 ? .3 : .15)); }
    else if (avg < 1 / 57 && pr < ceil) next = Math.min(ceil, pr + .1);
    if (Math.abs(next - pr) < .01) return;
    pr = next; renderer.setPixelRatio(pr); composer.setPixelRatio(pr); resize();
  }
  const T0 = performance.now(); let last = 0, raf = 0;
  function loop() {
    raf = requestAnimationFrame(loop);
    const t = (performance.now() - T0) / 1000, raw = t - last, dt = Math.min(.05, raw); last = t;
    adapt(t, raw);
    mouse.sx = damp(mouse.sx, mouse.x, 4, dt); mouse.sy = damp(mouse.sy, mouse.y, 4, dt);
    film.uniforms.uTime.value = t; film.uniforms.uFlash.value *= .9;
    for (const f of frames) f({ t, dt, mouse });
    composer.render(dt);
  }
  return {
    renderer, scene, camera, composer, mouse, get pixelRatio() { return pr; },
    onFrame: f => frames.push(f), onResize: f => resizes.push(f),
    // (stopped while another scene has the screen; start again resumes it)
    start() { if (raf) return; resize(); loop(); },
    stop() { cancelAnimationFrame(raf); raf = 0; },
    flash(v) { film.uniforms.uFlash.value = Math.max(film.uniforms.uFlash.value, v); },
  };
}

/**
 * Mounts the building on `canvas`.
 * on: { ready(), active(i), progress(0..1), label(text,x,y), fade(bool), lightbox(url, caption?), enterSet(), tour(mode), hall({open,i,n,role,focus,text,arrived} | null) }
 */
export function createBuildingScene(canvas, { assetBase = '/building', imgBase = '/experience/sites/img', logoUrl = '/logo.png', startRoom = '', fontsReady = Promise.resolve(), debug = false, on = {} } = {}) {
let disposed = false;
const cleanups = [];
const listen = (t, ev, fn, o) => { t.addEventListener(ev, fn, o); cleanups.push(() => t.removeEventListener(ev, fn, o)); };
const timers = new Set();
const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); if (!disposed) fn(); }, ms); timers.add(id); return id; };

const app = createApp(canvas, { fov: 42, bloom: [.5, .5, 1.0], grain: .012, vignette: .55, dpr: 1.5 }, listen);
const { scene, camera: cam, renderer } = app;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true; renderer.shadowMap.type = LOW ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
scene.background = new THREE.Color(0x020203);
scene.fog = new THREE.FogExp2(0x0c0d0f, .02);
cam.far = 500; cam.updateProjectionMatrix();
const V3 = THREE.Vector3;

/* ---------------- rooms ---------------- */
const W = 28;
const ZONES = [
  { id:'home', name:'Home', H:12, back:18, fog:[0x0d0e10,.018],
    // pulled back and tilted up so the oculus in the ceiling is in frame with the galaxy screen and the man
    cam:{ox:-1.6,oy:1.3,oz:16,lx:-1.4,ly:6.6,lz:-8}, k:'Vision Division Studios',
    h:'A building for <em>sound</em> you can see.', p:'Music videos, live visuals and films, from the first idea to the final grade.' },
  { id:'mission', name:'Mission', H:15, back:15, fog:[0x0e0e0f,.017],
    cam:{ox:0,oy:1.7,oz:11.5,lx:1,ly:4.4,lz:-8}, k:'02 · Our mission',
    h:'Every track <em>deserves</em> a world.', p:'We treat a song like architecture: a space with weight, light and silence that you can walk into.' },
  { id:'vision', name:'Vision', H:16, back:20, fog:[0x0c0c0d,.016],
    cam:{ox:0,oy:1.35,oz:12,lx:1,ly:5,lz:-9}, k:'03 · Vision',
    h:'Fewer cuts. <em>Longer</em> looks.', p:'Concrete, light and air. Frames that hold still long enough for the music to land.' },
  { id:'projects', name:'Projects', H:10, back:15, fog:[0x0b1016,.02],
    cam:{ox:0,oy:2.1,oz:10.5,lx:.8,ly:2.7,lz:-8}, k:'04 · Our projects',
    h:'Step onto <em>the set.</em>', p:'Eight worlds built for eight artists. Walk through the door under the ring light to see them live.', set:true },
  { id:'about', name:'About', H:10, back:12, fog:[0x0d0d0e,.019],
    cam:{ox:0,oy:1.9,oz:10,lx:.4,ly:2.8,lz:-14}, k:'05 · About us',
    h:'One room, <em>every</em> craft.', p:'Directors, cinematographers, set builders, VFX artists and colourists under one roof. Small crew, no hand-offs.' },
  { id:'gallery', name:'Gallery', H:9, back:13, fog:[0x0e0e0f,.019],
    cam:{ox:-.5,oy:1.9,oz:10.5,lx:1.2,ly:3,lz:-8}, k:'06 · Gallery',
    h:'From the <em>floor.</em>', p:'Stills and behind-the-scenes frames from recent shoots. Click a screen to look closer.' },
  { id:'contact', name:'Contact', H:12, back:0, fog:[0x15171b,.011],
    cam:{ox:-.5,oy:1.8,oz:10.5,lx:2,ly:3.3,lz:-14}, k:'07 · Contact us',
    h:'Bring us <em>the track.</em>', p:'Tell us about the song, the date and the feeling. We answer within two working days.', contact:true },
];
ZONES.forEach((z, i) => { z.cx = i * W; z.stop = z.cx - 2; });
ZONES[4].stop = ZONES[4].cx - 2.6;
ZONES[6].stop = ZONES[6].cx + 1; // Contact: he stands left of the wall, clear of the copy panel
const X0 = -12, X1 = ZONES.at(-1).cx + 6;
const zoneF = x => clamp((x + W / 2) / W - .5, 0, ZONES.length - 1);

/* ---------------- materials ---------------- */
const CONC_V = ['#include <common>', '#include <common>\nvarying vec3 vW; varying vec3 vWN;'];
const CONC_V2 = ['#include <project_vertex>', '#include <project_vertex>\n vW=(modelMatrix*vec4(transformed,1.)).xyz; vWN=normalize(mat3(modelMatrix)*objectNormal);'];
function concreteMat(color, rough = .85, floor = false) {
  const m = new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0, transparent: floor, opacity: 1 });
  m.onBeforeCompile = s => {
    s.vertexShader = s.vertexShader.replace(...CONC_V).replace(...CONC_V2);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vW; varying vec3 vWN;\n' + GLSL.noise)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 an=abs(vWN); bool flr=an.y>.6;
        vec2 q = flr ? vW.xz : (an.x>an.z ? vW.zy : vW.xy);
        // broad, soft mottling only: no fine speckle layer (it aliased into crawling dots at a distance)
        float n = fbm(q*.9)*.7 + noise(q*3.1)*.3;
        vec2 cell = flr ? vec2(4.,4.) : vec2(2.4,1.2);
        vec2 g = fract(q/cell); vec2 dd = min(g,1.-g)*cell;
        float seam = 1.-smoothstep(.0,.02,min(dd.x,dd.y));
        vec2 tc = (fract(q/(cell*.5))-.5)*cell*.5;
        float tie = flr ? 0. : 1.-smoothstep(.022,.036,length(tc));
        float stain = flr ? 0. : smoothstep(.55,.9,fbm(vec2(q.x*.6,q.y*.12)))*.16;
        diffuseColor.rgb *= (.74+n*.4)*(1.-seam*.45)*(1.-tie*.6)*(1.-stain);
        ${floor ? 'diffuseColor.a = clamp(.66+n*.34-seam*.2,0.,1.);' : ''}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n roughnessFactor = clamp(roughnessFactor+(n-.5)*.15,.05,1.);');
  };
  m.customProgramCacheKey = () => 'conc' + (floor ? 'F' : 'W');
  return m;
}
const M = {
  wall: concreteMat(0x8c8b88), dark: concreteMat(0x5d5c5a), ceil: concreteMat(0x6f6e6b),
  floor: concreteMat(0x63625e, .55, true),
  metal: new THREE.MeshStandardMaterial({ color: 0xb9bcc0, metalness: .9, roughness: .32 }),
  black: new THREE.MeshStandardMaterial({ color: 0x0a0a0b, roughness: .5 }),
};
const glow = (r, g, b) => new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g, b), fog: false });

function box(w, h, d, x, y, z, mat = M.wall, ry = 0, rz = 0, rx = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z); m.rotation.set(rx, ry, rz); m.receiveShadow = true; scene.add(m); return m;
}
// box by extents
function boxE(x0, x1, y0, y1, z0, z1, mat) { return box(x1 - x0, y1 - y0, z1 - z0, (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, mat); }

/* light shafts */
const shaftMats = [];
function shaft(x, y0, y1, z, rT, rB, sx, sz, color, s, rz = 0) {
  const mat = new THREE.ShaderMaterial({
    uniforms: { uC: { value: new THREE.Color(color) }, uS: { value: s }, uT: { value: 0 } },
    vertexShader: `varying vec2 vUv; varying vec3 vN, vV; void main(){ vUv=uv; vec4 mv=modelViewMatrix*vec4(position,1.); vV=-mv.xyz; vN=normalMatrix*normal; gl_Position=projectionMatrix*mv; }`,
    fragmentShader: `uniform vec3 uC; uniform float uS,uT; varying vec2 vUv; varying vec3 vN, vV; ${GLSL.noise}
      void main(){ float e=clamp(abs(dot(normalize(vN),normalize(vV))),0.,1.); float edge=pow(e,1.8);
        float h=clamp(vUv.y,0.,1.); float fall=mix(.15,1.,h*h);
        float n=.7+.3*noise(vec2(vUv.x*9.+uT*.15, vUv.y*2.5-uT*.08));
        gl_FragColor=vec4(clamp(uC*uS*edge*fall*n,0.,4.),1.); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
  });
  shaftMats.push(mat);
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rT, rB, y1 - y0, 40, 1, true), mat);
  m.scale.set(sx, 1, sz); m.position.set(x, (y0 + y1) / 2, z); m.rotation.z = rz; scene.add(m); return m;
}
function spot(x, y, z, tx, ty, tz, i, angle = .5, color = 0xffffff, pen = .7) {
  const l = new THREE.SpotLight(color, i, 0, angle, pen, 2); l.position.set(x, y, z); l.target.position.set(tx, ty, tz);
  scene.add(l, l.target); return l;
}
function point(x, y, z, i, color = 0xffffff, dist = 0) { const l = new THREE.PointLight(color, i, dist, 2); l.position.set(x, y, z); scene.add(l); return l; }

/* text signs */
const signs = [];
function sign(lines, o = {}) {
  // k: fixed world units per canvas px (instead of a fixed width w), so signs in different fonts share one scale;
  // anchor 'left': position is the sign's left edge, so a change of width (e.g. when the web font loads) doesn't shift it
  const { font = '300 120px Unbounded', w = 6, k = 0, anchor = 'center', color = '#e9e6df', lh = 1.12, align = 'center', op = .92, ls = '0px' } = o;
  const geo = new THREE.PlaneGeometry(1, 1); if (anchor === 'left') geo.translate(.5, 0, 0);
  const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, opacity: op }));
  m.userData.draw = () => {
    const c = document.createElement('canvas'), g = c.getContext('2d');
    const size = parseFloat(font.match(/(\d+)px/)[1]);
    g.font = font; g.letterSpacing = ls;
    const tw = Math.max(...lines.map(l => g.measureText(l).width));
    c.width = Math.ceil(tw + size * .5); c.height = Math.ceil(size * lh * lines.length + size * .4);
    g.font = font; g.letterSpacing = ls; g.fillStyle = color; g.textBaseline = 'middle'; g.textAlign = align;
    const x = align === 'center' ? c.width / 2 : size * .25;
    lines.forEach((l, i) => g.fillText(l, x, size * .2 + size * lh * (i + .5)));
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
    m.material.map?.dispose(); m.material.map = t; m.material.needsUpdate = true;
    const sw = k ? c.width * k : w;
    m.scale.set(sw, sw * c.height / c.width, 1);
  };
  m.userData.draw(); scene.add(m); signs.push(m); return m;
}

const texL = new THREE.TextureLoader();
const tex = url => { const t = texL.load(url); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; };
const hits = []; // interactive meshes

/* ---------------- floor: polished concrete over a mirror ---------------- */
const REFL = LOW ? .35 : .5; // mirror resolution as a fraction of the window (it sits under rough concrete)
const refl = new Reflector(new THREE.PlaneGeometry(420, 280), {
  textureWidth: Math.round(window.innerWidth * REFL), textureHeight: Math.round(window.innerHeight * REFL), color: 0x8f8f8f, clipBias: .003 });
refl.rotation.x = -Math.PI / 2; refl.position.set(80, 0, -110); scene.add(refl);
const floor = new THREE.Mesh(new THREE.PlaneGeometry(420, 280), M.floor);
floor.rotation.x = -Math.PI / 2; floor.position.set(80, .004, -110); floor.receiveShadow = true; scene.add(floor);
app.onResize(() => refl.getRenderTarget().setSize(Math.round(window.innerWidth * REFL), Math.round(window.innerHeight * REFL)));

scene.add(new THREE.HemisphereLight(0xc4c8d0, 0x17171a, .55));

/* boundaries between rooms: deep fins + a header beam you walk under */
for (let i = 0; i <= ZONES.length; i++) {
  const x = i * W - W / 2, a = ZONES[i - 1], b = ZONES[i];
  const H = Math.max(a ? a.H : 0, b ? b.H : 0), back = Math.max(a ? a.back : 0, b ? b.back : 0, 9);
  if (i === 0) { boxE(x - 1.4, x, 0, H + .8, -back - 1, 3.4, M.dark); continue; }
  if (i === ZONES.length) { boxE(x, x + 1.4, 0, H + .8, -9, 3.4, M.dark); continue; }
  boxE(x - .7, x + .7, 0, H + .8, -back - 1, -2.4, M.dark);
  boxE(x - .7, x + .7, H - 2.6, H + .8, -2.4, 3.4, M.dark);
}
const ceilingFlat = (z, x0, x1, zf = 3.4, zb = -z.back - 1) => boxE(z.cx + x0, z.cx + x1, z.H, z.H + .8, zb, zf, M.ceil);
const backWall = z => boxE(z.cx - 14, z.cx + 14, 0, z.H + .8, -z.back - 1, -z.back, M.wall);
function ceilingWithHole(z, holeFn) {
  const s = new THREE.Shape(); s.moveTo(-14, -3.4); s.lineTo(14, -3.4); s.lineTo(14, z.back + 1); s.lineTo(-14, z.back + 1); s.closePath();
  const h = new THREE.Path(); holeFn(h); s.holes.push(h);
  const g = new THREE.ExtrudeGeometry(s, { depth: .8, bevelEnabled: false, curveSegments: 64 }); g.rotateX(-Math.PI / 2);
  const m = new THREE.Mesh(g, M.ceil); m.position.set(z.cx, z.H, 0); m.receiveShadow = true; scene.add(m); return m;
}
const skyDisc = (x, y, z, rx, rz, c = 2.6) => { const m = new THREE.Mesh(new THREE.CircleGeometry(1, 64).rotateX(Math.PI / 2), glow(c, c * 1.02, c * 1.08)); m.scale.set(rx, 1, rz); m.position.set(x, y, z); scene.add(m); return m; };

/* The loading view's galaxy as a real 3D volume: a two-armed spiral of stars with a warm bulge and a field of
   foreground stars, laid out to match the Home screen's shader exactly (same 0.42 rad tilt, same 2.05 inclination,
   same arm pitch and turning rate). Built in units of the screen's height; uFlat squashes it onto the screen plane
   so it melts into the flat galaxy as the camera pulls back. uIn gathers it in from scattered dust on load. */
function galaxy3D() {
  const N = LOW ? 14000 : 38000;
  const pos = new Float32Array(N * 3), col = new Float32Array(N * 3), sz = new Float32Array(N), rr = new Float32Array(N), kind = new Float32Array(N);
  const g = () => { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  const rad = () => { let r; do r = -(Math.log(Math.random() + 1e-6) + Math.log(Math.random() + 1e-6)) / 2.7; while (r > 1.15); return r; };
  const cool0 = [.26, .33, .5], cool1 = [.78, .8, .88], warm = [1, .94, .86];
  for (let i = 0; i < N; i++) {
    const roll = Math.random(); let x, y, z, c, s = .7 + Math.random() * .8, b = .45 + Math.random() * .55;
    if (roll < .8) {
      // disc: most stars trace the two arms (a = 2.6·ln r + π/4 + kπ, as in the shader), the rest fill in between
      const r = rad(), arm = roll < .62;
      const a = arm ? 2.6 * Math.log(r + .02) + Math.PI / 4 + (i % 2) * Math.PI + g() * (.16 + .22 * r) : Math.random() * Math.PI * 2;
      const rj = r * (1 + g() * .05);
      x = Math.cos(a) * rj; z = Math.sin(a) * rj; y = g() * .014 * (1 + 2 * r);
      const k = Math.min(1, Math.exp(-r * 3.2) * 1.6);
      c = cool0.map((v, j) => v + (cool1[j] - v) * k);
      if (arm && Math.random() < .05) { c = [.85, .9, 1.15]; s = 2 + Math.random() * 1.4; b = 1; } // young blue-white stars
      if (!arm) b *= .55;
    } else if (roll < .9) {
      // the bulge: a warm, slightly flattened ball at the core
      x = g() * .06; y = g() * .04; z = g() * .06; c = warm; s = 1 + Math.random() * 1.2; b = .7 + Math.random() * .3;
    } else {
      // foreground / background field stars across the whole frame (kind 1: not part of the spinning disc)
      x = (Math.random() * 2 - 1) * .95; y = (Math.random() * 2 - 1) * .55; z = (Math.random() * 2 - 1) * .9;
      c = [.95, .97, 1]; s = .6 + Math.random() * 1.1; b = .3 + Math.random() * .6; kind[i] = 1;
    }
    pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z;
    col[i * 3] = c[0] * b; col[i * 3 + 1] = c[1] * b; col[i * 3 + 2] = c[2] * b;
    sz[i] = s; rr[i] = Math.random();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('aCol', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('aSz', new THREE.BufferAttribute(sz, 1)); geo.setAttribute('aR', new THREE.BufferAttribute(rr, 1));
  geo.setAttribute('aK', new THREE.BufferAttribute(kind, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uT: { value: 0 }, uFlat: { value: 0 }, uOp: { value: 1 }, uIn: { value: 0 }, uPR: { value: 1 }, uSize: { value: LOW ? 24 : 19 } },
    vertexShader: `uniform float uT,uFlat,uOp,uIn,uPR,uSize; attribute vec3 aCol; attribute float aSz,aR,aK;
      varying vec3 vC; varying float vA;
      void main(){
        vec3 d=position, L;
        if(aK<.5){
          float an=-uT*.0063, c=cos(an), s=sin(an);
          vec2 uw=vec2(c*d.x-s*d.z, s*d.x+c*d.z);
          const float CI=.4878, SI=.8730;                     // inclination: cos i = 1 / 2.05
          L=vec3(uw.x, uw.y*CI-d.y*SI, uw.y*SI+d.y*CI);
          L.xy=mat2(.9131,.4078,-.4078,.9131)*L.xy+vec2(.06,.02); // the screen's 0.42 rad tilt and offset
        } else L=d;
        L.z*=.6*(1.-uFlat);
        float e=uIn*uIn*(3.-2.*uIn);
        L.xy*=mix(1.9+aR*.8,1.,e); L.z+=(1.-e)*(aR-.5)*1.4;  // gathers in from scattered dust
        L.xy+=vec2(sin(uT*.7+aR*40.),cos(uT*.6+aR*30.))*.0015;
        vec4 mv=modelViewMatrix*vec4(L,1.);
        gl_PointSize=clamp(aSz*uSize*uPR/max(.5,-mv.z),uPR*.8,6.*uPR);
        float tw=.72+.28*sin(uT*(1.+aR*3.)+aR*60.);
        vC=aCol; vA=tw*uOp*smoothstep(0.,.6,e+aR*.25);
        gl_Position=projectionMatrix*mv; }`,
    fragmentShader: `varying vec3 vC; varying float vA;
      void main(){ vec2 p=gl_PointCoord-.5; float r=dot(p,p); if(r>.25) discard;
        float f=exp(-r*14.); gl_FragColor=vec4(vC*1.6,vA*f); }`,
    transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, fog: false,
  });
  const pts = new THREE.Points(geo, mat); pts.frustumCulled = false; pts.renderOrder = 10;
  return pts;
}

/* ===== 01 HOME: oculus + galaxy wall ===== */
const GAL = { x: 0, y: 4.7, z: 0, w: 16, h: 9 }; let homeShaft = null;
// oculus iris: o = how open it is now, t = where it is heading (0 closed … 1 open)
const IRIS = { o: 1, t: 1, lux: 1400, mat: null, mesh: null, spot: null };
{
  const z = ZONES[0], cx = z.cx;
  ceilingWithHole(z, h => h.absellipse(-4, 7, 5.6, 3.6, 0, Math.PI * 2, true));
  skyDisc(cx - 4, z.H + 1.4, -7, 5.8, 3.8);
  homeShaft = shaft(cx - 4, 0, z.H, -7, 1, 1.12, 5.4, 3.5, 0xdfe6ff, .13);
  IRIS.spot = spot(cx - 4, z.H + 4, -7, cx - 4, 0, -6, IRIS.lux, .48, 0xeef2ff, .55);
  // planetarium-style iris shutter inside the oculus: drag down on the light to close it, up to open
  IRIS.mat = new THREE.ShaderMaterial({
    uniforms: { uOpen: { value: 1 }, uT: { value: 0 } }, side: THREE.DoubleSide, fog: false,
    vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `uniform float uOpen; varying vec2 vUv;
      const float N=9., PI=3.14159265;
      float hash(float n){ return fract(sin(n*127.1)*43758.5453); }
      void main(){
        vec2 p=vUv*2.-1.; float r=length(p)+1e-4;
        float seg=2.*PI/N, rot=(1.-uOpen)*1.25;
        float ang=atan(p.y,p.x)+rot+PI;
        // aperture = a 9-sided opening whose inradius grows with uOpen
        float q=r*cos(mod(ang,seg)-seg*.5), a=uOpen*1.06;
        if(q<a) discard;
        // curved blades: index + seam lines that sweep from the opening to the rim
        float s=ang/seg+(r-a)*.9; float id=floor(s), f=fract(s);
        float seam=smoothstep(.0,.035,f)*smoothstep(1.,.965,f);
        vec3 c=vec3(.06,.063,.07)*(.8+.4*hash(id))*(.5+.5*seam);
        c*=.7+.3*smoothstep(1.,.86,r);                       // darker frame at the rim
        c+=vec3(.95,.97,1.)*exp(-(q-a)*22.)*1.6*step(.003,uOpen); // light leaking round the opening
        gl_FragColor=vec4(clamp(c,0.,3.),1.); }`,
  });
  shaftMats.push(IRIS.mat);
  IRIS.mesh = new THREE.Mesh(new THREE.CircleGeometry(1, 96).rotateX(Math.PI / 2), IRIS.mat);
  IRIS.mesh.scale.set(5.65, 1, 3.65); IRIS.mesh.position.set(cx - 4, z.H + .3, -7);
  IRIS.mesh.userData = { kind: 'oculus', label: 'Drag down to close the sky' };
  scene.add(IRIS.mesh); hits.push(IRIS.mesh);
  backWall(z);
  // galaxy screen
  const gal = new THREE.ShaderMaterial({
    uniforms: { uT: { value: 0 } }, fog: false,
    vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `uniform float uT; varying vec2 vUv; ${GLSL.noise}
      mat2 rot(float a){ float c=cos(a), s=sin(a); return mat2(c,-s,s,c); }
      float stars(vec2 uv, float sc, float thr, float sd, float sz){
        vec2 sp=uv*sc, id=floor(sp), f=fract(sp)-.5; float h=hash(id+sd);
        vec2 o=(vec2(hash(id+sd+1.7),hash(id+sd+5.3))-.5)*.6;
        float tw=.65+.35*sin(uT*(1.+h*3.)+h*80.);
        return step(thr,h)*smoothstep(sz,0.,length(f-o))*tw*(.4+.6*fract(h*37.)); }
      void main(){
        vec2 p=(vUv-.5)*vec2(16./9.,1.); float t=uT*.018;
        // inclined spiral disc, slowly turning
        vec2 q=rot(.42)*(p-vec2(.06,.02)); q.y*=2.05; q+=1e-4;
        float r=length(q), a=atan(q.y,q.x)+t*.35;
        float lr=log(r+.02);
        float warp=fbm(q*2.6+vec2(cos(a*2.-lr*3.),sin(a*2.-lr*3.))*.6);
        float arm=pow(.5+.5*sin(2.*a-lr*5.2+warp*2.6),2.6);
        float disc=exp(-r*2.7);
        float n=fbm(rot(lr*1.6)*q*5.+t);
        float neb=disc*(.22+arm*1.15)*(.45+.9*n);
        float dust=smoothstep(.48,.78,fbm(rot(lr*2.2)*q*9.+3.1))*smoothstep(.02,.18,r)*disc;
        neb*=1.-dust*.85;
        float core=exp(-r*22.)*1.9+exp(-r*7.)*.55;
        vec3 c=vec3(.004,.005,.009);
        float cl=fbm(p*1.7+7.)*fbm(p*.9-3.);
        c+=vec3(.05,.06,.085)*pow(cl,1.6)*1.6;                                       // faint outer clouds
        c+=neb*mix(vec3(.26,.33,.5),vec3(.78,.8,.88),clamp(core*1.4+arm*.25,0.,1.)); // arms, cool blue-grey
        c+=core*vec3(1.,.94,.86);                                                    // warm bright core
        float dens=.6+disc*2.5;
        c+=vec3(.95,.97,1.)*(stars(vUv*vec2(16./9.,1.),260.,1.-.012*dens,0.,.22)
           +stars(vUv*vec2(16./9.,1.),130.,.992,9.,.18)*1.4+stars(vUv*vec2(16./9.,1.),55.,.985,21.,.11)*2.2);
        gl_FragColor=vec4(clamp(c,0.,3.),1.); }`,
  });
  shaftMats.push(gal); GAL.mat = gal;
  // the screen itself draws a copy that can be dimmed while the 3D galaxy floats in front of it (loading view)
  const screenMat = gal.clone(); screenMat.uniforms.uDim = { value: .32 };
  screenMat.fragmentShader = gal.fragmentShader.replace('uniform float uT;', 'uniform float uT, uDim;')
    .replace('gl_FragColor=vec4(clamp(c,0.,3.),1.);', 'gl_FragColor=vec4(clamp(c,0.,3.)*uDim,1.);');
  shaftMats.push(screenMat); GAL.screen = screenMat;
  // once the intro has landed, the screen cross-fades (uMix) from the galaxy to the "coming soon" reel. The video is
  // uploaded raw (no colour space) and decoded sRGB → linear here, like the LED walls, to match the galaxy's output
  const v = document.createElement('video');
  Object.assign(v, { src: `${assetBase}/videos/home-coming-soon.mp4`, muted: true, defaultMuted: true, loop: true, playsInline: true, preload: 'none', crossOrigin: 'anonymous' });
  v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
  const vt = new THREE.VideoTexture(v);
  Object.assign(screenMat.uniforms, { uVid: { value: vt }, uMix: { value: 0 } });
  screenMat.fragmentShader = screenMat.fragmentShader.replace('uniform float uT, uDim;', 'uniform float uT, uDim, uMix; uniform sampler2D uVid;')
    .replace('gl_FragColor=vec4(clamp(c,0.,3.)*uDim,1.);', `
        vec3 vc=texture2D(uVid,vUv).rgb; vc=mix(pow(vc*.9478672986+.0521327014,vec3(2.4)),vc*.0773993808,vec3(lessThanEqual(vc,vec3(.04045))));
        gl_FragColor=vec4(mix(clamp(c,0.,3.),vc*1.5,uMix)*uDim,1.);`);
  GAL.vid = { v, playing: false };
  const gm = new THREE.Mesh(new THREE.PlaneGeometry(GAL.w, GAL.h), screenMat); GAL.x = cx - 6; GAL.z = -z.back + .02; gm.position.set(GAL.x, GAL.y, GAL.z); scene.add(gm);
  GAL.pts = galaxy3D(); GAL.pts.position.set(GAL.x, GAL.y, GAL.z + .05); GAL.pts.scale.setScalar(GAL.h); scene.add(GAL.pts);
  // "coming soon" across the lower third of the screen, faded in with the reel
  GAL.soon = sign(['COMING SOON'], { font: '500 90px IBM Plex Mono', w: 5.6, ls: '18px', color: '#FFD9A0', op: 0 });
  GAL.soon.position.set(GAL.x, GAL.y - GAL.h * .3, GAL.z + .04); GAL.soon.visible = false;
  boxE(cx - 14.2, cx + 2.2, 9.2, 9.5, -z.back, -z.back + .3, M.black);
  point(cx - 6, 4, -12, 18, 0x8293bd, 18);
  // freestanding wall with the name
  box(9, z.H, 1.2, cx + 8.6, z.H / 2, -12, M.wall);
  // studio logo carved into the name wall: the logo's alpha is used as a recess mask over the same
  // world-space concrete as the wall, with bevelled edges (normals from the mask gradient) and a lip shadow
  const LOGO = { x: cx + 8.6, y: 6.1, s: 7.5 };
  const logoMat = concreteMat(0x8c8b88);
  logoMat.transparent = true; logoMat.depthWrite = false;
  logoMat.polygonOffset = true; logoMat.polygonOffsetFactor = -2; logoMat.polygonOffsetUnits = -2;
  const concCompile = logoMat.onBeforeCompile, logoTex = tex(logoUrl);
  logoMat.onBeforeCompile = s => {
    concCompile(s);
    s.uniforms.uMask = { value: logoTex };
    s.uniforms.uLC = { value: new THREE.Vector2(LOGO.x, LOGO.y) };
    s.uniforms.uLS = { value: LOGO.s };
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D uMask; uniform vec2 uLC; uniform float uLS;
        float lmA(vec2 p){ return texture2D(uMask,p).a; }
        float lmB(vec2 p){ const float r=.0016;
          return (lmA(p)*2.+lmA(p+vec2(r,r))+lmA(p+vec2(-r,r))+lmA(p+vec2(r,-r))+lmA(p+vec2(-r,-r)))/6.; }`)
      .replace('#include <alphamap_fragment>', `#include <alphamap_fragment>
        vec2 luv=(vW.xy-uLC)/uLS+.5;
        float lm=lmA(luv); if(lm<.004) discard;
        float lb=lmB(luv);
        // shadow thrown into the recess by the lip on the light side (upper left)
        vec2 lDir=normalize(vec2(-.55,.85)); float lsh=0.;
        for(int k=1;k<=4;k++){ float fk=float(k); lsh=max(lsh,(1.-lmA(luv+lDir*.0024*fk))*(1.-fk*.12)); }
        diffuseColor.rgb*=(1.-.16*lb)*(1.-.72*lsh);
        diffuseColor.a=smoothstep(.15,.5,lm);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        { const float e=.0013, dep=.06;
          float gx=(lmB(luv+vec2(e,0.))-lmB(luv-vec2(e,0.)))/(2.*e);
          float gy=(lmB(luv+vec2(0.,e))-lmB(luv-vec2(0.,e)))/(2.*e);
          vec3 nW=normalize(vec3(clamp(dep*gx/uLS,-2.,2.),clamp(dep*gy/uLS,-2.,2.),1.));
          normal=normalize((viewMatrix*vec4(nW,0.)).xyz); }`);
  };
  logoMat.customProgramCacheKey = () => 'concLogo';
  const logo = new THREE.Mesh(new THREE.PlaneGeometry(LOGO.s, LOGO.s), logoMat);
  logo.position.set(LOGO.x, LOGO.y, -11.395); logo.receiveShadow = true; scene.add(logo);
  // raking light grazing down the wall so the carved edges read
  spot(cx + 5.4, 11.6, -4.5, LOGO.x + .4, 4.4, -11.4, 520, .5, 0xfff0dc, 1);
  point(cx + 6, 3, -6, 22, 0xfff1dc, 16);
}

/* ===== 02 MISSION: cantilevered slabs + slit skylights ===== */
{
  const z = ZONES[1], cx = z.cx;
  ceilingFlat(z, -14, -3.8); ceilingFlat(z, -2.3, 5.4); ceilingFlat(z, 6.5, 14);
  const strip = (x, w) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, z.back + 4).rotateX(Math.PI / 2), glow(2.4, 2.45, 2.6)); m.position.set(cx + x, z.H + 1.2, -z.back / 2 + 1); scene.add(m); };
  strip(-3.05, 1.5); strip(5.95, 1.1);
  shaft(cx - 2.6, 0, z.H, -5.5, 1, 1.25, .75, 8.5, 0xe8eeff, .13, -.06);
  shaft(cx + 6.4, 0, z.H, -6.5, 1, 1.2, .55, 8, 0xffe2b8, .11, -.05);
  spot(cx - 3.4, z.H + 3, -5.5, cx - 1.8, 0, -4, 1500, .32, 0xeef2ff, .6);
  spot(cx + 5.8, z.H + 3, -6.5, cx + 7, 0, -5, 1100, .3, 0xffdcae, .6);
  backWall(z);
  box(12, 1.6, 8.5, cx - 6.5, 9.4, -9.5, M.wall, .08);
  box(9, 1.3, 6, cx + 3.5, 6.2, -10.5, M.wall, -.05);
  box(7, 1.1, 9, cx + .2, 12.6, -7.5, M.wall, .12);
  box(1.2, z.H, 8, cx + 10, z.H / 2, -8.5, M.wall);
  box(9, 16, 1, cx - 10, 6, -6.5, M.dark, .55, .32);
  box(5, .9, 4, cx + 9.5, 3.2, -6.4, M.wall);
  const s = sign(['Our mission'], { font: '300 120px Inter Tight', w: 4.2 }); s.position.set(cx - 1.5, 3.4, -z.back + .03);
  point(cx + 1, 3, -6, 16, 0xfff1dc, 16);
}

/* ===== 03 VISION: spiral ramps around a round stage ===== */
function sweep(r0, r1, a0, a1, y0, y1, th, cz, cx, N = 96) {
  const pos = [], idx = [];
  const P = (r, a, y) => [cx + r * Math.cos(a), y, cz + r * Math.sin(a)];
  const sides = [[r0, 0, r1, 0], [r1, 0, r1, -th], [r1, -th, r0, -th], [r0, -th, r0, 0]];
  for (const [ra, ya, rb, yb] of sides) {
    const base = pos.length / 3;
    for (let i = 0; i <= N; i++) {
      const t = i / N, a = lerp(a0, a1, t), y = lerp(y0, y1, t);
      pos.push(...P(ra, a, y + ya), ...P(rb, a, y + yb));
    }
    for (let i = 0; i < N; i++) { const k = base + i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  const m = new THREE.Mesh(g, M.wall); m.material.side = THREE.FrontSide; m.receiveShadow = true;
  const dm = new THREE.Mesh(g, M.wall.clone()); dm.material.side = THREE.BackSide; dm.material.onBeforeCompile = M.wall.onBeforeCompile; dm.material.customProgramCacheKey = () => 'concB';
  scene.add(m, dm); return m;
}
{
  const z = ZONES[2], cx = z.cx, cz = -9;
  ceilingWithHole(z, h => h.absarc(0, 9, 5, 0, Math.PI * 2, true));
  skyDisc(cx, z.H + 1.4, cz, 5.2, 5.2);
  shaft(cx, 0, z.H, cz, 5, 5.5, 1, 1, 0xe2e8ff, .12);
  spot(cx, z.H + 4, cz, cx, 0, cz, 1700, .38, 0xeef2ff, .5);
  backWall(z);
  const c1 = new THREE.Mesh(new THREE.CylinderGeometry(6.4, 6.4, .45, 96), M.wall); c1.position.set(cx, .225, cz);
  const c2 = new THREE.Mesh(new THREE.CylinderGeometry(4.6, 4.6, .45, 96), M.wall); c2.position.set(cx, .675, cz);
  c1.receiveShadow = c2.receiveShadow = true; scene.add(c1, c2);
  sweep(7.2, 9.6, Math.PI * .98, Math.PI * 2.02, 1.2, 5.8, .75, cz, cx);
  sweep(7, 10.2, Math.PI * 1.02, Math.PI * 1.98, 9.6, 9.6, 1.1, cz, cx);
  sweep(6.6, 10.6, Math.PI * .9, Math.PI * 2.1, 13.4, 13.4, 1.4, cz, cx);
  box(1.4, z.H, 1.4, cx - 9.2, z.H / 2, cz - 3.5, M.dark);
  box(1.4, z.H, 1.4, cx + 9.2, z.H / 2, cz - 3.5, M.dark);
  const s = sign(['VISION'], { font: '300 120px Inter Tight', w: 3.6, ls: '8px' }); s.position.set(cx, 7.4, -z.back + .03);
  point(cx, 2.5, -3, 12, 0xfff1dc, 14);
}

/* ===== 04 PROJECTS: ring light, LED walls, the door to the set ===== */
// LED walls on the back wall, left to right (x = centre offset from the door). Sample reels for now: drop the
// real ones into public/building/videos (mp4/H.264, 16:9, muted is fine) and swap the src / title / artist here.
const LED_REELS = [
  { x: -10.6, src: `${assetBase}/videos/led-left-outer.mp4`, title: 'Arrival', artist: 'The Quiet Hours' },
  { x: -5.7, src: `${assetBase}/videos/led-left.mp4`, title: 'Event Horizon', artist: 'Mira Vale' },
  { x: 5.7, src: `${assetBase}/videos/led-right.mp4`, title: 'Low Tide', artist: 'Juno & The Wire' },
  { x: 10.6, src: `${assetBase}/videos/led-right-outer.mp4`, title: 'Monolith', artist: 'Kasso' },
];
const leds = [];
let ringMat, doorMat;
{
  const z = ZONES[3], cx = z.cx;
  ceilingFlat(z, -14, 14);
  const bz = -z.back;
  boxE(cx - 14, cx - 2.6, 0, z.H + .8, bz - 1, bz, M.wall); boxE(cx + 2.6, cx + 14, 0, z.H + .8, bz - 1, bz, M.wall);
  boxE(cx - 2.6, cx + 2.6, 5.4, z.H + .8, bz - 1, bz, M.wall);
  boxE(cx - 2.6, cx + 2.6, 0, 5.4, bz - 6, bz - 5.6, M.wall);
  boxE(cx - 3, cx - 2.6, 0, 5.4, bz - 6, bz, M.dark); boxE(cx + 2.6, cx + 3, 0, 5.4, bz - 6, bz, M.dark);
  doorMat = glow(1.1, .85, .58);
  const door = new THREE.Mesh(new THREE.PlaneGeometry(5.2, 5.4), doorMat); door.position.set(cx, 2.7, bz - 5.55); scene.add(door);
  door.userData = { kind: 'set', label: 'Enter the set →' }; hits.push(door);
  point(cx, 2.4, bz - 2, 40, 0xffd9a0, 18);
  const s1 = sign(['our projects'], { font: '300 120px Inter Tight', w: 3.6 }); s1.position.set(cx, 6.45, bz + .03);
  const s2 = sign(['THE SET  →'], { font: '500 90px IBM Plex Mono', w: 1.5, ls: '8px', color: '#FFD9A0' }); s2.position.set(cx, 5.72, bz + .03);
  ringMat = glow(3, 3.25, 3.7);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(4, .07, 16, 160), ringMat); ring.rotation.x = Math.PI / 2; ring.position.set(cx, 6.4, -6); scene.add(ring);
  shaft(cx, 0, 6.4, -6, 4, 4.7, 1, 1, 0xbcd6ff, .05);
  point(cx, 5.6, -6, 55, 0xbcd4ff, 22);
  // LED walls either side of the door: each loops its reel (muted, so browsers allow autoplay)
  LED_REELS.forEach(r => {
    const x = cx + r.x, y = 3.9, w = 4.4, h = w * 9 / 16, z = bz + .1;
    boxE(x - w / 2 - .14, x + w / 2 + .14, y - h / 2 - .14, y + h / 2 + .14, bz, z - .01, M.black);
    const v = document.createElement('video');
    Object.assign(v, { src: r.src, muted: true, defaultMuted: true, loop: true, playsInline: true, preload: 'none', crossOrigin: 'anonymous' });
    v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
    const vt = new THREE.VideoTexture(v); vt.colorSpace = THREE.SRGBColorSpace;
    const uOn = { value: 0 };
    const mat = new THREE.MeshBasicMaterial({ map: vt, color: new THREE.Color(1.3, 1.3, 1.3), fog: false });
    mat.onBeforeCompile = s => {
      s.uniforms.uOn = uOn; s.uniforms.uRes = { value: new THREE.Vector2(160, 90) };
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uOn; uniform vec2 uRes;')
        .replace('#include <map_fragment>', `
          // one sample per LED cell, drawn as a round diode; the grid melts into a flat average at a distance (no moire)
          vec2 lg = vMapUv * uRes, lf = fract(lg) - .5;
          vec4 sampledDiffuseColor = texture2D(map, (floor(lg) + .5) / uRes);
          #ifdef DECODE_VIDEO_TEXTURE
            sampledDiffuseColor = vec4(mix(pow(sampledDiffuseColor.rgb * 0.9478672986 + vec3(0.0521327014), vec3(2.4)), sampledDiffuseColor.rgb * 0.0773993808, vec3(lessThanEqual(sampledDiffuseColor.rgb, vec3(0.04045)))), sampledDiffuseColor.w);
          #endif
          float led = 1. - smoothstep(.3, .48, length(lf));
          led = mix(led, .62, clamp(length(fwidth(lg)) * 1.6 - .35, 0., 1.));
          diffuseColor.rgb *= mix(vec3(.02), sampledDiffuseColor.rgb, uOn) * (led * 1.45 + .04);`);
    };
    mat.customProgramCacheKey = () => 'led';
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat); scr.position.set(x, y, z); scene.add(scr);
    scr.userData = { kind: 'set', label: `${r.title} · ${r.artist}  ·  Enter the set →` }; hits.push(scr);
    const cap = sign([`▶  ${r.title.toUpperCase()}  ·  ${r.artist.toUpperCase()}`], { font: '500 70px IBM Plex Mono', k: .0019, ls: '6px', color: '#FFD9A0', op: .85 });
    cap.position.set(x, y + h / 2 + .4, bz + .03);
    leds.push({ v, uOn, playing: false });
  });
}

/* ===== 05 ABOUT: light-frame corridor into the crew lounge ===== */
const frameMats = [];
// [role, focus, what they do, photo]: one crew file each, in the order the display flips through them.
// photo is a file name in `${assetBase}/crew/` (null keeps the empty photo slot on the card until one is added). Any
// portrait works: a lit face on black, or a daylight shot (its background is keyed out; see crewWeights)
const CREW = [
  ['Director', 'Creative lead', 'Sets the vision for every film: the story, the look and the final cut. Every frame answers to it.', 'director.jpg'],
  ['Co-Director', 'Story & performance', 'Works with the artist and the camera on the day, turning the treatment into scenes that feel lived in.', 'co-director-1.png'],
  ['Co-Director', 'Image & light', 'Shapes how each world looks: lenses, light, colour and the grade, from the first test to the last frame.', null],
  ['Co-Director', 'Worlds & visuals', 'Builds the sets, live visuals and VFX that put the music in a space you can walk into.', null],
  ['Production Manager', 'Schedule & crew', 'Keeps budgets, locations, crew and call sheets in line, so the shoot day runs on time and on brief.', null],
];
// crew photos, loaded once: file name → HTMLImageElement (only stored once it has loaded)
const crewPhotos = {};
// the lounge at the end of the corridor: where he walks (x, z points), where the crew screen hangs, its live state
const ROOM = { mouth: [0, 0], door: [0, 0], stand: [0, 0], z0: 0, cx: 0, px: 0, py: 0, pz: 0, btnMat: null, holo: null,
  sofa: [0, 0], seatDx: 0, sx: 0, SZ: 0, sofaHit: null, lamp: null, steam: null, cup: null,
  light: null, win: null, mood: null, clock: null, rec: null, can: null, plant: null, drops: null, book: null, phone: null, zz: null,
  canSpot: [0, 0], plantSpot: [0, 0], plantYaw: 0, manHit: null, phoneX: 0,
  free: { x0: 0, x1: 0, z0: 0, z1: 0, boxes: [], circles: [] } };
// the lounge's mood dimmer settings (warm is how the room was designed; darkroom is a red safelight)
const MOODS = [
  { name: 'Warm', main: [0xffd6a8, 14], side: [0xffb978, 8], cove: [1.1, .7, .36], key: 0xf4f1ea, led: [1.6, 1.1, .6] },
  { name: 'Neutral', main: [0xf3f1ec, 13], side: [0xe9e6df, 7], cove: [1.05, 1, .92], key: 0xf6f6f6, led: [1.4, 1.4, 1.4] },
  { name: 'Darkroom', main: [0xff3018, 8], side: [0xff2010, 6], cove: [1.4, .06, .03], key: 0xff5a46, led: [1.8, .1, .05] },
];
// placeholder copy: the book's quotes and the phone's teasers
const QUOTES = [
  ['On every set', 'We don’t make videos. We build worlds a song can live in.'],
  ['Rule no. 1', 'Light first. Everything else follows.'],
  ['From the edit suite', 'Every frame is a decision.'],
];
const TEASERS = [
  ['New message', 'New music video dropping soon. Stay tuned.'],
  ['New message', 'Location scout confirmed: something big is coming.'],
  ['New message', 'Next season’s shoot calendar is filling up. Say hi on the Contact page.'],
];
/* lounge extras: a window with a day / dusk / night view, a mood dimmer, a wall clock, a plant and a watering can,
   a book and a phone on the coffee table, and a sideboard with a record player */
function loungeExtras({ cx, X_, B1, RH, SZ, tx, rb, cyl, hit }) {
  const xL = cx - X_, xR = cx + X_; // left / right wall inside faces
  // photograph, sideboard and deck centre along the right wall: its back section, between the plant in the corner and
  // the crew screen (which faces the sofa)
  const wz = B1 + 2.05;
  const wood2 = new THREE.MeshStandardMaterial({ color: 0x4a2f1f, roughness: .5 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x141416, roughness: .4, metalness: .2 });
  const mesh = (geo, mat, x, y, z, parent = scene) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = m.receiveShadow = true; parent.add(m); return m; };

  // a framed photograph over the sideboard, on the right wall
  const wy = 2.5, pw = 1.8, pht = 1.05;
  mesh(new THREE.BoxGeometry(.05, pht + .16, pw + .16), dark, xR - .035, wy, wz); // frame
  mesh(new THREE.BoxGeometry(.02, pht, pw), new THREE.MeshStandardMaterial({ color: 0xd9d2c6, roughness: .9 }), xR - .062, wy, wz); // mat
  const photo = mesh(new THREE.PlaneGeometry(pw - .12, pht - .12),
    new THREE.MeshBasicMaterial({ map: tex(`${imgBase}/ring-light.jpg`), color: new THREE.Color(.84, .82, .78) }), xR - .074, wy, wz);
  photo.rotation.y = -Math.PI / 2; photo.castShadow = photo.receiveShadow = false;
  photo.userData = { kind: 'photo', img: 'ring-light', label: 'Look closer', lounge: true }; hits.push(photo);

  // mood dimmer on the left wall, between the clock and the glass wall
  const dx = B1 + .55;
  rb(.03, .26, .16, xL + .02, 1.38, dx, new THREE.MeshStandardMaterial({ color: 0x2a2826, roughness: .5, metalness: .4 }), .012);
  const knob = cyl(.035, .035, .035, xL + .05, 1.34, dx, dark, 24); knob.rotation.z = Math.PI / 2;
  const tick = mesh(new THREE.BoxGeometry(.008, .026, .008), glow(1.4, 1.2, 1), 0, -.014, .014, knob); tick.rotation.z = -Math.PI / 2;
  const led = new THREE.Mesh(new THREE.SphereGeometry(.012, 12, 8), glow(1.6, 1.1, .6)); led.position.set(xL + .04, 1.45, dx); scene.add(led);
  const msign = sign(['MOOD'], { font: '500 90px IBM Plex Mono', w: .16, ls: '6px', color: '#FFD9A0' }); msign.position.set(xL + .07, 1.58, dx); msign.rotation.y = Math.PI / 2;
  ROOM.mood = { i: 0, knob, led: led.material, spinAxis: 'x', hit: hit(.12, .6, .5, xL + .08, 1.42, dx, 'mood', 'Mood: neutral') };

  // wall clock on the left wall, between the frame and the glass wall: keeps the visitor's own time
  const ckZ = B1 + 3.0;
  const ck = new THREE.Group(); ck.position.set(xL + .03, 3.0, ckZ); ck.rotation.y = Math.PI / 2; scene.add(ck);
  {
    const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d');
    g.fillStyle = '#151516'; g.beginPath(); g.arc(128, 128, 128, 0, Math.PI * 2); g.fill();
    for (let i = 0; i < 60; i++) {
      const a = i / 60 * Math.PI * 2, big = i % 5 === 0, r0 = big ? 96 : 108;
      g.strokeStyle = big ? '#FFD9A0' : 'rgba(255,217,160,.45)'; g.lineWidth = big ? 6 : 2;
      g.beginPath(); g.moveTo(128 + Math.sin(a) * r0, 128 - Math.cos(a) * r0); g.lineTo(128 + Math.sin(a) * 118, 128 - Math.cos(a) * 118); g.stroke();
    }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    mesh(new THREE.CircleGeometry(.31, 48), new THREE.MeshBasicMaterial({ map: t, color: new THREE.Color(.9, .9, .9) }), 0, 0, .005, ck);
  }
  mesh(new THREE.TorusGeometry(.315, .022, 12, 48), M.metal, 0, 0, .01, ck);
  const hand = (w, l, mat, z) => mesh(new THREE.BoxGeometry(w, l, .008).translate(0, l / 2 - .03, 0), mat, 0, 0, z, ck);
  const cream = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.1, 1.05, .98) });
  ROOM.clock = { h: hand(.024, .19, cream, .02), m: hand(.016, .27, cream, .03), s: hand(.006, .29, glow(1.6, 1.15, .6), .04), g: ck,
    hit: hit(.12, .75, .75, xL + .08, 3.0, ckZ, 'clock', 'What’s the time?') };
  mesh(new THREE.CylinderGeometry(.02, .02, .02, 16).rotateX(Math.PI / 2), M.metal, 0, 0, .045, ck);

  // sideboard under the photograph on the right wall, with a record player, a pair of small speakers and the watering can
  rb(.48, .64, 2.0, xR - .27, .43, wz, wood2, .03);
  [[-.92, .19], [.92, .19], [-.92, .36], [.92, .36]].forEach(([h, d]) => cyl(.02, .02, .11, xR - d, .055, wz + h, dark, 8));
  rb(.38, .07, .5, xR - .27, .785, wz + .35, dark, .015);
  const plat = new THREE.Group(); plat.position.set(xR - .27, .825, wz + .28); scene.add(plat);
  mesh(new THREE.CylinderGeometry(.16, .16, .012, 48), M.metal, 0, 0, 0, plat);
  mesh(new THREE.CylinderGeometry(.148, .148, .006, 48), new THREE.MeshStandardMaterial({ color: 0x0c0c0d, roughness: .25, metalness: .3 }), 0, .009, 0, plat);
  mesh(new THREE.CylinderGeometry(.05, .05, .007, 32), new THREE.MeshStandardMaterial({ color: 0xd19c45, roughness: .7 }), 0, .01, 0, plat);
  mesh(new THREE.BoxGeometry(.008, .002, .04), new THREE.MeshBasicMaterial({ color: 0xf3eee4 }), 0, .0145, .02, plat);
  const arm = new THREE.Group(); arm.position.set(xR - .4, .84, wz + .52); scene.add(arm);
  mesh(new THREE.CylinderGeometry(.018, .02, .05, 16), M.metal, 0, 0, 0, arm);
  mesh(new THREE.BoxGeometry(.24, .01, .01), M.metal, .12, .028, 0, arm);
  mesh(new THREE.BoxGeometry(.035, .012, .03), dark, .245, .022, 0, arm);
  [-.17, .8].forEach(h => {
    rb(.2, .3, .2, xR - .22, .9, wz + h, wood2, .02);
    const s1 = mesh(new THREE.CircleGeometry(.055, 24), dark, xR - .321, .94, wz + h), s2 = mesh(new THREE.CircleGeometry(.03, 20), dark, xR - .321, .82, wz + h);
    s1.rotation.y = s2.rotation.y = -Math.PI / 2;
  });
  ROOM.rec = { plat, arm, on: false, spin: 0, armK: 0, hit: hit(.45, .3, .6, xR - .27, .86, wz + .35, 'record', 'Play a record') };

  const can = new THREE.Group(), canM = new THREE.MeshStandardMaterial({ color: 0x5d7f73, roughness: .45, metalness: .35 });
  mesh(new THREE.CylinderGeometry(.065, .075, .14, 24), canM, 0, 0, 0, can);
  const sp = mesh(new THREE.CylinderGeometry(.008, .014, .18, 10).rotateX(1), canM, 0, .02 + .54 * .09, .065 + .84 * .09, can);
  sp.castShadow = false;
  const hd = mesh(new THREE.TorusGeometry(.05, .009, 8, 16, Math.PI).rotateY(Math.PI / 2), canM, 0, .07, 0, can); hd.castShadow = false;
  can.position.set(xR - .38, .75 + .07, wz - .75); scene.add(can);
  ROOM.can = { g: can, home: can.position.clone(), tip: new V3(0, .02 + .54 * .18, .065 + .84 * .18), grab: 0, k: 0, pour: 0 };
  // where he stands to take the can (it's at his right hand) and to water the plant
  ROOM.canSpot = [xR - .82, wz - .75];
  ROOM.free.boxes.push([xR - .5, xR, wz - 1, wz + 1]);

  // a leafy plant in the back-right corner, beside the glass wall
  const px = xR - .5, pz = B1 + .65;
  cyl(.2, .15, .38, px, .19, pz, new THREE.MeshStandardMaterial({ color: 0xa4573a, roughness: .85 }), 28);
  cyl(.185, .185, .01, px, .375, pz, new THREE.MeshStandardMaterial({ color: 0x2a1a10, roughness: 1 }), 28);
  const pg = new THREE.Group(); pg.position.set(px, .37, pz); scene.add(pg);
  const leaves = [];
  for (let i = 0; i < 11; i++) {
    const piv = new THREE.Group(); piv.rotation.y = i * 2.4; pg.add(piv);
    const tilt = new THREE.Group(); tilt.rotation.x = .35 + (i % 3) * .22; piv.add(tilt);
    const l = mesh(new THREE.SphereGeometry(1, 12, 8), new THREE.MeshStandardMaterial({ color: new THREE.Color().setHSL(.3 + (i % 4) * .02, .45, .22 + (i % 3) * .05), roughness: .7 }),
      0, .32 + (i % 2) * .1, 0, tilt);
    l.scale.set(.05, .3 + (i % 2) * .08, .13); l.castShadow = false;
    leaves.push(tilt);
  }
  ROOM.free.circles.push([px, pz, .24]);
  ROOM.plant = { g: pg, leaves, k: 1, kT: 1, sway: -9, hit: hit(.6, 1.1, .6, px, .75, pz, 'plant', 'Water the plant') };
  hit(.25, .3, .25, xR - .38, .82, wz - .75, 'plant', 'Water the plant');
  {
    const yaw = Math.atan2(.6, -.8); ROOM.plantYaw = yaw;
    const f = [Math.sin(yaw), Math.cos(yaw)], r = [-Math.cos(yaw), Math.sin(yaw)];
    ROOM.plantSpot = [px - f[0] * .65 - r[0] * .25, pz - f[1] * .65 - r[1] * .25];
  }
  const dm = new THREE.SpriteMaterial({ color: new THREE.Color(.75, .85, 1), transparent: true, opacity: .8, depthWrite: false });
  ROOM.drops = Array.from({ length: 8 }, () => { const s = new THREE.Sprite(dm); s.scale.setScalar(.022); s.visible = false; scene.add(s); return s; });

  // the book on the coffee table opens on a quote; the phone buzzes now and then with a message
  const bk = new THREE.Group(); bk.position.set(tx + .12, .515, SZ - .14); bk.rotation.y = -.1; scene.add(bk);
  const cov = new THREE.MeshStandardMaterial({ color: 0xb64a2e, roughness: .75 });
  mesh(new THREE.BoxGeometry(.3, .008, .22), cov, 0, .004, 0, bk);
  mesh(new THREE.BoxGeometry(.28, .03, .2), new THREE.MeshStandardMaterial({ color: 0xf1ead8, roughness: .9 }), 0, .023, 0, bk);
  const piv = new THREE.Group(); piv.position.set(-.15, .04, 0); bk.add(piv);
  mesh(new THREE.BoxGeometry(.3, .008, .22), cov, .15, 0, 0, piv);
  ROOM.book = { piv, open: false, k: 0, i: -1, hit: hit(.38, .14, .3, tx + .12, .55, SZ - .14, 'book', 'Read a page') };
  const ph = new THREE.Group(); ph.position.set(tx + .3, .471, SZ + .3); ph.rotation.y = .5; scene.add(ph); ROOM.phoneX = tx + .3;
  mesh(new RoundedBoxGeometry(.075, .012, .15, 2, .005), dark, 0, 0, 0, ph);
  const scr = mesh(new THREE.PlaneGeometry(.066, .136).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x000000 }), 0, .0065, 0, ph);
  ROOM.phone = { g: ph, scr: scr.material, pend: true, i: -1, next: 0, hit: hit(.26, .12, .26, tx + .3, .5, SZ + .3, 'phone', 'A new message') };

  // Z's over his helmet when he dozes off on the sofa
  {
    const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
    g.fillStyle = '#FFD9A0'; g.font = '600 52px Unbounded, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('z', 32, 34);
    const zm = new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false, opacity: 0 });
    ROOM.zz = [0, 1, 2].map(() => { const s = new THREE.Sprite(zm.clone()); s.visible = false; scene.add(s); return s; });
  }
  // an invisible target around him: click him to say hi
  const mh = new THREE.Mesh(new THREE.BoxGeometry(.55, 1.6, .55), new THREE.MeshBasicMaterial({ visible: false }));
  mh.userData = { kind: 'man', label: 'Say hi' }; scene.add(mh); hits.push(mh); ROOM.manHit = mh;
}
// the corridor's framed photos, [left wall, right wall] per bay from the mouth inwards (file names in imgBase, no .jpg)
const HALL_PHOTOS = [
  ['rotunda-oculus', 'screens-crowd'],
  ['hand-startrails', 'robot-arms'],
  ['monolith-stairs', 'green-corridor'],
  ['kneeling-oculus', 'ring-light'],
];
const two = n => String(n).padStart(2, '0');
// the photo slot on a crew card, in card pixels (1024 × 640), and the same slot on the 3.2 × 2 display, in metres
const CARD_SLOT = { PW: 260, PH: 380, PX: 700, PY: 132 };
const SLOT3 = { w: CARD_SLOT.PW / 1024 * 3.2, h: CARD_SLOT.PH / 640 * 2, x: (CARD_SLOT.PX + CARD_SLOT.PW / 2) / 1024 * 3.2 - 1.6, y: 1 - (CARD_SLOT.PY + CARD_SLOT.PH / 2) / 640 * 2 };
/* how strongly each pixel of a crew photo shows as points (0 = none … 1 = densest), framed to the card's photo slot.
   The crew photos come in two kinds, told apart by the photo's border:
   - dark background (a lit face against black): the brightness alone does it, contrast-stretched so the dark
     background drops out and the lit side reads;
   - light or coloured background (daylight, a landscape): the background is keyed out by its colours, sampled along
     the top and side edges (plus anything clearly green: foliage), and the subject that's left gets a base density,
     so dark clothes and hair still read, with its own brightness on top for the detail.
   The slot is then cropped round the subject. Returns { W, H, p, t } (t: the brightness, 0–1, for fine relief). */
function crewWeights(img, W_ = 260, H_ = 380) {
  const nw = img.naturalWidth, nh = img.naturalHeight, s = Math.max(W_ / nw, H_ / nh);
  const FW = Math.max(W_, Math.round(nw * s)), FH = Math.max(H_, Math.round(nh * s)), N = FW * FH;
  const c = document.createElement('canvas'); c.width = FW; c.height = FH;
  const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, FW, FH);
  const px = g.getImageData(0, 0, FW, FH).data, lum = new Float32Array(N);
  // a separable box blur over the whole (scaled) photo
  const blurR = (src, R) => {
    const tmp = new Float32Array(N), out = new Float32Array(N);
    for (let y = 0; y < FH; y++) { let a = 0; for (let x = -R; x < FW + R; x++) { a += src[y * FW + Math.min(FW - 1, Math.max(0, x + R))] - src[y * FW + Math.min(FW - 1, Math.max(0, x - R - 1))]; if (x >= 0 && x < FW) tmp[y * FW + x] = a / (2 * R + 1); } }
    for (let x = 0; x < FW; x++) { let a = 0; for (let y = -R; y < FH + R; y++) { a += tmp[Math.min(FH - 1, Math.max(0, y + R)) * FW + x] - tmp[Math.min(FH - 1, Math.max(0, y - R - 1)) * FW + x]; if (y >= 0 && y < FH) out[y * FW + x] = a / (2 * R + 1); } }
    return out;
  };
  for (let i = 0; i < N; i++) lum[i] = (px[i * 4] * .299 + px[i * 4 + 1] * .587 + px[i * 4 + 2] * .114) / 255;
  // the border: the top band and the upper two thirds of the sides (the subject usually runs off the bottom)
  const edge = [];
  for (let y = 2; y < FH * .66; y += 2) for (let x = 2; x < FW - 2; x += 2) {
    if (y < FH * .07 || x < FW * .06 || x > FW * .94) edge.push(y * FW + x);
  }
  const edgeLum = edge.reduce((a, i) => a + lum[i], 0) / edge.length;
  const pct = (arr, q) => arr[Math.min(arr.length - 1, Math.floor(arr.length * q))];
  const P = new Float32Array(N);
  if (edgeLum < .16) {
    const so = Float32Array.from(lum).sort(), lo = pct(so, .3), hi = pct(so, .985);
    for (let i = 0; i < N; i++) P[i] = Math.pow(Math.min(1, Math.max(0, (lum[i] - lo) / (hi - lo || 1))), .6);
    // fade out small isolated bright bits (lettering, a light border line): their neighbourhood is mostly empty
    const nb = blurR(P, 10);
    for (let i = 0; i < N; i++) { const k = Math.min(1, Math.max(0, (nb[i] - .035) / .07)); P[i] *= k * k * (3 - 2 * k); }
  } else {
    // a dark frame baked into the photo's edges (a screenshot border): dark rows / columns at each edge, up to 6%
    const rowL = y => { let a = 0; for (let x = 0; x < FW; x++) a += lum[y * FW + x]; return a / FW; };
    const colL = x => { let a = 0; for (let y = 0; y < FH; y++) a += lum[y * FW + x]; return a / FH; };
    let fT = 0, fB = FH - 1, fL = 0, fR = FW - 1;
    while (fT < FH * .06 && rowL(fT) < .12) fT++;
    while (fB > FH * .94 && rowL(fB) < .12) fB--;
    while (fL < FW * .06 && colL(fL) < .12) fL++;
    while (fR > FW * .94 && colL(fR) < .12) fR--;
    fT += 2; fB -= 2; fL += 2; fR -= 2; // (and the soft edge of the frame line)
    const inFrame = i => { const y = (i / FW) | 0, x = i - y * FW; return y >= fT && y <= fB && x >= fL && x <= fR; };
    // key out the background: near one of ~240 border colours, or clearly green. The border is sampled just inside
    // the frame, skipping near-black samples: a daylight background isn't black, but clothes and hair often are
    const ring = [];
    for (let y = fT; y < fT + (fB - fT) * .66; y += 2) for (let x = fL; x <= fR; x += 2) {
      const i = y * FW + x;
      if ((y < fT + FH * .07 || x < fL + FW * .06 || x > fR - FW * .06) && lum[i] > .16) ring.push(i);
    }
    let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    const smp = Array.from({ length: Math.min(240, ring.length) }, () => ring[(rnd() * ring.length) | 0] * 4);
    const raw = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      if (!inFrame(i)) continue;
      const r = px[i * 4], gg = px[i * 4 + 1], b = px[i * 4 + 2], mx = Math.max(r, gg, b), mn = Math.min(r, gg, b);
      let bg = gg > r * 1.06 && gg > b * 1.02 && mx - mn > 12 && (mx - mn) / (mx || 1) > .1;
      for (let k = 0; !bg && k < smp.length; k++) {
        const j = smp[k], dr = r - px[j], dg = gg - px[j + 1], db = b - px[j + 2];
        if (dr * dr + dg * dg + db * db < 28 * 28) bg = true;
      }
      raw[i] = bg ? 0 : 1;
    }
    // clean the matte up: a box blur and threshold drops specks and fills holes, a second, light blur softens the edge
    let m = blurR(raw, 5); for (let i = 0; i < N; i++) m[i] = m[i] > .55 ? 1 : 0;
    // keep only the person: background reachable from the frame stays background (anything enclosed by the subject,
    // like a grey print on a shirt, is filled back in), then only the largest connected shape is kept (no stray specks)
    {
      const seen = new Uint8Array(N), q = new Int32Array(N);
      const flood = (starts, pass, mark) => {
        let h = 0, t = 0;
        for (const s0 of starts) if (!seen[s0] && pass(s0)) { seen[s0] = 1; q[t++] = s0; }
        while (h < t) {
          const i = q[h++]; mark(i); const y = (i / FW) | 0, x = i - y * FW;
          if (x > 0 && !seen[i - 1] && pass(i - 1)) { seen[i - 1] = 1; q[t++] = i - 1; }
          if (x < FW - 1 && !seen[i + 1] && pass(i + 1)) { seen[i + 1] = 1; q[t++] = i + 1; }
          if (y > 0 && !seen[i - FW] && pass(i - FW)) { seen[i - FW] = 1; q[t++] = i - FW; }
          if (y < FH - 1 && !seen[i + FW] && pass(i + FW)) { seen[i + FW] = 1; q[t++] = i + FW; }
        }
        return t;
      };
      const border = [];
      for (let x = 0; x < FW; x++) border.push(x, (FH - 1) * FW + x);
      for (let y = 0; y < FH; y++) border.push(y * FW, y * FW + FW - 1);
      const outside = new Uint8Array(N);
      flood(border, i => !m[i], i => { outside[i] = 1; });
      for (let i = 0; i < N; i++) m[i] = outside[i] ? 0 : 1;
      seen.fill(0);
      let best = -1, bestN = 0; const lab = new Int32Array(N).fill(-1);
      for (let i = 0; i < N; i++) {
        if (!m[i] || seen[i]) continue;
        const n = flood([i], j => m[j] === 1, j => { lab[j] = i; });
        if (n > bestN) { bestN = n; best = i; }
      }
      for (let i = 0; i < N; i++) m[i] = lab[i] === best ? 1 : 0;
    }
    m = blurR(m, 2);
    const inside = []; for (let i = 0; i < N; i++) if (m[i] > .5) inside.push(lum[i]);
    inside.sort((a, b) => a - b);
    const lo = inside.length ? pct(inside, .03) : 0, hi = inside.length ? pct(inside, .98) : 1;
    for (let i = 0; i < N; i++) P[i] = m[i] * (.13 + .87 * Math.pow(Math.min(1, Math.max(0, (lum[i] - lo) / (hi - lo || 1))), 1.35));
  }
  // frame the slot round the subject: centred on its mass across the upper three quarters (the head and shoulders).
  // The weights are blurred heavily and squared first, so the big shapes count and small bright bits (text, specks) don't
  const M8 = blurR(P, 14);
  let sw = 0, sx = 0, sy = 0;
  for (let y = 0; y < FH * .75; y++) for (let x = 0; x < FW; x++) { const w = M8[y * FW + x] ** 2; sw += w; sx += w * x; sy += w * y; }
  const cxw = sw ? sx / sw : FW / 2, cyw = sw ? sy / sw : FH / 2;
  const x0 = Math.round(Math.min(FW - W_, Math.max(0, cxw - W_ / 2))), y0 = Math.round(Math.min(FH - H_, Math.max(0, cyw - H_ * .42)));
  const p = new Float32Array(W_ * H_), t = new Float32Array(W_ * H_);
  for (let y = 0; y < H_; y++) for (let x = 0; x < W_; x++) { const j = (y + y0) * FW + x + x0; p[y * W_ + x] = P[j]; t[y * W_ + x] = lum[j]; }
  return { W: W_, H: H_, p, t };
}
// a crew photo turned into a live 3D point cloud for the crew screen. Points are rejection-sampled against the
// photo's weights (crewWeights); each point's depth comes from a heavily blurred copy of them (the broad shape of the
// head and body, so the subject bulges out of the screen) plus the fine detail of the brightness.
// The vertex shader turns it slowly, shimmers the points, sweeps a scan band up it, assembles it from scattered
// points as the screen powers on and tears it sideways with the screen's glitch. Seeded, so it's the same every time.
function crewModel(img) {
  const { W: W_, H: H_, p: PW8, t: LUM } = crewWeights(img), B = 10, bw = Math.ceil(W_ / B), bh = Math.ceil(H_ / B);
  // the blurred weights: 10 px block averages, read back bilinearly so the depth has no steps
  const blur = new Float32Array(bw * bh), cnt = new Float32Array(bw * bh);
  for (let y = 0; y < H_; y++) for (let x = 0; x < W_; x++) { const k = ((y / B) | 0) * bw + ((x / B) | 0); blur[k] += PW8[y * W_ + x]; cnt[k]++; }
  for (let k = 0; k < blur.length; k++) blur[k] /= cnt[k] || 1;
  const broad = (x, y) => {
    const fx = Math.min(bw - 1.001, Math.max(0, x / B - .5)), fy = Math.min(bh - 1.001, Math.max(0, y / B - .5));
    const x0 = fx | 0, y0 = fy | 0, tx = fx - x0, ty = fy - y0, at = (i, j) => blur[j * bw + i];
    return (at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) + (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty;
  };
  let seed = 1337; const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const pos = [], from = [], aux = [], SW = SLOT3.w * .96, SH = SLOT3.h * .96;
  for (let n = 0, N = W_ * H_ * 1.4; n < N && aux.length < 2 * 42000; n++) {
    // (a 4 px margin skips any light border baked into the photo)
    const x = 4 + rnd() * (W_ - 8), y = 4 + rnd() * (H_ - 8), i = (y | 0) * W_ + (x | 0), p = PW8[i];
    if (rnd() > p * .7) continue;
    const X = (x / W_ - .5) * SW, Y = (.5 - y / H_) * SH;
    const Z = Math.sqrt(broad(x, y)) * .26 + LUM[i] * .05 + (rnd() - .5) * .012 - .12;
    pos.push(X, Y, Z);
    // where it flies in from when the screen powers on: scattered in a loose shell around the slot
    const a = rnd() * Math.PI * 2, r = .25 + rnd() * .6;
    from.push(X + Math.cos(a) * r, Y + (rnd() - .5) * .9, Z + Math.sin(a) * r);
    aux.push(p, rnd());
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aFrom', new THREE.Float32BufferAttribute(from, 3));
  g.setAttribute('aAux', new THREE.Float32BufferAttribute(aux, 2));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uT: { value: 0 }, uOn: { value: 0 }, uG: { value: 0 }, uPR: { value: app.pixelRatio } },
    vertexShader: `attribute vec3 aFrom; attribute vec2 aAux; uniform float uT, uOn, uG, uPR; varying float vA;
      float h(float n){ return fract(sin(n*91.7)*43758.5453); }
      void main(){
        // assemble from the scattered shell as the display powers on (each point on its own delay)
        float k = clamp((uOn - aAux.y * .4) / .6, 0., 1.); k = 1. - pow(1. - k, 3.);
        vec3 p = mix(aFrom, position, k);
        // a slow turn and a slight nod, around the middle of the head
        float ay = sin(uT * .42) * .42, ax = sin(uT * .29 + 1.3) * .06;
        p.xz = mat2(cos(ay), -sin(ay), sin(ay), cos(ay)) * p.xz;
        p.yz = mat2(cos(ax), -sin(ax), sin(ax), cos(ax)) * p.yz;
        // a fine shimmer, and rows torn sideways by the display's glitch
        float s = aAux.y * 61.;
        p += vec3(sin(uT * 2.1 + s), cos(uT * 1.7 + s * 1.3), sin(uT * 1.3 + s * .7)) * .0025;
        float row = floor(p.y * 40.), tick = floor(uT * 24.);
        p.x += (h(row + tick) - .5) * .12 * uG * step(.55, h(row * 3.1 + tick));
        // the scan band sweeping up through him
        float band = exp(-pow((fract(uT * .22) * 1.6 - .8 - position.y) * 14., 2.));
        vec4 mv = modelViewMatrix * vec4(p, 1.);
        // (fine points, kept dim: they pile up additively, and anything over 1 blooms)
        gl_PointSize = clamp((2.4 + aAux.x * 2.2) / -mv.z, .7, 1.8) * uPR;
        float tw = .8 + .2 * sin(uT * 7. + s);
        vA = uOn * (.18 + .5 * aAux.x) * tw * (1. + band * 1.2) * (.35 + .65 * k);
        gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying float vA; void main(){ vec2 c = gl_PointCoord - .5; float r = dot(c, c); if (r > .25) discard;
      gl_FragColor = vec4(vec3(.95, .93, .88), vA * smoothstep(.25, .04, r)); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
  });
  const pts = new THREE.Points(g, mat);
  pts.position.set(SLOT3.x, SLOT3.y, .16); pts.frustumCulled = false; pts.renderOrder = 2; pts.visible = false;
  return pts;
}
// one crew file, drawn on a canvas: warm bracket frame, file header, role, focus, description, photo slot, readout
function crewCard(k) {
  const [role, focus, text, photo] = CREW[k], W_ = 1024, H_ = 640, L_ = 64, R_ = W_ - 64;
  // the photo slot on the right (portrait), the text column to its left
  const { PW, PH, PX, PY } = CARD_SLOT, TW = PX - 44 - L_;
  const c = document.createElement('canvas'); c.width = W_; c.height = H_; const g = c.getContext('2d');
  const warm = '#FFD9A0', ls = v => { g.letterSpacing = v; };
  g.fillStyle = 'rgba(255,217,160,0.04)'; g.fillRect(12, 12, W_ - 24, H_ - 24);
  g.strokeStyle = 'rgba(255,217,160,0.3)'; g.lineWidth = 2; g.strokeRect(12, 12, W_ - 24, H_ - 24);
  g.strokeStyle = warm; g.lineWidth = 5;
  [[12, 12, 1, 1], [W_ - 12, 12, -1, 1], [12, H_ - 12, 1, -1], [W_ - 12, H_ - 12, -1, -1]].forEach(([x, y, sx, sy]) => {
    g.beginPath(); g.moveTo(x + sx * 60, y); g.lineTo(x, y); g.lineTo(x, y + sy * 60); g.stroke();
  });
  g.fillStyle = warm; g.font = '500 26px "IBM Plex Mono"'; ls('4px');
  g.fillText(`VD // CREW FILE ${two(k + 1)} — ${two(CREW.length)}`, L_, 96);
  g.textAlign = 'right'; g.fillText(k === 0 ? '● LEAD' : '● ON SET', R_, 96); g.textAlign = 'left';
  const T = role.toUpperCase(); let fs = 96; ls('2px');
  do { g.font = `300 ${fs}px Unbounded`; } while (g.measureText(T).width > TW && (fs -= 4) > 40);
  g.fillStyle = '#ecebe7'; g.fillText(T, L_, 236);
  g.fillStyle = warm; g.font = '400 28px "IBM Plex Mono"'; ls('6px'); g.fillText(focus.toUpperCase(), L_, 298);
  g.fillStyle = 'rgba(255,217,160,0.4)'; g.fillRect(L_, 334, TW, 2); g.fillStyle = warm; g.fillRect(L_, 332, 130, 6);
  g.fillStyle = 'rgba(236,235,231,0.84)'; g.font = '400 32px "Inter Tight"'; ls('0px');
  const lines = [''];
  text.split(' ').forEach(w => { const s = lines.at(-1) ? `${lines.at(-1)} ${w}` : w; if (g.measureText(s).width > TW && lines.at(-1)) lines.push(w); else lines[lines.length - 1] = s; });
  lines.forEach((l, i) => g.fillText(l, L_, 392 + i * 44));
  // the photo slot: a faint grid behind the crew member's 3D point cloud (drawn live in front of the card), or an
  // empty marked frame until a photo is added (or while it's loading / if it's missing)
  if (photo && crewPhotos[photo]) {
    g.save(); g.strokeStyle = 'rgba(255,255,255,0.07)'; g.lineWidth = 1;
    for (let x = PX; x <= PX + PW; x += 52) { g.beginPath(); g.moveTo(x + .5, PY); g.lineTo(x + .5, PY + PH); g.stroke(); }
    for (let y = PY; y <= PY + PH; y += 52) { g.beginPath(); g.moveTo(PX, y + .5); g.lineTo(PX + PW, y + .5); g.stroke(); }
    g.restore();
  } else {
    g.fillStyle = 'rgba(255,217,160,0.05)'; g.fillRect(PX, PY, PW, PH);
    g.save(); g.strokeStyle = 'rgba(255,217,160,0.35)'; g.lineWidth = 2; g.setLineDash([10, 8]); g.strokeRect(PX + 1, PY + 1, PW - 2, PH - 2); g.restore();
    g.fillStyle = 'rgba(255,217,160,0.5)'; g.font = '400 20px "IBM Plex Mono"'; ls('6px'); g.textAlign = 'center';
    g.fillText('PHOTO', PX + PW / 2, PY + PH / 2 + 7); g.textAlign = 'left';
  }
  g.strokeStyle = 'rgba(255,217,160,0.45)'; g.lineWidth = 2; g.strokeRect(PX - 8, PY - 8, PW + 16, PH + 16);
  g.strokeStyle = warm; g.lineWidth = 4;
  [[PX - 8, PY - 8, 1, 1], [PX + PW + 8, PY - 8, -1, 1], [PX - 8, PY + PH + 8, 1, -1], [PX + PW + 8, PY + PH + 8, -1, -1]].forEach(([x, y, sx, sy]) => {
    g.beginPath(); g.moveTo(x + sx * 28, y); g.lineTo(x, y); g.lineTo(x, y + sy * 28); g.stroke();
  });
  g.fillStyle = 'rgba(255,217,160,0.6)'; g.font = '400 20px "IBM Plex Mono"'; ls('4px'); g.fillText('SECTOR 05 · ABOUT US', L_, 590);
  for (let b = 0; b < 22; b++) { const h = 6 + ((b * 37 + k * 11) % 23); g.fillRect(R_ - 6 - b * 12, 592 - h, 6, h); }
  return c;
}
{
  const z = ZONES[4], cx = z.cx, bz = -z.back, L = 20;
  ceilingFlat(z, -14, 14, 3.4, bz);
  boxE(cx - 14, cx - 3.2, 0, z.H + .8, bz - 1, bz, M.wall); boxE(cx + 3.2, cx + 14, 0, z.H + .8, bz - 1, bz, M.wall);
  boxE(cx - 3.2, cx + 3.2, 6.6, z.H + .8, bz - 1, bz, M.wall);
  boxE(cx - 4.2, cx - 3.2, 0, 7.4, bz - L, bz - 1, M.wall); boxE(cx + 3.2, cx + 4.2, 0, 7.4, bz - L, bz - 1, M.wall);
  boxE(cx - 4.2, cx + 4.2, 6.6, 7.4, bz - L, bz - 1, M.ceil);
  for (let k = 0; k < 5; k++) {
    const fz = bz - 1.4 - k * 4.4, mat = glow(2.6, 2.6, 2.75); frameMats.push(mat);
    const add = (w, h, x, y) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, .05), mat); m.position.set(cx + x, y, fz); scene.add(m); };
    add(.05, 6.5, -3.14, 3.3); add(.05, 6.5, 3.14, 3.3); add(6.3, .05, 0, 6.53);
  }
  const big = glow(2.8, 2.8, 2.9); frameMats.push(big);
  [[.08, 6.6, -3.25, 3.3], [.08, 6.6, 3.25, 3.3], [6.58, .08, 0, 6.6]].forEach(([w, h, x, y]) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, .08), big); m.position.set(cx + x, y, bz + .05); scene.add(m); });
  // header above the corridor: a dark housing with a little VHS screen showing "VDV" (warm/cool colour fringes,
  // horizontal smear, scanlines, tracking noise), and "About us" as a small caption beneath it
  box(5.4, 1.2, .25, cx, 7.9, bz + .14, M.black);
  {
    const c = document.createElement('canvas'); c.width = 1024; c.height = 198; const g = c.getContext('2d'); // same aspect as the screen plane
    const tt = new THREE.CanvasTexture(c); tt.anisotropy = 8;
    // red channel = the big letters, green channel = the caption (so the shader can treat them differently)
    const draw = () => {
      g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height);
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = '500 150px Unbounded, sans-serif'; g.letterSpacing = '18px'; g.fillStyle = '#f00'; g.fillText('VDV', c.width / 2 + 9, 80);
      g.font = '500 26px "IBM Plex Mono", monospace'; g.letterSpacing = '10px'; g.fillStyle = '#0f0'; g.fillText('ABOUT US', c.width / 2 + 5, 178);
      tt.needsUpdate = true;
    };
    const vhs = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: tt }, uT: { value: 0 } }, fog: false,
      vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
      fragmentShader: `uniform sampler2D uMap; uniform float uT; varying vec2 vUv;
        float h1(float n){ return fract(sin(n)*43758.5453); }
        float h2(vec2 p){ return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453); }
        // letters smeared sideways, the way a worn tape bleeds bright shapes to the right
        float smear(vec2 uv){ float s=0.; for(int i=0;i<7;i++){ float o=float(i)*.0042; s+=texture2D(uMap,uv-vec2(o,0.)).r*(1.-float(i)/7.); } return s/3.4; }
        void main(){
          vec2 uv=vUv;
          float line=floor(uv.y*116.);
          // slow tracking wobble plus a rare glitch that kicks a few lines sideways
          float g=step(.965,h1(floor(uT*3.)))*step(.82,h1(line+floor(uT*24.)));
          uv.x+=sin(uv.y*9.+uT*1.3)*.0016+(h1(line+floor(uT*24.))-.5)*.05*g;
          float ca=.0085+.006*g;
          float r=smear(uv+vec2(ca,0.)), m=smear(uv), b=smear(uv-vec2(ca,0.));
          // warm amber leading edge, cool blue trailing edge, warm white core
          vec3 col=vec3(1.,.58,.26)*r*1.15+vec3(1.,.9,.78)*m*1.25+vec3(.42,.55,1.)*b*1.15;
          col=max(col-vec3(.25)*min(min(r,b),m),0.)*1.15;
          float cap=texture2D(uMap,uv).g; col+=vec3(1.,.85,.63)*cap*.95;
          // scanlines, grain, and a band of tape noise sparkling under the letters
          col*=.68+.32*sin(vUv.y*640.);
          float gr=h2(floor(vUv*vec2(420.,140.))+floor(uT*30.));
          float band=smoothstep(.07,.03,abs(vUv.y-.235))*step(.93,h2(vec2(floor(vUv.x*160.+h1(line)*40.),line+floor(uT*18.))));
          col+=vec3(.9,.88,.84)*band*.35;
          col+=vec3(.05,.05,.055)*gr+vec3(.012,.012,.016);
          // soft vignette and a gentle flicker
          vec2 q=vUv-.5; col*=(1.-dot(q*vec2(.9,1.6),q*vec2(.9,1.6)))*(.93+.07*h1(floor(uT*14.)));
          gl_FragColor=vec4(clamp(col,0.,2.4),1.);
        }`,
    });
    shaftMats.push(vhs);
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(5.16, 1.0), vhs); scr.position.set(cx, 7.9, bz + .27); scene.add(scr);
    draw(); scr.userData.draw = draw; signs.push(scr); // redrawn once the web fonts arrive
  }
  point(cx, 5.8, bz - 6, 22, 0xe8eeff, 14); point(cx, 5.8, bz - 15, 18, 0xe8eeff, 12);
  point(cx, 4, -4, 14, 0xfff1dc, 14);
  // vertical light strip on the right wall
  const st = new THREE.Mesh(new THREE.BoxGeometry(.06, 7, .06), big); st.position.set(cx + 8.5, 3.5, bz + .05); scene.add(st);

  // the corridor mouth: click it and he walks down to the lounge (kept invisible, it only catches the pointer)
  const mouth = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 6.6), new THREE.MeshBasicMaterial({ visible: false }));
  mouth.position.set(cx, 3.3, bz - .9); scene.add(mouth);
  mouth.userData = { kind: 'hall', label: 'Walk to the crew lounge →' }; hits.push(mouth);

  // framed photos on both corridor walls, one between each pair of light frames (click one to look closer).
  // Placeholders for now: swap the file names in HALL_PHOTOS (images in imgBase) for the real ones.
  const pm = new THREE.MeshBasicMaterial({ color: 0x0b0b0c });
  HALL_PHOTOS.forEach(([left, right], k) => {
    const pz = bz - 1.4 - (k + .5) * 4.4;
    [[left, -1], [right, 1]].forEach(([img, s]) => {
      if (!img) return;
      const x = cx + s * 3.2;
      box(.05, 1.42, 2.12, x - s * .025, 2.7, pz, pm);
      const ph = new THREE.Mesh(new THREE.PlaneGeometry(1.96, 1.26), new THREE.MeshBasicMaterial({ map: tex(`${imgBase}/${img}.jpg`), color: new THREE.Color(.82, .82, .82) }));
      ph.rotation.y = -s * Math.PI / 2; ph.position.set(x - s * .055, 2.7, pz); scene.add(ph);
      ph.userData = { kind: 'photo', img, label: 'Look closer' }; hits.push(ph);
    });
  });

  /* the crew lounge: a low, warm room through a doorway at the end of the corridor */
  const RH = 4.4, F1 = bz - L, F0 = F1 - .5, B1 = F0 - 11, X_ = 6; // ceiling, front wall faces, back wall face, half width
  // warm plaster-toned concrete inside, a timber floor (it covers the mirror floor, so no reflections in here)
  const warmWall = concreteMat(0x9a8672), warmCeil = concreteMat(0x6e6052);
  // front wall with the doorway, and the corridor's end wall above the lounge ceiling
  boxE(cx - X_ - .5, cx - 1.6, 0, RH + .5, F0, F1, warmWall); boxE(cx + 1.6, cx + X_ + .5, 0, RH + .5, F0, F1, warmWall);
  boxE(cx - 1.6, cx + 1.6, 3.4, RH + .5, F0, F1, warmWall); boxE(cx - 4.2, cx + 4.2, RH + .5, 7.4, F0 + .01, F1, M.wall);
  boxE(cx - X_ - .5, cx - X_, 0, RH + .5, B1, F0, warmWall); boxE(cx + X_, cx + X_ + .5, 0, RH + .5, B1, F0, warmWall);
  boxE(cx - X_ - .5, cx + X_ + .5, RH, RH + .5, B1 - .5, F0, warmCeil);
  // the back wall is floor-to-ceiling glass: the same galaxy as Home's screen fills the night beyond it
  {
    const wallGal = GAL.mat.clone(); wallGal.fog = false; shaftMats.push(wallGal);
    const xL = cx - X_, xR = cx + X_, gpw = 2 * X_ + 1.2, gph = RH + .4;
    // fit the whole 16:9 galaxy into the wall's height; beyond its frame the same procedural space keeps going
    const galaxyFn = GAL.mat.fragmentShader
      .replace('uniform float uT; varying vec2 vUv;', '')
      .replace('void main(){', 'vec3 galaxy(vec2 vUv){')
      .replace('gl_FragColor=vec4(clamp(c,0.,3.),1.); }', 'return clamp(c,0.,3.); }');
    wallGal.fragmentShader = `uniform float uT; varying vec2 vUv; ${galaxyFn}
      void main(){
        vec2 guv=vec2((vUv.x-.5)*${(gpw / (RH * 16 / 9)).toFixed(5)}+.5,(vUv.y-.5)*${(gph / RH).toFixed(5)}+.5);
        gl_FragColor=vec4(galaxy(guv),1.);
      }`;
    const wgp = new THREE.Mesh(new THREE.PlaneGeometry(gpw, gph), wallGal);
    wgp.position.set(cx, RH / 2, B1 - .08); scene.add(wgp);
    // faint diagonal reflections and an edge sheen, so the opening reads as glass
    const glassMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
      vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
      fragmentShader: `varying vec2 vUv;
        void main(){
          float d=vUv.x*2.4+vUv.y*.9;
          float band=exp(-pow((d-1.6)*5.5,2.))+.45*exp(-pow((d-1.32)*11.,2.));
          float edge=1.-smoothstep(0.,.03,min(min(vUv.x,1.-vUv.x)*2.4,min(vUv.y,1.-vUv.y)));
          gl_FragColor=vec4(vec3(.38,.46,.68)*band*.045+vec3(.45,.52,.68)*edge*.025,1.);
        }`,
    });
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(2 * X_, RH), glassMat);
    glass.position.set(cx, RH / 2, B1 + .03); scene.add(glass);
    // slim dark frame: head, sill, side jambs and two mullions dividing the wall into three panes
    box(2 * X_, .09, .12, cx, RH - .045, B1 + .06, M.black);
    box(2 * X_, .06, .14, cx, .03, B1 + .07, M.black);
    [xL + .025, xR - .025, cx - 2, cx + 2].forEach(x => box(x === cx - 2 || x === cx + 2 ? .06 : .05, RH, .08, x, RH / 2, B1 + .04, M.black));
    // a soft cool spill from the galaxy onto the lounge floor
    point(cx, 2.4, B1 + 1.4, 10, 0x7f93c8, 12);
  }
  {
    const c = document.createElement('canvas'); c.width = 512; c.height = 512; const g = c.getContext('2d');
    // planks: warm oak strips with a little tone variation and dark seams
    for (let r = 0; r < 8; r++) for (let s = 0; s < 3; s++) {
      const off = (r % 2) * 170, x = s * 340 - off, v = 120 + ((r * 7 + s * 13) % 9) * 6;
      g.fillStyle = `rgb(${v},${(v * .66) | 0},${(v * .42) | 0})`; g.fillRect(x, r * 64, 340, 64);
      for (let k = 0; k < 14; k++) { g.fillStyle = `rgba(40,22,10,${.04 + (k % 3) * .02})`; g.fillRect(x, r * 64 + 4 + k * 4.3, 340, 1.4); }
      g.fillStyle = 'rgba(30,16,8,.8)'; g.fillRect(x, r * 64, 2, 64);
    }
    g.fillStyle = 'rgba(30,16,8,.8)'; for (let r = 0; r <= 8; r++) g.fillRect(0, r * 64 - 1, 512, 2);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
    t.repeat.set(2 * X_ / 2, (F0 - B1) / 2);
    const fl = new THREE.Mesh(new THREE.PlaneGeometry(2 * X_, F0 - B1).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ map: t, roughness: .62, color: 0x9c8f86 }));
    fl.position.set(cx, .006, (F0 + B1) / 2); fl.receiveShadow = true; scene.add(fl);
  }
  // warm light around the doorway (seen glowing at the far end of the cool corridor), and the name plate above it
  const doorGlow = glow(2.1, 1.6, 1.05);
  [[.05, 3.4, -1.6, 1.7], [.05, 3.4, 1.6, 1.7], [3.25, .05, 0, 3.4]].forEach(([w, h, x, y]) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, .05), doorGlow); m.position.set(cx + x, y, F1 + .03); scene.add(m); });
  box(4.6, 1.05, .18, cx, 4.2, F1 + .09, M.metal);
  const scr = new THREE.Mesh(new THREE.PlaneGeometry(4.2, .8), glow(.55, .58, .62)); scr.position.set(cx, 4.2, F1 + .19); scene.add(scr);
  const s1 = sign(['The crew'], { font: '400 120px Inter Tight', w: 1.8, color: '#121314', op: 1 }); s1.position.set(cx, 4.2, F1 + .2);

  const fab = new THREE.MeshStandardMaterial({ color: 0x7a4c34, roughness: .95 });
  const fab2 = new THREE.MeshStandardMaterial({ color: 0x8d5b3e, roughness: .95 });
  const mustard = new THREE.MeshStandardMaterial({ color: 0xd19c45, roughness: .9 });
  const wood = new THREE.MeshStandardMaterial({ color: 0x6a4329, roughness: .55 });
  const rb = (w, h, d, x, y, zz, mat, r = .06, rx = 0, ry = 0, rz = 0) => {
    const m = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 3, r), mat);
    m.position.set(x, y, zz); m.rotation.set(rx, ry, rz); m.castShadow = m.receiveShadow = true; scene.add(m); return m;
  };
  const cyl = (rT, rB, h, x, y, zz, mat, seg = 32) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(rT, rB, h, seg), mat); m.position.set(x, y, zz);
    m.castShadow = m.receiveShadow = true; scene.add(m); return m;
  };
  // rug
  const rug = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 4.6).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x3a2d26, roughness: 1 }));
  const SZ = (F0 + B1) / 2 + .4, sx = cx - X_ + .55;
  rug.position.set(cx - X_ + 2.1, .008, SZ); rug.receiveShadow = true; scene.add(rug);
  // sofa against the left wall, facing into the room
  // (seat height matched to his legs, so his feet reach the floor when he sits)
  box(.86, .06, 3.2, sx, .03, SZ, M.black);
  rb(1.0, .3, 3.4, sx, .2, SZ, fab, .08);
  rb(.86, .16, 1.6, sx + .06, .42, SZ - .81, fab2, .07); rb(.86, .16, 1.6, sx + .06, .42, SZ + .81, fab2, .07);
  rb(.26, .76, 3.4, sx - .38, .7, SZ, fab, .1);
  rb(.2, .5, 1.52, sx - .2, .76, SZ - .8, fab2, .09, 0, 0, .14); rb(.2, .5, 1.52, sx - .2, .76, SZ + .8, fab2, .09, 0, 0, .14);
  rb(1.0, .6, .24, sx, .36, SZ - 1.82, fab, .08); rb(1.0, .6, .24, sx, .36, SZ + 1.82, fab, .08);
  rb(.14, .38, .38, sx - .06, .72, SZ + 1.4, mustard, .08, 0, .3, .22); rb(.14, .34, .34, sx - .06, .7, SZ - 1.42, mustard, .08, 0, -.25, .2);
  const hit = (w, h, d, x, y, zz, kind, label) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial({ visible: false }));
    m.position.set(x, y, zz); m.userData = { kind, label, lounge: true }; scene.add(m); hits.push(m); return m;
  };
  ROOM.sofaHit = hit(1.1, 1.1, 3.8, sx, .55, SZ, 'sofa', 'Sit on the sofa');
  // where he stands in front of the sofa (facing the room) before sitting back into it
  ROOM.sofa = [sx + 1.0, SZ]; ROOM.seatDx = .97; ROOM.sx = sx; ROOM.SZ = SZ;
  // round coffee table with a few things on it
  const tx = cx - X_ + 2.45;
  cyl(.64, .64, .05, tx, .44, SZ, wood, 48); cyl(.13, .2, .4, tx, .2, SZ, M.black); cyl(.36, .36, .03, tx, .015, SZ, M.black);
  rb(.34, .05, .25, tx + .1, .49, SZ - .12, new THREE.MeshStandardMaterial({ color: 0x2c3440, roughness: .8 }), .01, 0, .2);
  // (no coffee in the lounge any more: the cup is an inert stub that stays 'table', so the sofa / watering logic
  //  that checks it is unchanged; nothing is drawn and nothing is clickable)
  {
    const home = new V3(tx - .42, .515, SZ + .25);
    ROOM.cup = { g: new THREE.Group(), home, hit: new THREE.Object3D(),
      state: 'table', want: false, t: 0, grab: 0, h: 0, sipT: -9, sipQ: false, sips: 0, resit: false };
    ROOM.cup.g.position.copy(home);
    ROOM.steam = { t: -9, x: 0, y: 0, z: 0, puffs: [] };
  }
  // floor lamp beyond the sofa's arm
  const lx = sx + .05, lz = SZ - 2.3;
  cyl(.18, .2, .03, lx, .015, lz, M.black); cyl(.018, .018, 1.6, lx, .82, lz, M.metal, 12);
  const shade = new THREE.Mesh(new THREE.CylinderGeometry(.2, .3, .34, 32, 1, true), new THREE.MeshStandardMaterial({
    color: 0xf3dcb8, emissive: 0xffb46a, emissiveIntensity: 1.3, roughness: .9, side: THREE.DoubleSide }));
  shade.position.set(lx, 1.66, lz); scene.add(shade);
  ROOM.lamp = { on: true, k: 1, shade, light: point(lx + .3, 1.45, lz + .3, 9, 0xffb46a, 7) };
  ROOM.lamp.hit = hit(.5, .7, .5, lx, 1.55, lz, 'lamp', 'Switch the lamp off');
  // a still from a shoot above the sofa
  box(.04, 1.36, 2.36, cx - X_ + .02, 2.4, SZ, M.black);
  const art = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 1.24), new THREE.MeshBasicMaterial({ map: tex(`${imgBase}/fog-stage.jpg`), color: new THREE.Color(.8, .78, .74) }));
  art.rotation.y = Math.PI / 2; art.position.set(cx - X_ + .05, 2.4, SZ); scene.add(art);
  art.userData = { kind: 'photo', img: 'fog-stage', label: 'Look closer', lounge: true }; hits.push(art);
  // warm cove light along the top of the left wall, and the room light
  const cove = new THREE.Mesh(new THREE.BoxGeometry(.05, .05, F0 - B1 - .2), glow(1.1, .7, .36)); cove.position.set(cx - X_ + .05, RH - .06, (F0 + B1) / 2); scene.add(cove);
  // (the mood dimmer recolours these three)
  ROOM.light = { cove: cove.material, side: point(cx - X_ + 2.2, RH - 1.2, SZ, 6, 0xffb978, 8), main: point(cx + 1, RH - .5, SZ - 1, 18, 0xffd6a8, 14) };
  loungeExtras({ cx, X_, B1, RH, SZ, tx, rb, cyl, hit });

  // the crew screen: a large wall screen on the right wall, straight across from the sofa; he sits down to watch the
  // crew files on it. The card is drawn on a 3.2 × 2 plane scaled up by SCR (the 3D crew members scale with it)
  const xR = cx + X_, SCR = 1.6, sw3 = 3.2 * SCR, sh3 = 2 * SCR;
  ROOM.cx = cx; ROOM.z0 = F1; ROOM.px = xR - .115; ROOM.py = 2.45; ROOM.pz = SZ;
  // the set: a slim black bezel on the wall, a glossy black panel (what you see while it's off) and a power LED
  box(.1, sh3 + .2, sw3 + .2, xR - .05, ROOM.py, ROOM.pz, M.black);
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(sw3, sh3), new THREE.MeshStandardMaterial({ color: 0x050607, roughness: .18, metalness: .6 }));
  panel.rotation.y = -Math.PI / 2; panel.position.set(xR - .102, ROOM.py, ROOM.pz); scene.add(panel);
  // a low media console under it
  rb(.42, .34, 3.4, xR - .23, .2, ROOM.pz, wood, .03);
  [-1.5, 1.5].forEach(h => cyl(.02, .02, .03, xR - .23, .015, ROOM.pz + h, M.black, 8));
  rb(.05, .26, 1.6, xR - .45, .2, ROOM.pz, M.black, .02);
  const mat = new THREE.ShaderMaterial({
    uniforms: { tMap: { value: null }, uOn: { value: 0 }, uG: { value: 0 }, uT: { value: 0 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `uniform sampler2D tMap; uniform float uOn,uG,uT; varying vec2 vUv;
      float h(float n){ return fract(sin(n*91.7)*43758.5453); }
      void main(){
        // rows tear sideways while it powers up or down, and when it flips to the next file
        float g=uOn*(1.-uOn)*4.+uG, row=floor(vUv.y*36.);
        vec2 uv=vUv+vec2((h(row+floor(uT*24.))-.5)*.05*g*step(.55,h(row*3.1+floor(uT*24.))),0.);
        vec4 tx=texture2D(tMap,uv);
        float scan=.8+.2*sin(vUv.y*720.-uT*5.);
        float sweep=exp(-pow((fract(uT*.18)-(1.-vUv.y))*14.,2.));
        float flick=.95+.05*sin(uT*41.)*sin(uT*13.);
        vec3 c=tx.rgb*tx.a*scan*flick*(1.+sweep*.6)*1.5 + vec3(1.,.85,.62)*sweep*.025;
        gl_FragColor=vec4(c*uOn,1.); }`,
  });
  shaftMats.push(mat);
  const p = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 2), mat); p.rotation.y = -Math.PI / 2; p.position.set(ROOM.px, ROOM.py, ROOM.pz);
  p.scale.setScalar(SCR); scene.add(p);
  const cards = [];
  p.userData = { kind: 'role', label: 'Next crew file →', draw: () => {
    cards.forEach(t => t.dispose()); cards.length = 0;
    CREW.forEach((_, k) => { const t = new THREE.CanvasTexture(crewCard(k)); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; cards.push(t); });
    mat.uniforms.tMap.value = cards[ROOM.holo ? ROOM.holo.i : 0];
  } };
  p.userData.draw(); signs.push(p); hits.push(p);
  // crew photos load in the background; each one becomes that file's 3D point cloud, floating in the card's photo slot
  const models = [];
  CREW.forEach(([, , , f], k) => {
    if (!f) return;
    const im = new Image(); im.decoding = 'async';
    im.onload = () => {
      if (disposed) return;
      crewPhotos[f] = im;
      const m = crewModel(im); shaftMats.push(m.material); p.add(m); models[k] = m;
      p.userData.draw();
    };
    im.onerror = () => console.warn(`crew photo not found: ${assetBase}/crew/${f}`);
    im.src = `${assetBase}/crew/${f}`;
  });
  ROOM.holo = { p, mat, cards, models, on: 0, g: 0, i: 0 };
  // the screen's power LED, bottom right of the bezel: it breathes while the screen is off (ROOM.btnMat)
  ROOM.btnMat = glow(1.6, 1.2, .75);
  const ledM = new THREE.Mesh(new THREE.SphereGeometry(.018, 12, 8), ROOM.btnMat);
  ledM.position.set(xR - .1, ROOM.py - sh3 / 2 - .05, ROOM.pz + sw3 / 2 - .12); scene.add(ledM);

  // his route: corridor mouth → just inside the doorway → a spot in the room (to watch the crew files he sits down)
  ROOM.mouth = [cx - .2, bz - .6]; ROOM.door = [cx, F0 - 1]; ROOM.stand = [cx + 2.2, SZ - 1.4];
  // the floor plan for leading him round by hand: the walls, and the furniture he walks round
  Object.assign(ROOM.free, { x0: cx - X_, x1: cx + X_, z0: B1, z1: F0 });
  ROOM.free.boxes.push([sx - .5, sx + .5, SZ - 1.94, SZ + 1.94], [xR - .5, xR, ROOM.pz - 1.75, ROOM.pz + 1.75]);
  ROOM.free.circles.push([tx, SZ, .64], [lx, lz, .22]);
}

/* ===== 06 GALLERY: screens ===== */
const screens = [];
{
  const z = ZONES[5], cx = z.cx, bz = -z.back;
  ceilingFlat(z, -14, 14, 3.4, -7); ceilingFlat(z, -14, 14, -9.2, bz - 1);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(28, 2.2).rotateX(Math.PI / 2), glow(2.2, 2.2, 2.3)); m.position.set(cx, z.H + 1.2, -8.1); scene.add(m);
  shaft(cx - 2, 0, z.H, -7.2, 1, 1.15, 13, .9, 0xe9eeff, .07, .1);
  spot(cx - 3, z.H + 3, -8.1, cx - 1, 0, -6, 900, .6, 0xf1f4ff, .7);
  backWall(z);
  const imgs = ['screens-crowd', 'fog-stage', 'robot-arms', 'green-corridor', 'ring-light'];
  [[-7.2, 3.3, 4.6], [-1.6, 3.3, 4.6], [4, 3.3, 4.6]].forEach(([x, y, w], i) => {
    const h = w * .5625;
    boxE(cx + x - w / 2 - .12, cx + x + w / 2 + .12, y - h / 2 - .12, y + h / 2 + .12, bz, bz + .14, M.black);
    const mat = new THREE.MeshBasicMaterial({ map: tex(`${imgBase}/${imgs[i]}.jpg`), color: new THREE.Color(.95, .95, .95) });
    const s = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat); s.position.set(cx + x, y, bz + .15); scene.add(s);
    s.userData = { kind: 'screen', img: imgs[i], label: 'Look closer' }; hits.push(s); screens.push({ s, mat, h: 0 });
  });
  const aw = box(1, z.H, 10, cx + 10.5, z.H / 2, -6, M.wall, .5);
  const ax = new V3(Math.cos(.5), 0, -Math.sin(.5)), az = new V3(Math.sin(.5), 0, Math.cos(.5));
  [-2.2, 1.6].forEach((along, k) => {
    const s = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 1.8), new THREE.MeshBasicMaterial({ map: tex(`${imgBase}/${imgs[3 + k]}.jpg`), color: new THREE.Color(.85, .85, .85) }));
    s.position.copy(aw.position).addScaledVector(ax, -.53).addScaledVector(az, along).setY(3.4);
    s.rotation.y = .5 - Math.PI / 2;
    scene.add(s); s.userData = { kind: 'screen', img: imgs[3 + k], label: 'Look closer' }; hits.push(s); screens.push({ s, mat: s.material, h: 0 });
  });
  box(.9, z.H, .9, cx - 11, z.H / 2, -5, M.dark); box(.9, z.H, .9, cx + 7, z.H / 2, -4.5, M.dark);
  const sg = sign(['gallery'], { font: '300 120px Inter Tight', w: 2.6 }); sg.position.set(cx - 1.6, 6.1, bz + .03);
  point(cx - 2, 3, -6, 16, 0xfff1dc, 16);
}

/* ===== 07 CONTACT: open to the horizon ===== */
// The contact wall carries its details like a card: title, rule, then label / value rows on one left edge.
// Two layouts: 'wide' (beside the copy panel on landscape screens) and 'tall' (phones / portrait: every value at
// the email's size, the long services line wrapped, so the text can be framed much larger in a narrow view).
// Each layout records the world-space box of its text (x0, x1, y0, y1), which the camera fits to the free screen area.
const CONTACT = { z: -9.48, tall: false, mail: null, hit: null, L: {} };
{
  const z = ZONES[6], cx = z.cx;
  ceilingFlat(z, -14, 14, 3.4, -6);
  box(12.5, 9.3, 1, cx + 6.75, 4.65, -10, M.wall);
  const zF = CONTACT.z, K = .0078, MAIL = 'hello@visiondivision.studio';
  const layout = (L, ruleW, rows) => {
    const g = new THREE.Group(); scene.add(g);
    const line = (text, font, k, y, o = {}) => {
      const s = sign([].concat(text), { font, k, align: 'left', anchor: 'left', ...o });
      s.position.set(L - parseFloat(font.match(/(\d+)px/)[1]) * .25 * k, y, zF); g.add(s); return s;
    };
    const rule = new THREE.Mesh(new THREE.PlaneGeometry(ruleW, .025), new THREE.MeshBasicMaterial({ color: 0xd7d4cd, transparent: true, opacity: .35, depthWrite: false }));
    rule.position.set(L + ruleW / 2, rows.rule, zF); g.add(rule);
    line('contact us', '300 120px Inter Tight', .0105, rows.title);
    const label = (t, y) => line(t, `500 ${rows.lab}px IBM Plex Mono`, K, y, { color: '#ffd9a0', op: .8, ls: '6px' });
    const val = (t, px, y) => line(t, `400 ${px}px IBM Plex Mono`, K, y, { color: '#d7d4cd', op: .88, lh: 1.25 });
    label('EMAIL', rows.mail[0]);
    const mail = line(MAIL, '400 64px IBM Plex Mono', K, rows.mail[1], { color: '#f1eee8', op: .95 });
    label('WHAT WE DO', rows.what[0]); val(rows.what[2], rows.px, rows.what[1]);
    label('STUDIO HOURS', rows.hours[0]); val('Open Mon–Sat · 09:00–19:00', rows.px, rows.hours[1]);
    return { g, mail, box: rows.box, hit: [L + 4.3, (rows.mail[0] + rows.mail[1]) / 2] };
  };
  // wide: tucked left on the wall, beside the copy panel (text spans ~8.5 × 5.3)
  CONTACT.L.wide = layout(cx + 1.7, 8.75, { title: 7.85, rule: 6.85, lab: 36, px: 48,
    mail: [6.35, 5.8], what: [5.05, 4.6, 'Bookings · Music videos · Live visuals'], hours: [4, 3.55], box: [cx + 1.6, cx + 10.4, 3.25, 8.5] });
  // tall: centred on the wall, rows stacked with all values at 64px (text spans ~8.1 × 6.4)
  CONTACT.L.tall = layout(cx + 2.7, 8.1, { title: 8.1, rule: 7.05, lab: 44, px: 64,
    mail: [6.55, 5.95], what: [5.2, 4.29, ['Bookings · Music videos', 'Live visuals']], hours: [3.25, 2.65], box: [cx + 2.55, cx + 11.35, 2.3, 8.7] });
  CONTACT.L.tall.g.visible = false;
  // generous invisible hit area over the email row (moved to the active layout)
  const mh = new THREE.Mesh(new THREE.PlaneGeometry(9, 1.2), new THREE.MeshBasicMaterial({ visible: false }));
  scene.add(mh); CONTACT.hit = mh;
  mh.userData = { kind: 'mail', href: `mailto:${MAIL}`, label: 'Email us →' }; hits.push(mh);
  const pickLayout = () => {
    // 'tall' wherever the copy panel drops to the bottom (the CSS breakpoint, 820px) or the screen is portrait
    const tall = window.innerWidth <= 820 || window.innerWidth < window.innerHeight, Lo = CONTACT.L[tall ? 'tall' : 'wide'];
    CONTACT.tall = tall; CONTACT.L.tall.g.visible = tall; CONTACT.L.wide.g.visible = !tall;
    CONTACT.mail = Lo.mail; mh.position.set(Lo.hit[0], Lo.hit[1], zF + .01);
  };
  pickLayout(); app.onResize(pickLayout);
  box(1.4, z.H + .8, 2.4, cx + 14.7, (z.H + .8) / 2, -1, M.dark);
  point(cx + 6.5, 5.5, -4.5, 22, 0xfff1dc, 18);
  // horizon glow + moon + stars
  const hz = new THREE.Mesh(new THREE.PlaneGeometry(900, 120), new THREE.ShaderMaterial({ fog: false, depthWrite: false,
    vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `varying vec2 vUv; void main(){ float y=vUv.y; vec3 c=vec3(.085,.095,.11)*exp(-y*7.)+vec3(.02,.022,.03)*exp(-y*2.); gl_FragColor=vec4(c,1.); }` }));
  hz.position.set(cx, 60 - .5, -230); scene.add(hz);
  // the same galaxy as the Home screen, hung in the sky beyond the open wall (additive, so the horizon glow shows through)
  const skyGal = GAL.mat.clone(); skyGal.transparent = true; skyGal.depthWrite = false; skyGal.blending = THREE.AdditiveBlending;
  // feather the plane's edges into the night so no rectangle shows
  skyGal.fragmentShader = GAL.mat.fragmentShader.replace('gl_FragColor=vec4(clamp(c,0.,3.),1.);',
    'vec2 e=smoothstep(0.,.24,vUv)*smoothstep(0.,.24,1.-vUv); gl_FragColor=vec4(clamp(c,0.,3.)*e.x*e.y*.85,1.);');
  shaftMats.push(skyGal);
  const sgm = new THREE.Mesh(new THREE.PlaneGeometry(288, 162), skyGal); sgm.position.set(cx + 10, 62, -226); scene.add(sgm);
  const N = 2600, sp = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const u = Math.random() * Math.PI * 2, v = Math.random() * .48 + .02, r = 210;
    sp[i * 3] = cx + Math.cos(u) * Math.cos(v * Math.PI / 2) * r * 1.6; sp[i * 3 + 1] = Math.sin(v * Math.PI / 2) * r * .8 + 6; sp[i * 3 + 2] = -20 - Math.abs(Math.sin(u)) * r;
  }
  const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.BufferAttribute(sp, 3));
  scene.add(new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xdfe3ea, size: 1.4, sizeAttenuation: false, fog: false, transparent: true, opacity: .85 })));
}

/* ---------------- the astronaut (the guide who walks the building) ---------------- */
const man = new THREE.Group(); scene.add(man);
const blob = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 1.6).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({
  transparent: true, depthWrite: false, color: 0,
  map: (() => { const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d'); const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64); g.fillStyle = '#000'; g.fillRect(0, 0, 128, 128); gr.addColorStop(0, 'rgb(170,170,170)'); gr.addColorStop(1, 'rgb(0,0,0)'); g.fillStyle = gr; g.fillRect(0, 0, 128, 128); const t = new THREE.CanvasTexture(c); return t; })(),
}));
blob.material.alphaMap = blob.material.map; blob.material.map = null; blob.position.y = .012; blob.renderOrder = 2; scene.add(blob);
const key = new THREE.SpotLight(0xf4f1ea, 70, 0, .55, 1, 2); key.castShadow = true;
key.shadow.mapSize.setScalar(LOW ? 1024 : 2048); key.shadow.bias = -.0004; key.shadow.normalBias = .02; key.shadow.camera.near = 2; key.shadow.camera.far = 20;
scene.add(key, key.target);

let mixer = null; const act = {};
const GAIT = { walk: 1.6, run: 4.6 }; // natural speeds of the clips (m/s), measured on load
const mixers = [];
// x/v: position and speed along the building; z/s: depth and speed while he is in the About hall
const M_ = { x: X0 + 1, z: 0, v: 0, s: 0, yaw: Math.PI / 2, idleT: 0 };
let xT = M_.x;
/* The hero: a slim armoured figure (white plates over a black undersuit, domed helmet with a green visor band,
   scarf and a cape over the right shoulder) drawn in a soft, illustrated style (two-tone shading with a gentle
   terminator, warm rim light, no outlines). It is built from parts mounted on the animated Mixamo skeleton in
   Xbot.glb, so every part moves with its joint and the walk / run / idle clips play as-is. */
// light ramp for the toon shading: a dark plateau, a soft hand-painted edge, then the lit tone
const RAMP = (() => {
  const d = new Uint8Array([86, 94, 150, 226, 255, 255]);
  const t = new THREE.DataTexture(d, d.length, 1, THREE.RedFormat); t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t;
})();
function illo(hex, rim = .3, glow = .07) {
  const m = new THREE.MeshToonMaterial({ color: hex, gradientMap: RAMP });
  m.onBeforeCompile = s => {
    s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      float rimF = pow(clamp(1. - abs(dot(normal, normalize(vViewPosition))), 0., 1.), 2.6);
      totalEmissiveRadiance += diffuseColor.rgb * ${glow.toFixed(3)} + vec3(1., .85, .63) * rimF * ${rim.toFixed(3)};`);
  };
  m.customProgramCacheKey = () => `illo${rim}${glow}`;
  return m;
}
/* Helmet. All shapes are defined on the unit sphere of the helmet (h = normalised local position, +z forward):
   the shell's lower rim is a tilted plane, high at the face (under the visor) and low at the nape;
   the visor is a rounded band (superellipse in yaw / height) wrapping the lower front, its bottom on the rim. */
const HELM_CUT = z => -.59 + .21 * z;
const HELM_GLSL = `
  float helmCut(vec3 h){ return -.59 + .21 * h.z; }
  float visorM(vec3 h){ float az = atan(h.x, h.z); return pow(abs(az) / 1.2, 4.) + pow(abs(h.y + .17) / .22, 4.); }`;
// helmet shell: a sphere whose rows are remapped so the bottom edge follows HELM_CUT exactly (a clean rim)
function helmetShell(r) {
  // (thetaLength just under PI: a full sphere drops the last row's triangles at the pole, which would saw-tooth the rim)
  const g = new THREE.SphereGeometry(1, 72, 40, 0, Math.PI * 2, 0, Math.PI - 1e-3), p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) {
    const phi = uv.getX(i) * Math.PI * 2, sp = Math.sin(phi);
    let lo = 0, hi = Math.PI; // lowest polar angle still above the rim in this column
    for (let j = 0; j < 28; j++) { const m = (lo + hi) / 2; if (Math.cos(m) >= HELM_CUT(sp * Math.sin(m))) lo = m; else hi = m; }
    const th = (1 - uv.getY(i)) * lo, x = -Math.cos(phi) * Math.sin(th), y = Math.cos(th), z = sp * Math.sin(th);
    p.setXYZ(i, x * r, y * r, z * r); n.setXYZ(i, x, y, z);
  }
  return g;
}
// shell material: the suit white with fine dark panel seams (side lines above the visor ends, a ring round the back)
function helmetMat() {
  const m = illo(0xf0efeb, .3, .09), base = m.onBeforeCompile;
  m.onBeforeCompile = s => {
    base(s);
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vHL;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvHL = position;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vHL;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 hn = normalize(vHL);
        float d1 = abs(abs(hn.x) - .5), d2 = abs(hn.z + .42);
        float l1 = (1. - smoothstep(.006, .006 + fwidth(d1) * 1.5, d1)) * step(hn.z, .5) * smoothstep(-.3, -.15, hn.y);
        float l2 = (1. - smoothstep(.006, .006 + fwidth(d2) * 1.5, d2)) * step(abs(hn.x), .5) * step(-.5, hn.y);
        diffuseColor.rgb *= 1. - .62 * max(l1, l2);`);
  };
  m.customProgramCacheKey = () => 'helmet';
  return m;
}
// visor: painted green glass, not mirrored; dark below rising to a teal top edge, a soft reflection streak, one highlight,
// and a dark gasket line round its edge. Fragments outside the band (or below the rim) are discarded for a crisp outline.
const visorMat = new THREE.ShaderMaterial({
  vertexShader: `varying vec3 vN, vV, vHL; void main(){ vHL = position; vec4 mv = modelViewMatrix * vec4(position, 1.); vV = -mv.xyz; vN = normalMatrix * normal; gl_Position = projectionMatrix * mv; }`,
  fragmentShader: `varying vec3 vN, vV, vHL; ${HELM_GLSL}
  void main(){
    vec3 h = normalize(vHL); float m = visorM(h);
    if (m > 1. || h.y < helmCut(h) + .012) discard;
    vec3 n = normalize(vN), v = normalize(vV);
    vec3 c = mix(vec3(.006, .035, .025), vec3(.06, .3, .2), smoothstep(-.4, .06, h.y));
    c += vec3(.55, .95, .75) * pow(1. - abs(dot(n, v)), 2.4) * .28;
    c += vec3(.7, 1., .85) * smoothstep(.035, 0., abs(h.y + .02 + h.x * .12)) * .16;
    c += vec3(1.) * smoothstep(.95, .99, dot(n, normalize(vec3(-.45, .55, .7)))) * .85;
    float edge = max(smoothstep(.72, .9, m), 1. - smoothstep(.012, .04, h.y - helmCut(h)));
    gl_FragColor = vec4(mix(c, vec3(.05, .06, .065), edge), 1.); }`,
});
// cape cloth: toon-shaded, double sided; the hem sways, trails behind him when he moves and gathers up when he sits.
// U: { uTime, uSpeed, uSit } uniforms (one set per figure); aD = drop below the shoulders, aA = angle around the body
function capeMat(U, k) {
  const m = illo(0xeeebe4, .24, .12); m.side = THREE.DoubleSide;
  const base = m.onBeforeCompile, K = k.toFixed(4);
  m.onBeforeCompile = s => {
    base(s); Object.assign(s.uniforms, U);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float aD, aA; uniform float uTime, uSpeed, uSit;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        float cw = aD * aD;
        transformed.z -= cw * (uSpeed * .09 + .02) * ${K};
        transformed.y += cw * uSpeed * .035 * ${K};
        transformed.x += sin(uTime * 1.6 + aA * 2.1 + aD * 3.) * .025 * aD * ${K};
        transformed.z += sin(uTime * 1.3 + aA * 1.7 + aD * 4.) * .02 * aD * ${K};
        transformed.y += aD * uSit * .28 * ${K}; transformed.z -= aD * uSit * .16 * ${K};`);
  };
  m.customProgramCacheKey = () => 'cape';
  return m;
}
const capeU = () => ({ uTime: { value: 0 }, uSpeed: { value: 0 }, uSit: { value: 0 } });
const HERO_CAPE = capeU(), capes = [HERO_CAPE];
function buildAstronaut(root) {
  const J = n => root.getObjectByName(`mixamorig${n}`);
  root.updateMatrixWorld(true);
  const P = n => J(n).getWorldPosition(new V3());
  const k = P('HeadTop_End').y / 1.8; // sizes below are for a 1.8 m figure
  const UP = new V3(0, 1, 0), FWD = new V3(0, 0, 1), Q = (from, to) => new THREE.Quaternion().setFromUnitVectors(from, to);
  const ss = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
  // parts are placed in world space (rest pose), then re-parented to their joint keeping that placement
  const put = (bone, geo, mat, pos, quat, scale, shadow = true) => {
    const m = new THREE.Mesh(geo, mat); m.position.copy(pos);
    if (quat) m.quaternion.copy(quat); if (scale) m.scale.copy(scale);
    m.castShadow = shadow; m.updateMatrixWorld(); J(bone).attach(m); return m;
  };
  const cuff = (a, b, f, r, mat) => {
    const A = P(a), d = P(b).sub(A);
    return put(a, new THREE.TorusGeometry(r * k, .022 * k, 10, 28), mat, A.addScaledVector(d, f), Q(FWD, d.normalize()));
  };
  const ball = (bone, r, mat, at = P(bone), scale) => put(bone, new THREE.SphereGeometry(r * k, 24, 16), mat, at, null, scale);
  const at = (bone, x, y, z) => P(bone).add(new V3(x, y, z).multiplyScalar(k));
  // orientation with local +Y along d and local +Z as close to ref as possible (so lathe angle 0 faces ref)
  const basis = (d, ref = FWD) => {
    const y = d.clone().normalize(), z = ref.clone().addScaledVector(y, -ref.dot(y)).normalize(), x = new V3().crossVectors(y, z);
    return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
  };
  // a limb segment or armour plate over joint a -> b: r = [radius at a, at b], f = [start, end] as fractions of the
  // bone, arc = radians of the lathe it wraps (open elsewhere, so the black undersuit shows), c = its centre (0 = ref)
  const seg = (a, b, { r, f = [0, 1], arc, c, h, mat, bone = a, scale, ref, off }) => {
    const A = P(a), d = P(b).sub(A), len = d.length();
    const start = A.clone().addScaledVector(d, f[0]); if (off) start.addScaledVector(off, k);
    return put(bone, shell(len * (f[1] - f[0]), r[0] * k, r[1] * k, arc, c, h), mat, start, basis(d, ref), scale);
  };
  const C = {
    plate: illo(0xf0efeb, .3, .09),     // white armour
    plate2: illo(0xd6d5d0, .22, .05),   // secondary plates
    suit: illo(0x17191d, .16, .02),     // black undersuit
    mech: illo(0x3a3e46, .22, .04),     // dark joints and mechanics
    cloth: illo(0xeeebe4, .26, .12),    // scarf
    glow: new THREE.MeshBasicMaterial({ color: 0x7fdcff }),
  };

  for (const s of ['Left', 'Right']) {
    const x = s === 'Left' ? 1 : -1;
    // slim black undersuit
    seg(`${s}Arm`, `${s}ForeArm`, { r: [.05, .042], mat: C.suit });
    seg(`${s}ForeArm`, `${s}Hand`, { r: [.042, .034], mat: C.suit });
    seg(`${s}UpLeg`, `${s}Leg`, { r: [.078, .056], mat: C.suit });
    seg(`${s}Leg`, `${s}Foot`, { r: [.056, .04], mat: C.suit });
    // arms: upper and forearm plates, dark elbow and wrist
    seg(`${s}Arm`, `${s}ForeArm`, { r: [.061, .054], f: [.16, .8], arc: 4.4, h: .45, mat: C.plate });
    seg(`${s}ForeArm`, `${s}Hand`, { r: [.054, .045], f: [.1, .8], arc: 4.2, h: .45, mat: C.plate });
    ball(`${s}ForeArm`, .046, C.mech);
    cuff(`${s}ForeArm`, `${s}Hand`, .92, .036, C.mech);
    // shoulder: layered domes over the joint, the left one heavier with exposed mechanics in front
    const sd = basis(new V3(x * .55, .83, 0)), so = new V3(x * .55, .83, 0).normalize();
    put(`${s}Arm`, new THREE.SphereGeometry((x > 0 ? .092 : .082) * k, 28, 12, 0, Math.PI * 2, 0, 1.5), C.plate, P(`${s}Arm`).addScaledVector(so, -.022 * k), sd, new V3(1, .72, 1.1));
    put(`${s}Arm`, new THREE.SphereGeometry(.082 * k, 24, 10, 0, Math.PI * 2, 0, 1.3), C.plate2, at(`${s}Arm`, x * .05, -.055, 0), basis(new V3(x, .35, 0)), new V3(1, .7, 1.05));
    if (x > 0) {
      ball(`${s}Arm`, .04, C.mech, at(`${s}Arm`, -.02, -.03, .075));
      put(`${s}Arm`, new THREE.CylinderGeometry(.014 * k, .014 * k, .12 * k, 10), C.mech, at(`${s}Arm`, -.06, -.06, .07), basis(new V3(1, -.4, 0)));
    }
    // hands: black glove, white plate on the back, slim dark fingers
    seg(`${s}Hand`, `${s}HandMiddle1`, { r: [.034, .03], mat: C.suit, scale: new V3(1.25, 1, .75) });
    seg(`${s}Hand`, `${s}HandMiddle1`, { r: [.036, .032], f: [.05, .9], arc: 2.2, c: -x * Math.PI / 2, h: .4, mat: C.plate, scale: new V3(1.25, 1, .78) });
    for (const fg of ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky']) {
      const b = `${s}Hand${fg}`, end = J(`${b}4`) ? `${b}4` : `${b}3`;
      if (J(`${b}1`) && J(end)) seg(`${b}1`, end, { r: [.012, .008], mat: C.mech });
    }
    // legs: thigh and shin plates in front, a calf plate behind, knee cap over a dark joint
    seg(`${s}UpLeg`, `${s}Leg`, { r: [.086, .066], f: [.14, .76], arc: 3.4, c: x * .35, h: .45, mat: C.plate });
    seg(`${s}Leg`, `${s}Foot`, { r: [.063, .05], f: [.14, .72], arc: 3.6, h: .45, mat: C.plate });
    seg(`${s}Leg`, `${s}Foot`, { r: [.062, .048], f: [.15, .6], arc: 1.6, c: Math.PI, h: .4, mat: C.plate2 });
    ball(`${s}Leg`, .056, C.mech);
    ball(`${s}Leg`, .05, C.plate, at(`${s}Leg`, 0, .012, .034), new V3(1, 1.15, .7));
    // hip guard on the outside of each thigh
    ball(`${s}UpLeg`, .07, C.plate, at(`${s}UpLeg`, x * .06, -.02, 0), new V3(.55, 1.15, 1));
    // boots: white shaft and chunky shoe on a black sole and heel
    cuff(`${s}Leg`, `${s}Foot`, .8, .05, C.mech);
    seg(`${s}Leg`, `${s}Foot`, { r: [.062, .068], f: [.8, 1.02], h: .5, mat: C.plate });
    seg(`${s}Foot`, `${s}Toe_End`, { r: [.072, .062], mat: C.plate, ref: UP, scale: new V3(1.2, 1, .78) });
    seg(`${s}Foot`, `${s}Toe_End`, { r: [.076, .066], f: [-.3, 1.02], mat: C.suit, ref: UP, scale: new V3(1.25, 1, .34), off: new V3(0, -.045, 0) });
    ball(`${s}Foot`, .068, C.plate, at(`${s}Foot`, 0, -.01, -.02), new V3(1.1, .95, 1.15));
  }
  // holster on the left thigh, on a strap
  const lt = P('LeftUpLeg'), ld = P('LeftLeg').sub(lt), lq = basis(ld);
  put('LeftUpLeg', new RoundedBoxGeometry(.06 * k, .24 * k, .085 * k, 3, .015 * k), C.mech, lt.clone().addScaledVector(ld, .45).add(new V3(.1, 0, -.01).multiplyScalar(k)), lq);
  put('LeftUpLeg', new RoundedBoxGeometry(.035 * k, .09 * k, .045 * k, 2, .01 * k), C.suit, lt.clone().addScaledVector(ld, .22).add(new V3(.1, 0, -.025).multiplyScalar(k)), lq);
  cuff('LeftUpLeg', 'LeftLeg', .38, .085, C.suit);

  // torso: black core with a narrow waist, then pelvis, abdomen, breast and back plates, dark ribs at the sides
  const tS = new V3(1.15, 1, .82);
  seg('Hips', 'Spine1', { r: [.115, .098], mat: C.suit, bone: 'Spine', scale: tS });
  seg('Spine1', 'Neck', { r: [.11, .125], mat: C.suit, bone: 'Spine2', scale: tS });
  ball('Hips', .125, C.suit, at('Hips', 0, -.02, 0), new V3(1.18, .8, .85));
  put('Hips', shell(.19 * k, .13 * k, .05 * k, 2.3, 0, .6), C.plate, at('Hips', 0, .05, .005), basis(new V3(0, -1, 0)), new V3(1.12, 1, .86));
  seg('Spine', 'Spine2', { r: [.104, .12], f: [.12, .8], arc: 1.7, h: .25, mat: C.plate, bone: 'Spine1', scale: tS });
  seg('Spine1', 'Neck', { r: [.126, .14], f: [.08, .82], arc: 2.7, h: .5, mat: C.plate, bone: 'Spine2', scale: tS });
  seg('Spine1', 'Neck', { r: [.126, .14], f: [.04, .85], arc: 2.2, c: Math.PI, h: .5, mat: C.plate, bone: 'Spine2', scale: tS });
  for (const x of [1, -1]) {
    ball('Spine2', .052, C.plate, at('Spine2', x * .06, -.03, .08), new V3(1, .82, .55));
    for (const z of [.025, -.02]) seg('Spine', 'Spine2', { r: [.012, .012], f: [.05, .95], mat: C.mech, bone: 'Spine1', off: new V3(x * .118, 0, z) });
  }
  seg('Neck', 'Head', { r: [.05, .045], mat: C.suit });

  // helmet: an egg-shaped white shell, longer front to back, its rim high under the visor and low at the nape;
  // a wraparound green visor on the lower front; the black ribbed jaw shows below it; round ear modules behind the visor
  const hr = .135, hS = new V3(.86, .96, 1.13), hc = P('Head').lerp(P('HeadTop_End'), .42).add(new V3(0, 0, -.008).multiplyScalar(k));
  // a point on the helmet's unit sphere (yaw az, height y) in rest-pose space, plus its outward normal
  const onHelm = (az, y, lift = 0) => {
    const c = Math.sqrt(1 - y * y), u = new V3(Math.sin(az) * c, y, Math.cos(az) * c);
    const n = new V3(u.x / hS.x, u.y / hS.y, u.z / hS.z).normalize();
    return { p: hc.clone().add(u.multiply(hS).multiplyScalar(hr * k)).addScaledVector(n, lift * k), n };
  };
  put('Head', helmetShell(hr * k), helmetMat(), hc, null, hS);
  put('Head', new THREE.SphereGeometry(hr * 1.006 * k, 72, 24, Math.PI / 2 - 1.3, 2.6, 1.42, .66), visorMat, hc, null, hS, false);
  // jaw: a black snout recessed under the visor, with vertical ribs running down to the neck
  const jc = hc.clone().add(new V3(0, -.04, .012).multiplyScalar(k)), jR = .112, jS = new V3(.8, 1, 1.1);
  ball('Head', jR, C.suit, jc, jS);
  for (const az of [-.42, -.14, .14, .42]) {
    const pt = y => { const rh = Math.sqrt(Math.max(0, jR * jR - y * y)); return jc.clone().add(new V3(Math.sin(az) * rh * jS.x, y, Math.cos(az) * rh * jS.z).multiplyScalar(k)); };
    const a = pt(-.012), d = pt(-.062).sub(a);
    put('Head', shell(d.length(), .0042 * k, .0035 * k, Math.PI * 2, 0, .5), C.mech, a, basis(d));
  }
  // ear modules: dark housing, white ring, dark inner disc with a white hub, and a short arm reaching to the visor end
  for (const x of [1, -1]) {
    const { p, n } = onHelm(x * 1.42, -.17), q = Q(UP, n), qt = Q(FWD, n);
    put('Head', new THREE.CylinderGeometry(.03 * k, .032 * k, .016 * k, 24), C.mech, p.clone().addScaledVector(n, .003 * k), q);
    put('Head', new THREE.TorusGeometry(.023 * k, .0055 * k, 8, 28), C.plate, p.clone().addScaledVector(n, .011 * k), qt);
    put('Head', new THREE.CylinderGeometry(.017 * k, .017 * k, .006 * k, 20), C.suit, p.clone().addScaledVector(n, .011 * k), q);
    ball('Head', .0075, C.plate, p.clone().addScaledVector(n, .013 * k));
    const b = onHelm(x * 1.2, -.2, .004).p, d = b.clone().sub(p);
    put('Head', shell(d.length(), .006 * k, .005 * k), C.mech, p.clone().addScaledVector(n, .004 * k), basis(d, n));
  }

  // scarf: two loose wraps round the neck and a tail over the right shoulder
  put('Neck', new THREE.TorusGeometry(.08 * k, .03 * k, 12, 28), C.cloth, at('Neck', 0, .015, .008), Q(FWD, new V3(.15, 1, .25).normalize()), new V3(1.15, 1.1, 1));
  put('Spine2', new THREE.TorusGeometry(.105 * k, .032 * k, 12, 28), C.cloth, at('Neck', 0, -.035, 0), Q(FWD, new V3(-.2, 1, .1).normalize()), new V3(1.12, 1.1, 1));
  { const a = at('Neck', -.06, -.03, .08), d = at('Spine2', -.11, -.12, .13).sub(a);
    put('Spine2', shell(d.length(), .04 * k, .05 * k), C.cloth, a, basis(d), new V3(1.3, 1, .55)); }

  // cape: hangs from the shoulders round the back, draped over the right shoulder and down the front on that side;
  // ragged hem, longest behind the right leg. Built in rest-pose space, centred under the neck, mounted on Spine2.
  const cTop = P('Neck').add(new V3(0, -.03, -.01).multiplyScalar(k)), NA = 56, NV = 24;
  const a0 = 2.2, a1 = Math.PI * 2 - .85;
  const capeAt = (i, v) => {
    const t = i / NA, a = lerp(a0, a1, t), right = Math.max(0, -Math.sin(a));
    const L = .62 + .55 * ss(0, .55, t) - .22 * ss(.82, 1, t) + (Math.sin(i * 2.3) * .5 + Math.sin(i * 5.7 + 1) * .5) * .05 + (i % 7 === 3 ? .07 : 0);
    const rS = .3 + .07 * right, r = lerp(.15, rS, ss(0, .06, v)) + .07 * v + Math.sin(a * 7 + 1.3) * .014 * ss(.1, .6, v);
    return { a, d: v * L, p: new V3(Math.sin(a) * r, -v * L, Math.cos(a) * (.1 + .45 * r)).multiplyScalar(k) };
  };
  const cg = new THREE.BufferGeometry(), pos = [], aD = [], aA = [], idx = [];
  for (let i = 0; i <= NA; i++) for (let j = 0; j <= NV; j++) { const c = capeAt(i, j / NV); pos.push(c.p.x, c.p.y, c.p.z); aD.push(c.d); aA.push(c.a); }
  for (let i = 0; i < NA; i++) for (let j = 0; j < NV; j++) { const q = i * (NV + 1) + j, w = q + NV + 1; idx.push(q, w, q + 1, w, w + 1, q + 1); }
  cg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  cg.setAttribute('aD', new THREE.Float32BufferAttribute(aD, 1)); cg.setAttribute('aA', new THREE.Float32BufferAttribute(aA, 1));
  cg.setIndex(idx); cg.computeVertexNormals();
  const cape = put('Spine2', cg, capeMat(HERO_CAPE, k), cTop); cape.name = 'cape'; cape.userData.k = k;
  // glowing disc pinned to the cape at the front of the right shoulder
  { const c = capeAt(Math.round(NA * .95), .16), n = new V3(Math.sin(c.a), 0, Math.cos(c.a)), p = cTop.clone().add(c.p).addScaledVector(n, .012 * k);
    put('Spine2', new THREE.TorusGeometry(.03 * k, .008 * k, 8, 24), C.mech, p, Q(FWD, n), null, false);
    put('Spine2', new THREE.CircleGeometry(.024 * k, 24), C.glow, p.clone().addScaledVector(n, .002 * k), Q(FWD, n), null, false); }
}
// rounded, tapered tube along +Y (like pill), optionally only an arc of it: arc radians centred on angle c (0 = local +Z);
// h squashes the end caps (1 = round, lower = flatter, for plates)
function shell(len, rA, rB, arc = Math.PI * 2, c = 0, h = 1) {
  const pts = [];
  for (let i = 0; i <= 6; i++) { const a = -Math.PI / 2 + i / 6 * Math.PI / 2; pts.push(new THREE.Vector2(Math.max(1e-4, rA * Math.cos(a)), rA * h * Math.sin(a))); }
  for (let i = 0; i <= 6; i++) { const a = i / 6 * Math.PI / 2; pts.push(new THREE.Vector2(Math.max(1e-4, rB * Math.cos(a)), len + rB * h * Math.sin(a))); }
  return new THREE.LatheGeometry(pts, Math.max(6, Math.round(22 * arc / (Math.PI * 2))), c - arc / 2, arc);
}
const gltf = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder); // meshopt-compressed
gltf.loadAsync(`${assetBase}/Xbot.glb`).then(B => {
  if (disposed) return;
  const root = B.scene;
  buildAstronaut(root);
  const clips = {};
  B.animations.forEach(a => { const n = a.name[0].toUpperCase() + a.name.slice(1); if (/^(Idle|Walk|Run)$/.test(n)) { a.name = n; clips[n] = a; } });
  // measure each clip's natural ground speed from the planted foot so playback matches movement (no foot sliding)
  const stride = clip => {
    const mx = new THREE.AnimationMixer(root); mx.clipAction(clip).play();
    const L = root.getObjectByName('mixamorigLeftToeBase'), R = root.getObjectByName('mixamorigRightToeBase'), fps = 60, v = [];
    let prev = null;
    for (let i = 0; i <= clip.duration * fps; i++) {
      mx.setTime(i / fps); root.updateMatrixWorld(true);
      const a = L.getWorldPosition(new V3()), b = R.getWorldPosition(new V3());
      if (prev) { const useA = a.y < b.y; v.push(((useA ? prev.a : prev.b).z - (useA ? a : b).z) * fps); }
      prev = { a, b };
    }
    mx.stopAllAction(); mx.uncacheRoot(root);
    v.sort((x, y) => x - y); return v[Math.floor(v.length / 2)] || 0;
  };
  if (clips.Walk) GAIT.walk = clamp(stride(clips.Walk), .8, 2.6);
  if (clips.Run) GAIT.run = clamp(stride(clips.Run), 2.6, 7);
  man.add(root);
  const bn = n => root.getObjectByName(`mixamorig${n}`);
  bones = { spine: bn('Spine'), lUp: bn('LeftUpLeg'), rUp: bn('RightUpLeg'), lLeg: bn('LeftLeg'), rLeg: bn('RightLeg'),
    lArm: bn('LeftArm'), rArm: bn('RightArm'), lFore: bn('LeftForeArm'), rFore: bn('RightForeArm'),
    head: bn('Head'), rHand: bn('RightHand'), rMid: bn('RightHandMiddle1') };
  mixer = new THREE.AnimationMixer(root);
  for (const n in clips) { act[n] = mixer.clipAction(clips[n]); act[n].play(); act[n].setEffectiveWeight(n === 'Idle' ? 1 : 0); }
  prepClip();
  loaded.man = true; progress();
}).catch(e => { if (!disposed) { console.error(e); loaded.man = true; progress(); } });


/* ---------------- bridge to the React overlay ---------------- */
const pct = x => (x - X0) / (X1 - X0);
let active = -1;
function setActive(i) { if (i === active) return; active = i; on.active?.(i); }

/* ---------------- input: walking ---------------- */
// guided tour: tourFast = false walks him room to room with a pause to read; true runs it with short pauses
let tourFast = false;
const TOUR_PAUSE = { walk: 5.5, run: 1.6 };
let lastInput = -9, lastDir = 1, curStop = 0, tour = false, entering = false, started = false, modal = false;
/* About: the corridor leads to the crew lounge. hall = null outside, else
   { mode: 'in' (walking to the lounge) | 'sofa' (to the sofa) | 'water' | 'free' (led by hand) | 'out' (back to About),
     path: [[x, z], …] still to walk, face: yaw once he arrives, run: run the long legs, open: crew screen on, i: crew file,
     watch: on its way to the sofa to watch the crew files (the screen comes on once he's seated),
     press: open the crew files as soon as he gets to the lounge, pressT: when the screen came on } */
let hall = null, hallAcc = 0, hallLast = 0, hallLock = false;
// set when the lounge is asked for from elsewhere: he walks to About and carries straight on in (any other input cancels it)
let hallPending = false, pressPending = false;
// sitting on the sofa: there is no sit clip, so the pose is laid over his idle (sitK 0 standing → 1 seated)
let sitK = 0, bones = null;
const qa = new THREE.Quaternion(), qb = new THREE.Quaternion(), qc = new THREE.Quaternion(), axR = new V3(), V_UP = new V3(0, 1, 0), camTmp = new V3();
function turnBone(b, ang, ax = axR) { // rotate a bone about an axis in world space (by default his left-right one)
  if (!b) return;
  b.parent.getWorldQuaternion(qa); qc.copy(qa).invert(); qb.setFromAxisAngle(ax, ang);
  b.quaternion.premultiply(qc.multiply(qb).multiply(qa)); // parent⁻¹ · turn · parent
}
/* the pose laid over his idle, in layers: k sitting, r leaning down to the coffee table, h holding the mug in front of
   him, s lifting it to his visor for a sip. (A negative angle swings a hanging limb forward; a positive one tips the
   spine or head forward.) */
// the lean over the table, measured so his hand lands on the mug (force: debug, holds the lean)
// (bending the spine forward swings the hanging arm back with it, hence the big forward turn of the arm)
const PT = { sp: .95, th: -.5, sh: .9, ar: -1.3, fr: 0, force: -1 };
/* X: gestures and the rest, laid on top: ck reaching for the watering can, pour holding it out over the plant,
   rS / rSF / lS raising the arms out to the side (wave, stretch), sp spine, hp head nod, hy head turn */
const X = { ck: 0, pour: 0, rS: 0, rSF: 0, lS: 0, sp: 0, hp: 0, hy: 0 };
const axF = new V3();
function pose(k, r, h, s) {
  axR.set(1, 0, 0).applyQuaternion(man.quaternion); axF.set(0, 0, 1).applyQuaternion(man.quaternion);
  const B = bones;
  turnBone(B.spine, -.3 * k + PT.sp * r + X.sp);
  turnBone(B.lUp, -1.45 * k + PT.th * r); turnBone(B.rUp, -1.45 * k + PT.th * r);
  turnBone(B.lLeg, 1.35 * k + PT.sh * r); turnBone(B.rLeg, 1.35 * k + PT.sh * r);
  turnBone(B.lArm, -.3 * k); turnBone(B.lFore, -.75 * k);
  let a = -.3 * k + PT.ar * r, f = -.75 * k + PT.fr * r;
  a = lerp(a, -.4, h); f = lerp(f, -1.15, h);
  a = lerp(a, -1.2, s); f = lerp(f, -1.84, s);
  a += -.75 * X.ck; a = lerp(a, -1.1, X.pour); f = lerp(f, -.25, X.pour);
  turnBone(B.rArm, a); turnBone(B.rFore, f);
  if (X.rS) { turnBone(B.rArm, X.rS, axF); turnBone(B.rFore, X.rSF, axF); }
  if (X.lS) turnBone(B.lArm, X.lS, axF);
  turnBone(B.head, -.25 * s + X.hp);
  if (X.hy) turnBone(B.head, X.hy, V_UP);
}
/* gestures: one at a time, each a few seconds long (wave when clicked; the rest when he's been left alone) */
let gest = null, userT = 0, idleFrom = 0, napping = false, napK = 0;
const GEST = { wave: 2.6, stretch: 3.4, look: 3.8, glance: 2.4, gaze: 5.5 };
function gesture(k, o = {}) { if (gest || !started) return; gest = { k, t: 0, d: GEST[k], ...o }; }
// how far he'd turn his head to look at p (clamped to what a neck can do)
function yawTo(p) {
  const d = Math.atan2(p.x - man.position.x, p.z - man.position.z) - M_.yaw;
  return clamp(((d + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI, -1.1, 1.1);
}
function wake() {
  userT = now(); napping = false;
  // (browsers only let audio start from a gesture: if the record is meant to be playing, this one counts)
  if (MUSIC.ctx && ROOM.rec.on && MUSIC.ctx.state === 'suspended') MUSIC.ctx.resume();
}
/* watering the plant: he takes the can off the sideboard, waters the plant, puts the can back.
   hall.water: 1 to the can · 2 taking it · 3 to the plant · 4 watering · 5 back · 6 putting it down */
function water() {
  if (!hall || hall.mode === 'out' || (hall.mode === 'in' && !inRoom()) || hall.water || ROOM.cup.state !== 'table') return;
  hall.open = false;
  walkTo('water', [ROOM.canSpot], Math.PI / 2); hall.water = 1; hall.wT = 0;
  on.hall?.(hallInfo());
}
function canHome() { const C = ROOM.can; C.grab = C.k = C.pour = 0; C.g.position.copy(C.home); C.g.rotation.set(0, 0, 0); }
/* the record player: a slow lo-fi loop made on the spot with Web Audio (no audio files), only after a click */
const MUSIC = { ctx: null, gain: null, noise: null, next: 0, step: 0, t0: 0, vol: -1, off: 0 };
const S16 = 60 / 74 / 4, CHORDS = [[53, 57, 60, 64], [52, 55, 59, 62], [50, 53, 57, 60], [48, 52, 55, 59]]; // Fmaj7 Em7 Dm7 Cmaj7
const mf = m => 440 * 2 ** ((m - 69) / 12);
const tzOff = new Date().getTimezoneOffset() * 60000; // (the wall clock shows local time)
function musicInit() {
  if (MUSIC.ctx) return true;
  const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return false;
  const ctx = new AC(), g = ctx.createGain(), lp = ctx.createBiquadFilter();
  g.gain.value = 0; lp.type = 'lowpass'; lp.frequency.value = 3200; g.connect(lp); lp.connect(ctx.destination);
  // vinyl crackle: soft noise with the odd pop, looped
  const len = ctx.sampleRate * 2, b = ctx.createBuffer(1, len, ctx.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * .012 + (Math.random() < .0004 ? (Math.random() * 2 - 1) * .4 : 0);
  const cr = ctx.createBufferSource(), cg = ctx.createGain(); cr.buffer = b; cr.loop = true; cg.gain.value = .6; cr.connect(cg); cg.connect(g); cr.start();
  const nb = ctx.createBuffer(1, ctx.sampleRate * .3, ctx.sampleRate), nd = nb.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
  Object.assign(MUSIC, { ctx, gain: g, noise: nb });
  cleanups.push(() => { ctx.close().catch(() => {}); });
  return true;
}
function tone(type, f, t, dur, vol, attack = .01) {
  const { ctx } = MUSIC, o = ctx.createOscillator(), e = ctx.createGain();
  o.type = type; o.frequency.value = f;
  e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(vol, t + attack); e.gain.exponentialRampToValueAtTime(.0001, t + dur);
  o.connect(e); e.connect(MUSIC.gain); o.start(t); o.stop(t + dur + .05);
}
function noiseHit(t, dur, vol, freq, type) {
  const { ctx } = MUSIC, s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), e = ctx.createGain();
  s.buffer = MUSIC.noise; f.type = type; f.frequency.value = freq;
  e.gain.setValueAtTime(vol, t); e.gain.exponentialRampToValueAtTime(.0001, t + dur);
  s.connect(f); f.connect(e); e.connect(MUSIC.gain); s.start(t); s.stop(t + dur + .02);
}
function musicStep(i, t) {
  const st = i % 16, bar = Math.floor(i / 16) % 4, ch = CHORDS[bar];
  if (st === 0) ch.forEach((m, k) => { tone('triangle', mf(m), t + k * .012, S16 * 16, .045, .3); tone('sine', mf(m + 12), t + k * .02, S16 * 14, .012, .4); });
  if (st === 0 || st === 10) tone('sine', mf(ch[0] - 12), t, S16 * 5, .2);
  if (st === 0 || st === 7 || st === 10) {
    const { ctx } = MUSIC, o = ctx.createOscillator(), e = ctx.createGain();
    o.frequency.setValueAtTime(120, t); o.frequency.exponentialRampToValueAtTime(42, t + .12);
    e.gain.setValueAtTime(.45, t); e.gain.exponentialRampToValueAtTime(.0001, t + .3); o.connect(e); e.connect(MUSIC.gain); o.start(t); o.stop(t + .32);
  }
  if (st === 4 || st === 12) noiseHit(t, .18, .14, 1800, 'bandpass');
  if (st % 2 === 0) noiseHit(t, .04, st % 4 === 2 ? .045 : .02, 7000, 'highpass');
  if ((st === 6 || st === 14) && (i * 7) % 5 < 3) tone('sine', mf(ch[(i * 3 + bar) % 4] + 12), t, S16 * 3, .04, .02);
}
function record(play) {
  const R = ROOM.rec; if (play === R.on) return;
  if (play && !musicInit()) return;
  R.on = play;
  if (play) { const M = MUSIC; M.ctx.resume(); M.step = 0; M.next = M.ctx.currentTime + .7; M.t0 = M.next; } // (starts as the needle drops)
  on.hall?.(hallInfo());
}
/* coffee was removed from the lounge: ROOM.cup never leaves 'table', so the timelines below stay idle.
   cup.state: 'table' | 'pick' | 'held' | 'put' */
const SIP = 2.4, PICK = 1.45, SIPS = 3; // a sip's length, picking up / putting down, sips before he puts it back
function coffee() {}
function cupHome() { const CP = ROOM.cup; Object.assign(CP, { state: 'table', want: false, t: 0, grab: 0, h: 0, sipT: -9, sipQ: false, sips: 0, resit: false }); CP.g.position.copy(CP.home); CP.g.quaternion.identity(); }
const hallInfo = () => !hall || hall.mode === 'out' ? null
  : { open: hall.open, i: hall.i, n: CREW.length, role: CREW[hall.i][0], focus: CREW[hall.i][1], text: CREW[hall.i][2], arrived: hall.mode !== 'in' || !hall.path.length, seated: !!hall.seated, watch: !!hall.watch, lamp: ROOM.lamp.on, cup: ROOM.cup.state === 'held', rec: ROOM.rec.on, walkingIn: hall.mode === 'in' && hall.path.length > 0 };
const inRoom = () => M_.z < ROOM.z0 - .6;
// any new walk stands him up first; leaving the sofa he first steps out to the side of the coffee table his route is on
function walkTo(mode, path, face, run = false) {
  const S = ROOM.sofa, end = path[path.length - 1];
  if (mode !== 'sofa' && end && Math.hypot(M_.x - S[0], M_.z - S[1]) < .4) path = [[S[0], S[1] + (end[1] > S[1] ? 1.1 : -1.1)], ...path];
  const CP = ROOM.cup;
  if (mode !== 'sofa') { CP.want = false; CP.sipQ = false; CP.sipT = -9; CP.resit = false; if (CP.state === 'held') { CP.state = 'put'; CP.t = 0; } }
  if (mode !== 'water' && hall.water) { hall.water = 0; canHome(); } // (watering cut short: the can is back on the sideboard)
  // (the crew screen is watched from the sofa: walking anywhere switches it off)
  Object.assign(hall, { mode, path, face, run, seated: false, open: false, watch: false });
}
function sofaWalk() {
  const S = ROOM.sofa, sd = M_.z > S[1] ? 1 : -1, far = M_.x > S[0] + 1.2;
  walkTo('sofa', [...(far ? [[S[0] + .9, S[1] + sd * 1.25], [S[0], S[1] + sd * .7]] : []), S], Math.PI / 2);
}
// the sofa: he walks round the coffee table, turns to face the room and sits back; clicking it again stands him up
function sofa() {
  if (!hall || hall.mode === 'out' || (hall.mode === 'in' && !inRoom())) return;
  if (hall.seated) { hall.seated = false; hall.open = hall.watch = false; on.hall?.(hallInfo()); return; }
  hall.open = false;
  // (already standing at the sofa, perhaps with his coffee: just sit back down)
  if (hall.mode === 'sofa' && !hall.path.length) { if (ROOM.cup.state === 'held' || ROOM.cup.state === 'table') hall.seated = true; }
  else sofaWalk();
  on.hall?.(hallInfo());
}
function enterHall(press = false) {
  if (!started || entering || modal) return;
  if (hall && hall.mode !== 'out') { if (press) pressBtn(); return; }
  if (!hall && Math.abs(M_.x - ZONES[4].stop) > 1.2) { goTo(4); hallPending = true; pressPending = press; return; }
  hallPending = pressPending = false; endTour(); running = false; curStop = 4; lastInput = -9;
  // (also turns him round if he was on his way back out)
  if (!hall) { hall = { open: false, i: 0, pressT: -1 }; M_.s = Math.min(Math.abs(M_.v), GAIT.walk); } // keep his momentum through the turn
  walkTo('in', [...(inRoom() ? [] : [ROOM.mouth, ROOM.door].filter(p => p[1] < M_.z - .5)), ROOM.stand], -2.3, true);
  hall.press = press; on.hall?.(hallInfo());
}
// the crew files: he sits down on the sofa and the big screen across from it powers on once he's settled
// (already seated: it comes straight on); asked again, the screen switches off and he stays where he is
function pressBtn() {
  if (!hall || hall.mode === 'out') return enterHall(true);
  if (hall.open || hall.watch) { hall.open = hall.watch = false; on.hall?.(hallInfo()); return; }
  if (hall.mode === 'in' && !inRoom()) { hall.press = true; return; }
  if (!(hall.seated || (hall.mode === 'sofa' && !hall.path.length && ROOM.cup.state === 'table'))) sofaWalk();
  hall.watch = true; hall.seated = hall.seated || !hall.path.length; on.hall?.(hallInfo());
}
// skip the walk down the corridor: cut through black and he is standing in the lounge
let skipping = false;
function skipHall() {
  if (!hall || hall.mode !== 'in' || !hall.path.length || skipping || modal) return;
  skipping = true; on.fade?.(true);
  later(() => {
    skipping = false;
    if (!hall || hall.mode !== 'in') { on.fade?.(false); return; }
    [M_.x, M_.z] = ROOM.stand; M_.s = 0; M_.v = 0; M_.yaw = hall.face; hall.path = [];
    snapCam = true; on.fade?.(false); on.hall?.(hallInfo());
    if (hall.press) { hall.press = false; pressBtn(); }
  }, 520);
}
function hallGo(i) {
  if (!hall || !hall.open || i < 0 || i >= CREW.length || i === hall.i) return;
  hall.i = i; ROOM.holo.g = 1; on.hall?.(hallInfo());
}
function exitHall() {
  if (!hall || hall.mode === 'out') return;
  hall.open = false; hall.press = false;
  walkTo('out', [...(inRoom() ? [ROOM.door] : []), ROOM.mouth, [ZONES[4].stop, 0]].filter(p => p[1] > M_.z + .5 || p[1] === 0), Math.PI * .9, true);
  on.hall?.(null);
}
const now = () => performance.now() / 1000;
function endTour() { if (!tour) return; tour = false; on.tour?.(null); }
// walking is the default; a fast scroll (or a menu jump) makes him run
let scrollRate = 0, running = false;
const RUN_RATE = 5.5; // decayed metres of scroll input: ~3+ wheel notches in quick succession
/* Past Contact: keep scrolling forward at the last room and he walks out of the building into the soul scene
   (soulScene.js, mounted by the overlay while this loop is paused). Coming back: resumeFromSoul (scrolled back)
   or rebirth (scrolled on: he re-forms out of dust at Home). */
let soul = false, beyondAcc = 0;
const BEYOND = 6; // metres of forward scroll at Contact before he leaves
function goBeyond() {
  if (soul || !started || entering || hall) return;
  soul = true; beyondAcc = 0; endTour(); hallPending = pressPending = false; lastInput = -9;
  xT = M_.x; disintegrate();
  // he crumbles to dust where he stands; as the last of it blows away, cut through black into the soul scene
  // (the front takes ~2.1 s to climb him; the last ash is still drifting when the screen dips to black)
  later(() => on.fade?.(true), 3300);
  later(() => { app.stop(); clearDis(); man.visible = blob.visible = true; on.soul?.(); }, 3850);
}
// random points on the surface of his (visible) parts, in world space, as he is posed right now
// (area-weighted: the head and visor are far denser meshes than the limbs, so per-triangle picks would pile onto the head)
function sampleMan(N) {
  man.updateMatrixWorld(true);
  const tris = []; // world-space triangles, 9 floats each
  const a = new V3(), b = new V3(), c = new V3(), ab = new V3(), ac = new V3();
  man.traverse(o => {
    if (!o.isMesh || !o.geometry?.attributes.position || o.material?.type === 'MeshBasicMaterial') return;
    for (let p = o; p; p = p.parent) if (!p.visible && p !== man) return;
    const g = o.geometry, P = g.attributes.position, n = g.index ? g.index.count : P.count;
    for (let t = 0; t + 2 < n; t += 3) {
      const ix = k => (g.index ? g.index.getX(t + k) : t + k);
      a.fromBufferAttribute(P, ix(0)).applyMatrix4(o.matrixWorld); b.fromBufferAttribute(P, ix(1)).applyMatrix4(o.matrixWorld);
      c.fromBufferAttribute(P, ix(2)).applyMatrix4(o.matrixWorld);
      tris.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    }
  });
  const T = tris.length / 9, cum = new Float32Array(T); let total = 0;
  for (let t = 0; t < T; t++) {
    a.fromArray(tris, t * 9); ab.fromArray(tris, t * 9 + 3).sub(a); ac.fromArray(tris, t * 9 + 6).sub(a);
    total += ab.cross(ac).length() * .5; cum[t] = total;
  }
  const out = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    if (!T || !total) { out.set([M_.x + (Math.random() - .5) * .5, Math.random() * 1.8, (Math.random() - .5) * .4], i * 3); continue; }
    const r = Math.random() * total; let lo = 0, hi = T - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < r) lo = m + 1; else hi = m; }
    a.fromArray(tris, lo * 9); b.fromArray(tris, lo * 9 + 3); c.fromArray(tris, lo * 9 + 6);
    let u = Math.random(), v = Math.random(); if (u + v > 1) { u = 1 - u; v = 1 - v; }
    a.multiplyScalar(1 - u - v).addScaledVector(b, u).addScaledVector(c, v);
    out.set([a.x, a.y, a.z], i * 3);
  }
  return out;
}
/* disintegrate: a burning front sweeps up through him on a slant. The body is really cut away behind it (a world-
   space clipping plane on his materials) and every grain peels off exactly as the front reaches it: a white-hot
   spark, an orange ember, then grey ash carried off on a turbulent gust; the heavier flakes fall instead.
   The plane is on his materials from load (parked far below the floor), so nothing recompiles when it starts. */
const DIS = { t: -1, pts: null, n: new V3(.32, 1, -.12).normalize(), p0: 0, p1: 1, dur: 1.9, lead: .2, hide: [] };
const DIS_CLIP = new THREE.Plane(DIS.n, 1e4);
function prepClip() {
  renderer.localClippingEnabled = true;
  const mats = m => (Array.isArray(m) ? m : [m]);
  const mine = new Set(); man.traverse(o => { if (o.isMesh) mats(o.material).forEach(m => m && mine.add(m)); });
  // a material also used outside him would be cut too: leave those (and raw shaders, which ignore planes) unclipped
  const shared = new Set();
  scene.traverse(o => {
    if (!o.isMesh) return; for (let p = o; p; p = p.parent) if (p === man) return;
    mats(o.material).forEach(m => { if (mine.has(m)) shared.add(m); });
  });
  mine.forEach(m => { if (!shared.has(m) && !m.isShaderMaterial) { m.clippingPlanes = [DIS_CLIP]; m.clipShadows = true; } });
}
function clearDis() {
  if (DIS.pts) { scene.remove(DIS.pts); DIS.pts.geometry.dispose(); DIS.pts.material.dispose(); }
  DIS.pts = null; DIS.t = -1; DIS_CLIP.constant = 1e4;
  DIS.hide.forEach(h => { h.o.visible = h.v; }); DIS.hide = [];
}
function disintegrate() {
  clearDis();
  const N = LOW ? 6000 : 14000, pos = sampleMan(N), vel = new Float32Array(N * 3), at = new Float32Array(N), ar = new Float32Array(N), ah = new Float32Array(N);
  const n = DIS.n; let p0 = Infinity, p1 = -Infinity;
  const proj = i => n.x * pos[i * 3] + n.y * pos[i * 3 + 1] + n.z * pos[i * 3 + 2];
  for (let i = 0; i < N; i++) { const d = proj(i); p0 = Math.min(p0, d); p1 = Math.max(p1, d); }
  p0 -= .02; p1 += .02; DIS.p0 = p0; DIS.p1 = p1;
  for (let i = 0; i < N; i++) {
    // released when the front passes it (a little jitter so the edge is ragged, not ruled)
    at[i] = DIS.lead + (proj(i) - p0) / (p1 - p0) * DIS.dur + (Math.random() - .5) * .07;
    ar[i] = Math.random(); ah[i] = Math.random() < .16 ? 1 : 0;
    const a = Math.random() * Math.PI * 2, u = Math.random() * 2 - 1, s = Math.sqrt(1 - u * u), k = .12 + Math.random() * .22;
    vel.set([Math.cos(a) * s * k + .12, u * k + .1, Math.sin(a) * s * k], i * 3);
  }
  // parts drawn with raw shaders (the visor) can't be clipped: they wink out as the front reaches them
  man.updateMatrixWorld(true);
  man.traverse(o => {
    if (!o.isMesh || !o.material?.isShaderMaterial) return;
    const c = new THREE.Box3().setFromObject(o).getCenter(new V3());
    DIS.hide.push({ o, v: o.visible, at: DIS.lead + (n.dot(c) - p0) / (p1 - p0) * DIS.dur });
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aV', new THREE.BufferAttribute(vel, 3));
  g.setAttribute('aT', new THREE.BufferAttribute(at, 1)); g.setAttribute('aR', new THREE.BufferAttribute(ar, 1));
  g.setAttribute('aH', new THREE.BufferAttribute(ah, 1));
  DIS.pts = new THREE.Points(g, new THREE.ShaderMaterial({
    uniforms: { uT: { value: 0 }, uPR: { value: app.pixelRatio } },
    vertexShader: `attribute vec3 aV; attribute float aT, aR, aH; uniform float uT, uPR; varying vec3 vC; varying float vA;
      void main(){
        float a = uT - aT, alive = step(0., a); a = max(a, 0.);
        vec3 p = position + aV * a;
        p += vec3(1.5, .5, -.3) * a * a * .5 * (1. - aH) * (.7 + aR * .6);  // the gust picks up
        p.y -= aH * a * a * 2.4; p.y = max(p.y, .01);                        // heavy flakes drop to the floor
        float tk = min(a * 1.1, 1.6);                                         // turbulence grows as it drifts
        p += vec3(sin(p.y * 3.1 + uT * 1.7 + aR * 6.), sin(p.z * 2.7 + uT * 1.3 + aR * 9.) * .6, cos(p.x * 2.3 + uT * 1.9 + aR * 4.)) * .2 * tk * tk;
        p += vec3(sin(p.z * 7. + uT * 3.1), cos(p.x * 6. + uT * 2.7), sin(p.y * 8. + uT * 2.2)) * .035 * tk;
        vec4 mv = modelViewMatrix * vec4(p, 1.);
        float life = 1.3 + aR * 1.3 - aH * .5, f = a / life;
        gl_PointSize = clamp((15. + aH * 16.) * (1. - f * .55) / -mv.z, 1., 4.) * uPR;
        // white-hot at the front → ember → ash
        vec3 c = mix(vec3(2.4, 2.2, 1.9), vec3(2.3, 1.05, .38), smoothstep(0., .1, a));
        vC = mix(c, vec3(.62, .6, .58), smoothstep(.12, .75, a));
        vA = alive * (1. - smoothstep(.45, 1., f)) * (.55 + .45 * aR);
        gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying vec3 vC; varying float vA; void main(){ vec2 c = gl_PointCoord - .5; float r = dot(c, c); if (r > .25) discard;
      gl_FragColor = vec4(vC, vA * smoothstep(.25, .02, r)); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
  }));
  DIS.pts.frustumCulled = false; scene.add(DIS.pts);
  DIS.t = 0; app.flash(.08);
}
function disFrame(dt) {
  if (DIS.t < 0 || !DIS.pts) return;
  DIS.t += dt;
  DIS.pts.material.uniforms.uT.value = DIS.t; DIS.pts.material.uniforms.uPR.value = app.pixelRatio;
  // the cut follows the front; unclippable parts go as it reaches them; the contact shadow thins out with him
  const k = (DIS.t - DIS.lead) / DIS.dur;
  DIS_CLIP.constant = -lerp(DIS.p0, DIS.p1, clamp(k, -1, 1.2));
  DIS.hide.forEach(h => { if (DIS.t > h.at) h.o.visible = false; });
  blob.visible = k < .35;
  if (k > 1.05 && man.visible) man.visible = false;
}
function place(i) {
  M_.x = ZONES[i].stop; M_.z = 0; M_.v = M_.s = 0; xT = M_.x; curStop = i; running = false; lastInput = -9; snapCam = true;
}
function resumeFromSoul(i) {
  if (!soul) return;
  soul = false; beyondAcc = 0;
  if (i != null && i !== ZONES.length - 1) place(i); else { curStop = ZONES.length - 1; xT = ZONES[curStop].stop; lastInput = -9; }
  app.start();
}
/* rebirth: dust pulled in from all around converges onto his body at Home; he appears as it lands, with a soft flash */
const REB = { t: -1, pts: null, shown: false };
function rebirth() {
  soul = false; beyondAcc = 0;
  place(0); M_.yaw = Math.PI * .9; M_.idleT = 2;
  man.visible = false; blob.visible = false;
  REB.pts?.geometry.dispose(); REB.pts?.material.dispose(); if (REB.pts) scene.remove(REB.pts); REB.pts = null;
  // targets: points on his own parts, in the pose he will appear in
  man.position.set(M_.x, 0, 0); man.rotation.y = M_.yaw;
  const N = LOW ? 2500 : 5000, to = sampleMan(N), from = new Float32Array(N * 3), dl = new Float32Array(N), v = new V3();
  for (let i = 0; i < N; i++) {
    v.fromArray(to, i * 3);
    const a = Math.random() * Math.PI * 2, u = Math.random() * 2 - 1, R = 3 + Math.random() * 7, sq = Math.sqrt(1 - u * u);
    from.set([v.x + Math.cos(a) * sq * R, Math.max(.05, v.y + u * R * .6 + 2), v.z + Math.sin(a) * sq * R], i * 3);
    dl[i] = Math.random();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(to, 3)); g.setAttribute('aFrom', new THREE.BufferAttribute(from, 3));
  g.setAttribute('aD', new THREE.BufferAttribute(dl, 1));
  REB.pts = new THREE.Points(g, new THREE.ShaderMaterial({
    uniforms: { uK: { value: 0 }, uOut: { value: 0 }, uPR: { value: app.pixelRatio } },
    vertexShader: `attribute vec3 aFrom; attribute float aD; uniform float uK, uOut, uPR; varying float vA;
      void main(){ float k = clamp((uK - aD * .35) / .65, 0., 1.); k = 1. - pow(1. - k, 3.);
        vec3 p = mix(aFrom, position, k); p.y += sin(k * 3.1416) * .4;
        vec4 mv = modelViewMatrix * vec4(p, 1.); gl_PointSize = clamp(14. / -mv.z, 1., 3.) * uPR;
        vA = smoothstep(0., .25, uK) * (1. - uOut) * (.35 + .65 * k); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying float vA; void main(){ vec2 c = gl_PointCoord - .5; float r = dot(c, c); if (r > .25) discard;
      gl_FragColor = vec4(vec3(1.4, 1.38, 1.32), vA * smoothstep(.25, .02, r)); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
  }));
  REB.pts.frustumCulled = false; scene.add(REB.pts);
  REB.t = 0; REB.shown = false;
  app.start();
}
function rebirthFrame(dt) {
  if (REB.t < 0 || !REB.pts) return;
  REB.t += dt;
  const U = REB.pts.material.uniforms;
  U.uK.value = clamp(REB.t / 2.4); U.uOut.value = clamp((REB.t - 2.5) / .6); U.uPR.value = app.pixelRatio;
  if (!REB.shown && REB.t > 2.3) { REB.shown = true; man.visible = blob.visible = true; app.flash(.22); }
  if (REB.t > 3.2) { scene.remove(REB.pts); REB.pts.geometry.dispose(); REB.pts.material.dispose(); REB.pts = null; REB.t = -1; }
}
function nudge(d) {
  if (!started || entering || modal || soul || (REB.t >= 0 && !REB.shown)) return;
  if (hall) {
    // in the lounge, with the display on, one scroll gesture flips one crew file; a pause of .45 s starts a new
    // gesture (trackpad inertia keeps sending events, so the gesture stays locked until they stop)
    if (!hall.open) return;
    const T = now(); if (T - hallLast > .45) { hallAcc = 0; hallLock = false; } hallLast = T;
    if (hallLock) return;
    hallAcc += d;
    if (Math.abs(hallAcc) > 1.6) { hallGo(hall.i + Math.sign(hallAcc)); hallLock = true; }
    return;
  }
  endTour(); hallPending = pressPending = false;
  // standing at Contact and still scrolling forward: he heads out of the building
  const lastZ = ZONES.length - 1;
  if (d > 0 && curStop === lastZ && Math.abs(M_.x - ZONES[lastZ].stop) < 2.5) { beyondAcc += d; if (beyondAcc > BEYOND) return goBeyond(); }
  else if (d < 0) beyondAcc = 0;
  xT = clamp(xT + d, X0 + 1, X1); lastInput = now(); if (Math.abs(d) > .01) lastDir = Math.sign(d);
  scrollRate += Math.abs(d); if (scrollRate > RUN_RATE) running = true;
}
listen(window, 'wheel', e => { const d = (e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY) || e.deltaX; nudge(clamp(d, -160, 160) * .022); }, { passive: true });
// any input counts as company: it resets his idle clock and wakes him if he dozed off
['pointerdown', 'wheel', 'keydown', 'touchstart'].forEach(ev => listen(window, ev, wake, { passive: true }));
// press and hold: he walks toward whichever side of him the cursor is on
let drag = null;
// pressing on the oculus works its iris instead: drag down closes it, drag up opens it, a click toggles
let shut = null;
listen(canvas, 'pointerdown', e => {
  if (e.button > 0) return;
  canvas.setPointerCapture(e.pointerId);
  if (started && !entering && !modal && pickAt(e.clientX, e.clientY)?.userData.kind === 'oculus') {
    shut = { y0: e.clientY, o0: IRIS.t, moved: false }; return;
  }
  drag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t0: now(), follow: false };
});
listen(canvas, 'pointermove', e => {
  if (shut) {
    const dy = e.clientY - shut.y0; if (Math.abs(dy) > 4) shut.moved = true;
    if (shut.moved) IRIS.t = clamp(shut.o0 - dy / (window.innerHeight * .35));
    return;
  }
  if (!drag) return; drag.x = e.clientX; drag.y = e.clientY; if (Math.hypot(drag.x - drag.sx, drag.y - drag.sy) > 6) drag.follow = true;
});
function endDrag() {
  if (shut) {
    if (!shut.moved) IRIS.t = IRIS.t > .5 ? 0 : 1;
    else if (IRIS.t < .08) IRIS.t = 0; else if (IRIS.t > .92) IRIS.t = 1; // settle when nearly shut / open
    shut = null; return;
  }
  const d = drag; drag = null; if (!d) return;
  if (!d.follow) return click();
  if (hall) return;
  // stop where he is, or settle into a room if he is close to one
  const near = ZONES.reduce((b, z, i) => Math.abs(z.stop - M_.x) < Math.abs(ZONES[b].stop - M_.x) ? i : b, 0);
  curStop = near; xT = Math.abs(ZONES[near].stop - M_.x) < 5 ? ZONES[near].stop : clamp(M_.x + M_.v * .35, X0 + 1, X1);
}
listen(canvas, 'pointerup', endDrag);
listen(canvas, 'pointercancel', () => { if (drag) drag.follow = true; endDrag(); });
const manScr = new V3();
// lounge: keep a point on the floor clear of the walls and the furniture (with room for his suit), pushing it out
// of whatever it is in, so when he is led into the sofa or the table he slides round it instead of through it
const BODY = .32;
function freeResolve(p) {
  const F = ROOM.free;
  for (let it = 0; it < 3; it++) {
    for (const [x0, x1, z0, z1] of F.boxes) {
      const a = x0 - BODY, b = x1 + BODY, c = z0 - BODY, d = z1 + BODY;
      if (p[0] > a && p[0] < b && p[1] > c && p[1] < d) {
        const o = [[p[0] - a, a, 0], [b - p[0], b, 0], [p[1] - c, c, 1], [d - p[1], d, 1]].sort((m, n) => m[0] - n[0])[0];
        p[o[2]] = o[1];
      }
    }
    for (const [x, z, r] of F.circles) {
      const dx = p[0] - x, dz = p[1] - z, dd = Math.hypot(dx, dz), R = r + BODY;
      if (dd < R) {
        if (dd < 1e-4) p[0] = x + R;
        else { p[0] = x + dx / dd * R; p[1] = z + dz / dd * R; }
      }
    }
    p[0] = clamp(p[0], F.x0 + BODY, F.x1 - BODY); p[1] = clamp(p[1], F.z0 + BODY, F.z1 - BODY - .2);
  }
  return p;
}
const FLOOR = new THREE.Plane(new V3(0, 1, 0), 0), floorHit = new V3();
// press and hold in the lounge: he walks to the spot on the floor under the cursor, and keeps following it
function leadInLounge() {
  if (hall.mode === 'out' || !inRoom() || (hall.mode === 'in' && hall.path.length)) return '';
  ndc.set(drag.x / window.innerWidth * 2 - 1, -(drag.y / window.innerHeight * 2 - 1)); ray.setFromCamera(ndc, cam);
  if (!ray.ray.intersectPlane(FLOOR, floorHit)) return '';
  const tgt = freeResolve([floorHit.x, floorHit.z]), d = Math.hypot(tgt[0] - M_.x, tgt[1] - M_.z);
  endTour(); hallPending = pressPending = false;
  if (hall.mode !== 'free') { hall.open = false; walkTo('free', [], M_.yaw); on.hall?.(hallInfo()); }
  if (d > .06) { hall.path = [tgt]; hall.run = d > 3; hall.face = Math.atan2(tgt[0] - M_.x, tgt[1] - M_.z); }
  return 'Walk here';
}
function followCursor() {
  if (!drag || !started || entering) return '';
  if (!drag.follow && now() - drag.t0 > .2) drag.follow = true;
  if (!drag.follow) return '';
  if (hall) return leadInLounge();
  manScr.set(M_.x, 1.1, 0).project(cam);
  const dx = drag.x - (manScr.x * .5 + .5) * window.innerWidth;
  endTour(); running = false; lastInput = -9; hallPending = pressPending = false;
  if (Math.abs(dx) < 34) { xT = M_.x; return ''; }
  const dir = Math.sign(dx); lastDir = dir;
  xT = clamp(M_.x + dir * 2.4, X0 + 1, X1);
  return dir > 0 ? 'Walk →' : '← Walk';
}
listen(window, 'keydown', e => {
  if (!started || entering || modal || soul) return;
  if (e.target instanceof HTMLElement && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
  if (hall) {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'PageDown') { e.preventDefault(); hallGo(hall.i + 1); }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp') { e.preventDefault(); hallGo(hall.i - 1); }
    if (e.key === 'Escape') { if (hall.open) pressBtn(); else if (hall.seated) sofa(); else exitHall(); }
    return;
  }
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'PageDown') {
    e.preventDefault();
    if (curStop === ZONES.length - 1 && Math.abs(M_.x - ZONES[curStop].stop) < 2.5) goBeyond();
    else goTo(Math.min(ZONES.length - 1, curStop + 1));
  }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp') { e.preventDefault(); goTo(Math.max(0, curStop - 1)); }
});
let enterT = -1, snapCam = false;
function goTo(i, keepTour) {
  if (!started || entering || soul) return; if (!keepTour) endTour(); hallPending = pressPending = false;
  if (hall) {
    // About: walk back out of the hall. Anywhere else: cut through black rather than walk through the walls
    if (i === 4) { exitHall(); curStop = 4; return; }
    curStop = i; lastInput = -9; on.fade?.(true);
    later(() => {
      hall = null; on.hall?.(null); M_.z = 0; M_.s = 0; M_.v = 0; sitK = 0; cupHome();
      M_.x = ZONES[i].stop + (i > 4 ? -5 : 5); xT = ZONES[i].stop; running = keepTour ? tourFast : false;
      snapCam = true; on.fade?.(false);
    }, 520);
    return;
  }
  const d = ZONES[i].stop - M_.x; curStop = i; lastInput = -9;
  running = keepTour ? tourFast : Math.abs(d) > 6;
  if (Math.abs(d) > W * 1.6) {
    on.fade?.(true);
    later(() => { M_.x = ZONES[i].stop - Math.sign(d) * 5; M_.v = Math.sign(d) * 2; xT = ZONES[i].stop; snapCam = true; on.fade?.(false); }, 520);
  } else xT = ZONES[i].stop;
}
function enterSet() {
  if (entering) return; entering = true; endTour(); curStop = 3; xT = ZONES[3].stop;
  enterT = 0; later(() => on.fade?.(true), 1300);
  later(() => on.enterSet?.(), 2000);
}

/* hover + click */
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(); let hover = null;
function pick() { return pickAt(null); }
// pick from a pointer position (touch has no hover, so pointerdown passes its own coordinates)
function pickAt(px, py) {
  if (px == null) ndc.set(app.mouse.x, app.mouse.y);
  else ndc.set(px / window.innerWidth * 2 - 1, -(py / window.innerHeight * 2 - 1));
  ray.setFromCamera(ndc, cam);
  // once inside the corridor its (invisible) mouth no longer catches the pointer, and the lounge's button and
  // display only do once he is in the lounge (the hit list has no walls, so they would answer through them)
  const lounge = hall && hall.mode !== 'out' && inRoom();
  const h = ray.intersectObjects(hits, false).find(x => {
    const k = x.object.userData.kind;
    if (x.object.userData.lounge) return lounge;
    return k === 'hall' ? !hall : k === 'role' ? lounge : k === 'photo' ? !inRoom() : true;
  });
  return h && h.distance < 40 ? h.object : null;
}
function click() {
  if (!started || entering || modal) return; const o = pick(); if (!o) return; const u = o.userData;
  if (u.kind === 'set') {
    if (Math.abs(M_.x - ZONES[3].stop) > 4) return goTo(3);
    enterSet();
  }
  if (u.kind === 'screen' || u.kind === 'photo') on.lightbox?.(`${imgBase}/${u.img}.jpg`);
  if (u.kind === 'hall') enterHall();
  if (u.kind === 'mail') window.location.href = u.href;
  if (u.kind === 'sofa') sofa();
  if (u.kind === 'lamp') { ROOM.lamp.on = !ROOM.lamp.on; on.hall?.(hallInfo()); }
  if (u.kind === 'mug') coffee();
  if (u.kind === 'man') gesture('wave');
  if (u.kind === 'plant') water();
  if (u.kind === 'record') record(!ROOM.rec.on);
  if (u.kind === 'mood') { ROOM.mood.i = (ROOM.mood.i + 1) % MOODS.length; on.toast?.(`Mood: ${MOODS[ROOM.mood.i].name}`, ''); }
  if (u.kind === 'clock') {
    gesture('glance', { at: ROOM.clock.g.getWorldPosition(new V3()) });
    on.toast?.(new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }), 'Your local time. The lounge clock keeps it for you.');
  }
  if (u.kind === 'book') {
    const B = ROOM.book; B.open = !B.open;
    if (B.open) { B.i = (B.i + 1) % QUOTES.length; on.toast?.(...QUOTES[B.i]); }
  }
  if (u.kind === 'phone') {
    const P = ROOM.phone; P.pend = false; P.next = now() + 40; P.i = (P.i + 1) % TEASERS.length; on.toast?.(...TEASERS[P.i]);
  }
  // the screen: the next file (wrapping round), or, while it's off, sit down to watch
  if (u.kind === 'role') { if (hall?.open) hallGo((hall.i + 1) % CREW.length); else pressBtn(); }
}

/* ---------------- loading / intro ---------------- */
const loaded = { man: false, fonts: false };
let ready = false;
let warming = false;
function progress() {
  if (!loaded.man || !loaded.fonts || ready || warming || disposed) return;
  warming = true;
  // hidden behind the loading counter: compile every shader and upload every texture now, then draw each room once
  // off-screen (one per frame, so the galaxy keeps moving), so walking out of the galaxy never stalls on first use
  warmUp().catch(() => {}).then(() => { if (!disposed) { ready = true; on.ready?.(); } });
}
async function warmUp() {
  const frame = () => new Promise(r => requestAnimationFrame(() => r()));
  try { if (renderer.compileAsync) await renderer.compileAsync(scene, cam); else renderer.compile(scene, cam); } catch (e) { /* not fatal */ }
  if (disposed || startZone > 0) return;
  const rt = new THREE.WebGLRenderTarget(LOW ? 192 : 320, LOW ? 108 : 180), wc = cam.clone(), cfg = {};
  const prevVis = GAL.pts?.visible;
  try {
    for (let i = 0; i < ZONES.length && !disposed; i++) {
      await frame();
      const x = ZONES[i].stop; camCfg(x, cfg);
      wc.position.set(x + cfg.ox, cfg.oy, cfg.oz); wc.lookAt(x + cfg.lx, cfg.ly, cfg.lz); wc.updateMatrixWorld();
      if (GAL.pts) GAL.pts.visible = false;
      renderer.setRenderTarget(rt); renderer.render(scene, wc); renderer.setRenderTarget(null);
      if (GAL.pts) GAL.pts.visible = prevVis;
    }
  } finally { renderer.setRenderTarget(null); rt.dispose(); }
}
Promise.race([
  // the stylesheet must be registered before document.fonts.load can fetch the faces
  fontsReady.then(() => Promise.all(['300 120px Unbounded', '500 120px Unbounded', '300 120px "Inter Tight"', '400 120px "Inter Tight"', '400 64px "IBM Plex Mono"', '500 90px "IBM Plex Mono"'].map(f => document.fonts.load(f)))),
  new Promise(r => later(r, 6000)),
]).catch(() => {}).then(() => {
  if (disposed) return;
  signs.forEach(s => s.userData.draw()); // redraw sign textures with the real fonts
  loaded.fonts = true; progress();
});
let introT = -1;
const startZone = Math.max(0, ZONES.findIndex(z => z.id === startRoom));
function enterBuilding() {
  if (started || !ready) return;
  started = true; introT = 0; xT = ZONES[curStop].stop;
  // the LED reels stay off the network during loading; they buffer quietly once the intro glide has settled
  later(preloadReels, 6500);
}
function preloadReels() { leds.forEach(l => { if (l.v.preload !== 'auto') { l.v.preload = 'auto'; l.v.load(); } }); }
if (startZone > 0) {
  // coming back from the set: skip the galaxy and land in that room
  M_.x = ZONES[startZone].stop - 4; curStop = startZone;
  introT = 2; snapCam = true; started = true; xT = ZONES[startZone].stop;
  later(preloadReels, 1500);
}

/* ---------------- frame loop ---------------- */
const camPos = new V3(), camLook = new V3(), tP = new V3(), tL = new V3(), C = {};
const fogC = new THREE.Color(), tmpC = new THREE.Color();
const angDamp = (a, b, l, dt) => { let d = ((b - a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI; return a + d * (1 - Math.exp(-l * dt)); };
const ss = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
function camCfg(x, out) {
  const f = zoneF(x), i0 = Math.floor(f), i1 = Math.min(ZONES.length - 1, i0 + 1), t = ss(.28, .72, f - i0);
  const a = ZONES[i0].cam, b = ZONES[i1].cam;
  for (const k in a) out[k] = lerp(a[k], b[k], t);
  tmpC.setHex(ZONES[i0].fog[0]); fogC.setHex(ZONES[i1].fog[0]); fogC.lerp(tmpC, 1 - t);
  out.fogD = lerp(ZONES[i0].fog[1], ZONES[i1].fog[1], t);
  return out;
}
/* Contact: a camera that frames the active wall layout's text box in the screen area left free by the overlay.
   The free areas mirror BuildingLanding.css: above 820px the copy panel is bottom-left (34px + 460px max width)
   and the nav is ~92px tall; at 820px and below the panel spans the bottom (~350px with its 96px offset).
   Everything stays above the centred scroll hint. Distance is solved for the default 42° FOV; if that would put the
   camera too far out (into the fog, past the floor), it stays at the limit and widens the FOV instead. */
const CF = { p: new V3(), l: new V3(), fov: 42 };
function contactFit(a) {
  const W_ = window.innerWidth, H_ = window.innerHeight, mob = W_ <= 820;
  const l = mob ? 16 : Math.min(34 + 460 + 28, W_ * .5), r = W_ - (mob ? 16 : 32), t = mob ? 84 : 92;
  const b = Math.max(t + 80, Math.min(H_ / 2 - 30, mob ? H_ - 366 : H_));
  const u0 = 2 * l / W_ - 1, u1 = 2 * r / W_ - 1, v0 = 1 - 2 * b / H_, v1 = 1 - 2 * t / H_;
  const [x0, x1, y0, y1] = CONTACT.L[CONTACT.tall ? 'tall' : 'wide'].box;
  const need = (x1 - x0) / ((u1 - u0) * a) > (y1 - y0) / (v1 - v0) ? (x1 - x0) / ((u1 - u0) * a) : (y1 - y0) / (v1 - v0); // tan(fov/2) × distance
  let tv = Math.tan(THREE.MathUtils.degToRad(21)), D = need / tv;
  if (D > 24) { D = 24; tv = need / D; }
  CF.fov = Math.min(78, THREE.MathUtils.radToDeg(2 * Math.atan(tv)));
  const x = (x0 + x1) / 2 - (u0 + u1) / 2 * D * tv * a, y = (y0 + y1) / 2 - (v0 + v1) / 2 * D * tv;
  // eye height kept sensible; if clamped, it looks up / down at the same wall point instead
  CF.p.set(x, clamp(y, 1.6, 8), CONTACT.z + D); CF.l.set(x, y, CONTACT.z);
}
const galP = new V3(), galL = new V3(), tmpV = new V3();
let camX = M_.x, labLast = '', cursorLast = '';
camCfg(M_.x, C); camPos.set(M_.x + C.ox, C.oy, C.oz); camLook.set(M_.x + C.lx, C.ly, C.lz);

app.onFrame(({ t, dt, mouse }) => {
  shaftMats.forEach(m => { m.uniforms.uT.value = t; });
  rebirthFrame(dt); disFrame(dt);
  const T = now();
  // snap to a room after input stops; guided tour
  // asked for the hall from another room: once he reaches About he walks straight on in
  if (hallPending && started && !entering && !hall && curStop === 4 && Math.abs(M_.x - ZONES[4].stop) < 1.2) enterHall(pressPending);
  if (started && !entering && !hall) {
    if (tour && Math.abs(M_.x - ZONES[curStop].stop) < .4 && Math.abs(M_.v) < .2) {
      if (!tour.wait) tour = { wait: T };
      else if (T - tour.wait > (tourFast ? TOUR_PAUSE.run : TOUR_PAUSE.walk)) {
        if (curStop < ZONES.length - 1) { curStop++; xT = ZONES[curStop].stop; running = tourFast; tour = true; }
        else endTour();
      }
    }
    if (lastInput > 0 && T - lastInput > .75) {
      lastInput = -9;
      const near = ZONES.reduce((b, z, i) => Math.abs(z.stop - xT) < Math.abs(ZONES[b].stop - xT) ? i : b, 0);
      let tgt = near;
      if (Math.abs(xT - ZONES[curStop].stop) > 3 && near === curStop) tgt = clamp(curStop + lastDir, 0, ZONES.length - 1);
      curStop = tgt; xT = ZONES[tgt].stop;
    }
  }
  // walk / run
  const holdLab = followCursor();
  scrollRate *= Math.exp(-4 * dt);
  let sp;
  if (hall) {
    // off the main line he walks freely on the floor plane, point to point along his route; he runs the long
    // corridor legs, eases into each corner without stopping and slows down for the last point
    // (on the sofa he stands up before he walks anywhere)
    // (and with the mug in his hands he puts it down first)
    const P = hall.path, wp = sitK > .03 || ROOM.cup.state === 'pick' || ROOM.cup.state === 'put' ? undefined : P[0];
    let dx = 0, dz = 0, dist = 0, rest = 0;
    if (wp) {
      dx = wp[0] - M_.x; dz = wp[1] - M_.z; dist = Math.hypot(dx, dz);
      for (let k = 1; k < P.length; k++) rest += Math.hypot(P[k][0] - P[k - 1][0], P[k][1] - P[k - 1][1]);
      if (P.length > 1 && dist < .6) P.shift();
    }
    // (a small floor on the speed so he settles on the spot instead of creeping up on it)
    const left = dist + rest, sT = wp ? Math.max(.35, Math.min(left * 1.5, hall.run && left > 3 ? GAIT.run : GAIT.walk)) : 0;
    M_.s = damp(M_.s, sT, sT > M_.s ? 2.2 : 4, dt);
    if (dist > 1e-4) { const k = Math.min(dist, M_.s * dt) / dist; M_.x += dx * k; M_.z += dz * k; }
    // led by hand he can be pointed straight at the furniture: he slides round it
    if (hall.mode === 'free') { const p = freeResolve([M_.x, M_.z]); M_.x = p[0]; M_.z = p[1]; }
    sp = M_.s; M_.v = 0;
    // arrived: the last point is reached and he has stopped
    if (wp && P.length === 1 && dist < .02) {
      P.length = 0; M_.s = sp = 0;
      if (hall.mode === 'out') { hall = null; M_.z = 0; xT = M_.x; }
      else if (hall.mode === 'in') { on.hall?.(hallInfo()); if (hall.press) { hall.press = false; pressBtn(); } }
      else {
        if (hall.mode === 'sofa') hall.seated = !ROOM.cup.want;
        if (hall.mode === 'water' && hall.water % 2) { hall.water++; hall.wT = 0; }
        on.hall?.(hallInfo());
      }
    }
    if (hall) {
      // sat down to watch the crew files: once he's settled back into the sofa, the screen powers on
      if (hall.watch && hall.seated && sitK > .9) { hall.watch = false; hall.pressT = T; hall.open = true; ROOM.holo.g = 1; on.hall?.(hallInfo()); }
      // face the way he walks; once there, turn to the room / the sofa
      if (sp > .25 && dist > .35) { M_.yaw = angDamp(M_.yaw, Math.atan2(dx, dz), 6, dt); M_.idleT = 0; }
      else M_.yaw = angDamp(M_.yaw, hall.face, 3, dt);
    }
  } else {
    const d = xT - M_.x;
    if (Math.abs(d) < 1.2) running = false;
    const vmax = running && introT >= 1 ? GAIT.run : GAIT.walk;
    const vT = clamp(d * 1.6, -vmax, vmax);
    M_.v = damp(M_.v, vT, Math.abs(vT) > Math.abs(M_.v) ? 2.2 : 4, dt);
    if (Math.abs(d) < .02 && Math.abs(M_.v) < .05) M_.v = 0;
    M_.x += M_.v * dt;
    sp = Math.abs(M_.v);
    if (sp > .25) { M_.yaw = angDamp(M_.yaw, M_.v > 0 ? Math.PI / 2 : -Math.PI / 2, 7, dt); M_.idleT = 0; }
    else { M_.idleT += dt; if (M_.idleT > 1.4) M_.yaw = angDamp(M_.yaw, Math.PI * .9, 1.6, dt); }
  }
  // sitting: once he faces the room he lowers himself back into the seat (and stands up the same way)
  {
    const turn = ((Math.PI / 2 - M_.yaw + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
    const face = hall?.seated && Math.abs(turn) < .5;
    sitK = damp(sitK, face ? 1 : 0, 3.4, dt); if (sitK < .002 && !face) sitK = 0;
  }
  const sitE = ss(0, 1, sitK);
  // coffee timelines: pick it up (then sit back with it), sip, put it back down
  let cr = PT.force >= 0 ? PT.force : 0, cs = 0;
  {
    const CP = ROOM.cup;
    if (hall && CP.want && CP.state === 'table' && hall.mode === 'sofa' && !hall.path.length && sitK < .03) { CP.state = 'pick'; CP.t = 0; CP.want = false; }
    if ((CP.state === 'pick' || CP.state === 'put') && sitK < .03) {
      CP.t += dt; const e = CP.t, up = CP.state === 'pick';
      cr = ss(0, .6, e) * (1 - ss(.85, PICK, e));
      CP.grab = up ? clamp((e - .5) / .25) : 1 - clamp((e - .5) / .25);
      CP.h = up ? ss(.6, 1.2, e) : 1 - ss(.45, .9, e);
      if (e >= PICK) {
        if (!up) { const resit = CP.resit; cupHome(); if (resit && hall?.mode === 'sofa' && !hall.path.length) hall.seated = true; }
        else if (hall?.path.length) { CP.state = 'put'; CP.t = 0; } // asked to go somewhere meanwhile
        else { CP.state = 'held'; CP.sipQ = true; if (hall) hall.seated = true; }
        on.hall?.(hallInfo());
      }
    }
    if (CP.state === 'held') {
      if (CP.sipQ && (!hall?.seated || sitK > .97)) { CP.sipQ = false; CP.sipT = T; CP.sips++; ROOM.steam.t = T; }
      const e = T - CP.sipT; if (e < SIP) cs = ss(0, .7, e) * (1 - ss(1.7, SIP, e));
      // after the third sip he's done: he gets up, puts the mug back on the table and sits down again
      else if (CP.sips >= SIPS && hall) { CP.state = 'put'; CP.t = 0; CP.resit = hall.seated; hall.seated = false; on.hall?.(hallInfo()); }
    }
  }
  // watering: each step starts once he has arrived and turned to face the can / the plant
  {
    const CN = ROOM.can, PL = ROOM.plant;
    X.ck = 0; X.pour = 0;
    if (hall?.water && !hall.path.length) {
      const tw = ((hall.face - M_.yaw + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
      if (Math.abs(tw) < .2 || hall.wT > 0) {
        hall.wT += dt; const e = hall.wT, w = hall.water;
        if (w === 2 || w === 6) {
          CN.k = ss(0, .5, e) * (1 - ss(.75, 1.2, e));
          CN.grab = w === 2 ? clamp((e - .4) / .2) : 1 - clamp((e - .4) / .2);
          if (e >= 1.25) {
            if (w === 2) { walkTo('water', [ROOM.plantSpot], ROOM.plantYaw); hall.water = 3; }
            else { canHome(); hall.water = 0; on.hall?.(hallInfo()); }
          }
        }
        if (w === 4) {
          CN.pour = ss(0, .6, e) * (1 - ss(2.6, 3.2, e));
          if (e > 1.6 && !hall.grew) { hall.grew = true; PL.kT = Math.min(1.35, PL.kT + .09); PL.sway = T; }
          if (e >= 3.3) { hall.grew = false; walkTo('water', [ROOM.canSpot], Math.PI / 2); hall.water = 5; }
        }
      }
    }
    X.ck = CN.k; X.pour = CN.pour;
  }
  // gestures, idle moments, dozing off on the sofa, nodding along to the record
  {
    if (gest) { gest.t += dt; if (sp > .3) gest.t = Math.max(gest.t, gest.d * .8); if (gest.t >= gest.d) gest = null; }
    X.rS = X.rSF = X.lS = X.sp = X.hp = X.hy = 0;
    if (gest) {
      const e = gest.t / gest.d, env = ss(0, .18, e) * (1 - ss(.8, 1, e));
      if (gest.k === 'wave') { X.rS = -2.5 * env; X.rSF = Math.sin(gest.t * 11) * .45 * env; X.hy = yawTo(cam.position) * env; }
      if (gest.k === 'stretch') { X.rS = -2.7 * env; X.lS = 2.7 * env; X.sp = -.2 * env; X.hp = -.25 * env; }
      if (gest.k === 'look') X.hy = .9 * ss(.08, .25, e) * (1 - ss(.4, .55, e)) - .9 * ss(.5, .65, e) * (1 - ss(.82, .95, e));
      if (gest.k === 'glance') { X.hy = yawTo(gest.at) * env; X.hp = -.15 * env; }
      if (gest.k === 'gaze') { X.hp = -.5 * env; X.sp = -.12 * env; X.hy = Math.sin(gest.t * .9) * .18 * env; }
    }
    // left alone in the lounge for a while: a stretch, a look round or a wave standing up; a nap on the sofa
    // (only in the lounge: in the other rooms he just stands)
    if (!hall || sp > .05 || hall.path.length || !started || introT < 1 || entering || modal) idleFrom = T;
    const idle = T - Math.max(idleFrom, userT);
    const busy = gest || hall?.water || ROOM.cup.state !== 'table' || hall?.open;
    if (hall && !busy && !hall.seated && idle > 20) { gesture(['stretch', 'look', 'wave'][Math.floor(Math.random() * 3)]); idleFrom = T; }
    if (!busy && hall?.seated && sitK > .97 && idle > 25) napping = true;
    if (!hall?.seated) napping = false;
    napK = damp(napK, napping ? 1 : 0, napping ? .8 : 6, dt);
    X.hp += .5 * napK; X.sp += .12 * napK;
    // a nod on every beat while the record plays (in the lounge, and awake)
    const M = MUSIC;
    if (ROOM.rec.on && hall && inRoom() && M.ctx && M.ctx.currentTime > M.t0) {
      const ph = ((M.ctx.currentTime - M.t0) / (S16 * 4)) % 1;
      X.hp += .1 * Math.pow(Math.max(0, Math.cos(ph * Math.PI * 2)), 3) * (1 - napK);
    }
  }
  man.position.set(M_.x - sitE * ROOM.seatDx, -sitE * .41 - cr * .08, M_.z); man.rotation.y = M_.yaw;
  if (mixer) {
    const lo = GAIT.walk * 1.12, hi = GAIT.run * .82;
    const wR = ss(lo, hi, sp), wI = 1 - ss(.05, .6, sp), wW = (1 - wI) * (1 - wR);
    act.Idle?.setEffectiveWeight(wI); act.Walk?.setEffectiveWeight(wW); act.Run?.setEffectiveWeight(wR);
    // play each gait at exactly the speed he moves over the floor (planted foot stays planted)
    if (act.Walk) act.Walk.timeScale = clamp(sp / GAIT.walk, .5, 1.9);
    if (act.Run) act.Run.timeScale = clamp(sp / GAIT.run, .6, 1.5);
    // keep walk and run in step while blending
    if (act.Walk && act.Run && wW > .01 && wR > .01) {
      const [lead, follow] = wR > wW ? [act.Run, act.Walk] : [act.Walk, act.Run];
      const ph = (lead.time % lead.getClip().duration) / lead.getClip().duration;
      follow.time = ph * follow.getClip().duration;
    }
    mixer.update(dt);
    for (const U of capes) U.uTime.value = t;
    HERO_CAPE.uSpeed.value = damp(HERO_CAPE.uSpeed.value, Math.min(sp, 5), 3, dt); HERO_CAPE.uSit.value = sitE;
    const CP = ROOM.cup;
    if (bones) { man.updateMatrixWorld(); pose(sitE, cr, CP.h, cs); }
    // the mug sits in his right palm once picked up (sliding there over the grab), and tips toward his visor to sip
    if (bones && CP.grab > 0) {
      bones.rHand.getWorldPosition(tmpV); bones.rMid.getWorldPosition(camTmp);
      tmpV.lerp(camTmp, 1.1); tmpV.y -= .03;
      CP.g.position.lerpVectors(CP.home, tmpV, ss(0, 1, CP.grab));
      qb.setFromAxisAngle(axR, -1.15 * cs); qa.setFromAxisAngle(V_UP, M_.yaw); CP.g.quaternion.copy(qb).multiply(qa);
    }
    CP.hit.position.set(CP.g.position.x, CP.g.position.y + .04, CP.g.position.z);
    // the watering can hangs from his hand by its handle, and tips forward over the plant
    const CN = ROOM.can;
    if (bones && CN.grab > 0) {
      bones.rHand.getWorldPosition(tmpV); bones.rMid.getWorldPosition(camTmp);
      tmpV.lerp(camTmp, .8); tmpV.y -= .11;
      CN.g.position.lerpVectors(CN.home, tmpV, ss(0, 1, CN.grab));
      qb.setFromAxisAngle(axR, .95 * CN.pour); qa.setFromAxisAngle(V_UP, lerp(0, M_.yaw, ss(0, 1, CN.grab)));
      CN.g.quaternion.copy(qb).multiply(qa);
    }
  }
  mixers.forEach(m => m.update(dt));
  blob.position.x = man.position.x; blob.position.z = M_.z + .05;
  // off the main line the key drops under the corridor / lounge ceiling, behind his shoulder, so his back isn't a silhouette
  const kIn = hall && M_.z < -2, kLow = M_.z < ROOM.z0;
  tmpV.set(M_.x + (kIn ? 1.4 : -2.5), kIn ? (kLow ? 4.1 : 5.6) : 9, M_.z + (kIn ? 3.2 : 3.5));
  if (snapCam) key.position.copy(tmpV); else key.position.lerp(tmpV, 1 - Math.exp(-6 * dt));
  // under the lounge's low ceiling the key is much closer to him, so it is turned down to stay soft
  key.intensity = damp(key.intensity, kLow ? 22 : 70, 3, dt);
  key.color.lerp(tmpC.setHex(kLow ? MOODS[ROOM.mood.i].key : 0xf4f1ea), 1 - Math.exp(-4 * dt)); // (tinted by the lounge's mood)
  key.target.position.set(M_.x, 0, M_.z);

  // camera
  camCfg(M_.x, C);
  camX = snapCam ? M_.x : damp(camX, M_.x + Math.sign(M_.v) * Math.min(1.2, sp * .4), 2.2, dt);
  tP.set(camX + C.ox + mouse.sx * .9, C.oy + mouse.sy * .35, C.oz);
  tL.set(camX + C.lx + mouse.sx * .5, C.ly + mouse.sy * .3, C.lz);
  let fovT = 42;
  {
    // Contact: arriving, blend to a camera fitted to the wall text for this screen, so on any size (phone, tablet,
    // 4:3, 16:9, ultrawide) none of it is cropped, under the copy panel or under the scroll hint
    const fw = ss(.4, 1, zoneF(M_.x) - (ZONES.length - 2));
    if (fw > 0) {
      contactFit(cam.aspect);
      tP.lerp(tmpV.copy(CF.p).add(camTmp.set(mouse.sx * .3, mouse.sy * .12, 0)), fw);
      tL.lerp(tmpV.copy(CF.l).add(camTmp.set(mouse.sx * .15, mouse.sy * .08, 0)), fw);
      fovT = lerp(fovT, CF.fov, fw);
    }
  }
  if (hall && M_.z < -1.5) {
    const por = clamp((1.2 - cam.aspect) / .7), cx = ROOM.cx;
    if (inRoom()) {
      // the lounge camera from just inside the doorway; it drifts sideways with him and pans further toward
      // his side of the room, so the sofa wall, the glass wall and the window wall all come into view
      fovT = lerp(56, 62, por);
      const off = M_.x - (cx + 2.2);
      const camX = clamp(cx + 1.8 + off * .55, cx - 3.8, cx + 4.0);
      const lookX = clamp(cx - 1.0 + off * 2.2, cx - 4.8, cx + 5.2);
      tP.set(camX + mouse.sx * .3, 2.8 + mouse.sy * .12, ROOM.z0 - .9);
      tL.set(lookX + mouse.sx * .3, 1.2 + mouse.sy * .1, ROOM.z0 - 8);
      // sitting on the sofa: a cosy three-quarter view of him from across the coffee table
      if (sitE > .001) {
        const sx = ROOM.sx, sz = ROOM.SZ;
        // (landscape keeps him right of centre, clear of the lounge panel bottom-left)
        tmpV.set(sx + lerp(3.9, 4.8, por) + mouse.sx * .2, 1.65 + mouse.sy * .1, sz + 2 + por * .5); tP.lerp(tmpV, sitE);
        tmpV.set(sx + .5 + mouse.sx * .1, lerp(.9, .45, por) + mouse.sy * .06, sz + lerp(.75, .3, por)); tL.lerp(tmpV, sitE);
        fovT = lerp(fovT, 48, sitE);
        // watching the crew files: from the sofa at his eye line, across the room to the big screen, blending in as
        // it powers on. The field of view is fitted so the whole screen shows on any aspect; on landscape the screen
        // sits right of centre, clear of the lounge panel bottom-left
        const wk = sitE * ss(0, 1, ROOM.holo.on);
        if (wk > .001) {
          const camPx = sx - .4, D = ROOM.px - camPx, off = lerp(1.15, 0, por);
          tmpV.set(camPx + mouse.sx * .05, 1.95 + mouse.sy * .06, sz + .3 + mouse.sx * .15); tP.lerp(tmpV, wk);
          tmpV.set(ROOM.px, ROOM.py - .05 + mouse.sy * .05, sz - off); tL.lerp(tmpV, wk);
          const halfW = 2.75 + off + lerp(.9, .25, por), halfH = 1.95;
          const fit = 2 * Math.atan(Math.max(halfW / (D * cam.aspect), halfH / D)) * 180 / Math.PI;
          fovT = lerp(fovT, fit, wk);
        }
      }
    } else {
      // down the corridor: a chase camera behind him, whichever way he walks
      const out = hall.mode === 'out', d = out ? -1 : 1;
      tP.set(lerp(cx, M_.x, .5) + mouse.sx * .4, 2.3 + mouse.sy * .15, M_.z + 6.5 * d);
      tL.set(M_.x + mouse.sx * .2, 1.6, M_.z - 6 * d);
    }
  }
  if (Math.abs(cam.fov - fovT) > .01) { cam.fov = damp(cam.fov, fovT, 2.5, dt); cam.updateProjectionMatrix(); }
  if (enterT >= 0) { enterT += dt; const k = easeIO(enterT / 2); tP.lerp(new V3(ZONES[3].cx, 2.6, -8), k * .85); tL.lerp(new V3(ZONES[3].cx, 2.6, -24), k); }
  let cl = snapCam ? 100 : 3.2; snapCam = false;
  if (introT < 1) {
    // galaxy framed edge to edge (loading screen), then pull back out of the screen into the hall
    const th = Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2);
    const dist = Math.min(GAL.h / (2 * th), GAL.w / (2 * th * cam.aspect)) * .93;
    galP.set(GAL.x + mouse.sx * .25, GAL.y + mouse.sy * .12, GAL.z + dist); galL.set(GAL.x + mouse.sx * .1, GAL.y + mouse.sy * .05, GAL.z);
    if (introT < 0) { tP.copy(galP); tL.copy(galL); cl = 100; }
    else {
      introT = Math.min(1, introT + dt / 5.2);
      const k = introT < .5 ? 16 * introT ** 5 : 1 - (-2 * introT + 2) ** 5 / 2; // slow start, long glide
      tP.lerpVectors(galP, tP, k); tP.y += Math.sin(k * Math.PI) * 1.1;
      tL.lerpVectors(galL, tL, k); cl = 100;
    }
  }
  // the 3D galaxy: gathers in on load, tilts with the pointer (real parallax), then flattens into the screen
  // and fades as the camera pulls back into the hall; hidden (no cost) once the intro is over
  if (GAL.pts) {
    const it = introT < 0 ? 0 : introT, flat = ss(0, .32, it), U = GAL.pts.material.uniforms;
    GAL.pts.visible = it < .42;
    if (GAL.pts.visible) {
      U.uT.value = t; U.uFlat.value = flat; U.uOp.value = 1 - ss(.1, .4, it); U.uPR.value = app.pixelRatio;
      U.uIn.value = Math.min(1, U.uIn.value + dt / 2.8);
      const sway = 1 - flat;
      GAL.pts.rotation.y = (mouse.sx * .22 + Math.sin(t * .13) * .07) * sway;
      GAL.pts.rotation.x = (-mouse.sy * .12 + Math.sin(t * .09) * .035) * sway;
    }
    GAL.screen.uniforms.uDim.value = introT >= 1 ? 1 : lerp(.32, 1, ss(.04, .38, it));
  }
  // iris: follows the finger closely while dragged, eases on a click; the light dims with it
  IRIS.o = damp(IRIS.o, IRIS.t, shut ? 14 : 2.4, dt);
  if (Math.abs(IRIS.o - IRIS.t) < .001) IRIS.o = IRIS.t;
  if (IRIS.mat) IRIS.mat.uniforms.uOpen.value = IRIS.o;
  if (IRIS.spot) IRIS.spot.intensity = IRIS.lux * IRIS.o;
  if (IRIS.mesh) IRIS.mesh.userData.label = IRIS.t > .5 ? 'Drag down to close the sky' : 'Drag up to open the sky';
  if (homeShaft) homeShaft.material.uniforms.uS.value = .13 * IRIS.o * clamp(introT < 0 ? 0 : introT * 1.4 - .25);
  camPos.x = damp(camPos.x, tP.x, cl, dt); camPos.y = damp(camPos.y, tP.y, cl, dt); camPos.z = damp(camPos.z, tP.z, cl, dt);
  camLook.x = damp(camLook.x, tL.x, cl, dt); camLook.y = damp(camLook.y, tL.y, cl, dt); camLook.z = damp(camLook.z, tL.z, cl, dt);
  cam.position.copy(camPos); cam.lookAt(camLook);
  scene.fog.color.copy(fogC); scene.fog.density = C.fogD;

  // room state → overlay
  if (started) setActive(Math.round(zoneF(M_.x)));
  on.progress?.(pct(M_.x));
  ringMat.color.setScalar(1.7 + Math.sin(t * 1.3) * .15 + (enterT >= 0 ? enterT * 3 : 0)).multiply(tmpC.setRGB(1, 1.08, 1.22));
  doorMat.color.setRGB(1.1, .85, .58).multiplyScalar(1 + (hover?.userData.kind === 'set' ? .45 : 0) + (enterT >= 0 ? enterT * 2 : 0));
  CONTACT.mail.material.color.lerp(tmpC.setHex(hover?.userData.kind === 'mail' ? 0xffd9a0 : 0xffffff), 1 - Math.exp(-8 * dt));
  frameMats.forEach((m, k) => m.color.setScalar(1.35 + .3 * Math.sin(t * 1.4 - k * .6)));
  // the crew screen: fully off (and not drawn) until he sits down to watch; flipping files glitches it briefly
  {
    const p = ROOM.holo, tgt = hall?.open ? 1 : 0;
    p.on = damp(p.on, tgt, tgt > p.on ? 2.2 : 4, dt); if (p.on < .002 && !tgt) p.on = 0;
    p.g = damp(p.g, 0, 5, dt);
    // swap the file at the height of the glitch
    const i = hall ? hall.i : p.i;
    if (i !== p.i && (p.g < .75 || p.on < .05)) { p.i = i; p.mat.uniforms.tMap.value = p.cards[i]; }
    p.mat.uniforms.uOn.value = p.on; p.mat.uniforms.uG.value = p.g;
    // (not drawn while off; it still catches the pointer: the raycast ignores visibility)
    p.p.visible = p.on > .003;
    // the shown file's 3D crew member, powered and glitched with the display
    p.models.forEach((m, k) => {
      if (!m) return;
      m.visible = k === p.i && p.on > .003;
      const u = m.material.uniforms; u.uOn.value = p.on; u.uG.value = p.g; u.uPR.value = app.pixelRatio;
    });
    p.p.userData.label = hall?.open ? 'Next crew file →' : 'Sit down and watch the crew files';
    // the power LED breathes while the screen is off, flashes as it comes on, and dims once it is on
    const pr = hall && hall.pressT > 0 ? clamp(1 - (T - hall.pressT) / .5) : 0;
    ROOM.btnMat.color.setRGB(1.6, 1.2, .75).multiplyScalar((hall?.open ? .55 : .75 + .35 * Math.sin(t * 3)) + pr * 1.6);
  }

  // lounge props: the lamp dims / brightens, steam curls off the mug for a few seconds after it is clicked
  {
    const L = ROOM.lamp; L.k = damp(L.k, L.on ? 1 : 0, 5, dt);
    const nd = 1 - .6 * napK; // (it dims while he naps)
    L.light.intensity = 7 * L.k * nd; L.shade.material.emissiveIntensity = .04 + 1.26 * L.k * nd;
    L.hit.userData.label = L.on ? 'Switch the lamp off' : 'Switch the lamp on';
    ROOM.sofaHit.userData.label = hall?.seated ? 'Stand up' : 'Sit on the sofa';
    ROOM.cup.hit.userData.label = ROOM.cup.state === 'held' ? 'Take a sip' : 'Have a coffee';
    const S = ROOM.steam, e = T - S.t, cp = ROOM.cup.g.position;
    S.x = cp.x; S.y = cp.y + .06; S.z = cp.z;
    S.puffs.forEach((s, k) => {
      const a = e - k * .4, p = (a % 1.8) / 1.8, live = a > 0 && a < 4.2;
      s.visible = live; if (!live) return;
      s.position.set(S.x + Math.sin(p * 5 + k) * .03, S.y + p * .5, S.z + Math.cos(p * 4 + k) * .02);
      s.scale.setScalar(.07 + p * .2); s.material.opacity = Math.sin(p * Math.PI) * .6 * clamp((5 - e) / 1.2);
    });
  }
  // the rest of the lounge: window, mood, clock, record player, plant, book, phone, his Z's and his click target
  {
    const k4 = 1 - Math.exp(-4 * dt);
    // mood dimmer
    const MD = MOODS[ROOM.mood.i], LT = ROOM.light;
    LT.main.color.lerp(tmpC.setHex(MD.main[0]), k4); LT.main.intensity = damp(LT.main.intensity, MD.main[1], 4, dt);
    LT.side.color.lerp(tmpC.setHex(MD.side[0]), k4); LT.side.intensity = damp(LT.side.intensity, MD.side[1], 4, dt);
    LT.cove.color.lerp(tmpC.setRGB(...MD.cove), k4); ROOM.mood.led.color.lerp(tmpC.setRGB(...MD.led), k4);
    ROOM.mood.knob.rotation[ROOM.mood.spinAxis] = damp(ROOM.mood.knob.rotation[ROOM.mood.spinAxis], -ROOM.mood.i * 1.4, 6, dt);
    ROOM.mood.hit.userData.label = `Mood: ${MOODS[(ROOM.mood.i + 1) % MOODS.length].name.toLowerCase()}`;
    // clock: the visitor's local time
    const ms = Date.now() - tzOff, CK = ROOM.clock;
    CK.s.rotation.z = -(ms / 1000 % 60) / 60 * Math.PI * 2;
    CK.m.rotation.z = -(ms / 60000 % 60) / 60 * Math.PI * 2;
    CK.h.rotation.z = -(ms / 3600000 % 12) / 12 * Math.PI * 2;
    // record player: the platter spins up, the arm swings over; the music only plays while he's in the lounge
    const R = ROOM.rec;
    if (R.on && !hall) record(false);
    R.spin = damp(R.spin, R.on ? 3.5 : 0, R.on ? 2 : 1.2, dt); R.plat.rotation.y += R.spin * dt;
    R.armK = damp(R.armK, R.on ? 1 : 0, 3, dt); R.arm.rotation.y = .65 * R.armK;
    R.hit.userData.label = R.on ? 'Stop the record' : 'Play a record';
    const M = MUSIC;
    if (M.ctx) {
      const ct = M.ctx.currentTime;
      if (R.on) {
        if (M.next < ct) M.next = ct + .05; // (fell behind while the tab was hidden)
        while (M.next < ct + .2) { musicStep(M.step, M.next); M.next += M.step % 2 ? S16 * .9 : S16 * 1.1; M.step++; }
      }
      const vol = R.on && hall ? (inRoom() ? .55 : .2) : 0;
      if (vol !== M.vol) {
        M.vol = vol; M.gain.gain.setTargetAtTime(vol, ct, .3);
        if (!vol) M.off = T; else if (M.ctx.state === 'suspended') M.ctx.resume();
      }
      if (!M.vol && M.off && T - M.off > 2 && M.ctx.state === 'running') { M.off = 0; M.ctx.suspend(); }
    }
    // plant: grows a little each watering, sways after it, and stirs a little all the time
    const PL = ROOM.plant; PL.k = damp(PL.k, PL.kT, 1.5, dt); PL.g.scale.setScalar(PL.k);
    const sw = T - PL.sway < 4 ? (1 - (T - PL.sway) / 4) : 0;
    PL.leaves.forEach((l, i) => { l.rotation.z = Math.sin(t * 1.1 + i * 1.7) * .03 + Math.sin(t * 6 + i) * .14 * sw; });
    // water from the can's spout while he pours
    const CN = ROOM.can, pourOn = CN.pour > .6;
    if (pourOn) { CN.g.localToWorld(camTmp.copy(CN.tip)); tmpV.set(Math.sin(M_.yaw), 0, Math.cos(M_.yaw)); }
    ROOM.drops.forEach((d, k) => {
      d.visible = pourOn; if (!pourOn) return;
      const p = (t * 1.8 + k / 8) % 1;
      d.position.copy(camTmp).addScaledVector(tmpV, p * .1); d.position.y -= p * p * .6;
      d.visible = d.position.y > .38;
    });
    // book: the cover opens on a quote
    const BK = ROOM.book; BK.k = damp(BK.k, BK.open ? 1 : 0, 5, dt); BK.piv.rotation.z = BK.k * 2.95;
    BK.hit.userData.label = BK.open ? 'Close the book' : 'Read a page';
    // phone: a message waits now and then; it buzzes every few seconds until it's read
    const PH = ROOM.phone;
    if (!PH.pend && T > PH.next) PH.pend = true;
    const buzz = PH.pend && (T % 6) < .45;
    PH.g.position.x = ROOM.phoneX + (buzz ? Math.sin(T * 90) * .004 : 0);
    PH.scr.color.setRGB(...(PH.pend ? [.55, .62, .75].map(v => v * (buzz ? 1.8 : .8)) : [0, 0, 0]));
    PH.hit.userData.label = PH.pend ? 'A new message' : 'No new messages';
    // Z's while he naps
    if (bones && napK > .3) bones.head.getWorldPosition(camTmp);
    ROOM.zz.forEach((z, k) => {
      z.visible = napK > .3; if (!z.visible) return;
      const p = (t * .35 + k / 3) % 1;
      z.position.set(camTmp.x + .1 + p * .2, camTmp.y + .3 + p * .5, camTmp.z - p * .1);
      z.scale.setScalar(.1 + p * .12); z.material.opacity = Math.sin(p * Math.PI) * clamp((napK - .3) / .5);
    });
    // his click target follows him (lower when he sits)
    ROOM.manHit.position.set(man.position.x, man.position.y + .85, M_.z);
  }

  // hover label + cursor
  const h = started && !entering && !modal && !drag && mouse.active ? pick() : null;
  hover = h;
  const labTxt = holdLab || (h ? h.userData.label : '');
  if (labTxt || labLast) on.label?.(labTxt, mouse.px, mouse.py);
  labLast = labTxt;
  const cur = !started ? 'default' : shut || h?.userData.kind === 'oculus' ? 'ns-resize' : drag?.follow ? 'grabbing' : h ? 'pointer' : 'grab';
  if (cur !== cursorLast) { canvas.style.cursor = cur; cursorLast = cur; }
  screens.forEach(s => { s.h = damp(s.h, hover === s.s ? 1 : 0, 6, dt); s.mat.color.setScalar(.92 + s.h * .45); });
  // the LED walls only run while he's in (or next to) Projects; they fade up once a frame is decoded
  const ledOn = !hall && Math.abs(zoneF(M_.x) - 3) < 1;
  leds.forEach(l => {
    if (ledOn && !l.playing) { l.playing = true; l.v.play().catch(() => { l.playing = false; }); }
    else if (!ledOn && l.playing) { l.playing = false; l.v.pause(); }
    l.uOn.value = damp(l.uOn.value, l.playing && l.v.readyState >= 2 ? 1 : 0, 3, dt);
  });
  // the Home screen's "coming soon" reel: runs once the intro has landed while he's in (or next to) Home, and
  // cross-fades in over the galaxy once a frame is decoded (the galaxy shows again while it's paused)
  {
    const g = GAL.vid, homeOn = introT >= 1 && !hall && zoneF(M_.x) < 1;
    if (homeOn && !g.playing) { g.playing = true; if (g.v.preload !== 'auto') g.v.preload = 'auto'; g.v.play().catch(() => { g.playing = false; }); }
    else if (!homeOn && g.playing) { g.playing = false; g.v.pause(); }
    const u = GAL.screen.uniforms.uMix, k = damp(u.value, g.playing && g.v.readyState >= 2 ? 1 : 0, 1.6, dt);
    u.value = k < .002 ? 0 : k;
    GAL.soon.material.opacity = .92 * ss(.35, 1, k); GAL.soon.visible = k > .35;
  }
});

app.start();

const api = {
  zones: ZONES.map(({ id, name, k, h, p, set, contact, stop }) => ({ id, name, k, h, p, set: !!set, contact: !!contact, at: pct(stop) })),
  startZone,
  enter: enterBuilding,
  goTo: i => goTo(i),
  // tour(false) = walking guided tour, tour(true) = the same route at a run.
  // If a tour is already running this only changes his pace; it never skips a room.
  tour: (fast = false) => {
    if (!started || entering) return;
    tourFast = !!fast;
    if (tour) { if (Math.abs(xT - M_.x) > 1.2) running = tourFast; on.tour?.(tourFast ? 'run' : 'walk'); return; }
    tour = true; on.tour?.(tourFast ? 'run' : 'walk');
    // standing in a room: head for the next one; mid-way between rooms: finish the current leg first
    const atStop = Math.abs(M_.x - ZONES[curStop].stop) < .4;
    goTo(atStop ? Math.min(ZONES.length - 1, curStop + 1) : curStop, true);
  },
  // change pace without starting a tour (applies live if one is running)
  setTourPace: fast => {
    tourFast = !!fast;
    if (tour) { if (Math.abs(xT - M_.x) > 1.2) running = tourFast; on.tour?.(tourFast ? 'run' : 'walk'); }
  },
  stopTour: () => { if (tour) running = false; endTour(); },
  enterSet: () => { if (!started) return; if (Math.abs(M_.x - ZONES[3].stop) > 4) goTo(3); else enterSet(); },
  setModal: v => { modal = !!v; },
  // the soul scene past Contact: leave for it, come back to a room (default Contact), or be reborn at Home
  beyond: () => goBeyond(),
  resumeFromSoul: i => resumeFromSoul(i),
  rebirth: () => rebirth(),
  // About: crew list, walk to the lounge (from anywhere: he first goes to About), watch the crew files (he sits
  // down on the sofa first if needed; again switches the screen off), flip to a crew file, walk back out
  crew: CREW.map(([role, focus]) => ({ role, focus })),
  hall: () => enterHall(),
  crewFiles: () => pressBtn(),
  sofa: () => sofa(),
  coffee: () => coffee(),
  record: () => { if (hall && inRoom()) record(!ROOM.rec.on); },
  lamp: () => { if (hall && inRoom()) { ROOM.lamp.on = !ROOM.lamp.on; on.hall?.(hallInfo()); } },
  skipHall: () => skipHall(),
  hallGo: i => hallGo(i),
  leaveHall: () => exitHall(),
  dispose() {
    if (disposed) return; disposed = true;
    app.stop();
    cleanups.forEach(f => f()); timers.forEach(clearTimeout); timers.clear();
    mixer?.stopAllAction(); mixers.forEach(m => m.stopAllAction());
    [...leds, GAL.vid].forEach(({ v }) => { v.pause(); v.removeAttribute('src'); v.load(); });
    const seen = new Set();
    scene.traverse(o => {
      o.geometry?.dispose();
      (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => {
        if (!m || seen.has(m)) return; seen.add(m);
        Object.values(m).forEach(v => { if (v && v.isTexture) v.dispose(); });
        if (m.uniforms) Object.values(m.uniforms).forEach(u => { if (u.value && u.value.isTexture) u.value.dispose(); });
        m.dispose();
      });
    });
    refl.getRenderTarget().dispose();
    key.shadow.map?.dispose();
    app.composer.dispose();
    renderer.dispose();
  },
};
if (debug) window.__w = { PT, X, MUSIC, gesture, water, idle: s => { userT = idleFrom = now() - s; }, IRIS, ROOM, cam, scene, renderer, app, M_, ZONES, api, get state() { return { x: +M_.x.toFixed(2), z: +M_.z.toFixed(2), hall: hall ? { mode: hall.mode, open: hall.open, i: hall.i, left: hall.path.length, seated: !!hall.seated, sit: +sitK.toFixed(2), cup: ROOM.cup.state, water: hall.water || 0 } : null, gest: gest?.k || null, nap: +napK.toFixed(2), xT: +xT.toFixed(2), v: +M_.v.toFixed(2), running, tour: tour ? (tourFast ? 'run' : 'walk') : null, stop: curStop, active, started, ready, mixer: !!mixer, gait: { w: +GAIT.walk.toFixed(2), r: +GAIT.run.toFixed(2) } }; } };
return api;
}
