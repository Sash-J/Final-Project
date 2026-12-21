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
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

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
  const minPR = Math.min(maxPR, .7);
  let pr = LOW ? Math.min(1, maxPR) : maxPR;
  // the canvas's own antialias is unused once a composer draws into a target, so MSAA goes on the target instead
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(pr);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(opt.fov, window.innerWidth / window.innerHeight, .1, 600);
  const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: renderer.capabilities.isWebGL2 ? 4 : 0 });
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
    if (avg > 1 / 40 && pr > minPR) { ceil = pr - .05; next = Math.max(minPR, pr - .15); }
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
    start() { resize(); loop(); },
    stop() { cancelAnimationFrame(raf); },
  };
}

/**
 * Mounts the building on `canvas`.
 * on: { ready(), active(i), progress(0..1), label(text,x,y), fade(bool), lightbox(url, caption?), enterSet(), tour(mode), hall({i,n,role,focus,text} | null) }
 */
export function createBuildingScene(canvas, { assetBase = '/building', imgBase = '/experience/sites/img', logoUrl = '/logo.png', startRoom = '', fontsReady = Promise.resolve(), debug = false, on = {} } = {}) {
let disposed = false;
const cleanups = [];
const listen = (t, ev, fn, o) => { t.addEventListener(ev, fn, o); cleanups.push(() => t.removeEventListener(ev, fn, o)); };
const timers = new Set();
const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); if (!disposed) fn(); }, ms); timers.add(id); return id; };

const app = createApp(canvas, { fov: 42, bloom: [.5, .5, 1.0], grain: .05, vignette: .55, dpr: 1.5 }, listen);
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
        float n = fbm(q*.9)*.55 + fbm(q*5.3)*.3 + noise(q*37.)*.15;
        vec2 cell = flr ? vec2(4.,4.) : vec2(2.4,1.2);
        vec2 g = fract(q/cell); vec2 dd = min(g,1.-g)*cell;
        float seam = 1.-smoothstep(.0,.02,min(dd.x,dd.y));
        vec2 tc = (fract(q/(cell*.5))-.5)*cell*.5;
        float tie = flr ? 0. : 1.-smoothstep(.022,.036,length(tc));
        float stain = flr ? 0. : smoothstep(.55,.9,fbm(vec2(q.x*.6,q.y*.12)))*.28;
        diffuseColor.rgb *= (.6+n*.65)*(1.-seam*.45)*(1.-tie*.6)*(1.-stain);
        ${floor ? 'diffuseColor.a = clamp(.66+n*.34-seam*.2,0.,1.);' : ''}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n roughnessFactor = clamp(roughnessFactor+(n-.5)*.35,.05,1.);');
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
  const { font = '300 120px Unbounded', w = 6, color = '#e9e6df', lh = 1.12, align = 'center', op = .92, ls = '0px' } = o;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, opacity: op }));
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
    m.scale.set(w, w * c.height / c.width, 1);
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
  const gm = new THREE.Mesh(new THREE.PlaneGeometry(GAL.w, GAL.h), gal); GAL.x = cx - 6; GAL.z = -z.back + .02; gm.position.set(GAL.x, GAL.y, GAL.z); scene.add(gm);
  boxE(cx - 14.2, cx + 2.2, 9.2, 9.5, -z.back, -z.back + .3, M.black);
  point(cx - 6, 4, -12, 18, 0x8293bd, 18);
  // freestanding wall with the name
  box(9, z.H, 1.2, cx + 8.6, z.H / 2, -12, M.wall);
  // studio logo (white on transparent) on the name wall
  const logo = new THREE.Mesh(new THREE.PlaneGeometry(7.5, 7.5), new THREE.MeshBasicMaterial({
    map: tex(logoUrl), transparent: true, depthWrite: false, color: 0xe9e6df, opacity: .92 }));
  logo.position.set(cx + 8.6, 6.1, -11.38); scene.add(logo);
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

