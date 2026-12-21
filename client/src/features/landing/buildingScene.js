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
 * on: { ready(), active(i), progress(0..1), label(text,x,y), fade(bool), lightbox(url, caption?), enterSet(), tour(mode), hall({open,i,n,role,focus,text,arrived} | null) }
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

/* ===== 05 ABOUT: light-frame corridor into the crew lounge ===== */
const frameMats = [];
// [role, focus, what they do]: one crew file each, in the order the display flips through them
const CREW = [
  ['Director', 'Creative lead', 'Sets the vision for every film: the story, the look and the final cut. Every frame answers to it.'],
  ['Co-Director', 'Story & performance', 'Works with the artist and the camera on the day, turning the treatment into scenes that feel lived in.'],
  ['Co-Director', 'Image & light', 'Shapes how each world looks: lenses, light, colour and the grade, from the first test to the last frame.'],
  ['Co-Director', 'Worlds & visuals', 'Builds the sets, live visuals and VFX that put the music in a space you can walk into.'],
  ['Production Manager', 'Schedule & crew', 'Keeps budgets, locations, crew and call sheets in line, so the shoot day runs on time and on brief.'],
];
// the lounge at the end of the corridor: where he walks (x, z points), where the crew display hangs, its live state
const ROOM = { mouth: [0, 0], door: [0, 0], stand: [0, 0], btn: [0, 0], view: [0, 0], z0: 0, cx: 0, px: 0, py: 0, pz: 0, btnMat: null, holo: null,
  sofa: [0, 0], seatDx: 0, sx: 0, SZ: 0, sofaHit: null, lamp: null, steam: null, cup: null,
  light: null, win: null, mood: null, clock: null, rec: null, can: null, plant: null, drops: null, book: null, phone: null, zz: null,
  canSpot: [0, 0], plantSpot: [0, 0], starSpot: [0, 0], plantYaw: 0, manHit: null, phoneX: 0,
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
  const zW = B1; // the back wall's inside face
  const wood2 = new THREE.MeshStandardMaterial({ color: 0x4a2f1f, roughness: .5 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x141416, roughness: .4, metalness: .2 });
  const mesh = (geo, mat, x, y, z, parent = scene) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = m.receiveShadow = true; parent.add(m); return m; };

  // window over the sideboard: a painted view of a skyline
  const wx = cx - 3.3, wy = 2.5, ww = 2.6, wh = 1.5;
  // at night the sky out there is Home's galaxy: its shader, turned into a function of the window's uv
  const galaxyFn = GAL.mat.fragmentShader
    .replace('uniform float uT; varying vec2 vUv;', '')
    .replace('void main(){', 'vec3 galaxy(vec2 vUv){')
    .replace('gl_FragColor=vec4(clamp(c,0.,3.),1.); }', 'return clamp(c,0.,3.); }');
  const wMat = new THREE.ShaderMaterial({
    uniforms: { uT: { value: 0 } }, fog: false,
    vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `uniform float uT; varying vec2 vUv;
      ${galaxyFn}
      void main(){
        vec2 uv=vUv;
        // the whole of Home's galaxy, framed as on Home (its 16:9 frame fitted to the window's width, uncropped)
        vec3 c=galaxy(vec2(uv.x,(uv.y-.5)*${(wh / ww * (16 / 9)).toFixed(4)}+.5));
        c+=vec3(.01)*smoothstep(.6,1.,1.-abs(uv.x-uv.y*.6-.2)*3.); // a faint sheen on the glass
        gl_FragColor=vec4(c,1.);
      }`,
  });
  shaftMats.push(wMat);
  mesh(new THREE.PlaneGeometry(ww, wh), wMat, wx, wy, zW + .01);
  [[ww + .12, .08, 0, wh / 2 + .02], [ww + .12, .08, 0, -wh / 2 - .02], [.08, wh + .12, -ww / 2 - .02, 0], [.08, wh + .12, ww / 2 + .02, 0],
    [.04, wh, 0, 0], [ww, .04, 0, wh * .1]].forEach(([w, h, x, y]) => mesh(new THREE.BoxGeometry(w, h, .08), dark, wx + x, wy + y, zW + .04));
  mesh(new THREE.BoxGeometry(ww + .3, .05, .18), wood2, wx, wy - wh / 2 - .08, zW + .09);
  // (a soft cool light from the night outside)
  point(wx, wy - .3, zW + 1.3, 3, 0x6f86c8, 9);
  ROOM.starSpot = [wx, zW + 1.25]; // (in front of the sideboard, facing the window)
  ROOM.win = { at: new V3(wx, wy, zW), hit: hit(ww, wh, .1, wx, wy, zW + .07, 'window', 'Look at the stars') };

  // mood dimmer beside the crew files button
  const dx = cx + 5.3;
  rb(.16, .26, .03, dx, 1.38, zW + .02, new THREE.MeshStandardMaterial({ color: 0x2a2826, roughness: .5, metalness: .4 }), .012);
  const knob = cyl(.035, .035, .035, dx, 1.34, zW + .05, dark, 24); knob.rotation.x = Math.PI / 2;
  const tick = mesh(new THREE.BoxGeometry(.008, .026, .008), glow(1.4, 1.2, 1), 0, .014, .02, knob); tick.rotation.x = -Math.PI / 2;
  const led = new THREE.Mesh(new THREE.SphereGeometry(.012, 12, 8), glow(1.6, 1.1, .6)); led.position.set(dx, 1.45, zW + .04); scene.add(led);
  sign(['MOOD'], { font: '500 90px IBM Plex Mono', w: .16, ls: '6px', color: '#FFD9A0' }).position.set(dx, 1.58, zW + .07);
  ROOM.mood = { i: 0, knob, led: led.material, hit: hit(.42, .6, .12, dx, 1.42, zW + .1, 'mood', 'Mood: neutral') };

  // wall clock: keeps the visitor's own time
  const ck = new THREE.Group(); ck.position.set(cx - .95, 3.05, zW + .03); scene.add(ck);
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
    hit: hit(.75, .75, .12, cx - .95, 3.05, zW + .08, 'clock', 'What’s the time?') };
  mesh(new THREE.CylinderGeometry(.02, .02, .02, 16).rotateX(Math.PI / 2), M.metal, 0, 0, .045, ck);

  // sideboard under the window, with a record player, a pair of small speakers and the watering can
  rb(2.0, .64, .48, wx, .43, zW + .27, wood2, .03);
  [[-.92, .19], [.92, .19], [-.92, .36], [.92, .36]].forEach(([x, z]) => cyl(.02, .02, .11, wx + x, .055, zW + z, dark, 8));
  const ttx = cx - 2.95, ttz = zW + .27;
  rb(.5, .07, .38, ttx, .785, ttz, dark, .015);
  const plat = new THREE.Group(); plat.position.set(ttx - .07, .825, ttz); scene.add(plat);
  mesh(new THREE.CylinderGeometry(.16, .16, .012, 48), M.metal, 0, 0, 0, plat);
  mesh(new THREE.CylinderGeometry(.148, .148, .006, 48), new THREE.MeshStandardMaterial({ color: 0x0c0c0d, roughness: .25, metalness: .3 }), 0, .009, 0, plat);
  mesh(new THREE.CylinderGeometry(.05, .05, .007, 32), new THREE.MeshStandardMaterial({ color: 0xd19c45, roughness: .7 }), 0, .01, 0, plat);
  mesh(new THREE.BoxGeometry(.04, .002, .008), new THREE.MeshBasicMaterial({ color: 0xf3eee4 }), .02, .0145, 0, plat);
  const arm = new THREE.Group(); arm.position.set(ttx + .17, .84, ttz + .13); scene.add(arm);
  mesh(new THREE.CylinderGeometry(.018, .02, .05, 16), M.metal, 0, 0, 0, arm);
  mesh(new THREE.BoxGeometry(.01, .01, .24), M.metal, 0, .028, -.12, arm);
  mesh(new THREE.BoxGeometry(.03, .012, .035), dark, 0, .022, -.245, arm);
  [-3.47, -2.5].forEach(x => {
    rb(.2, .3, .2, cx + x, .9, zW + .22, wood2, .02);
    mesh(new THREE.CircleGeometry(.055, 24), dark, cx + x, .94, zW + .321); mesh(new THREE.CircleGeometry(.03, 20), dark, cx + x, .82, zW + .321);
  });
  ROOM.rec = { plat, arm, on: false, spin: 0, armK: 0, hit: hit(.6, .3, .45, ttx, .86, ttz, 'record', 'Play a record') };

  const can = new THREE.Group(), canM = new THREE.MeshStandardMaterial({ color: 0x5d7f73, roughness: .45, metalness: .35 });
  mesh(new THREE.CylinderGeometry(.065, .075, .14, 24), canM, 0, 0, 0, can);
  const sp = mesh(new THREE.CylinderGeometry(.008, .014, .18, 10).rotateX(1), canM, 0, .02 + .54 * .09, .065 + .84 * .09, can);
  sp.castShadow = false;
  const hd = mesh(new THREE.TorusGeometry(.05, .009, 8, 16, Math.PI).rotateY(Math.PI / 2), canM, 0, .07, 0, can); hd.castShadow = false;
  can.position.set(cx - 4.05, .75 + .07, zW + .38); scene.add(can);
  ROOM.can = { g: can, home: can.position.clone(), tip: new V3(0, .02 + .54 * .18, .065 + .84 * .18), grab: 0, k: 0, pour: 0 };
  // where he stands to take the can (it's at his right hand) and to water the plant
  ROOM.canSpot = [cx - 4.3, zW + .82];
  ROOM.free.boxes.push([wx - 1, wx + 1, zW, zW + .5]);

  // a leafy plant in the corner
  const px = cx - 5.3, pz = zW + .55;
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
  hit(.25, .3, .25, cx - 4.05, .82, zW + .38, 'plant', 'Water the plant');
  {
    const yaw = Math.atan2(-.8, -.6); ROOM.plantYaw = yaw;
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
// one crew file, drawn on a canvas: warm bracket frame, file header, role, focus, description, readout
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
  box(5.4, 1.2, .25, cx, 7.9, bz + .14, M.metal);
  const s2 = sign(['About us'], { font: '300 120px Inter Tight', w: 2.8, color: '#101112', op: 1 }); s2.position.set(cx, 7.9, bz + .28);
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
  boxE(cx - X_ - .5, cx + X_ + .5, 0, RH + .5, B1 - .5, B1, warmWall);
  boxE(cx - X_ - .5, cx + X_ + .5, RH, RH + .5, B1 - .5, F0, warmCeil);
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
  // the mug, at the table's near edge on his right-hand side so he can lean over and pick it up from the sofa spot
  {
    const g = new THREE.Group(), cm = new THREE.MeshStandardMaterial({ color: 0xece8df, roughness: .5 });
    const body = new THREE.Mesh(new THREE.CylinderGeometry(.05, .045, .1, 20), cm); body.castShadow = true; g.add(body);
    const coffee = new THREE.Mesh(new THREE.CircleGeometry(.044, 20).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x3b2314, roughness: .3 }));
    coffee.position.y = .042; g.add(coffee);
    const handle = new THREE.Mesh(new THREE.TorusGeometry(.028, .008, 8, 16, Math.PI), cm); handle.rotation.z = -Math.PI / 2; handle.position.x = .05; g.add(handle);
    const home = new V3(tx - .42, .515, SZ + .25);
    g.position.copy(home); scene.add(g);
    ROOM.cup = { g, home, hit: hit(.3, .3, .3, home.x, .55, home.z, 'mug', 'Have a coffee'),
      state: 'table', want: false, t: 0, grab: 0, h: 0, sipT: -9, sipQ: false, sips: 0, resit: false };
  }
  // steam: a few soft puffs that rise off the mug when it is clicked
  {
    const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, 'rgba(255,240,220,.55)'); gr.addColorStop(1, 'rgba(255,240,220,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    const t = new THREE.CanvasTexture(c);
    ROOM.steam = { t: -9, x: 0, y: 0, z: 0, puffs: [] }; // (follows the mug)
    for (let k = 0; k < 7; k++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthWrite: false, opacity: 0 }));
      s.visible = false; scene.add(s); ROOM.steam.puffs.push(s);
    }
  }
  // floor lamp beyond the sofa's arm
  const lx = sx + .05, lz = SZ - 2.3;
  cyl(.18, .2, .03, lx, .015, lz, M.black); cyl(.018, .018, 1.6, lx, .82, lz, M.metal, 12);
  const shade = new THREE.Mesh(new THREE.CylinderGeometry(.2, .3, .34, 32, 1, true), new THREE.MeshStandardMaterial({
    color: 0xf3dcb8, emissive: 0xffb46a, emissiveIntensity: 1.3, roughness: .9, side: THREE.DoubleSide }));
  shade.position.set(lx, 1.66, lz); scene.add(shade);
  ROOM.lamp = { on: true, k: 1, shade, light: point(lx + .3, 1.45, lz + .3, 9, 0xffb46a, 7) };
  ROOM.lamp.hit = hit(.7, .8, .7, lx, 1.55, lz, 'lamp', 'Switch the lamp off');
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

  // the crew display: a projector on the floor by the back wall throws the crew file up as a hologram
  ROOM.cx = cx; ROOM.z0 = F1; ROOM.px = cx + 1.4; ROOM.py = 2.75; ROOM.pz = B1 + .9;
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
  const p = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 2), mat); p.position.set(ROOM.px, ROOM.py, ROOM.pz); scene.add(p);
  // smoked glass just behind the light, so the wall doesn't show through the text
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(3.14, 1.94), new THREE.MeshBasicMaterial({ color: 0x07080a, transparent: true, opacity: 0, depthWrite: false, fog: false }));
  glass.position.set(ROOM.px, ROOM.py, ROOM.pz - .03); scene.add(glass);
  const cards = [];
  p.userData = { kind: 'role', label: 'Next crew file →', draw: () => {
    cards.forEach(t => t.dispose()); cards.length = 0;
    CREW.forEach((_, k) => { const t = new THREE.CanvasTexture(crewCard(k)); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; cards.push(t); });
    mat.uniforms.tMap.value = cards[ROOM.holo ? ROOM.holo.i : 0];
  } };
  p.userData.draw(); signs.push(p); hits.push(p);
  box(1.3, .1, .3, ROOM.px, .05, ROOM.pz, M.metal);
  const slot = glow(1, .85, .63); const sm = new THREE.Mesh(new THREE.BoxGeometry(1.1, .02, .06), slot); sm.position.set(ROOM.px, .11, ROOM.pz); scene.add(sm);
  const fan = shaft(ROOM.px, .11, ROOM.py - 1, ROOM.pz, 1.6, .5, 1, .06, 0xffd9a0, .03);
  ROOM.holo = { p, mat, glass, slot, fan, cards, on: 0, g: 0, i: 0 };
  // the wall button that switches the display on
  const bx = cx + 4.4;
  rb(.56, .84, .06, bx, 1.38, B1 + .03, M.metal, .025);
  ROOM.btnMat = glow(1.6, 1.2, .75);
  const btn = new THREE.Mesh(new THREE.CylinderGeometry(.1, .1, .05, 40).rotateX(Math.PI / 2), ROOM.btnMat); btn.position.set(bx, 1.3, B1 + .08); scene.add(btn);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(.135, .012, 8, 48), glow(1.3, 1, .65)); ring.position.set(bx, 1.3, B1 + .07); scene.add(ring);
  const bl = sign(['CREW FILES'], { font: '500 90px IBM Plex Mono', w: .44, ls: '6px', color: '#FFD9A0' }); bl.position.set(bx, 1.62, B1 + .07);
  const bh = new THREE.Mesh(new THREE.PlaneGeometry(.9, 1.2), new THREE.MeshBasicMaterial({ visible: false }));
  bh.position.set(bx, 1.4, B1 + .15); scene.add(bh);
  bh.userData = { kind: 'crewbtn', label: 'Open the crew files' }; hits.push(bh);

  // his route: corridor mouth → just inside the doorway → a spot in the room; the button; a spot to read the display
  ROOM.mouth = [cx - .2, bz - .6]; ROOM.door = [cx, F0 - 1]; ROOM.stand = [cx + 2.2, SZ - 1.4];
  ROOM.btn = [bx, B1 + .75]; ROOM.view = [ROOM.px - 1.6, ROOM.pz + 2.6];
  // the floor plan for leading him round by hand: the walls, and the furniture he walks round
  Object.assign(ROOM.free, { x0: cx - X_, x1: cx + X_, z0: B1, z1: F0 });
  ROOM.free.boxes.push([sx - .5, sx + .5, SZ - 1.94, SZ + 1.94], [ROOM.px - .65, ROOM.px + .65, ROOM.pz - .15, ROOM.pz + .15]);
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
  const bn = n => root.getObjectByName(`mixamorig${n}`);
  bones = { spine: bn('Spine'), lUp: bn('LeftUpLeg'), rUp: bn('RightUpLeg'), lLeg: bn('LeftLeg'), rLeg: bn('RightLeg'),
    lArm: bn('LeftArm'), rArm: bn('RightArm'), lFore: bn('LeftForeArm'), rFore: bn('RightForeArm'),
    head: bn('Head'), rHand: bn('RightHand'), rMid: bn('RightHandMiddle1') };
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
/* About: the corridor leads to the crew lounge. hall = null outside, else
   { mode: 'in' (walking to the lounge) | 'btn' (to the wall button) | 'view' (reading the display) | 'out' (back to About),
     path: [[x, z], …] still to walk, face: yaw once he arrives, run: run the long legs, open: display on, i: crew file,
     press: press the button as soon as he gets to the lounge, pressT: when he pressed it } */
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
// the window: he walks up to it, faces it and tips his head back to take in the galaxy
function stars() {
  if (!hall || hall.mode === 'out' || (hall.mode === 'in' && !inRoom())) return;
  hall.open = false; gest = null;
  walkTo('stars', [ROOM.starSpot], Math.PI); on.hall?.(hallInfo());
}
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
  walkTo('water', [ROOM.canSpot], Math.PI); hall.water = 1; hall.wT = 0;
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
/* coffee: from the sofa spot he leans over, picks the mug up, sits back and takes a sip (click the mug again for
   another); before he walks anywhere he puts it back. cup.state: 'table' | 'pick' | 'held' | 'put' */
const SIP = 2.4, PICK = 1.45, SIPS = 3; // a sip's length, picking up / putting down, sips before he puts it back
function coffee() {
  if (!hall || hall.mode === 'out' || (hall.mode === 'in' && !inRoom())) return;
  const CP = ROOM.cup;
  if (CP.state === 'held') { if (now() - CP.sipT > SIP) CP.sipQ = true; return; }
  if (CP.state !== 'table') return;
  CP.want = true; hall.open = false;
  if (hall.mode === 'sofa' && !hall.path.length) hall.seated = false; // already at the sofa: (stand and) reach for it
  else sofaWalk();
  on.hall?.(hallInfo());
}
function cupHome() { const CP = ROOM.cup; Object.assign(CP, { state: 'table', want: false, t: 0, grab: 0, h: 0, sipT: -9, sipQ: false, sips: 0, resit: false }); CP.g.position.copy(CP.home); CP.g.quaternion.identity(); }
const hallInfo = () => !hall || hall.mode === 'out' ? null
  : { open: hall.open, i: hall.i, n: CREW.length, role: CREW[hall.i][0], focus: CREW[hall.i][1], text: CREW[hall.i][2], arrived: hall.mode !== 'in' || !hall.path.length, seated: !!hall.seated, lamp: ROOM.lamp.on, cup: ROOM.cup.state === 'held', rec: ROOM.rec.on, walkingIn: hall.mode === 'in' && hall.path.length > 0 };