/* ===== 04 PROJECTS: ring light, vitrines, the door to the set ===== */
const WORK = [
  ['rotunda-oculus', 'Arrival', 'The Quiet Hours'], ['hand-startrails', 'Event Horizon', 'Mira Vale'],
  ['monolith-stairs', 'Monolith', 'Kasso'], ['kneeling-oculus', 'Low Tide', 'Juno & The Wire'],
];
const vitrines = [];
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
  const baseMat = new THREE.MeshStandardMaterial({ color: 0x3a434c, emissive: 0x8fb2da, emissiveIntensity: .45, roughness: .4 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x9fb2c6, transparent: true, opacity: .1, roughness: .05, metalness: .8, depthWrite: false });
  const edgeMat = new THREE.LineBasicMaterial({ color: 0xd6e6ff, transparent: true, opacity: .55 });
  [[-9, -7], [-5.3, -8.6], [5.3, -8.6], [9, -7]].forEach(([x, vz], i) => {
    const g = new THREE.Group(); g.position.set(cx + x, 0, vz); scene.add(g);
    const b = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1, 1.4), baseMat); b.position.y = .5; g.add(b);
    const gb = new THREE.BoxGeometry(1.32, 1.5, 1.32);
    const gl = new THREE.Mesh(gb, glassMat); gl.position.y = 1.76; g.add(gl);
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(gb), edgeMat); e.position.y = 1.76; g.add(e);
    const im = new THREE.Mesh(new THREE.PlaneGeometry(1, .62), new THREE.MeshBasicMaterial({ map: tex(`${imgBase}/${WORK[i][0]}.jpg`), side: THREE.DoubleSide, color: new THREE.Color(1.15, 1.15, 1.15) }));
    im.position.y = 1.8; g.add(im);
    gl.userData = { kind: 'vitrine', i, label: `${WORK[i][1]} · ${WORK[i][2]}` }; hits.push(gl);
    vitrines.push({ g, im, h: 0 });
  });
}

/* ===== 05 ABOUT: light-frame corridor, with the crew down the hall ===== */
const frameMats = [];
// [role, focus, what they do]: the copy on each hologram, in walking order
const CREW = [
  ['Director', 'Creative lead', 'Sets the vision for every film: the story, the look and the final cut. Every frame answers to it.'],
  ['Co-Director', 'Story & performance', 'Works with the artist and the camera on the day, turning the treatment into scenes that feel lived in.'],
  ['Co-Director', 'Image & light', 'Shapes how each world looks: lenses, light, colour and the grade, from the first test to the last frame.'],
  ['Co-Director', 'Worlds & visuals', 'Builds the sets, live visuals and VFX that put the music in a space you can walk into.'],
  ['Production Manager', 'Schedule & crew', 'Keeps budgets, locations, crew and call sheets in line, so the shoot day runs on time and on brief.'],
];
// where he stands for each role (x, and z per station), where the panels hang (px), and each panel's live state
const HALL = { x: 0, px: 0, z: [], holo: [] };
const two = n => String(n).padStart(2, '0');
// one crew hologram, drawn on a canvas: warm bracket frame, file header, role, focus, description, readout
function crewCard(k) {
  const [role, focus, text] = CREW[k], W_ = 1024, H_ = 640, L_ = 64, R_ = W_ - 64, TW = R_ - L_;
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
  g.fillStyle = 'rgba(236,235,231,0.84)'; g.font = '400 36px "Inter Tight"'; ls('0px');
  const lines = [''];
  text.split(' ').forEach(w => { const s = lines.at(-1) ? `${lines.at(-1)} ${w}` : w; if (g.measureText(s).width > TW && lines.at(-1)) lines.push(w); else lines[lines.length - 1] = s; });
  lines.forEach((l, i) => g.fillText(l, L_, 400 + i * 50));
  g.fillStyle = 'rgba(255,217,160,0.6)'; g.font = '400 20px "IBM Plex Mono"'; ls('4px'); g.fillText('SECTOR 05 · ABOUT US', L_, 590);
  for (let b = 0; b < 22; b++) { const h = 6 + ((b * 37 + k * 11) % 23); g.fillRect(R_ - 6 - b * 12, 592 - h, 6, h); }
  return c;
}
{
  const z = ZONES[4], cx = z.cx, bz = -z.back, L = 30;
  ceilingFlat(z, -14, 14, 3.4, bz);
  boxE(cx - 14, cx - 3.2, 0, z.H + .8, bz - 1, bz, M.wall); boxE(cx + 3.2, cx + 14, 0, z.H + .8, bz - 1, bz, M.wall);
  boxE(cx - 3.2, cx + 3.2, 6.6, z.H + .8, bz - 1, bz, M.wall);
  boxE(cx - 4.2, cx - 3.2, 0, 7.4, bz - L, bz - 1, M.wall); boxE(cx + 3.2, cx + 4.2, 0, 7.4, bz - L, bz - 1, M.wall);
  boxE(cx - 4.2, cx + 4.2, 6.6, 7.4, bz - L, bz - 1, M.ceil);
  boxE(cx - 4.2, cx + 4.2, 0, 7.4, bz - L - 1, bz - L, M.wall);
  for (let k = 0; k < 7; k++) {
    const fz = bz - 1.4 - k * 4.4, mat = glow(2.6, 2.6, 2.75); frameMats.push(mat);
    const add = (w, h, x, y) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, .05), mat); m.position.set(cx + x, y, fz); scene.add(m); };
    add(.05, 6.5, -3.14, 3.3); add(.05, 6.5, 3.14, 3.3); add(6.3, .05, 0, 6.53);
  }
  const big = glow(2.8, 2.8, 2.9); frameMats.push(big);
  [[.08, 6.6, -3.25, 3.3], [.08, 6.6, 3.25, 3.3], [6.58, .08, 0, 6.6]].forEach(([w, h, x, y]) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, .08), big); m.position.set(cx + x, y, bz + .05); scene.add(m); });
  box(4.6, 1.15, .18, cx, 2.9, bz - L + .2, M.metal);
  const scr = new THREE.Mesh(new THREE.PlaneGeometry(4.2, .9), glow(.55, .58, .62)); scr.position.set(cx, 2.9, bz - L + .3); scene.add(scr);
  const s1 = sign(['About us'], { font: '400 120px Inter Tight', w: 1.9, color: '#121314', op: 1 }); s1.position.set(cx, 2.9, bz - L + .32);
  box(5.4, 1.2, .25, cx, 7.9, bz + .14, M.metal);
  const s2 = sign(['About us'], { font: '300 120px Inter Tight', w: 2.8, color: '#101112', op: 1 }); s2.position.set(cx, 7.9, bz + .28);
  point(cx, 5.8, bz - 8, 22, 0xe8eeff, 14); point(cx, 5.8, bz - 22, 22, 0xe8eeff, 14);
  point(cx, 4, -4, 14, 0xfff1dc, 14);
  // vertical light strip on the right wall
  const st = new THREE.Mesh(new THREE.BoxGeometry(.06, 7, .06), big); st.position.set(cx + 8.5, 3.5, bz + .05); scene.add(st);

  // the corridor mouth: click it and he walks in (kept invisible, it only catches the pointer)
  const mouth = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 6.6), new THREE.MeshBasicMaterial({ visible: false }));
  mouth.position.set(cx, 3.3, bz - .9); scene.add(mouth);
  mouth.userData = { kind: 'hall', label: 'Walk into the hall →' }; hits.push(mouth);

  // crew holograms, one between each pair of light frames; he stops in front of each, a little to the left
  HALL.x = cx - .9; HALL.px = cx + .7;
  CREW.forEach((c, k) => {
    const pz = bz - 1.4 - (k + .5) * 4.4;
    HALL.z.push(pz + 2.6);
    const mat = new THREE.ShaderMaterial({
      uniforms: { tMap: { value: null }, uOn: { value: 0 }, uT: { value: 0 } },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
      vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
      fragmentShader: `uniform sampler2D tMap; uniform float uOn,uT; varying vec2 vUv;
        float h(float n){ return fract(sin(n*91.7)*43758.5453); }
        void main(){
          // rows tear sideways while it powers up or down
          float g=uOn*(1.-uOn)*4., row=floor(vUv.y*36.);
          vec2 uv=vUv+vec2((h(row+floor(uT*24.))-.5)*.05*g*step(.55,h(row*3.1+floor(uT*24.))),0.);
          vec4 tx=texture2D(tMap,uv);
          float scan=.8+.2*sin(vUv.y*720.-uT*5.);
          float sweep=exp(-pow((fract(uT*.18)-(1.-vUv.y))*14.,2.));
          float flick=.95+.05*sin(uT*41.)*sin(uT*13.);
          vec3 c=tx.rgb*tx.a*scan*flick*(1.+sweep*.6)*1.5 + vec3(1.,.85,.62)*sweep*.025;
          gl_FragColor=vec4(c*uOn,1.); }`,
    });
    shaftMats.push(mat);
    const p = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 2), mat); p.position.set(HALL.px, 3.4, pz); scene.add(p);
    // smoked glass just behind the light, so the hall beyond doesn't show through the text
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(3.14, 1.94), new THREE.MeshBasicMaterial({ color: 0x07080a, transparent: true, opacity: 0, depthWrite: false, fog: false }));
    glass.position.set(HALL.px, 3.4, pz - .03); scene.add(glass);
    p.userData = { kind: 'role', i: k, label: c[0], draw: () => {
      mat.uniforms.tMap.value?.dispose();
      const t = new THREE.CanvasTexture(crewCard(k)); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
      mat.uniforms.tMap.value = t;
    } };
    p.userData.draw(); signs.push(p); hits.push(p);
    // floor projector: a metal plinth with a warm slot, throwing a thin fan of light up to the panel
    box(1.3, .1, .3, HALL.px, .05, pz, M.metal);
    const slot = glow(1, .85, .63); const sm = new THREE.Mesh(new THREE.BoxGeometry(1.1, .02, .06), slot); sm.position.set(HALL.px, .11, pz); scene.add(sm);
    const fan = shaft(HALL.px, .11, 2.4, pz, 1.6, .5, 1, .06, 0xffd9a0, .03);
    HALL.holo.push({ p, mat, glass, slot, fan, on: 0 });
  });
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
{
  const z = ZONES[6], cx = z.cx;
  ceilingFlat(z, -14, 14, 3.4, -6);
  box(9, 8.4, 1, cx + 6.5, 4.2, -10, M.wall);
  const s1 = sign(['contact us'], { font: '300 120px Inter Tight', w: 3.8 }); s1.position.set(cx + 6.2, 6.6, -9.48);
  const s2 = sign(['hello@visiondivision.studio', 'Bookings · Music videos · Live visuals', 'Studio open Mon–Sat · 09:00–19:00'],
    { font: '400 64px IBM Plex Mono', w: 3.8, align: 'left', lh: 1.6, color: '#d7d4cd', op: .85 });
  s2.position.set(cx + 6.2, 5.2, -9.48);
  box(1.4, z.H + .8, 2.4, cx + 14.7, (z.H + .8) / 2, -1, M.dark);
  point(cx + 4, 5, -5, 18, 0xfff1dc, 16);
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
key.shadow.mapSize.setScalar(LOW ? 512 : 1024); key.shadow.bias = -.0004; key.shadow.normalBias = .02; key.shadow.camera.near = 2; key.shadow.camera.far = 20;
scene.add(key, key.target);

let mixer = null; const act = {};
const GAIT = { walk: 1.6, run: 4.6 }; // natural speeds of the clips (m/s), measured on load
const mixers = [];
// x/v: position and speed along the building; z/s: depth and speed while he is in the About hall
const M_ = { x: X0 + 1, z: 0, v: 0, s: 0, yaw: Math.PI / 2, idleT: 0 };
let xT = M_.x;
/* The astronaut: an original figure drawn in a soft, illustrated style (pastel suit, two-tone shading with a
   gentle terminator, warm rim light, no outlines). It is built from rounded suit parts mounted on the animated
   Mixamo skeleton in Xbot.glb, so every part moves with its joint and the walk / run / idle clips play as-is. */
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
// helmet visor: painted, not mirrored: night blue below rising to a warm amber sky, a warm edge and one highlight
const visorMat = new THREE.ShaderMaterial({
  vertexShader: `varying vec3 vN, vV; void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.); vV = -mv.xyz; vN = normalMatrix * normal; gl_Position = projectionMatrix * mv; }`,
  fragmentShader: `varying vec3 vN, vV; void main(){
    vec3 n = normalize(vN), v = normalize(vV);
    vec3 c = mix(vec3(.03, .045, .09), vec3(.62, .46, .3), smoothstep(-.35, .9, n.y));
    c += vec3(1., .85, .63) * pow(1. - abs(dot(n, v)), 2.) * .5;
    c += vec3(1.) * smoothstep(.965, .995, dot(n, normalize(vec3(-.45, .55, .7)))) * .9;
    gl_FragColor = vec4(c, 1.); }`,
});
// a rounded, tapered limb segment along +Y: radius rA at the joint, rB at the far end
function pill(len, rA, rB, seg = 18) {
  const pts = [];
  for (let i = 0; i <= 6; i++) { const a = -Math.PI / 2 + i / 6 * Math.PI / 2; pts.push(new THREE.Vector2(Math.max(1e-4, rA * Math.cos(a)), rA * Math.sin(a))); }
  for (let i = 0; i <= 6; i++) { const a = i / 6 * Math.PI / 2; pts.push(new THREE.Vector2(Math.max(1e-4, rB * Math.cos(a)), len + rB * Math.sin(a))); }
  return new THREE.LatheGeometry(pts, seg);
}
function buildAstronaut(root) {
  const J = n => root.getObjectByName(`mixamorig${n}`);
  root.updateMatrixWorld(true);
  const P = n => J(n).getWorldPosition(new V3());
  const k = P('HeadTop_End').y / 1.8; // sizes below are for a 1.8 m figure
  const UP = new V3(0, 1, 0), FWD = new V3(0, 0, 1), Q = (from, to) => new THREE.Quaternion().setFromUnitVectors(from, to);
  const C = { suit: illo(0xf1ece2), soft: illo(0xd8d2c6, .22), gold: illo(0xe8b04e, .3, .1), blue: illo(0x7f97b2, .25), dark: illo(0x3c4656, .2, .05) };
  // parts are placed in world space (rest pose), then re-parented to their joint keeping that placement
  const put = (bone, geo, mat, pos, quat, scale, shadow = true) => {
    const m = new THREE.Mesh(geo, mat); m.position.copy(pos);
    if (quat) m.quaternion.copy(quat); if (scale) m.scale.copy(scale);
    m.castShadow = shadow; m.updateMatrixWorld(); J(bone).attach(m); return m;
  };
  const limb = (a, b, rA, rB, mat, bone = a, scale) => {
    const A = P(a), d = P(b).sub(A), len = d.length();
    return put(bone, pill(len, rA * k, rB * k), mat, A, Q(UP, d.normalize()), scale);
  };
  const cuff = (a, b, f, r, mat) => {
    const A = P(a), d = P(b).sub(A);
    return put(a, new THREE.TorusGeometry(r * k, .022 * k, 10, 28), mat, A.addScaledVector(d, f), Q(FWD, d.normalize()));
  };
  const ball = (bone, r, mat, at = P(bone), scale) => put(bone, new THREE.SphereGeometry(r * k, 24, 16), mat, at, null, scale);

  for (const s of ['Left', 'Right']) {
    limb(`${s}Arm`, `${s}ForeArm`, .085, .076, C.suit);
    limb(`${s}ForeArm`, `${s}Hand`, .076, .07, C.suit);
    cuff(`${s}ForeArm`, `${s}Hand`, .9, .072, C.gold);
    limb(`${s}Hand`, `${s}HandMiddle2`, .064, .052, C.blue);              // mitten glove
    ball(`${s}Arm`, .1, C.soft);                                            // shoulder joint
    limb(`${s}UpLeg`, `${s}Leg`, .102, .09, C.suit);
    limb(`${s}Leg`, `${s}Foot`, .09, .082, C.suit);
    ball(`${s}Leg`, .088, C.soft);                                          // knee pad
    cuff(`${s}Leg`, `${s}Foot`, .86, .086, C.gold);
    limb(`${s}Foot`, `${s}Toe_End`, .088, .068, C.dark);                   // boot
  }
  // torso, pelvis and waist ring
  limb('Hips', 'Neck', .2, .21, C.suit, 'Spine1', new V3(1.12, 1, .82));
  limb('LeftUpLeg', 'RightUpLeg', .14, .14, C.soft, 'Hips');
  put('Spine', new THREE.TorusGeometry(.215 * k, .03 * k, 10, 36), C.gold, P('Spine'), Q(FWD, UP), new V3(1.1, .84, 1));
  put('Neck', new THREE.TorusGeometry(.12 * k, .04 * k, 10, 28), C.blue, P('Neck'), Q(FWD, UP));
  // helmet, visor and a small antenna
  const hc = P('Head').lerp(P('HeadTop_End'), .45);
  ball('Head', .235, C.suit, hc);
  put('Head', new THREE.SphereGeometry(.22 * k, 32, 20), visorMat, hc.clone().add(new V3(0, -.01, .1).multiplyScalar(k)), null, new V3(.9, .74, .78), false);
  put('Head', new THREE.CylinderGeometry(.009 * k, .009 * k, .17 * k, 8), C.dark, hc.clone().add(new V3(.15, .16, -.06).multiplyScalar(k)));
  ball('Head', .022, C.gold, hc.clone().add(new V3(.15, .25, -.06).multiplyScalar(k)));
  // life-support pack on the back, with a gold band; a small control box on the chest
  const ch = P('Spine2');
  put('Spine2', new RoundedBoxGeometry(.4 * k, .5 * k, .18 * k, 4, .05 * k), C.soft, ch.clone().add(new V3(0, -.04, -.21).multiplyScalar(k)));
  put('Spine2', new RoundedBoxGeometry(.41 * k, .06 * k, .19 * k, 2, .02 * k), C.gold, ch.clone().add(new V3(0, .1, -.21).multiplyScalar(k)));
  put('Spine2', new RoundedBoxGeometry(.2 * k, .12 * k, .06 * k, 3, .02 * k), C.blue, ch.clone().add(new V3(0, -.05, .17).multiplyScalar(k)));
  ball('Spine2', .018, C.gold, ch.clone().add(new V3(.05, -.04, .2).multiplyScalar(k)));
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
  mixer = new THREE.AnimationMixer(root);
  for (const n in clips) { act[n] = mixer.clipAction(clips[n]); act[n].play(); act[n].setEffectiveWeight(n === 'Idle' ? 1 : 0); }
  // a second astronaut standing on the round stage in VISION
  const other = SkeletonUtils.clone(root); other.position.set(ZONES[2].cx + 1.8, .9, -10.5); other.rotation.y = -2.4; scene.add(other);
  other.traverse(o => { if (o.isMesh) o.castShadow = false; });
  const om = new THREE.AnimationMixer(other); if (clips.Idle) { const a = om.clipAction(clips.Idle); a.play(); a.time = 1.3; } mixers.push(om);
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
// About hall: null outside; { i } = the crew station he is at or heading to (i = -1: walking back out)
let hall = null, hallAcc = 0, hallLast = 0, hallLock = false;
// set when the hall is asked for from elsewhere: he walks to About and carries straight on in (any other input cancels it)
let hallPending = false;
const hallInfo = () => hall && hall.i >= 0 ? { i: hall.i, n: CREW.length, role: CREW[hall.i][0], focus: CREW[hall.i][1], text: CREW[hall.i][2] } : null;
function enterHall() {
  if (!started || entering || modal) return;
  if (hall) return hallGo(Math.max(0, hall.i));
  if (Math.abs(M_.x - ZONES[4].stop) > 1.2) { goTo(4); hallPending = true; return; }
  hallPending = false; endTour(); running = false; curStop = 4; lastInput = -9;
  hall = { i: 0 }; M_.s = Math.min(Math.abs(M_.v), GAIT.walk); on.hall?.(hallInfo()); // keep his momentum through the turn
}
function hallGo(i) {
  if (!hall) return;
  if (i < 0) return exitHall();
  hall.i = Math.min(CREW.length - 1, i); on.hall?.(hallInfo());
}
function exitHall() { if (!hall || hall.i < 0) return; hall.i = -1; on.hall?.(null); }
const now = () => performance.now() / 1000;
function endTour() { if (!tour) return; tour = false; on.tour?.(null); }
// walking is the default; a fast scroll (or a menu jump) makes him run
let scrollRate = 0, running = false;
const RUN_RATE = 5.5; // decayed metres of scroll input: ~3+ wheel notches in quick succession
function nudge(d) {
  if (!started || entering || modal) return;
  if (hall) {
    // in the hall one scroll gesture steps one role; a pause of .45 s starts a new gesture
    // (trackpad inertia keeps sending events, so the gesture stays locked until they stop)
    const T = now(); if (T - hallLast > .45) { hallAcc = 0; hallLock = false; } hallLast = T;
    if (hallLock) return;
    hallAcc += d;
    if (Math.abs(hallAcc) > 1.6) { hallGo(hall.i + Math.sign(hallAcc)); hallLock = true; }
    return;
  }
  endTour(); hallPending = false;
  xT = clamp(xT + d, X0 + 1, X1); lastInput = now(); if (Math.abs(d) > .01) lastDir = Math.sign(d);
  scrollRate += Math.abs(d); if (scrollRate > RUN_RATE) running = true;
}
listen(window, 'wheel', e => { const d = (e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY) || e.deltaX; nudge(clamp(d, -160, 160) * .022); }, { passive: true });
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
function followCursor() {
  if (!drag || !started || entering || hall) return '';
  if (!drag.follow && now() - drag.t0 > .2) drag.follow = true;
  if (!drag.follow) return '';
  manScr.set(M_.x, 1.1, 0).project(cam);
  const dx = drag.x - (manScr.x * .5 + .5) * window.innerWidth;
  endTour(); running = false; lastInput = -9; hallPending = false;
  if (Math.abs(dx) < 34) { xT = M_.x; return ''; }
  const dir = Math.sign(dx); lastDir = dir;
  xT = clamp(M_.x + dir * 2.4, X0 + 1, X1);
  return dir > 0 ? 'Walk →' : '← Walk';
}
listen(window, 'keydown', e => {
  if (!started || entering || modal) return;
  if (e.target instanceof HTMLElement && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
  if (hall) {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'PageDown') { e.preventDefault(); hallGo(hall.i + 1); }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp') { e.preventDefault(); hallGo(hall.i - 1); }
    if (e.key === 'Escape') exitHall();
    return;
  }
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'PageDown') { e.preventDefault(); goTo(Math.min(ZONES.length - 1, curStop + 1)); }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp') { e.preventDefault(); goTo(Math.max(0, curStop - 1)); }
});
let enterT = -1, snapCam = false;
function goTo(i, keepTour) {
  if (!started || entering) return; if (!keepTour) endTour(); hallPending = false;
  if (hall) {
    // About: walk back out of the hall. Anywhere else: cut through black rather than walk through the walls
    if (i === 4) { exitHall(); curStop = 4; return; }
    curStop = i; lastInput = -9; on.fade?.(true);
    later(() => {
      hall = null; on.hall?.(null); M_.z = 0; M_.s = 0; M_.v = 0;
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
  // once inside the hall, its (invisible) mouth no longer catches the pointer
  const h = ray.intersectObjects(hits, false).find(x => !(hall && x.object.userData.kind === 'hall'));
  return h && h.distance < 40 ? h.object : null;
}
function click() {
  if (!started || entering || modal) return; const o = pick(); if (!o) return; const u = o.userData;
  if (u.kind === 'set') {
    if (Math.abs(M_.x - ZONES[3].stop) > 4) return goTo(3);
    enterSet();
  }
  // a vitrine previews its project right here; only the door leads to the set
  if (u.kind === 'vitrine') on.lightbox?.(`${imgBase}/${WORK[u.i][0]}.jpg`, u.label);
  if (u.kind === 'screen') on.lightbox?.(`${imgBase}/${u.img}.jpg`);
  if (u.kind === 'hall') enterHall();
  if (u.kind === 'role') { if (hall) hallGo(u.i); else enterHall(); }
}

/* ---------------- loading / intro ---------------- */
const loaded = { man: false, fonts: false };
let ready = false;
function progress() { if (loaded.man && loaded.fonts && !ready && !disposed) { ready = true; on.ready?.(); } }
Promise.race([
  // the stylesheet must be registered before document.fonts.load can fetch the faces
  fontsReady.then(() => Promise.all(['300 120px Unbounded', '300 120px "Inter Tight"', '400 120px "Inter Tight"', '400 64px "IBM Plex Mono"', '500 90px "IBM Plex Mono"'].map(f => document.fonts.load(f)))),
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
}
if (startZone > 0) {
  // coming back from the set: skip the galaxy and land in that room
  M_.x = ZONES[startZone].stop - 4; curStop = startZone;
  introT = 2; snapCam = true; started = true; xT = ZONES[startZone].stop;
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
const galP = new V3(), galL = new V3(), tmpV = new V3();
let camX = M_.x, labLast = '', cursorLast = '';
camCfg(M_.x, C); camPos.set(M_.x + C.ox, C.oy, C.oz); camLook.set(M_.x + C.lx, C.ly, C.lz);

app.onFrame(({ t, dt, mouse }) => {
  shaftMats.forEach(m => { m.uniforms.uT.value = t; });
  const T = now();
  // snap to a room after input stops; guided tour
  // asked for the hall from another room: once he reaches About he walks straight on in
  if (hallPending && started && !entering && !hall && curStop === 4 && Math.abs(M_.x - ZONES[4].stop) < 1.2) enterHall();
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
    // in the hall he walks freely on the floor plane: to the next crew station, or back out to the About stop
    const out = hall.i < 0, dx = (out ? ZONES[4].stop : HALL.x) - M_.x, dz = (out ? 0 : HALL.z[hall.i]) - M_.z, dist = Math.hypot(dx, dz);
    const sT = Math.min(dist * 1.6, GAIT.walk);
    M_.s = damp(M_.s, sT, sT > M_.s ? 2.2 : 4, dt);
    if (dist < .02 && M_.s < .05) M_.s = 0;
    if (dist > 1e-4) { const k = Math.min(dist, M_.s * dt) / dist; M_.x += dx * k; M_.z += dz * k; }
    sp = M_.s; M_.v = 0;
    // face the way he walks; at a station, turn to read the hologram
    if (sp > .25 && dist > .35) { M_.yaw = angDamp(M_.yaw, Math.atan2(dx, dz), 6, dt); M_.idleT = 0; }
    else M_.yaw = angDamp(M_.yaw, out ? Math.PI * .9 : Math.PI, 3, dt);
    if (out && dist < .03 && sp < .05) { hall = null; M_.z = 0; M_.s = 0; xT = M_.x; }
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
  man.position.set(M_.x, 0, M_.z); man.rotation.y = M_.yaw;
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
  }
  mixers.forEach(m => m.update(dt));
  blob.position.x = M_.x; blob.position.z = M_.z + .05;
  // in the hall the key drops under the corridor ceiling, behind his shoulder, so his back isn't a silhouette
  const kIn = hall && hall.i >= 0;
  tmpV.set(M_.x + (kIn ? 1.4 : -2.5), kIn ? 5.6 : 9, M_.z + (kIn ? 3.2 : 3.5));
  if (snapCam) key.position.copy(tmpV); else key.position.lerp(tmpV, 1 - Math.exp(-6 * dt));
  key.target.position.set(M_.x, 0, M_.z);

  // camera
  camCfg(M_.x, C);
  camX = snapCam ? M_.x : damp(camX, M_.x + Math.sign(M_.v) * Math.min(1.2, sp * .4), 2.2, dt);
  tP.set(camX + C.ox + mouse.sx * .9, C.oy + mouse.sy * .35, C.oz);
  tL.set(camX + C.lx + mouse.sx * .5, C.ly + mouse.sy * .3, C.lz);
  if (hall && hall.i >= 0) {
    // over his shoulder, framing the hologram; pulled back on narrow (portrait) screens so the panel fits
    // (portrait: further back and more centred on the panel, so both he and the whole panel fit)
    const back = Math.max(7.4, 5.6 / cam.aspect), pz = M_.z - 2.6, por = clamp((1.2 - cam.aspect) / .7);
    tP.set(HALL.px + lerp(-.9, -.35, por) + mouse.sx * .35, 1.8 + mouse.sy * .15, pz + back);
    tL.set(HALL.px + lerp(-.45, -.35, por) + mouse.sx * .15, 2.7 + mouse.sy * .1, pz);
  }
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
  frameMats.forEach((m, k) => m.color.setScalar(1.35 + .3 * Math.sin(t * 1.4 - k * .6)));
  // crew holograms: the one he stands at is lit, ones behind him power off, ones ahead stay faint
  HALL.holo.forEach((p, k) => {
    const st = hall && hall.i >= 0;
    // the banners are fully off from the outer rooms; once he walks into the hall they power up: the one he's
    // walking to fully, the ones beyond it clearly but dimmer, the ones behind him off
    const i = st ? hall.i : -1;
    const cur = st && k === hall.i, tgt = i < 0 ? 0 : k === i ? 1 : k > i ? Math.max(.3, .6 - (k - i - 1) * .1) : 0;
    p.on = damp(p.on, tgt, tgt > p.on ? 2.2 : 4, dt);
    p.mat.uniforms.uOn.value = p.on; p.fan.material.uniforms.uS.value = .03 * p.on;
    p.p.visible = p.fan.visible = p.on > .003; // fully off: skip drawing them
    // fully opaque at full power: the light frames behind are HDR-bright, so even a few % would show through the text
    p.glass.material.opacity = clamp(p.on * 1.6 - .2); p.glass.visible = p.glass.material.opacity > .005;
    p.p.userData.label = cur ? '' : `${CREW[k][0]} →`;
    p.slot.color.setRGB(1, .85, .63).multiplyScalar(.35 + p.on * 1.4);
  });

  // hover label + cursor
  const h = started && !entering && !modal && !drag && mouse.active ? pick() : null;
  hover = h;
  const labTxt = holdLab || (h ? h.userData.label : '');
  if (labTxt || labLast) on.label?.(labTxt, mouse.px, mouse.py);
  labLast = labTxt;
  const cur = !started ? 'default' : shut || h?.userData.kind === 'oculus' ? 'ns-resize' : drag?.follow ? 'grabbing' : h ? 'pointer' : 'grab';
  if (cur !== cursorLast) { canvas.style.cursor = cur; cursorLast = cur; }
  vitrines.forEach((v, i) => {
    v.h = damp(v.h, hover?.userData.i === i && hover.userData.kind === 'vitrine' ? 1 : 0, 6, dt);
    v.im.rotation.y = t * .5 + i; v.im.position.y = 1.8 + Math.sin(t * 1.1 + i) * .05 + v.h * .12; v.im.scale.setScalar(1 + v.h * .15);
  });
  screens.forEach(s => { s.h = damp(s.h, hover === s.s ? 1 : 0, 6, dt); s.mat.color.setScalar(.92 + s.h * .45); });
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
  // About hall: crew list, walk in (from anywhere: he first goes to About), step to a role, walk back out
  crew: CREW.map(([role, focus]) => ({ role, focus })),
  hall: () => enterHall(),
  hallGo: i => hallGo(i),
  leaveHall: () => exitHall(),
  dispose() {
    if (disposed) return; disposed = true;
    app.stop();
    cleanups.forEach(f => f()); timers.forEach(clearTimeout); timers.clear();
    mixer?.stopAllAction(); mixers.forEach(m => m.stopAllAction());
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
if (debug) window.__w = { IRIS, HALL, cam, scene, renderer, app, M_, ZONES, api, get state() { return { x: +M_.x.toFixed(2), z: +M_.z.toFixed(2), hall: hall ? hall.i : null, xT: +xT.toFixed(2), v: +M_.v.toFixed(2), running, tour: tour ? (tourFast ? 'run' : 'walk') : null, stop: curStop, active, started, ready, mixer: !!mixer, gait: { w: +GAIT.walk.toFixed(2), r: +GAIT.run.toFixed(2) } }; } };
return api;
}