const inRoom = () => M_.z < ROOM.z0 - .6;
// any new walk stands him up first; leaving the sofa he first steps out to the side of the coffee table his route is on
function walkTo(mode, path, face, run = false) {
  const S = ROOM.sofa, end = path[path.length - 1];
  if (mode !== 'sofa' && end && Math.hypot(M_.x - S[0], M_.z - S[1]) < .4) path = [[S[0], S[1] + (end[1] > S[1] ? 1.1 : -1.1)], ...path];
  const CP = ROOM.cup;
  if (mode !== 'sofa') { CP.want = false; CP.sipQ = false; CP.sipT = -9; CP.resit = false; if (CP.state === 'held') { CP.state = 'put'; CP.t = 0; } }
  if (mode !== 'water' && hall.water) { hall.water = 0; canHome(); } // (watering cut short: the can is back on the sideboard)
  Object.assign(hall, { mode, path, face, run, seated: false });
}
function sofaWalk() {
  const S = ROOM.sofa, sd = M_.z > S[1] ? 1 : -1, far = M_.x > S[0] + 1.2;
  walkTo('sofa', [...(far ? [[S[0] + .9, S[1] + sd * 1.25], [S[0], S[1] + sd * .7]] : []), S], Math.PI / 2);
}
// the sofa: he walks round the coffee table, turns to face the room and sits back; clicking it again stands him up
function sofa() {
  if (!hall || hall.mode === 'out' || (hall.mode === 'in' && !inRoom())) return;
  if (hall.seated) { hall.seated = false; on.hall?.(hallInfo()); return; }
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
// the wall button: he walks over and presses it; pressing it again switches the display off
function pressBtn() {
  if (!hall || hall.mode === 'out') return enterHall(true);
  if (hall.open) { hall.open = false; on.hall?.(hallInfo()); return; }
  if (hall.mode === 'in' && !inRoom()) { hall.press = true; return; }
  walkTo('btn', [ROOM.btn], Math.PI); on.hall?.(hallInfo());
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
function nudge(d) {
  if (!started || entering || modal) return;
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
  if (!started || entering || modal) return;
  if (e.target instanceof HTMLElement && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
  if (hall) {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'PageDown') { e.preventDefault(); hallGo(hall.i + 1); }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp') { e.preventDefault(); hallGo(hall.i - 1); }
    if (e.key === 'Escape') { if (hall.open) pressBtn(); else if (hall.seated) sofa(); else exitHall(); }
    return;
  }
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'PageDown') { e.preventDefault(); goTo(Math.min(ZONES.length - 1, curStop + 1)); }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp') { e.preventDefault(); goTo(Math.max(0, curStop - 1)); }
});
let enterT = -1, snapCam = false;
function goTo(i, keepTour) {
  if (!started || entering) return; if (!keepTour) endTour(); hallPending = pressPending = false;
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
    return k === 'hall' ? !hall : k === 'role' || k === 'crewbtn' ? lounge : k === 'photo' ? !inRoom() : true;
  });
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
  if (u.kind === 'screen' || u.kind === 'photo') on.lightbox?.(`${imgBase}/${u.img}.jpg`);
  if (u.kind === 'hall') enterHall();
  if (u.kind === 'crewbtn') pressBtn();
  if (u.kind === 'sofa') sofa();
  if (u.kind === 'lamp') { ROOM.lamp.on = !ROOM.lamp.on; on.hall?.(hallInfo()); }
  if (u.kind === 'mug') coffee();
  if (u.kind === 'man') gesture('wave');
  if (u.kind === 'plant') water();
  if (u.kind === 'record') record(!ROOM.rec.on);
  if (u.kind === 'window') stars();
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
  // the display: the next file (wrapping round), or the button if it is off
  if (u.kind === 'role') { if (hall?.open) hallGo((hall.i + 1) % CREW.length); else pressBtn(); }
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
    if (hall.mode === 'free' || hall.mode === 'stars') { const p = freeResolve([M_.x, M_.z]); M_.x = p[0]; M_.z = p[1]; }
    sp = M_.s; M_.v = 0;
    // arrived: the last point is reached and he has stopped
    if (wp && P.length === 1 && dist < .02) {
      P.length = 0; M_.s = sp = 0;
      if (hall.mode === 'out') { hall = null; M_.z = 0; xT = M_.x; }
      else if (hall.mode === 'in') { on.hall?.(hallInfo()); if (hall.press) { hall.press = false; pressBtn(); } }
      else if (hall.mode === 'btn') { hall.pressT = T; hall.open = true; ROOM.holo.g = 1; on.hall?.(hallInfo()); }
      else {
        if (hall.mode === 'sofa') hall.seated = !ROOM.cup.want;
        if (hall.mode === 'water' && hall.water % 2) { hall.water++; hall.wT = 0; }
        if (hall.mode === 'stars') { gest = null; gesture('gaze'); }
        on.hall?.(hallInfo());
      }
    }
    if (hall) {
      // pressed the button: a beat to watch it power up, then he steps back to read it
      if (hall.mode === 'btn' && hall.pressT > 0 && T - hall.pressT > .7) { hall.pressT = -1; walkTo('view', [ROOM.view], Math.PI); }
      // face the way he walks; once there, turn to the room / the button / the display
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
          if (e >= 3.3) { hall.grew = false; walkTo('water', [ROOM.canSpot], Math.PI); hall.water = 5; }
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
    // left alone for a while: a stretch, a look round or a wave standing up; a nap on the sofa
    if (sp > .05 || hall?.path.length || !started || introT < 1 || entering || modal) idleFrom = T;
    const idle = T - Math.max(idleFrom, userT);
    const busy = gest || hall?.water || ROOM.cup.state !== 'table' || hall?.open;
    if (!busy && !hall?.seated && idle > 20) { gesture(['stretch', 'look', 'wave'][Math.floor(Math.random() * 3)]); idleFrom = T; }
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
  if (hall && M_.z < -1.5) {
    const por = clamp((1.2 - cam.aspect) / .7), cx = ROOM.cx;
    if (hall.open && hall.mode === 'view') {
      // over his shoulder, framing the crew display; pulled back on narrow (portrait) screens so the panel fits
      // (but never back through the lounge's front wall)
      const back = Math.min(Math.max(6.4, 5.6 / cam.aspect), ROOM.z0 - .8 - ROOM.pz);
      tP.set(ROOM.px + lerp(-.9, .05, por) + mouse.sx * .3, 1.75 + mouse.sy * .12, ROOM.pz + back);
      tL.set(ROOM.px + lerp(-.45, .05, por) + mouse.sx * .12, ROOM.py - .2 + mouse.sy * .08, ROOM.pz);
    } else if (inRoom()) {
      // the lounge from just inside the doorway, wide enough for the sofa on the left and the button at the back;
      // portrait follows him instead
      fovT = lerp(56, 62, por);
      tP.set(cx + 1.8 + mouse.sx * .3, 2.8 + mouse.sy * .12, ROOM.z0 - .9);
      tL.set(lerp(cx - 1.6, M_.x, .15 + por * .6) + mouse.sx * .3, 1.2 + mouse.sy * .1, ROOM.z0 - 8);
      // sitting on the sofa: a cosy three-quarter view of him from across the coffee table
      if (sitE > .001) {
        const sx = ROOM.sx, sz = ROOM.SZ;
        // (landscape keeps him right of centre, clear of the lounge panel bottom-left)
        tmpV.set(sx + lerp(3.9, 4.8, por) + mouse.sx * .2, 1.65 + mouse.sy * .1, sz + 2 + por * .5); tP.lerp(tmpV, sitE);
        tmpV.set(sx + .5 + mouse.sx * .1, lerp(.9, .45, por) + mouse.sy * .06, sz + lerp(.75, .3, por)); tL.lerp(tmpV, sitE);
        fovT = lerp(fovT, 48, sitE);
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
  // the crew display: fully off (and not drawn) until the button is pressed; flipping files glitches it briefly
  {
    const p = ROOM.holo, tgt = hall?.open ? 1 : 0;
    p.on = damp(p.on, tgt, tgt > p.on ? 2.2 : 4, dt); if (p.on < .002 && !tgt) p.on = 0;
    p.g = damp(p.g, 0, 5, dt);
    // swap the file at the height of the glitch
    const i = hall ? hall.i : p.i;
    if (i !== p.i && (p.g < .75 || p.on < .05)) { p.i = i; p.mat.uniforms.tMap.value = p.cards[i]; }
    p.mat.uniforms.uOn.value = p.on; p.mat.uniforms.uG.value = p.g; p.fan.material.uniforms.uS.value = .03 * p.on;
    p.p.visible = p.fan.visible = p.on > .003;
    // fully opaque at full power, so the lit room doesn't show through the text
    p.glass.material.opacity = clamp(p.on * 1.6 - .2); p.glass.visible = p.glass.material.opacity > .005;
    p.p.userData.label = hall?.open ? 'Next crew file →' : 'Open the crew files';
    p.slot.color.setRGB(1, .85, .63).multiplyScalar(.35 + p.on * 1.4);
    // the button breathes while the display is off, flashes when pressed, and dims once it is on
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
    ROOM.mood.knob.rotation.y = damp(ROOM.mood.knob.rotation.y, -ROOM.mood.i * 1.4, 6, dt);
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
  // About: crew list, walk to the lounge (from anywhere: he first goes to About), press the button (walking
  // there first if needed; again switches the display off), flip to a crew file, walk back out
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
