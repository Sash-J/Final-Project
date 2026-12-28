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
import { TextGeometry } from 'three/examples/jsm/geometries/TextGeometry.js';
import { FontLoader } from 'three/examples/jsm/loaders/FontLoader.js';
import { createRenderer, loadGLB } from './webgl';
import { buildGalleryDome, WALK_FOV } from './galleryDome';
import { PANEL, quadMatrix } from './wallPanel';
import { loadLogoMark, logoHoloMaterial } from './logoHologram';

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
// A zero-length vertex normal becomes NaN in the standard shader's normalize(vNormal), and bloom smears that one
// NaN pixel across its mip chain, rendering the frame black for a moment. TextGeometry ("R") and ExtrudeGeometry
// with holes can emit zero-area triangles whose vertices have zero normals: give those a unit normal.
function fixZeroNormals(geo) {
  const n = geo.attributes.normal;
  if (!n) return geo;
  let changed = false;
  for (let i = 0; i < n.count; i++) {
    if (!(Math.hypot(n.getX(i), n.getY(i), n.getZ(i)) > 1e-6)) { n.setXYZ(i, 0, 0, 1); changed = true; }
  }
  if (changed) n.needsUpdate = true;
  return geo;
}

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
 * on: { ready(), load(0..1) (loading screen progress), active(i), progress(0..1), label(text,x,y), fade(bool), lightbox(url, caption?, mark?), enterSet(), studio(), tour(mode), hall({open,i,n,role,focus,text,arrived} | null),
 *       vault() (ask for the code), vaultOpened() (door open / clicked again: play the reel),
 *       contactWall(transform | null, opacity, layout) (the Contact panel: a CSS matrix3d mapping it onto the wall) }
 * socials: [{ id, name, url }] shown as clickable holograms on the Contact wall
 */
export function createBuildingScene(canvas, { assetBase = '/building', imgBase = '/experience/sites/img', logoUrl = '/logo.avif', startRoom = '', fontsReady = Promise.resolve(), debug = false, socials = [], on = {} } = {}) {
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
  { id:'vision', name:'Vision', H:16, back:20, fog:[0x0c0c0d,.016],
    cam:{ox:0,oy:1.35,oz:12,lx:1,ly:5,lz:-9}, k:'02 · Vision',
    h:'Fewer cuts. <em>Longer</em> looks.', p:'Concrete, light and air. Frames that hold still long enough for the music to land.' },
  { id:'mission', name:'Mission', H:15, back:15, fog:[0x0e0e0f,.017],
    cam:{ox:0,oy:1.7,oz:11.5,lx:1,ly:4.4,lz:-8}, k:'03 · Our mission',
    h:'Every track <em>deserves</em> a world.', p:'We treat a song like architecture: a space with weight, light and silence that you can walk into.' },
  { id:'projects', name:'Projects', H:14, back:15, fog:[0x0b1016,.02],
    // looks straight down the room's centre line: the door, the man (stopped at cx) and the track dot line up
    cam:{ox:0,oy:2.1,oz:10.5,lx:0,ly:3.1,lz:-8}, k:'04 · Our projects',
    h:'Step onto <em>the set.</em>', p:'Eight worlds built for eight artists. Walk through the glowing door to see them live.', set:true },
  { id:'about', name:'Our Story', H:10, back:12, fog:[0x0d0d0e,.019],
    // he stops on the corridor's centre line and the camera stays on that line; lx is set by aimAbout() so the
    // corridor and he both sit straight above About's dot on the bottom track
    cam:{ox:0,oy:1.9,oz:10,lx:0,ly:2.8,lz:-14}, k:'05 · Our story',
    h:'One room, <em>every</em> craft.', p:'Directors, cinematographers, set builders, VFX artists and colourists under one roof. Small crew, no hand-offs.' },
  // a domed rotunda (galleryDome.js): H is the slab above the dome's crown
  { id:'gallery', name:'Gallery', H:12, back:16, fog:[0x0e0e0f,.017],
    // looks straight down the centre line: the door and the man (stopped at cx) line up
    cam:{ox:0,oy:1.9,oz:11,lx:0,ly:3.6,lz:-8}, k:'06 · Gallery',
    h:'From the <em>floor.</em>', p:'Behind-the-scenes frames from our shoots, hung in the round. Walk the room and look closer: four of them are hiding something.', gallery:true },
  { id:'contact', name:'Contact', H:12, back:0, fog:[0x15171b,.011],
    cam:{ox:-.5,oy:1.8,oz:10.5,lx:2,ly:3.3,lz:-14}, k:'07 · Contact us',
    h:'Bring us <em>the track.</em>', p:'Tell us about the song, the date and the feeling. We answer within two working days.', contact:true },
];
ZONES.forEach((z, i) => { z.cx = i * W; z.stop = z.cx - 2; });
ZONES[3].stop = ZONES[3].cx; // Projects: he stops dead centre of the door
ZONES[4].stop = ZONES[4].cx; // About: he stops dead centre of the corridor mouth
ZONES[5].stop = ZONES[5].cx; // Gallery: he stops dead centre of the glass door
// Contact: on phones / portrait he stands left of the wall (cx + 1); on landscape screens he stands centred under
// the wall panel (set per layout by the Contact block's pickLayout)
ZONES[6].stop = ZONES[6].cx + 1;
// the Vision and Mission rooms are looked up by id, so their order in ZONES can change freely
const VISION_Z = ZONES.find(z => z.id === 'vision'), MISSION_Z = ZONES.find(z => z.id === 'mission');
const X0 = -12, X1 = ZONES.at(-1).cx + 10;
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
        // form-tie holes: one small, faint hole per panel (was four dark ones) so carved lettering stays readable
        vec2 tc = (fract(q/cell)-.5)*cell;
        float tie = flr ? 0. : (1.-smoothstep(.014,.026,length(tc)))*.4;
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
/* carved into a wall: a mask's alpha cut as a recess into the same world-space concrete as the wall, with bevelled
   edges (normals from the mask gradient) and a lip shadow. The mask covers a w × h rectangle of a wall facing +z,
   centred at (x, y). Sample offsets are in world units, so any mask size carves the same depth of edge.
   `deep` darkens the floor of the cut (more reads better for small lettering); `edge` is the bevel's blur, lip-shadow
   step and normal step in world units (the logo's defaults suit big shapes; fine lettering needs smaller ones).
   Returns the material and its uniforms (swap U.uMask.value / move U.uLC / U.uLS to re-use it for another mask). */
function carveMat(mask, x, y, w, h, deep = .16, edge = [.012, .018, .00975], flat = 0) {
  const m = concreteMat(0x8c8b88);
  m.transparent = true; m.depthWrite = false;
  m.polygonOffset = true; m.polygonOffsetFactor = -2; m.polygonOffsetUnits = -2;
  // `flat` (0..1) evens out the floor of the cut: the wall's mottling, seams and tie holes fade out inside the
  // lettering so small text reads as one clean dark stroke
  const U = { uMask: { value: mask }, uLC: { value: new THREE.Vector2(x, y) }, uLS: { value: new THREE.Vector2(w, h) }, uDeep: { value: deep },
    uEdge: { value: new THREE.Vector3(...edge) }, uFlat: { value: flat } };
  const concCompile = m.onBeforeCompile;
  m.onBeforeCompile = s => {
    concCompile(s);
    Object.assign(s.uniforms, U);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D uMask; uniform vec2 uLC, uLS; uniform float uDeep, uFlat; uniform vec3 uEdge;
        float lmA(vec2 p){ return texture2D(uMask,p).a; }
        float lmB(vec2 p){ vec2 r=uEdge.x/uLS;
          return (lmA(p)*2.+lmA(p+r)+lmA(p+vec2(-r.x,r.y))+lmA(p+vec2(r.x,-r.y))+lmA(p-r))/6.; }`)
      .replace('#include <alphamap_fragment>', `#include <alphamap_fragment>
        vec2 luv=(vW.xy-uLC)/uLS+.5;
        float lm=lmA(luv); if(lm<.004) discard;
        float lb=lmB(luv);
        // shadow thrown into the recess by the lip on the light side (upper left)
        vec2 lDir=normalize(vec2(-.55,.85))*uEdge.y/uLS; float lsh=0.;
        for(int k=1;k<=4;k++){ float fk=float(k); lsh=max(lsh,(1.-lmA(luv+lDir*fk))*(1.-fk*.12)); }
        diffuseColor.rgb=mix(diffuseColor.rgb, diffuse*.86, uFlat*lb);
        diffuseColor.rgb*=(1.-uDeep*lb)*(1.-.72*lsh);
        diffuseColor.a=smoothstep(.15,.5,lm);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        { const float dep=.06; vec2 e=uEdge.z/uLS;
          float gx=(lmB(luv+vec2(e.x,0.))-lmB(luv-vec2(e.x,0.)))/(2.*e.x);
          float gy=(lmB(luv+vec2(0.,e.y))-lmB(luv-vec2(0.,e.y)))/(2.*e.y);
          vec3 nW=normalize(vec3(clamp(dep*gx/uLS.x,-2.,2.),clamp(dep*gy/uLS.y,-2.,2.),1.));
          normal=normalize((viewMatrix*vec4(nW,0.)).xyz); }`);
  };
  m.customProgramCacheKey = () => 'concCarve';
  return { mat: m, U };
}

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
  const { font = '300 120px "Rethink Sans"', w = 6, k = 0, anchor = 'center', color = '#e9e6df', lh = 1.12, align = 'center', op = .92, ls = '0px' } = o;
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

// every texture, model and font the scene needs counts toward the loading screen (see "loading / intro")
const loadMgr = new THREE.LoadingManager();
const trackLoad = (p, key) => { loadMgr.itemStart(key); return Promise.resolve(p).finally(() => loadMgr.itemEnd(key)); };
const texL = new THREE.TextureLoader(loadMgr);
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
  // the far-left end wall runs forward past the Home camera (oz 16), so the outside never shows beside it
  if (i === 0) { boxE(x - 1.4, x, 0, H + .8, -back - 1, 30, M.dark); continue; }
  if (i === ZONES.length) { boxE(x, x + 1.4, 0, H + .8, -9, 3.4, M.dark); continue; }
  boxE(x - .7, x + .7, 0, H + .8, -back - 1, -2.4, M.dark);
  boxE(x - .7, x + .7, H - 2.6, H + .8, -2.4, 3.4, M.dark);
}
const ceilingFlat = (z, x0, x1, zf = 3.4, zb = -z.back - 1) => boxE(z.cx + x0, z.cx + x1, z.H, z.H + .8, zb, zf, M.ceil);
const backWall = z => boxE(z.cx - 14, z.cx + 14, 0, z.H + .8, -z.back - 1, -z.back, M.wall);
function ceilingWithHole(z, holeFn) {
  const s = new THREE.Shape(); s.moveTo(-14, -3.4); s.lineTo(14, -3.4); s.lineTo(14, z.back + 1); s.lineTo(-14, z.back + 1); s.closePath();
  const h = new THREE.Path(); holeFn(h); s.holes.push(h);
  const g = fixZeroNormals(new THREE.ExtrudeGeometry(s, { depth: .8, bevelEnabled: false, curveSegments: 64 })); g.rotateX(-Math.PI / 2);
  const m = new THREE.Mesh(g, M.ceil); m.position.set(z.cx, z.H, 0); m.receiveShadow = true; scene.add(m); return m;
}
const skyDisc = (x, y, z, rx, rz, c = 2.6) => { const m = new THREE.Mesh(new THREE.CircleGeometry(1, 64).rotateX(Math.PI / 2), glow(c, c * 1.02, c * 1.08)); m.scale.set(rx, 1, rz); m.position.set(x, y, z); scene.add(m); return m; };

/* ===== 01 HOME: oculus + black hole wall ===== */
const GAL = { x: 0, y: 4.7, z: 0, w: 16, h: 9 }; let homeShaft = null;
// oculus iris: o = how open it is now, t = where it is heading (0 closed … 1 open)
const IRIS = { o: 1, t: 1, lux: 380, mat: null, mesh: null, spot: null, reveal: null };
// the Home screen's black hole turned by hand: x = yaw, y = tilt (radians) now, tx / ty where the drag left it
const BH_SPIN = { x: 0, y: 0, tx: 0, ty: 0 };
{
  const z = ZONES[0], cx = z.cx;
  ceilingWithHole(z, h => h.absellipse(-4, 7, 5.6, 3.6, 0, Math.PI * 2, true));
  // (kept soft so the skylight doesn't wash over the black hole screen)
  skyDisc(cx - 4, z.H + 1.4, -7, 5.8, 3.8, .28);
  homeShaft = shaft(cx - 4, 0, z.H, -7, 1, 1.12, 5.4, 3.5, 0xdfe6ff, .05);
  // the oculus reveal: a sleeve lining the hole from the ceiling's underside up to the sky disc, lit by the daylight
  // (bright at the top, dimmer at the lip), so there is no dark unlit band between the sky and the ceiling edge
  IRIS.reveal = new THREE.ShaderMaterial({
    uniforms: { uOpen: { value: 1 } }, side: THREE.DoubleSide, fog: false,
    vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `uniform float uOpen; varying vec2 vUv;
      void main(){ float h=clamp(vUv.y,0.,1.);
        vec3 c=mix(vec3(.05,.052,.058), vec3(.26,.265,.29), h*h)*mix(.25,1.,uOpen);
        gl_FragColor=vec4(c,1.); }`,
  });
  {
    const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1.42, 128, 1, true), IRIS.reveal);
    sleeve.scale.set(5.585, 1, 3.585); sleeve.position.set(cx - 4, z.H + .7, -7); scene.add(sleeve);
  }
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
        c+=vec3(.95,.97,1.)*exp(-(q-a)*22.)*.3*step(.003,uOpen); // light leaking round the opening
        gl_FragColor=vec4(clamp(c,0.,3.),1.); }`,
  });
  shaftMats.push(IRIS.mat);
  IRIS.mesh = new THREE.Mesh(new THREE.CircleGeometry(1, 96).rotateX(Math.PI / 2), IRIS.mat);
  IRIS.mesh.scale.set(5.65, 1, 3.65); IRIS.mesh.position.set(cx - 4, z.H + .3, -7);
  IRIS.mesh.userData = { kind: 'oculus', label: 'Drag down to close the sky' };
  scene.add(IRIS.mesh); hits.push(IRIS.mesh);
  backWall(z);
  // black hole screen: a ray-traced Schwarzschild black hole (light bent along its geodesics) with a thin, Doppler-shifted
  // accretion disk and a lensed starfield. uZoom 0 = close approach inside the disk (loading view), 1 = the Home framing.
  // Outputs linear HDR (the composer's bloom + ACES output pass do the rest). The lounge glass and the sky reuse it, so
  // the header, 'void main(){' and the final gl_FragColor line must stay exactly as they are (they are string-patched).
  const BH_STEPS = LOW ? 110 : 170;
  const gal = new THREE.ShaderMaterial({
    uniforms: { uT: { value: 0 }, uZoom: { value: 1 }, uLook: { value: new THREE.Vector2() }, uSpin: { value: new THREE.Vector2() } }, fog: false,
    vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `uniform float uT; varying vec2 vUv;
      uniform float uZoom; uniform vec2 uLook, uSpin;
      float bhH(vec3 p){ p=fract(p*.1031); p+=dot(p,p.zyx+31.32); return fract((p.x+p.y)*p.z); }
      float bhN(vec3 p){ vec3 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
        return mix(mix(mix(bhH(i),bhH(i+vec3(1,0,0)),f.x),mix(bhH(i+vec3(0,1,0)),bhH(i+vec3(1,1,0)),f.x),f.y),
                   mix(mix(bhH(i+vec3(0,0,1)),bhH(i+vec3(1,0,1)),f.x),mix(bhH(i+vec3(0,1,1)),bhH(i+vec3(1,1,1)),f.x),f.y),f.z); }
      float bhF(vec3 p){ float v=0.,a=.5; for(int i=0;i<4;i++){ v+=a*bhN(p); p=p*2.02+vec3(1.7,9.2,3.1); a*=.5; } return v; }
      // Planck spectrum at R/G/B wavelengths (micrometres), normalised to the brightest channel
      vec3 bhBB(float T){ T=max(T,800.); vec3 l=vec3(.61,.55,.465);
        vec3 b=1./(pow(l,vec3(5.))*(exp(14388./(l*T))-1.)); return b/max(max(b.r,b.g),b.b); }
      // thin disk (r = 3..12 Schwarzschild radii): Keplerian shear, Novikov-Thorne-like temperature, mild Doppler beaming
      vec4 bhDisk(vec3 q, vec3 dir, float temp, float bright){
        float r=length(q.xz), a=atan(q.z,q.x)-.25*uT/pow(r,1.5);
        vec2 w=vec2(cos(a),sin(a));
        float n1=bhF(vec3(w*2.2,r*1.4)), n2=bhF(vec3(w*7.,r*8.)+11.);
        float dens=pow(n1,1.4)*1.7*(.45+n2)*(.82+.18*sin(r*5.+n1*10.));
        float edge=smoothstep(3.,3.36,r)*(1.-smoothstep(6.6,12.,r));
        float x=3./r, prof=pow(x,.75)*pow(max(1.-sqrt(x),0.),.25)/.488;
        float v=min(sqrt(.5/max(r-1.,.05)),.95);
        float beta=v*dot(vec3(-q.z,0.,q.x)/r,-dir);
        float ge=mix(1.,sqrt(1.-1./r)*sqrt(1.-v*v)/(1.-beta),.1);
        // cinematic palette: deep red-orange outer disk -> copper -> white-gold only at the hot inner edge
        float heat=prof*ge*temp;
        vec3 col=mix(vec3(1.,.13,.02),vec3(1.,.4,.1),smoothstep(.1,.7,heat));
        col=mix(col,vec3(1.,.85,.66),smoothstep(.85,1.4,heat));
        return vec4(col*pow(prof,1.25)*pow(ge,3.)*bright*(.45+dens),clamp(edge*dens*.85,0.,1.)); }
      vec3 bhSky(vec3 d){
        vec3 c=vec3(0);
        for(int L=0;L<2;L++){
          float sc=90.*(1.+float(L)*1.4); vec3 g=d*sc, id=floor(g), f=fract(g); float h=bhH(id+float(L)*17.3);
          if(h>.98){
            vec3 sp=vec3(bhH(id+1.3),bhH(id+2.7),bhH(id+5.1))*.6+.2; float dd=length(f-sp);
            float tw=.75+.25*sin(uT*(1.+h*3.)+h*80.);
            c+=bhBB(mix(3200.,14000.,bhH(id+9.)))*pow((h-.98)/.02,6.)*2.5/(1.+float(L)*1.5)*tw*exp(-dd*dd*260.); }
        }
        vec3 n=normalize(vec3(.25,.9,.35)); float bb=dot(d,n), band=exp(-bb*bb*14.);
        float cl=bhF(d*3.+4.), dust=smoothstep(.48,.72,bhF(d*9.+2.));
        return c+mix(vec3(.5,.58,.85),vec3(1.,.8,.6),cl)*cl*cl*band*(1.-.85*dust*band)*.07; }
      void main(){
        float z=clamp(uZoom,0.,1.);
        float dist=mix(10.,26.,z), fov=mix(1.05,2.,z), tilt=mix(.12,.07,z), roll=-.06*z;
        // temp = how far the white-hot core reaches out (lower = more red/orange)
        // (the close-up sees many overlapping disk layers, so it runs darker or it burns out to white)
        float temp=mix(.9,.95,z), bright=mix(.75,1.9,z);
        // live 3D: the pointer orbits the black hole's own camera (real perspective change, not a 2D shift)
        // close-up: pointer at the top swings the camera up over the disk, at the bottom down under it (plus a slow
        // idle bob, so touch screens still see it move); the Home screen gets the same hover, slightly gentler
        float yaw=sin(uT*.04)*.12+uT*.006+uLook.x*mix(.6,.5,z)+uSpin.x;
        tilt+=uLook.y*mix(.3,.28,z)+sin(uT*.17)*mix(.06,.04,z)+uSpin.y;
        // (uSpin: the Home screen dragged round by hand; kept short of the poles so the view never flips over)
        tilt=clamp(tilt,-1.3,1.3);
        vec3 ro=dist*vec3(sin(yaw)*cos(tilt),sin(tilt),-cos(yaw)*cos(tilt));
        vec3 fw=normalize(-ro), rt0=normalize(cross(vec3(0,1,0),fw)), up0=cross(fw,rt0);
        vec3 rt=rt0*cos(roll)+up0*sin(roll), up=up0*cos(roll)-rt0*sin(roll);
        vec2 p=(vUv-.5)*vec2(16./9.,1.);
        vec3 vel=normalize(fw*fov+p.x*rt+p.y*up), pos=ro;
        vec3 hv=cross(pos,vel); float h2=dot(hv,hv), esc=max(dist*1.6,45.);
        vec3 c=vec3(0); float A=0.; int hits=0;
        for(int i=0;i<${BH_STEPS};i++){
          float r=length(pos);
          if(r<1.||r>esc||A>.99) break;
          float dt=clamp(.14*(r-1.),.012,.12*r);
          vec3 prev=pos, acc=-1.5*h2*pos/pow(r,5.);
          pos+=vel*dt+.5*acc*dt*dt;                                  // velocity Verlet
          vel+=.5*(acc-1.5*h2*pos/pow(length(pos),5.))*dt;
          // hot orange haze hugging the disk; it is lensed with everything else, so it halos the arcs
          float hr=length(pos.xz);
          c+=(1.-A)*vec3(1.,.34,.07)*exp(-pos.y*pos.y*5.)*smoothstep(3.,4.5,hr)*(1.-smoothstep(6.,15.,hr))*dt*.06*bright;
          if(prev.y*pos.y<0.&&hits<2){                                // direct + first lensed image of the disk
            hits++;
            vec3 q=mix(prev,pos,prev.y/(prev.y-pos.y)); float pr=length(q.xz);
            if(pr>3.&&pr<12.){ vec4 e=bhDisk(q,normalize(vel),temp,bright); c+=(1.-A)*e.rgb*e.a; A+=(1.-A)*e.a; }
          }
        }
        float b=sqrt(h2), rk=(b-2.605)/.022;
        if(length(pos)>esc) c+=(1.-A)*bhSky(normalize(vel))*smoothstep(2.62,3.1,b);
        c+=(1.-A)*vec3(1.,.6,.3)*.5*exp(-rk*rk);                     // smooth photon ring
        gl_FragColor=vec4(clamp(c,0.,3.),1.); }`,
  });
  shaftMats.push(gal); GAL.mat = gal;
  // the screen's own copy: its uZoom runs the intro (close approach -> Home); the lounge glass and sky keep uZoom = 1
  const screenMat = gal.clone();
  shaftMats.push(screenMat); GAL.screen = screenMat;
  // the lounge glass and the Contact sky share the screen's view uniforms (same objects, not copies), so all three
  // show the black hole from exactly the same angle: the frozen loading-screen look and any hand spin carry over
  GAL.shareView = m => { m.uniforms.uLook = screenMat.uniforms.uLook; m.uniforms.uSpin = screenMat.uniforms.uSpin; return m; };
  const gm = new THREE.Mesh(new THREE.PlaneGeometry(GAL.w, GAL.h), screenMat); GAL.x = cx - 6; GAL.z = -z.back + .02; gm.position.set(GAL.x, GAL.y, GAL.z); scene.add(gm);
  // (fixed in place: not a hit target, so it can't be dragged / turned from the lobby)
  boxE(cx - 14.2, cx + 2.2, 9.2, 9.5, -z.back, -z.back + .3, M.black);
  point(cx - 6, 4, -12, 18, 0x8fa4c8, 18); // cool spill in front of the black hole screen
  // freestanding wall with the name
  box(9, z.H, 1.2, cx + 8.6, z.H / 2, -12, M.wall);
  // studio logo carved into the name wall: the logo's alpha is used as a recess mask over the same
  // world-space concrete as the wall, with bevelled edges (normals from the mask gradient) and a lip shadow
  const LOGO = { x: cx + 8.6, y: 6.1, s: 7.5 };
  const logoMat = carveMat(tex(logoUrl), LOGO.x, LOGO.y, LOGO.s, LOGO.s).mat;
  const logo = new THREE.Mesh(new THREE.PlaneGeometry(LOGO.s, LOGO.s), logoMat);
  logo.position.set(LOGO.x, LOGO.y, -11.395); logo.receiveShadow = true; scene.add(logo);
  // raking light grazing down the wall so the carved edges read. It casts no shadows, so its range ends just
  // behind the wall (~10 m to the logo, ~14 m to the far edge of the pool): otherwise the beam passes through
  // the wall and leaves a pool on the back wall beside it. (Intensity raised to make up for the range falloff.)
  spot(cx + 5.4, 11.6, -4.5, LOGO.x + .4, 5.6, -11.4, 900, .5, 0xdce8ff, 1).distance = 14;
  point(cx + 6, 3, -6, 22, 0xdde7ff, 16);
}

/* one board for every room's name: a dark housing with a little VHS screen showing the room's name in big letters (warm/cool
   colour fringes, horizontal smear, scanlines, tracking noise) and a small "VDV · …" caption beneath it.
   x, y: centre of the board; z: the face of the wall it hangs on; ry: yaw of that face (for slightly turned slabs) */
function vhsBoard(x, y, z, title, caption, ry = 0) {
  const sy = Math.sin(ry), cy = Math.cos(ry);
  box(5.4, 1.2, .25, x + .14 * sy, y, z + .14 * cy, M.black, ry);
  const c = document.createElement('canvas'); c.width = 2048; c.height = 396; const g = c.getContext('2d'); // same aspect as the screen plane
  const tt = new THREE.CanvasTexture(c); tt.anisotropy = 8;
  // red channel = the big letters, green channel = the caption (so the shader can treat them differently)
  const draw = () => {
    g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height);
    g.textAlign = 'center'; g.textBaseline = 'middle';
    // (letterSpacing also pads after the last letter, so each line is nudged right by half of it to stay centred)
    let fs = 260; g.letterSpacing = '28px';
    do { g.font = `600 ${fs}px "Rethink Sans", sans-serif`; } while (g.measureText(title).width > c.width - 300 && (fs -= 8) > 100);
    g.fillStyle = '#f00'; g.fillText(title, c.width / 2 + 14, 170);
    g.font = '500 44px "Rethink Sans", sans-serif'; g.letterSpacing = '18px'; g.fillStyle = '#0f0'; g.fillText(caption, c.width / 2 + 9, 336);
    tt.needsUpdate = true;
  };
  // a clean lit sign: crisp warm-white letters with a soft halo, a faint scanline texture and a dim caption
  const vhs = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: tt }, uT: { value: 0 } }, fog: false,
    vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `uniform sampler2D uMap; uniform float uT; varying vec2 vUv;
      void main(){
        vec4 t=texture2D(uMap,vUv);
        // soft halo round the letters (a small blur of the title channel)
        float glo=0.;
        for(int i=-2;i<=2;i++) for(int j=-2;j<=2;j++) glo+=texture2D(uMap,vUv+vec2(float(i)*.0045,float(j)*.02)).r;
        glo/=25.;
        vec3 col=vec3(1.,.95,.88)*t.r*1.35+vec3(1.,.82,.6)*glo*.45+vec3(.82,.8,.76)*t.g*.75;
        // faint scanlines and a soft vignette over a near-black glass
        col*=.94+.06*sin(vUv.y*780.);
        col+=vec3(.010,.010,.013);
        vec2 q=vUv-.5; col*=1.-dot(q*vec2(.6,1.1),q*vec2(.6,1.1));
        gl_FragColor=vec4(clamp(col,0.,2.),1.);
      }`,
  });
  shaftMats.push(vhs);
  const scr = new THREE.Mesh(new THREE.PlaneGeometry(5.16, 1.0), vhs); scr.position.set(x + .27 * sy, y, z + .27 * cy); scr.rotation.y = ry; scene.add(scr);
  draw(); scr.userData.draw = draw; signs.push(scr); // redrawn once the web fonts arrive
  return scr;
}

/* ===== 03 MISSION: cantilevered slabs + slit skylights ===== */
{
  const z = MISSION_Z, cx = z.cx;
  ceilingFlat(z, -14, -3.8); ceilingFlat(z, -2.3, 5.4); ceilingFlat(z, 6.5, 14);
  const strip = (x, w) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, z.back + 4).rotateX(Math.PI / 2), glow(2.4, 2.45, 2.6)); m.position.set(cx + x, z.H + 1.2, -z.back / 2 + 1); scene.add(m); };
  strip(-3.05, 1.5); strip(5.95, 1.1);
  shaft(cx - 2.6, 0, z.H, -5.5, 1, 1.25, .75, 8.5, 0xe8eeff, .13, -.06);
  shaft(cx + 6.4, 0, z.H, -6.5, 1, 1.2, .55, 8, 0xd6e4ff, .11, -.05);
  spot(cx - 3.4, z.H + 3, -5.5, cx - 1.8, 0, -4, 1500, .32, 0xeef2ff, .6);
  spot(cx + 5.8, z.H + 3, -6.5, cx + 7, 0, -5, 1100, .3, 0xd2e0ff, .6);
  backWall(z);
  box(12, 1.6, 8.5, cx - 6.5, 9.4, -9.5, M.wall, .08);
  box(9, 1.3, 6, cx + 3.5, 6.2, -10.5, M.wall, -.05);
  box(7, 1.1, 9, cx + .2, 12.6, -7.5, M.wall, .12);
  box(9, 16, 1, cx - 10, 6, -6.5, M.dark, .55, .32);
  // hung on the front face of the low cantilevered slab above (box(9, 1.3, 6, cx + 3.5, 6.2, -10.5, …, -.05))
  vhsBoard(cx + 3.5 + 3 * Math.sin(-.05), 6.2, -10.5 + 3 * Math.cos(-.05), 'MISSION', 'VDV · OUR MISSION', -.05);
  point(cx + 1, 3, -6, 16, 0xdde7ff, 16);
}

/* ===== 02 VISION: one spiral ramp around a round stage, climbing out through the oculus ===== */
const VIS_CZ = -10; // centre of the stage / spiral (z)
function sweep(r0, r1, a0, a1, y0, y1, th, cz, cx, N = 96, mat = null) {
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
  if (mat) { const s = new THREE.Mesh(g, mat); scene.add(s); return s; } // (a plain strip, e.g. a light line)
  const m = new THREE.Mesh(g, M.wall); m.material.side = THREE.FrontSide; m.receiveShadow = true;
  const dm = new THREE.Mesh(g, M.wall.clone()); dm.material.side = THREE.BackSide; dm.material.onBeforeCompile = M.wall.onBeforeCompile; dm.material.customProgramCacheKey = () => 'concB';
  scene.add(m, dm); return m;
}
{
  const z = VISION_Z, cx = z.cx, cz = VIS_CZ;
  // the oculus is wide enough for the ramp to climb out through it into the light
  const RI = 5.4, RO = 7.4, HOLE = RO + .45;
  ceilingWithHole(z, h => h.absarc(0, -cz, HOLE, 0, Math.PI * 2, true));
  // (no sky through the oculus: a solid roof caps the opening just above the slab, so the ramp ends against concrete)
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(HOLE + .6, HOLE + .6, .6, 96), M.ceil);
  cap.position.set(cx, z.H + .8 + .3, cz); cap.receiveShadow = true; scene.add(cap);
  backWall(z);
  // a matte concrete floor like Mission's: it covers the mirror under the polished floor in this room, and fades out
  // over the last couple of metres at each side so there is no hard seam where the neighbouring rooms begin
  {
    const fc = document.createElement('canvas'); fc.width = 256; fc.height = 1;
    const fg = fc.getContext('2d'), gr = fg.createLinearGradient(0, 0, 256, 0);
    gr.addColorStop(0, '#000'); gr.addColorStop(.09, '#fff'); gr.addColorStop(.91, '#fff'); gr.addColorStop(1, '#000');
    fg.fillStyle = gr; fg.fillRect(0, 0, 256, 1);
    const fm = concreteMat(0x66625b, .95); fm.transparent = true; fm.alphaMap = new THREE.CanvasTexture(fc);
    fm.customProgramCacheKey = () => 'concMatte';
    const fw = W + 1.4, fz0 = -z.back - .5, fz1 = 16;
    const mf = new THREE.Mesh(new THREE.PlaneGeometry(fw, fz1 - fz0).rotateX(-Math.PI / 2), fm);
    mf.position.set(cx, .008, (fz0 + fz1) / 2); mf.receiveShadow = true; scene.add(mf);
  }
  const c1 = new THREE.Mesh(new THREE.CylinderGeometry(4.8, 4.8, .45, 96), M.wall); c1.position.set(cx, .225, cz);
  const c2 = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 3.4, .45, 96), M.wall); c2.position.set(cx, .675, cz);
  c1.receiveShadow = c2.receiveShadow = true; scene.add(c1, c2);
  // one continuous helix (a view only, nobody walks it): it starts on the floor at the front, passes behind the
  // stage, crosses the front again high up and leaves through the oculus. A cool light line runs along its outer edge.
  const A0 = Math.PI * .5, A1 = Math.PI * 4, Y0 = .04, Y1 = z.H + .8;
  sweep(RI, RO, A0, A1, Y0, Y1, .7, cz, cx, 320);
  const line = glow(.8, 1.2, 1.6); line.side = THREE.DoubleSide;
  sweep(RO - .16, RO - .04, A0, A1, Y0 + .012, Y1 + .012, .01, cz, cx, 320, line);
  box(1.4, z.H, 1.4, cx - 9.2, z.H / 2, cz - 3.5, M.dark);
  box(1.4, z.H, 1.4, cx + 9.2, z.H / 2, cz - 3.5, M.dark);
  vhsBoard(cx, 7.4, -z.back, 'VISION', 'VDV · OUR VISION');
  point(cx, 2.5, -3, 12, 0xdde7ff, 14);
}

/* Lines of 3D letters (Vision's line over its podium, Mission's three sentences). Each letter floats somewhere
   random in its room, tumbling slowly; as he walks into the room they fly in one by one, in reading order, and spell
   the text out live, finishing the moment he reaches the room's stop. Walking back out takes them apart the same way
   (last letter first), and stopping halfway leaves it half built. (The font loads on its own: until then, no letters.) */
const LETTER_SETS = [];
let letterFont = null;
const loadLetterFont = () => letterFont || (letterFont = new Promise(res =>
  new FontLoader(loadMgr).load(`${assetBase}/fonts/helvetiker_bold.typeface.json`, res, undefined, () => res(null))));
const letterGeos = {};
// zone: the room; lines: the text, one entry per line; S: letter size (m);
// at(aspect) → [x, y, z, scale] where the finished text rests; scatter: { cz, rz, y0, y1 } the drift ellipse;
// full (optional): [x0, x1] offsets from the room's centre between which the text stays fully built
function letterSet(zone, lines, { S, at, scatter, full, still = false }) {
  const L = { zone, at, sc: scatter, full, still, g: new THREE.Group(), L: [], k: 0, a: new V3(), b: new V3(),
    mat: new THREE.MeshStandardMaterial({ color: 0xece7de, roughness: .38, metalness: .15, emissive: 0xbdd4ff, emissiveIntensity: .08 }) };
  scene.add(L.g); L.g.visible = false; LETTER_SETS.push(L);
  const rnd = (a, b) => a + Math.random() * (b - a), TAU = Math.PI * 2;
  loadLetterFont().then(font => {
    if (!font || disposed) return;
    const res = font.data.resolution, glyphs = font.data.glyphs, gap = S * .05, lh = S * 1.5;
    const adv = c => (glyphs[c]?.ha ?? res * .6) / res * S;
    const placed = [];
    lines.forEach((ln, li) => {
      const chars = [...ln], w = chars.reduce((s, c) => s + adv(c) + gap, -gap);
      const y = ((lines.length - 1) / 2 - li) * lh;
      let x = -w / 2;
      for (const c of chars) {
        if (c !== ' ') {
          const key = S + c;
          let geo = letterGeos[key];
          if (!geo) {
            geo = letterGeos[key] = fixZeroNormals(new TextGeometry(c, { font, size: S, height: S * .22, curveSegments: 5, bevelEnabled: true, bevelThickness: S * .035, bevelSize: S * .025, bevelSegments: 2 }));
            // (each letter turns about its own centre)
            geo.computeBoundingBox(); const o = geo.boundingBox.getCenter(new V3()); geo.translate(-o.x, -o.y, -o.z); geo.userData.o = o;
          }
          const m = new THREE.Mesh(geo, L.mat); L.g.add(m);
          placed.push({ m, home: new V3(x + geo.userData.o.x, y + geo.userData.o.y, 0) });
        }
        x += adv(c) + gap;
      }
    });
    // random spots on an ellipse round the room's centre (clear of the walls and of his path), random tumbles
    L.L = placed.map(p => ({ ...p, a: rnd(0, TAU), r: rnd(2.6, 9), y: rnd(scatter.y0, scatter.y1), w: rnd(.03, .08) * (Math.random() < .5 ? -1 : 1),
      ph: rnd(0, TAU), rot: new V3(rnd(0, TAU), rnd(0, TAU), rnd(0, TAU)), spin: new V3(rnd(-.5, .5), rnd(-.6, .6), rnd(-.4, .4)) }));
  });
  return L;
}
const wrapPI = a => ((a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
function letterFrame(L, t, dt) {
  const z = L.zone, n = L.L.length;
  // the build follows his walk: it starts as he steps into the room (from either side) and is complete the moment he
  // reaches the room's stop, or, for a set with a `full` span, anywhere inside that span (whole there, coming apart
  // only before and after it)
  const lo = L.full ? z.cx + L.full[0] : z.stop, hi = L.full ? z.cx + L.full[1] : z.stop;
  const eL = z.cx - W / 2 + .4, eR = z.cx + W / 2 - .4;
  const f_ = M_.x < lo ? (M_.x - eL) / (lo - eL) : M_.x > hi ? (eR - M_.x) / (eR - hi) : 1;
  const kT = started && !hall && !entering ? clamp(f_ / .97) : 0;
  L.k = damp(L.k, kT, 9, dt); if (Math.abs(L.k - kT) < .001) L.k = kT;
  if (L.still) L.k = 1; // a `still` set is plain wall text: always built, no fly-in / scatter
  L.g.visible = n > 0 && !hall && Math.abs(zoneF(M_.x) - ZONES.indexOf(z)) < 1.1; // (only drawn in and next to the room)
  if (!L.g.visible) return;
  L.mat.emissiveIntensity = .08 + .45 * clamp((L.k - .75) / .25);
  const D = Math.min(.28, 6 / n); // D: share of the build each letter takes to fly in
  const [mx, my, mz, sc] = L.at(cam.aspect), S_ = L.sc;
  L.L.forEach((l, i) => {
    const s = n > 1 ? i / (n - 1) * (1 - D) : 0, e = easeIO((L.k - s) / D);
    const a = l.a + t * l.w;
    L.a.set(z.cx + Math.cos(a) * l.r, l.y + Math.sin(t * .6 + l.ph) * .35, S_.cz + Math.sin(a) * l.r * S_.rz);
    L.b.set(mx + l.home.x * sc, my + l.home.y * sc, mz);
    l.m.position.lerpVectors(L.a, L.b, e);
    l.m.position.y += Math.sin(e * Math.PI) * 1.1; // (an arc on the way in)
    // tumbling while free, squared up to the room once landed
    const f = 1 - e;
    l.m.rotation.set(wrapPI(l.rot.x + t * l.spin.x) * f, wrapPI(l.rot.y + t * l.spin.y) * f, wrapPI(l.rot.z + t * l.spin.z) * f);
    l.m.scale.setScalar(lerp(.9, sc, e));
  });
}
const lettersFrame = (t, dt) => LETTER_SETS.forEach(L => letterFrame(L, t, dt));
// Vision: its headline, resting over the podium inside the spiral's open core, just under the VISION board
// (narrower screens get it smaller so it stays inside the frame)
letterSet(VISION_Z, VISION_Z.h.replace(/<[^>]+>/g, '').toUpperCase().match(/[^.]+\.?/g).map(s => s.trim()).filter(Boolean), {
  S: .72, scatter: { cz: VIS_CZ, rz: .72, y0: 1.6, y1: 13 },
  // whole from the spiral's front tip to just short of the logo hologram (at +7.4)
  full: [-6.5, 5.8],
  at: asp => [VISION_Z.cx, 3.35, VIS_CZ, clamp(asp / 1.7, .55, 1) * 1.25],
});
// Mission: three sentences mounted flat on the back wall, in the open panel under the MISSION slab
// (about cx - 3.6 … cx + 7.2, y 1 … 5.3). Static wall text: no fly-in / scatter (the other letter sets keep theirs);
// smaller on narrow screens so it stays in frame.
const MISSION_LINES = ['EVERY TRACK DESERVES A WORLD.', 'WE BUILD IT FROM LIGHT AND SILENCE.', 'THEN WE LET YOU WALK IN.'];
letterSet(MISSION_Z, MISSION_LINES, {
  S: .5, scatter: { cz: -4.6, rz: .3, y0: 2.4, y1: 8.2 },
  still: true,
  // z: just proud of the back wall face (-z.back) by half a letter's depth
  at: asp => [MISSION_Z.cx + 1.8, 3.2, -MISSION_Z.back + .12, .72 * clamp(asp / 1.6, .6, 1)],
});

/* VDV logo holograms: the Studio's point-cloud mark (logoHologram.js), floating over emitters dotted round the building.
   Each one gathers out of dust as he walks up to it and comes apart again as he leaves.
   id: the room; x: offset from the room's centre; z: depth; h: height of the mark (m); yaw: which way it faces */
const LOGO_HOLO_SPOTS = [
  { id: 'vision', x: 7.4, z: -3.6, h: 1.3, yaw: -.4 },
  { id: 'about', x: 4.4, z: -8, h: 1.5, yaw: -.3 },
];
const LOGO_HOLOS = [];
{
  // (dim emitter, shaft and mark: kept under the bloom threshold so they read as a hologram, not a light source)
  const ring = glow(.12, .24, .38);
  LOGO_HOLO_SPOTS.forEach((s, k) => {
    const zi = ZONES.findIndex(z => z.id === s.id); if (zi < 0) return;
    const x = ZONES[zi].cx + s.x, g = new THREE.Group(); g.position.set(x, 0, s.z); scene.add(g);
    const part = (geo, mat, y) => { const m = new THREE.Mesh(geo, mat); m.position.y = y; g.add(m); return m; };
    const base = part(new THREE.CylinderGeometry(.5, .58, .1, 48), M.black, .05); base.receiveShadow = true;
    part(new THREE.CylinderGeometry(.4, .4, .012, 48), ring, .106);
    part(new THREE.TorusGeometry(.48, .012, 8, 80).rotateX(Math.PI / 2), ring, .1);
    part(new THREE.TorusGeometry(.24, .008, 8, 64).rotateX(Math.PI / 2), ring, .11);
    const top = .55 + s.h * 1.05;
    shaft(x, .11, top, s.z, .4, .5, 1, 1, 0x8fd3ff, .012, Math.PI);
    const pivot = new THREE.Group(); pivot.position.y = .55 + s.h / 2; pivot.scale.setScalar(s.h); pivot.rotation.y = s.yaw; g.add(pivot);
    LOGO_HOLOS.push({ zi, x, pivot, yaw: s.yaw, k, pts: null, U: null, form: 0 });
  });
  trackLoad(loadLogoMark(logoUrl, { low: LOW }), 'logo-mark').then(mark => {
    if (!mark || disposed) return;
    LOGO_HOLOS.forEach(H => {
      const { mat, U } = logoHoloMaterial(LOW ? .02 : .016, H.k * 7.3, .38);
      const pts = new THREE.Points(mark.geo, mat);
      // bead size is in world units: scale by whichever target is being drawn (the screen, the floor mirror)
      pts.onBeforeRender = r => { const rt = r.getRenderTarget(); U.uScale.value = (rt ? rt.height : r.domElement.height) * .5; };
      H.pivot.add(pts); H.pts = pts; H.U = U;
    });
  });
}
function logoHoloFrame(t, dt) {
  const zf = zoneF(M_.x);
  for (const H of LOGO_HOLOS) {
    const near = Math.abs(zf - H.zi) < 1.1;
    H.pivot.visible = near;
    if (!H.U || !near) continue;
    // assembled while he is in its room (and not off in the lounge), dust otherwise
    const want = started && !hall && Math.abs(M_.x - H.x) < 13 ? 1 : 0;
    H.form = damp(H.form, want, want ? .9 : 1.6, dt);
    H.U.uForm.value = H.form; H.U.uT.value = t;
    H.pivot.rotation.y = H.yaw + Math.sin(t * .35 + H.k) * .45;
    H.pivot.position.y = .55 + H.pivot.scale.y / 2 + Math.sin(t * .8 + H.k * 2) * .04;
  }
}

/* ===== 04 PROJECTS: testimony holograms, the beacon door to the set ===== */
// client testimonies, shown as life-size holograms standing either side of the door, left to right (x = centre offset
// from the door). PLACEHOLDER copy: swap in the real quotes / names. photo (optional) is a file name in
// `${assetBase}/testimonials/` and becomes a full-colour HD hologram (Endgame-style): best as a cut-out PNG with a
// transparent background, but a photo on a plain or dark background is keyed out automatically. A full-length photo
// stands life-size on the emitter; one cropped at the waist or chest floats at head height and fades into the beam.
// height (optional, metres) overrides the subject's height. Without a photo a point-cloud figure stands in.
const TESTIMONIES = [
  { x: -10.6, name: 'The Quiet Hours', role: 'Arrival · music video', quote: 'They didn’t shoot our song. They built the room it lives in.', photo: null },
  { x: -5.7, name: 'Mira Vale', role: 'Event Horizon · music video', quote: 'Every frame felt like the track sounded. Nobody else got that close.', photo: '../crew/director.avif' }, // (crew photos stand in for now)
  { x: 5.7, name: 'Juno & The Wire', role: 'Low Tide · live visuals', quote: 'One crew, one vision, zero hand-offs. The set was ready before we were.', photo: '../crew/co-director-1.avif' },
  { x: 10.6, name: 'Kasso', role: 'Monolith · short film', quote: 'From the first call to the final grade, they listened like musicians.', photo: null },
];
// the holograms' live state: list[k] = { g: figure group, m: the hologram (made further down, with the crew
// holograms' code), hd: m is a photo hologram (it turns to face the camera), panel: caption, delay: when it powers
// on }; on: 0 … how long the room has had them on (s)
const TESTI = { list: [], ring: null, on: 0 };
// the door as a beacon that calls him in: it starts blinking as he leaves Mission, quickens as he nears the door
// and goes still once he stands at it. on: blinking, done: he has reached the door (re-armed once he leaves),
// ph: the blink phase (accumulated, so changes of rate never jump), lux: the door light's resting intensity
// dim: how far the blinking has taken over (0 … 1, eased)
const BEACON = { on: false, done: false, ph: 0, dim: 0, light: null, lux: 18 };
// the fastest the door may ever blink (flashes a second). Large, bright flashes faster than 3 a second can trigger
// photosensitive seizures (WCAG 2.3.1), and the door fills a big part of the screen, so this is a hard ceiling
const BEACON_MAX_HZ = 3;
const REDUCED_MOTION = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
// WebGL drawn in software (no usable GPU): the Gallery skips its entrance intro
const SOFT_GL = (() => {
  try {
    const gl = app.renderer.getContext(), ri = gl.getExtension('WEBGL_debug_renderer_info');
    return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(String(gl.getParameter(ri ? ri.UNMASKED_RENDERER_WEBGL : gl.RENDERER)));
  } catch { return false; }
})();
let doorMat;
{
  const z = ZONES[3], cx = z.cx;
  ceilingFlat(z, -14, 14);
  const bz = -z.back;
  // the recessed doorway reaches up behind the VHS board (bottom at 5.7) so the tunnel ceiling never shows as a gap
  const doorH = 6.9;
  boxE(cx - 14, cx - 2.6, 0, z.H + .8, bz - 1, bz, M.wall); boxE(cx + 2.6, cx + 14, 0, z.H + .8, bz - 1, bz, M.wall);
  boxE(cx - 2.6, cx + 2.6, doorH, z.H + .8, bz - 1, bz, M.wall);
  boxE(cx - 2.6, cx + 2.6, 0, doorH, bz - 6, bz - 5.6, M.wall);
  boxE(cx - 3, cx - 2.6, 0, doorH, bz - 6, bz, M.dark); boxE(cx + 2.6, cx + 3, 0, doorH, bz - 6, bz, M.dark);
  doorMat = glow(1.1, .85, .58);
  const door = new THREE.Mesh(new THREE.PlaneGeometry(5.2, doorH), doorMat); door.position.set(cx, doorH / 2, bz - 5.55); scene.add(door);
  door.userData = { kind: 'set', label: 'Enter the theatre →' }; hits.push(door);
  // (the room is kept dim: this light at the door, pulsing with the beacon, is its main light)
  BEACON.light = point(cx, 2.4, bz - 2, BEACON.lux, 0xffd9a0, 18);
  vhsBoard(cx, 6.3, bz, 'OUR PROJECTS', 'VDV · THE SET →');
  // testimony holograms either side of the door: a floor emitter, a cone of projected light, the speaker as a
  // life-size point cloud (assembled from scattered points as you arrive) and their words floating beside them
  const ringC = glow(.35, .7, 1.1); TESTI.ring = ringC;
  TESTIMONIES.forEach((r, k) => {
    const x = cx + r.x, pz = -8.2, s = Math.sign(r.x);
    const g = new THREE.Group(); g.position.set(x, 0, pz); g.rotation.y = -s * .28; scene.add(g);
    const part = (geo, mat, y) => { const m = new THREE.Mesh(geo, mat); m.position.y = y; g.add(m); return m; };
    const base = part(new THREE.CylinderGeometry(.62, .7, .1, 48), M.black, .05); base.receiveShadow = true;
    part(new THREE.CylinderGeometry(.5, .5, .012, 48), ringC, .106);
    part(new THREE.TorusGeometry(.6, .012, 8, 80).rotateX(Math.PI / 2), ringC, .1);
    part(new THREE.TorusGeometry(.3, .008, 8, 64).rotateX(Math.PI / 2), ringC, .11);
    // the projected light, bright at the emitter and fading as it rises
    shaft(x, .11, 2.4, pz, .5, .62, 1, 1, 0x8fd3ff, .03, Math.PI);
    // the words: a floating holographic caption (scanlines, flicker, materialises with the figure)
    const c = document.createElement('canvas'); c.width = 1024; c.height = 560; const cg = c.getContext('2d');
    const ct = new THREE.CanvasTexture(c); ct.anisotropy = 8;
    const pmat = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: ct }, uT: { value: 0 }, uOn: { value: 0 }, uK: { value: k * 7.3 } },
      vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
      fragmentShader: `uniform sampler2D uMap; uniform float uT, uOn, uK; varying vec2 vUv;
        float h1(float n){ return fract(sin(n)*43758.5453); }
        void main(){
          vec2 uv=vUv; float line=floor(uv.y*180.);
          // a rare tear that kicks a few rows sideways, and rows revealed bottom-up as it powers on
          float g=step(.97,h1(floor(uT*4.)+uK))*step(.8,h1(line+floor(uT*30.)));
          uv.x+=(h1(line+floor(uT*30.))-.5)*.04*g;
          float a=texture2D(uMap,uv).r;
          float rev=step(vUv.y,uOn*1.15-.05);
          float scan=.72+.28*sin(vUv.y*900.+uT*6.);
          float fl=.9+.1*sin(uT*23.+uK)*sin(uT*7.1);
          vec3 col=vec3(.42,.78,1.)*a*scan*fl*rev*uOn*1.15;
          gl_FragColor=vec4(col,1.); }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    });
    shaftMats.push(pmat);
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(2.7, 2.7 * c.height / c.width), pmat);
    panel.position.set(0, 3.08, -.1); panel.visible = false; g.add(panel);
    // drawn in white on black (the shader tints it); redrawn with the real fonts once they load
    panel.userData.draw = () => {
      const W_ = c.width, H_ = c.height, L_ = 56;
      cg.fillStyle = '#000'; cg.fillRect(0, 0, W_, H_); cg.fillStyle = '#fff'; cg.strokeStyle = '#fff';
      cg.globalAlpha = .55; cg.lineWidth = 4;
      [[14, 14, 1, 1], [W_ - 14, 14, -1, 1], [14, H_ - 14, 1, -1], [W_ - 14, H_ - 14, -1, -1]].forEach(([px, py, sx, sy]) => {
        cg.beginPath(); cg.moveTo(px + sx * 54, py); cg.lineTo(px, py); cg.lineTo(px, py + sy * 54); cg.stroke();
      });
      cg.globalAlpha = .7; cg.font = '500 24px "Rethink Sans", sans-serif'; cg.letterSpacing = '5px';
      cg.fillText(`VD // TESTIMONY ${String(k + 1).padStart(2, '0')} — ${String(TESTIMONIES.length).padStart(2, '0')}`, L_, 74);
      cg.globalAlpha = 1; cg.font = '300 46px "Rethink Sans", sans-serif'; cg.letterSpacing = '0px';
      const lines = [''], TW = W_ - L_ * 2;
      `“${r.quote}”`.split(' ').forEach(w => { const t2 = lines.at(-1) ? `${lines.at(-1)} ${w}` : w; if (cg.measureText(t2).width > TW && lines.at(-1)) lines.push(w); else lines[lines.length - 1] = t2; });
      lines.slice(0, 5).forEach((l, i) => cg.fillText(l, L_, 150 + i * 62));
      cg.globalAlpha = .45; cg.fillRect(L_, H_ - 128, TW, 2); cg.globalAlpha = 1; cg.fillRect(L_, H_ - 130, 110, 6);
      cg.font = '500 30px "Rethink Sans", sans-serif'; cg.letterSpacing = '5px'; cg.fillText(`— ${r.name.toUpperCase()}`, L_, H_ - 74);
      cg.globalAlpha = .65; cg.font = '400 22px "Rethink Sans", sans-serif'; cg.letterSpacing = '4px'; cg.fillText(r.role.toUpperCase(), L_, H_ - 38);
      cg.globalAlpha = 1; cg.letterSpacing = '0px'; ct.needsUpdate = true;
    };
    panel.userData.draw(); signs.push(panel);
    // the click target: the figure and its caption (kept invisible, it only catches the pointer)
    const hit = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 2.2), new THREE.MeshBasicMaterial({ visible: false }));
    hit.position.set(0, 1.15, .2); g.add(hit);
    hit.userData = { kind: 'testimony', i: k, label: `${r.name} · ${r.role}  ·  Hear what they said` }; hits.push(hit, panel);
    panel.userData.kind = 'testimony'; panel.userData.i = k; panel.userData.label = hit.userData.label;
    TESTI.list[k] = { g, m: null, panel, delay: Math.abs(r.x) < 8 ? .15 : .45 };
  });
}
// a stand-in for a testimony without a photo: a softly lit standing figure on black, head to toe (v varies the pose)
function standingSilhouette(v = 0) {
  const c = document.createElement('canvas'); c.width = 520; c.height = 760; const g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height);
  const lit = (x, y, r) => { const gr = g.createRadialGradient(x - r * .3, y - r * .35, r * .1, x, y, r * 1.1); gr.addColorStop(0, '#ececec'); gr.addColorStop(1, '#666'); return gr; };
  const sh = 96 + (v % 2) * 10, hip = 66 + (v % 3) * 4, lean = (v % 2 ? 1 : -1) * 6;
  // legs, then the torso and arms, the neck, the head
  g.fillStyle = lit(260, 600, 220);
  g.beginPath(); g.moveTo(260 - hip, 400); g.lineTo(260 - hip + 8, 748); g.lineTo(260 - 16, 748); g.lineTo(256, 450); g.lineTo(268, 450); g.lineTo(260 + 16, 748); g.lineTo(260 + hip - 8, 748); g.lineTo(260 + hip, 400); g.closePath(); g.fill();
  g.fillStyle = lit(260 + lean, 270, 200);
  g.beginPath(); g.moveTo(260 - sh + lean, 168); g.bezierCurveTo(260 - sh - 20 + lean, 230, 260 - hip - 6, 330, 260 - hip, 420); g.lineTo(260 + hip, 420); g.bezierCurveTo(260 + hip + 6, 330, 260 + sh + 20 + lean, 230, 260 + sh + lean, 168); g.bezierCurveTo(260 + 40 + lean, 150, 260 - 40 + lean, 150, 260 - sh + lean, 168); g.closePath(); g.fill();
  [[-1, v % 3 === 1 ? 20 : 0], [1, v % 3 === 2 ? 20 : 0]].forEach(([sx, bend]) => {
    g.fillStyle = lit(260 + sx * (sh + 10), 300, 120);
    g.beginPath(); g.moveTo(260 + sx * (sh - 6) + lean, 172); g.quadraticCurveTo(260 + sx * (sh + 34), 290, 260 + sx * (sh + 12 - bend), 430);
    g.lineTo(260 + sx * (sh - 18 - bend), 430); g.quadraticCurveTo(260 + sx * (sh + 4), 300, 260 + sx * (sh - 40) + lean, 200); g.closePath(); g.fill();
  });
  g.fillStyle = lit(260 + lean, 140, 40); g.fillRect(236 + lean, 108, 48, 60);
  g.fillStyle = lit(260 + lean, 72, 70); g.beginPath(); g.ellipse(260 + lean, 74, 50, 64, 0, 0, Math.PI * 2); g.fill();
  return c;
}

/* ===== 05 ABOUT: light-frame corridor into the crew lounge ===== */
const frameMats = [];
// [role, focus, what they do, photo]: one crew file each, in the order the display flips through them (and the order
// of the holographic sculptures down the corridor). photo is a file name in `${assetBase}/crew/`: it shows as-is on
// the crew file in the lounge, and as the corridor hologram (null keeps the empty photo slot on the card and a plain
// silhouette hologram until one is added). Any portrait works: a lit face on black, or a daylight shot (its background
// is keyed out for the hologram; see crewWeights)
const CREW = [
  ['Director', 'Creative lead', 'Sets the vision for every film: the story, the look and the final cut. Every frame answers to it.', 'director.avif'],
  ['Co-Director', 'Story & performance', 'Works with the artist and the camera on the day, turning the treatment into scenes that feel lived in.', 'co-director-1.avif'],
  ['Co-Director', 'Image & light', 'Shapes how each world looks: lenses, light, colour and the grade, from the first test to the last frame.', null],
  ['Co-Director', 'Worlds & visuals', 'Builds the sets, live visuals and VFX that put the music in a space you can walk into.', null],
  ['Production Manager', 'Schedule & crew', 'Keeps budgets, locations, crew and call sheets in line, so the shoot day runs on time and on brief.', null],
];
// crew photos, loaded once: file name → HTMLImageElement (only stored once it has loaded)
const crewPhotos = {};
// the corridor's holographic crew sculptures: list[k] = { g: group, m: point cloud }, set(k, img), ring: emitter glow
const HALL_BUSTS = { list: [], set: null, ring: null };
// the lounge at the end of the corridor: where he walks (x, z points), where the crew screen hangs, its live state
const ROOM = { mouth: [0, 0], door: [0, 0], stand: [0, 0], z0: 0, cx: 0, px: 0, py: 0, pz: 0, btnMat: null, holo: null,
  sofa: [0, 0], seatDx: 0, sx: 0, SZ: 0, sofaHit: null, lamp: null, steam: null, cup: null,
  light: null, win: null, mood: null, clock: null, rec: null, can: null, plant: null, drops: null, book: null, phone: null, zz: null,
  canSpot: [0, 0], plantSpot: [0, 0], plantYaw: 0, manHit: null, phoneX: 0,
  free: { x0: 0, x1: 0, z0: 0, z1: 0, boxes: [], circles: [] } };
// the lounge's mood dimmer settings (cool matches Vision / Mission and is the default; darkroom is a red safelight)
const MOODS = [
  { name: 'Cool', main: [0xdde7ff, 14], side: [0xc8d8f4, 8], cove: [.8, 1.2, 1.6], key: 0xeef2ff, led: [.8, 1.2, 1.6] },
  { name: 'Warm', main: [0xffd6a8, 14], side: [0xffb978, 8], cove: [1.1, .7, .36], key: 0xf4f1ea, led: [1.6, 1.1, .6] },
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
function loungeExtras({ cx, X_, B1, SZ, tx, rb, cyl, hit }) {
  const xL = cx - X_, xR = cx + X_; // left / right wall inside faces
  // photograph, sideboard and deck centre along the right wall: its back section, between the plant in the corner and
  // the crew screen (which faces the sofa)
  const wz = B1 + 2.05;
  const wood2 = new THREE.MeshStandardMaterial({ color: 0x2c2e32, roughness: .5 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x141416, roughness: .4, metalness: .2 });
  const mesh = (geo, mat, x, y, z, parent = scene) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = m.receiveShadow = true; parent.add(m); return m; };

  // a framed photograph over the sideboard, on the right wall
  const wy = 2.5, pw = 1.8, pht = 1.05;
  mesh(new THREE.BoxGeometry(.05, pht + .16, pw + .16), dark, xR - .035, wy, wz); // frame
  mesh(new THREE.BoxGeometry(.02, pht, pw), new THREE.MeshStandardMaterial({ color: 0xd3d6db, roughness: .9 }), xR - .062, wy, wz); // mat
  const photo = mesh(new THREE.PlaneGeometry(pw - .12, pht - .12),
    new THREE.MeshBasicMaterial({ map: tex(`${imgBase}/ring-light.avif`), color: new THREE.Color(.84, .82, .78) }), xR - .074, wy, wz);
  photo.rotation.y = -Math.PI / 2; photo.castShadow = photo.receiveShadow = false;
  photo.userData = { kind: 'photo', img: 'ring-light', label: 'Look closer', lounge: true }; hits.push(photo);

  // mood dimmer on the left wall, between the clock and the glass wall
  const dx = B1 + .55;
  rb(.03, .26, .16, xL + .02, 1.38, dx, new THREE.MeshStandardMaterial({ color: 0x2a2826, roughness: .5, metalness: .4 }), .012);
  const knob = cyl(.035, .035, .035, xL + .05, 1.34, dx, dark, 24); knob.rotation.z = Math.PI / 2;
  const tick = mesh(new THREE.BoxGeometry(.008, .026, .008), glow(1, 1.2, 1.4), 0, -.014, .014, knob); tick.rotation.z = -Math.PI / 2;
  const led = new THREE.Mesh(new THREE.SphereGeometry(.012, 12, 8), glow(.8, 1.2, 1.6)); led.position.set(xL + .04, 1.45, dx); scene.add(led);
  const msign = sign(['MOOD'], { font: '500 90px "Rethink Sans"', w: .16, ls: '6px', color: '#CFE0FF' }); msign.position.set(xL + .07, 1.58, dx); msign.rotation.y = Math.PI / 2;
  ROOM.mood = { i: 0, knob, led: led.material, spinAxis: 'x', hit: hit(.12, .6, .5, xL + .08, 1.42, dx, 'mood', 'Mood: neutral') };

  // wall clock on the left wall, between the frame and the glass wall: keeps the visitor's own time
  const ckZ = B1 + 3.0;
  const ck = new THREE.Group(); ck.position.set(xL + .03, 3.0, ckZ); ck.rotation.y = Math.PI / 2; scene.add(ck);
  {
    const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d');
    g.fillStyle = '#151516'; g.beginPath(); g.arc(128, 128, 128, 0, Math.PI * 2); g.fill();
    for (let i = 0; i < 60; i++) {
      const a = i / 60 * Math.PI * 2, big = i % 5 === 0, r0 = big ? 96 : 108;
      g.strokeStyle = big ? '#CFE0FF' : 'rgba(207,224,255,.45)'; g.lineWidth = big ? 6 : 2;
      g.beginPath(); g.moveTo(128 + Math.sin(a) * r0, 128 - Math.cos(a) * r0); g.lineTo(128 + Math.sin(a) * 118, 128 - Math.cos(a) * 118); g.stroke();
    }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    mesh(new THREE.CircleGeometry(.31, 48), new THREE.MeshBasicMaterial({ map: t, color: new THREE.Color(.9, .9, .9) }), 0, 0, .005, ck);
  }
  mesh(new THREE.TorusGeometry(.315, .022, 12, 48), M.metal, 0, 0, .01, ck);
  const hand = (w, l, mat, z) => mesh(new THREE.BoxGeometry(w, l, .008).translate(0, l / 2 - .03, 0), mat, 0, 0, z, ck);
  const cream = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 1.04, 1.1) });
  ROOM.clock = { h: hand(.024, .19, cream, .02), m: hand(.016, .27, cream, .03), s: hand(.006, .29, glow(.8, 1.2, 1.6), .04), g: ck,
    hit: hit(.12, .75, .75, xL + .08, 3.0, ckZ, 'clock', 'What’s the time?') };
  mesh(new THREE.CylinderGeometry(.02, .02, .02, 16).rotateX(Math.PI / 2), M.metal, 0, 0, .045, ck);

  // sideboard under the photograph on the right wall, with a record player, a pair of small speakers and the watering can
  rb(.48, .64, 2.0, xR - .27, .43, wz, wood2, .03);
  [[-.92, .19], [.92, .19], [-.92, .36], [.92, .36]].forEach(([h, d]) => cyl(.02, .02, .11, xR - d, .055, wz + h, dark, 8));
  rb(.38, .07, .5, xR - .27, .785, wz + .35, dark, .015);
  const plat = new THREE.Group(); plat.position.set(xR - .27, .825, wz + .28); scene.add(plat);
  mesh(new THREE.CylinderGeometry(.16, .16, .012, 48), M.metal, 0, 0, 0, plat);
  mesh(new THREE.CylinderGeometry(.148, .148, .006, 48), new THREE.MeshStandardMaterial({ color: 0x0c0c0d, roughness: .25, metalness: .3 }), 0, .009, 0, plat);
  mesh(new THREE.CylinderGeometry(.05, .05, .007, 32), new THREE.MeshStandardMaterial({ color: 0x9fb4cc, roughness: .7 }), 0, .01, 0, plat);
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
  cyl(.2, .15, .38, px, .19, pz, concreteMat(0x7a7976), 28);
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
  const cov = new THREE.MeshStandardMaterial({ color: 0x34465c, roughness: .75 });
  mesh(new THREE.BoxGeometry(.3, .008, .22), cov, 0, .004, 0, bk);
  mesh(new THREE.BoxGeometry(.28, .03, .2), new THREE.MeshStandardMaterial({ color: 0xe6e8ec, roughness: .9 }), 0, .023, 0, bk);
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
    g.fillStyle = '#CFE0FF'; g.font = '600 52px "Rethink Sans", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('z', 32, 34);
    const zm = new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false, opacity: 0 });
    ROOM.zz = [0, 1, 2].map(() => { const s = new THREE.Sprite(zm.clone()); s.visible = false; scene.add(s); return s; });
  }
  // an invisible target around him: click him to say hi
  const mh = new THREE.Mesh(new THREE.BoxGeometry(.55, 1.6, .55), new THREE.MeshBasicMaterial({ visible: false }));
  mh.userData = { kind: 'man', label: 'Say hi' }; scene.add(mh); hits.push(mh); ROOM.manHit = mh;
}
// the corridor's framed photos, [left wall, right wall] per bay from the mouth inwards (file names in imgBase, no .avif)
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
   (crewWeights, below) The slot is then cropped round the subject. Returns { W, H, p, t } (t: the brightness, 0–1,
   for fine relief).
   subjectWeights does the telling apart (it's shared with the testimony holograms): px = its RGBA pixels, FW × FH. Returns P (how strongly each pixel shows, 0 … 1), lum (brightness, 0–1), m (the
   subject matte, 0 … 1; on a dark background, the brightness weights) and blurR (a box blur at that size) */
function subjectWeights(px, FW, FH) {
  const N = FW * FH, lum = new Float32Array(N);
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
  let matte = null;
  if (edgeLum < .16) {
    matte = P;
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
    matte = m;
    const inside = []; for (let i = 0; i < N; i++) if (m[i] > .5) inside.push(lum[i]);
    inside.sort((a, b) => a - b);
    const lo = inside.length ? pct(inside, .03) : 0, hi = inside.length ? pct(inside, .98) : 1;
    for (let i = 0; i < N; i++) P[i] = m[i] * (.13 + .87 * Math.pow(Math.min(1, Math.max(0, (lum[i] - lo) / (hi - lo || 1))), 1.35));
  }
  return { P, lum, m: matte, blurR };
}
function crewWeights(img, W_ = 260, H_ = 380) {
  const nw = img.naturalWidth || img.width, nh = img.naturalHeight || img.height, s = Math.max(W_ / nw, H_ / nh);
  const FW = Math.max(W_, Math.round(nw * s)), FH = Math.max(H_, Math.round(nh * s));
  const c = document.createElement('canvas'); c.width = FW; c.height = FH;
  const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, FW, FH);
  const px = g.getImageData(0, 0, FW, FH).data;
  const { P, lum, blurR } = subjectWeights(px, FW, FH);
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
// a stand-in portrait for a crew file without a photo yet: a softly lit head and shoulders on black
function crewSilhouette() {
  const c = document.createElement('canvas'); c.width = 520; c.height = 760; const g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height);
  const lit = (x, y, r) => { const gr = g.createRadialGradient(x - r * .3, y - r * .35, r * .1, x, y, r * 1.1); gr.addColorStop(0, '#e6e6e6'); gr.addColorStop(1, '#6a6a6a'); return gr; };
  // shoulders and chest, the neck, then the head
  g.fillStyle = lit(260, 700, 300); g.beginPath(); g.moveTo(20, 760); g.bezierCurveTo(30, 560, 140, 520, 260, 515); g.bezierCurveTo(380, 520, 490, 560, 500, 760); g.closePath(); g.fill();
  g.fillStyle = lit(260, 470, 80); g.fillRect(205, 400, 110, 130);
  g.fillStyle = lit(260, 300, 140); g.beginPath(); g.ellipse(260, 300, 112, 145, 0, 0, Math.PI * 2); g.fill();
  return c;
}
// o.tint: the points' colour; o.max: how many points at most
function crewModel(img, { tint = [.95, .93, .88], max = 42000 } = {}) {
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
  for (let n = 0, N = W_ * H_ * 1.4; n < N && aux.length < 2 * max; n++) {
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
    uniforms: { uT: { value: 0 }, uOn: { value: 0 }, uG: { value: 0 }, uPR: { value: app.pixelRatio }, uC: { value: new THREE.Color(...tint) } },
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
    fragmentShader: `uniform vec3 uC; varying float vA; void main(){ vec2 c = gl_PointCoord - .5; float r = dot(c, c); if (r > .25) discard;
      gl_FragColor = vec4(uC, vA * smoothstep(.25, .04, r)); }`,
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
  const warm = '#CFE0FF', ls = v => { g.letterSpacing = v; };
  g.fillStyle = 'rgba(207,224,255,0.04)'; g.fillRect(12, 12, W_ - 24, H_ - 24);
  g.strokeStyle = 'rgba(207,224,255,0.3)'; g.lineWidth = 2; g.strokeRect(12, 12, W_ - 24, H_ - 24);
  g.strokeStyle = warm; g.lineWidth = 5;
  [[12, 12, 1, 1], [W_ - 12, 12, -1, 1], [12, H_ - 12, 1, -1], [W_ - 12, H_ - 12, -1, -1]].forEach(([x, y, sx, sy]) => {
    g.beginPath(); g.moveTo(x + sx * 60, y); g.lineTo(x, y); g.lineTo(x, y + sy * 60); g.stroke();
  });
  g.fillStyle = warm; g.font = '500 26px "Rethink Sans"'; ls('4px');
  g.fillText(`VD // CREW FILE ${two(k + 1)} — ${two(CREW.length)}`, L_, 96);
  g.textAlign = 'right'; g.fillText(k === 0 ? '● LEAD' : '● ON SET', R_, 96); g.textAlign = 'left';
  const T = role.toUpperCase(); let fs = 96; ls('2px');
  do { g.font = `300 ${fs}px "Rethink Sans"`; } while (g.measureText(T).width > TW && (fs -= 4) > 40);
  g.fillStyle = '#ecebe7'; g.fillText(T, L_, 236);
  g.fillStyle = warm; g.font = '400 28px "Rethink Sans"'; ls('6px'); g.fillText(focus.toUpperCase(), L_, 298);
  g.fillStyle = 'rgba(207,224,255,0.4)'; g.fillRect(L_, 334, TW, 2); g.fillStyle = warm; g.fillRect(L_, 332, 130, 6);
  g.fillStyle = 'rgba(236,235,231,0.84)'; g.font = '400 32px "Rethink Sans"'; ls('0px');
  const lines = [''];
  text.split(' ').forEach(w => { const s = lines.at(-1) ? `${lines.at(-1)} ${w}` : w; if (g.measureText(s).width > TW && lines.at(-1)) lines.push(w); else lines[lines.length - 1] = s; });
  lines.forEach((l, i) => g.fillText(l, L_, 392 + i * 44));
  // the photo slot: the crew member's photo, clean (cover-fitted, framed toward the top where the face is), or an
  // empty marked frame until a photo is added (or while it's loading / if it's missing)
  if (photo && crewPhotos[photo]) {
    const im = crewPhotos[photo], s = Math.max(PW / im.naturalWidth, PH / im.naturalHeight), dw = im.naturalWidth * s, dh = im.naturalHeight * s;
    g.save(); g.beginPath(); g.rect(PX, PY, PW, PH); g.clip();
    g.imageSmoothingQuality = 'high'; g.drawImage(im, PX + (PW - dw) / 2, PY + (PH - dh) * .3, dw, dh);
    // the screen shows the card additively at 1.5×: this brings the photo back to its own brightness
    g.fillStyle = 'rgba(0,0,0,0.33)'; g.fillRect(PX, PY, PW, PH);
    g.restore();
  } else {
    g.fillStyle = 'rgba(207,224,255,0.05)'; g.fillRect(PX, PY, PW, PH);
    g.save(); g.strokeStyle = 'rgba(207,224,255,0.35)'; g.lineWidth = 2; g.setLineDash([10, 8]); g.strokeRect(PX + 1, PY + 1, PW - 2, PH - 2); g.restore();
    g.fillStyle = 'rgba(207,224,255,0.5)'; g.font = '400 20px "Rethink Sans"'; ls('6px'); g.textAlign = 'center';
    g.fillText('PHOTO', PX + PW / 2, PY + PH / 2 + 7); g.textAlign = 'left';
  }
  g.strokeStyle = 'rgba(207,224,255,0.45)'; g.lineWidth = 2; g.strokeRect(PX - 8, PY - 8, PW + 16, PH + 16);
  g.strokeStyle = warm; g.lineWidth = 4;
  [[PX - 8, PY - 8, 1, 1], [PX + PW + 8, PY - 8, -1, 1], [PX - 8, PY + PH + 8, 1, -1], [PX + PW + 8, PY + PH + 8, -1, -1]].forEach(([x, y, sx, sy]) => {
    g.beginPath(); g.moveTo(x + sx * 28, y); g.lineTo(x, y); g.lineTo(x, y + sy * 28); g.stroke();
  });
  g.fillStyle = 'rgba(207,224,255,0.6)'; g.font = '400 20px "Rethink Sans"'; ls('4px'); g.fillText('SECTOR 05 · OUR STORY', L_, 590);
  for (let b = 0; b < 22; b++) { const h = 6 + ((b * 37 + k * 11) % 23); g.fillRect(R_ - 6 - b * 12, 592 - h, 6, h); }
  return c;
}
/* a testimony photo cut out for its hologram, kept in HD: the photo's own transparency is used (a cut-out PNG), or
   else its background is keyed out (subjectWeights) on a copy ~420 px tall; that matte, scaled up smoothly, becomes
   the alpha of the full-resolution photo (up to 2048 px), cropped round the subject.
   Returns { c: the cut-out canvas, cut: the subject runs off the bottom of the photo (a bust / half-length shot) } */
function holoCutout(img) {
  const nw = img.naturalWidth || img.width, nh = img.naturalHeight || img.height;
  const s = Math.min(1, (LOW ? 1280 : 2048) / Math.max(nw, nh)), FW = Math.round(nw * s), FH = Math.round(nh * s);
  const full = document.createElement('canvas'); full.width = FW; full.height = FH;
  const fg = full.getContext('2d'); fg.imageSmoothingQuality = 'high'; fg.drawImage(img, 0, 0, FW, FH);
  const ks = Math.min(1, 420 / FH), KW = Math.max(8, Math.round(FW * ks)), KH = Math.max(8, Math.round(FH * ks)), N = KW * KH;
  const kc = document.createElement('canvas'); kc.width = KW; kc.height = KH;
  const kg = kc.getContext('2d', { willReadFrequently: true }); kg.imageSmoothingQuality = 'high'; kg.drawImage(full, 0, 0, KW, KH);
  const kd = kg.getImageData(0, 0, KW, KH), px = kd.data;
  let clear = 0; for (let i = 0; i < N; i++) if (px[i * 4 + 3] < 128) clear++;
  let m;
  if (clear > N * .02) { m = new Float32Array(N); for (let i = 0; i < N; i++) m[i] = px[i * 4 + 3] / 255; }
  else {
    const w = subjectWeights(px, KW, KH); m = w.m;
    // (a dark background: the matte is the brightness, firmed up so the lit subject reads solid and the black drops out)
    if (m === w.P) m = Float32Array.from(m, v => clamp((v - .08) / .45));
  }
  // the subject's bounds (with a small margin), and whether it runs off the bottom
  let x0 = KW, x1 = -1, y0 = KH, y1 = -1;
  for (let y = 0; y < KH; y++) for (let x = 0; x < KW; x++) if (m[y * KW + x] > .5) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (x1 < 0) { x0 = 0; y0 = 0; x1 = KW - 1; y1 = KH - 1; }
  // a bust / half-length shot: it runs off the bottom, or ends in a wide flat edge (the torso, cropped; a photo with
  // a dark border stops short of the bottom), where a full figure ends in its feet, a fraction of its width
  const yb = Math.max(y0, y1 - Math.max(2, Math.round(KH * .01)));
  let fill = 0; for (let x = x0; x <= x1; x++) if (m[yb * KW + x] > .5) fill++;
  const cut = y1 >= KH - Math.max(3, KH * .015) || fill / (x1 - x0 + 1) > .5, pad = Math.round(KH * .02);
  // exposure: the subject's average brightness brought up toward a mid grey (a dark photo would read murky)
  let ls = 0, ln = 0;
  for (let i = 0; i < N; i++) if (m[i] > .5) { ls += (px[i * 4] * .299 + px[i * 4 + 1] * .587 + px[i * 4 + 2] * .114) / 255; ln++; }
  const gain = clamp(.42 / Math.max(.05, ln ? ls / ln : .42), 1, 2.4);
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(KW - 1, x1 + pad); y1 = Math.min(KH - 1, y1 + pad);
  for (let i = 0; i < N; i++) { px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = 255; px[i * 4 + 3] = Math.round(clamp(m[i]) * 255); }
  kg.putImageData(kd, 0, 0);
  // the HD crop, then the matte over it (scaled up with smoothing, so its edge stays soft)
  const k = FW / KW, cw = Math.round((x1 - x0 + 1) * k), ch = Math.round((y1 - y0 + 1) * k);
  const c = document.createElement('canvas'); c.width = cw; c.height = ch; const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(full, Math.round(x0 * k), Math.round(y0 * k), cw, ch, 0, 0, cw, ch);
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(kc, x0, y0, x1 - x0 + 1, y1 - y0 + 1, 0, 0, cw, ch);
  return { c, cut, gain };
}
/* an HD photo hologram (the look of the holographic briefings in Avengers: Endgame): the person in full colour,
   cooled and slightly desaturated, a little see-through, with drifting scanlines, a blue rim of light round them,
   sparkles and thin streaks of light rising from the emitter, and a bottom-up reveal (with a bright scan line) as it
   powers on. Tears sideways now and then. h: its height in metres */
function holoPhoto({ c, cut, gain }, h, k) {
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  const w = h * c.width / c.height;
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: t }, uT: { value: 0 }, uOn: { value: 0 }, uG: { value: 0 }, uK: { value: k * 3.7 + 1 }, uCut: { value: cut ? 1 : 0 },
      uGain: { value: gain },
      // the rim's reach: the same distance across as up (about 1.2 cm)
      uD: { value: new THREE.Vector2(.012 / w, .012 / h) },
    },
    vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `uniform sampler2D uMap; uniform float uT, uOn, uG, uK, uCut, uGain; uniform vec2 uD; varying vec2 vUv;
      float h1(float n){ return fract(sin(n)*43758.5453); }
      float h2(vec2 p){ return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453); }
      void main(){
        vec2 uv=vUv;
        // a tear now and then: a few rows kicked sideways
        float row=floor(uv.y*90.), tk=floor(uT*24.);
        uv.x+=(h1(row+tk)-.5)*.07*uG*step(.55,h1(row*1.7+tk+uK));
        vec4 tx=texture2D(uMap,uv); float a=tx.a;
        // the rim: where the neighbourhood is emptier than here
        float nb=(texture2D(uMap,uv+vec2(uD.x,0.)).a+texture2D(uMap,uv-vec2(uD.x,0.)).a
                 +texture2D(uMap,uv+vec2(0.,uD.y)).a+texture2D(uMap,uv-vec2(0.,uD.y)).a)*.25;
        float rim=clamp((a-nb)*2.2,0.,1.);
        // the grade: cooled, slightly desaturated, blacks lifted toward blue
        // (exposure in gamma space, so a dark photo lifts its shadows without blowing out its highlights)
        vec3 c=pow(min(pow(tx.rgb,vec3(1./2.2))*uGain,vec3(1.)),vec3(2.2)); float l=dot(c,vec3(.2126,.7152,.0722));
        c=mix(vec3(l),c,.7)*vec3(.8,.94,1.14)*1.12+vec3(.008,.02,.045);
        // drifting scanlines and a fine vertical weave (both fade out where they'd be finer than a pixel)
        float sy=vUv.y*360.-uT*2.5, sa=clamp(1.3-fwidth(sy)*2.,0.,1.);
        float wx=vUv.x*${(260 * w / h).toFixed(2)}, wa=clamp(1.3-fwidth(wx)*2.,0.,1.);
        c*=(1.-.15*sa*(.5+.5*sin(sy*6.2832)))*(1.-.06*wa*(.5+.5*sin(wx*6.2832)));
        // flicker: a soft shimmer and, rarely, a brief dip
        float fl=(.95+.05*sin(uT*31.+uK)*sin(uT*11.3))*(1.-.3*step(.986,h1(floor(uT*12.)+uK)));
        // fades into the beam at the bottom (a bust fades over its lower third; a full figure just at the feet)
        float fade=mix(smoothstep(0.,.05,vUv.y),smoothstep(.02,.34,vUv.y),uCut);
        // the reveal as it powers on, bottom to top, with a bright line at its edge
        float edge=uOn*1.1-.05, rev=1.-smoothstep(edge-.012,edge,vUv.y);
        float band=exp(-pow((vUv.y-edge)*70.,2.))*step(.001,uOn)*step(uOn,.999);
        // thin streaks of light rising from the emitter, and sparkles along the rim and the bottom
        float col=floor(vUv.x*48.), lx=abs(fract(vUv.x*48.)-.5);
        float streak=step(.86,h1(col*3.1+uK))*(1.-smoothstep(.02,.09,lx))*smoothstep(.75,0.,vUv.y)*(.6+.4*sin(uT*2.3+col));
        float sp=step(.985,h2(floor(vUv*vec2(120.,200.))+floor(uT*9.)+uK))*max(rim*1.6,smoothstep(.3,0.,vUv.y)*step(.05,nb+a));
        vec3 glowC=vec3(.3,.62,1.);
        float al=a*fade*rev*.86*fl;
        vec3 o=c*fl+glowC*rim*.85*fl;
        float extra=clamp(sp+streak*.55*smoothstep(0.,.5,nb+a)+band*step(.03,nb+a)*1.4,0.,1.)*rev;
        o=mix(o,glowC*1.5,extra*(1.-al)); al=max(al,extra*.85);
        gl_FragColor=vec4(o,al); }`,
    transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false,
  });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat); m.renderOrder = 2;
  return m;
}
// the Projects testimony holograms: an HD photo hologram per speaker once their photo loads, or (until one is added /
// if it's missing) a life-size point-cloud figure rising from the emitter. Hidden until the room powers them on
{
  const drop = b => {
    if (!b.m) return;
    b.g.remove(b.m); b.m.geometry.dispose();
    const i = shaftMats.indexOf(b.m.material); if (i >= 0) shaftMats.splice(i, 1);
    b.m.material.uniforms.uMap?.value.dispose(); b.m.material.dispose(); b.m = null;
  };
  const add = (b, m) => { m.visible = false; shaftMats.push(m.material); b.g.add(m); b.m = m; };
  TESTIMONIES.forEach((r, k) => {
    const b = TESTI.list[k]; if (!b) return;
    const m = crewModel(standingSilhouette(k), { tint: [.26, .52, .8], max: LOW ? 10000 : 18000 });
    m.scale.setScalar(1.5); m.position.set(0, .12 + SLOT3.h * 1.5 / 2, 0); m.frustumCulled = true; add(b, m);
    if (!r.photo) return;
    const im = new Image(); im.decoding = 'async';
    im.onload = () => {
      if (disposed) return;
      const cutout = holoCutout(im), h = r.height || (cutout.cut ? 1.2 : 1.8);
      const hm = holoPhoto(cutout, h, k);
      // a full figure stands on the emitter; a bust's head is at head height, its lower part fading into the beam
      hm.position.set(0, cutout.cut ? 1.95 - h / 2 : .12 + h / 2, 0);
      drop(b); add(b, hm); b.hd = true;
    };
    im.onerror = () => console.warn(`testimony photo not found: ${assetBase}/testimonials/${r.photo}`);
    im.src = `${assetBase}/testimonials/${r.photo}`;
  });
}
{
  const z = ZONES[4], cx = z.cx, bz = -z.back, L = 20;
  ceilingFlat(z, -14, 14, 3.4, bz);
  boxE(cx - 14, cx - 3.2, 0, z.H + .8, bz - 1, bz, M.wall); boxE(cx + 3.2, cx + 14, 0, z.H + .8, bz - 1, bz, M.wall);
  boxE(cx - 3.2, cx + 3.2, 6.6, z.H + .8, bz - 1, bz, M.wall);
  boxE(cx - 4.2, cx - 3.2, 0, 7.4, bz - L, bz - 1, M.wall); boxE(cx + 3.2, cx + 4.2, 0, 7.4, bz - L, bz - 1, M.wall);
  boxE(cx - 4.2, cx + 4.2, 6.6, 7.4, bz - L, bz - 1, M.ceil);
  // (every other frame only, and dim: with the mirror floor doubling them, a full row of bright frames was glaring)
  for (let k = 0; k < 5; k += 2) {
    const fz = bz - 1.4 - k * 4.4, mat = glow(.22, .22, .24); mat.userData.inner = true; frameMats.push(mat);
    const add = (w, h, x, y) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, .05), mat); m.position.set(cx + x, y, fz); scene.add(m); };
    add(.05, 6.5, -3.14, 3.3); add(.05, 6.5, 3.14, 3.3); add(6.3, .05, 0, 6.53);
  }
  const big = glow(.5, .5, .52); frameMats.push(big);
  [[.08, 6.6, -3.25, 3.3], [.08, 6.6, 3.25, 3.3], [6.58, .08, 0, 6.6]].forEach(([w, h, x, y]) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, .08), big); m.position.set(cx + x, y, bz + .05); scene.add(m); });
  // header above the corridor: the same board as every room, titled with the room and captioned with the crew lounge inside
  vhsBoard(cx, 7.9, bz, 'OUR STORY', 'VDV · THE CREW');
  // (kept low: the corridor is a dim gallery for the crew's holograms)
  point(cx, 5.8, bz - 6, 8, 0xe8eeff, 12); point(cx, 5.8, bz - 15, 6, 0xe8eeff, 10);
  point(cx, 4, -4, 14, 0xfff1dc, 14);

  // the corridor mouth: click it and he walks up to the corridor, then it is walked by hand down to the lounge
  // (kept invisible, it only catches the pointer)
  const mouth = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 6.6), new THREE.MeshBasicMaterial({ visible: false }));
  mouth.position.set(cx, 3.3, bz - .9); scene.add(mouth);
  mouth.userData = { kind: 'hall', label: 'Step into the corridor →' }; hits.push(mouth);

  // framed photos on both corridor walls, one between each pair of light frames (click one to look closer).
  // Placeholders for now: swap the file names in HALL_PHOTOS (images in imgBase) for the real ones.
  const pm = new THREE.MeshBasicMaterial({ color: 0x0b0b0c });
  HALL_PHOTOS.forEach(([left, right], k) => {
    const pz = bz - 1.4 - (k + .5) * 4.4;
    [[left, -1], [right, 1]].forEach(([img, s]) => {
      if (!img) return;
      const x = cx + s * 3.2;
      box(.05, 1.42, 2.12, x - s * .025, 2.7, pz, pm);
      const ph = new THREE.Mesh(new THREE.PlaneGeometry(1.96, 1.26), new THREE.MeshBasicMaterial({ map: tex(`${imgBase}/${img}.avif`), color: new THREE.Color(.82, .82, .82) }));
      ph.rotation.y = -s * Math.PI / 2; ph.position.set(x - s * .055, 2.7, pz); scene.add(ph);
      ph.userData = { kind: 'photo', img, label: 'Look closer' }; hits.push(ph);
    });
  });

  // holographic sculptures of the crew along the corridor, one at each light frame, alternating sides and turned
  // toward the walkway: a dark plinth with a glowing emitter, a cone of light, the crew member as a turning point
  // cloud and their role floating above. Built from the crew photo once it loads (a plain silhouette until one exists)
  // (emitters, shafts and figures all kept dim: under the bloom threshold, so they don't glare down the corridor)
  const holoRing = glow(.1, .18, .28);
  HALL_BUSTS.ring = holoRing;
  const bustAt = k => { const s = k % 2 ? 1 : -1; return { x: cx + s * 2.3, z: bz - 1.4 - k * 4.4, s }; };
  CREW.forEach(([role, focus], k) => {
    const { x, z: pz, s } = bustAt(k);
    const g = new THREE.Group(); g.position.set(x, 0, pz); g.rotation.y = -s * .55; scene.add(g);
    const part = (geo, mat, y) => { const m = new THREE.Mesh(geo, mat); m.position.y = y; g.add(m); return m; };
    const ped = part(new THREE.CylinderGeometry(.32, .38, .9, 40), M.black, .45); ped.castShadow = ped.receiveShadow = true;
    part(new THREE.CylinderGeometry(.26, .26, .02, 40), holoRing, .91);
    part(new THREE.TorusGeometry(.33, .008, 8, 64).rotateX(Math.PI / 2), holoRing, .9);
    // the projected light, narrow at the emitter and fading as it widens (flipped, so the bright end is at the bottom)
    shaft(x, .92, 2.35, pz, .14, .55, 1, 1, 0x8fd3ff, .012, Math.PI);
    const t1 = sign([role.toUpperCase()], { font: '500 70px "Rethink Sans"', k: .0013, ls: '6px', color: '#cfeeff', op: .9 });
    const t2 = sign([focus.toUpperCase()], { font: '400 54px "Rethink Sans"', k: .0011, ls: '5px', color: '#CFE0FF', op: .75 });
    t1.position.set(0, 2.42, 0); t2.position.set(0, 2.28, 0); g.add(t1, t2);
    HALL_BUSTS.list[k] = { g, m: null };
  });
  // swaps in the point cloud for crew file k (from its photo, or the silhouette)
  HALL_BUSTS.set = (k, img) => {
    const b = HALL_BUSTS.list[k]; if (!b) return;
    if (b.m) {
      b.g.remove(b.m); b.m.geometry.dispose();
      const i = shaftMats.indexOf(b.m.material); if (i >= 0) shaftMats.splice(i, 1);
      b.m.material.dispose();
    }
    // (dim tint, fewer points: they pile up additively, and seen from down the corridor they'd bloom into a blob)
    const m = crewModel(img, { tint: [.07, .12, .15], max: LOW ? 9000 : 14000 });
    m.position.set(0, .95 + SLOT3.h / 2, 0); m.visible = true; m.frustumCulled = true;
    m.material.uniforms.uOn.value = 1; shaftMats.push(m.material); b.g.add(m); b.m = m;
  };
  CREW.forEach(([, , , f], k) => { if (!f) HALL_BUSTS.set(k, crewSilhouette()); });

  /* the crew lounge: a low, cool concrete room through a doorway at the end of the corridor */
  const RH = 4.4, F1 = bz - L, F0 = F1 - .5, B1 = F0 - 11, X_ = 6; // ceiling, front wall faces, back wall face, half width
  // the same grey concrete as Vision / Mission inside, and Vision's matte concrete floor (it covers the mirror floor,
  // so no reflections in here)
  // front wall with the doorway, and the corridor's end wall above the lounge ceiling
  boxE(cx - X_ - .5, cx - 1.6, 0, RH + .5, F0, F1, M.wall); boxE(cx + 1.6, cx + X_ + .5, 0, RH + .5, F0, F1, M.wall);
  boxE(cx - 1.6, cx + 1.6, 3.4, RH + .5, F0, F1, M.wall); boxE(cx - 4.2, cx + 4.2, RH + .5, 7.4, F0 + .01, F1, M.wall);
  boxE(cx - X_ - .5, cx - X_, 0, RH + .5, B1, F0, M.wall); boxE(cx + X_, cx + X_ + .5, 0, RH + .5, B1, F0, M.wall);
  boxE(cx - X_ - .5, cx + X_ + .5, RH, RH + .5, B1 - .5, F0, M.ceil);
  // the back wall is floor-to-ceiling glass: the same galaxy as Home's screen fills the night beyond it
  {
    const wallGal = GAL.shareView(GAL.mat.clone()); wallGal.fog = false; shaftMats.push(wallGal);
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
    // a soft, cool spill from the glass wall onto the lounge floor
    point(cx, 2.4, B1 + 1.4, 10, 0xc4d2ec, 12);
  }
  {
    // Vision's matte concrete floor: world-space mottling and 4 m slab seams, same colour and roughness
    const fl = new THREE.Mesh(new THREE.PlaneGeometry(2 * X_, F0 - B1).rotateX(-Math.PI / 2), concreteMat(0x66625b, .95));
    fl.position.set(cx, .006, (F0 + B1) / 2); fl.receiveShadow = true; scene.add(fl);
  }
  // cool light around the doorway, matching the corridor's light frames
  const doorGlow = glow(2.2, 2.3, 2.5);
  [[.05, 3.4, -1.6, 1.7], [.05, 3.4, 1.6, 1.7], [3.25, .05, 0, 3.4]].forEach(([w, h, x, y]) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, .05), doorGlow); m.position.set(cx + x, y, F1 + .03); scene.add(m); });

  // cool, muted upholstery and dark slate surfaces, in step with the grey concrete
  const fab = new THREE.MeshStandardMaterial({ color: 0x3b3f46, roughness: .95 });
  const fab2 = new THREE.MeshStandardMaterial({ color: 0x484d55, roughness: .95 });
  const mustard = new THREE.MeshStandardMaterial({ color: 0xb9c6d6, roughness: .9 });
  const wood = new THREE.MeshStandardMaterial({ color: 0x2c2e32, roughness: .55 });
  const rb = (w, h, d, x, y, zz, mat, r = .06, rx = 0, ry = 0, rz = 0) => {
    const m = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 3, r), mat);
    m.position.set(x, y, zz); m.rotation.set(rx, ry, rz); m.castShadow = m.receiveShadow = true; scene.add(m); return m;
  };
  const cyl = (rT, rB, h, x, y, zz, mat, seg = 32) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(rT, rB, h, seg), mat); m.position.set(x, y, zz);
    m.castShadow = m.receiveShadow = true; scene.add(m); return m;
  };
  // rug
  const rug = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 4.6).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x24262a, roughness: 1 }));
  const SZ = (F0 + B1) / 2 + .4, sx = cx - X_ + .55;
  rug.position.set(cx - X_ + 2.1, .008, SZ); rug.receiveShadow = true; scene.add(rug);
  // sofa against the left wall, facing into the room
  // (seat matched to his shortened legs, so his thighs rest on the cushions, his knees clear the front edge and his
  //  feet reach the floor: the seat top is at .38 and its front edge .37 in front of sx, i.e. SEAT_LOWER lower and
  //  shallower than it was built for the full-length legs. SIT.drop in shortenLegs puts his hips down onto it)
  const SEAT_LOWER = .12;
  box(.86 - SEAT_LOWER, .06, 3.2, sx - SEAT_LOWER / 2, .03, SZ, M.black);
  rb(1.0 - SEAT_LOWER, .3 - SEAT_LOWER + .04, 3.4, sx - SEAT_LOWER / 2, .2 - SEAT_LOWER + .05, SZ, fab, .08);
  [-.81, .81].forEach(h => rb(.86 - SEAT_LOWER, .16, 1.6, sx + .06 - SEAT_LOWER / 2, .42 - SEAT_LOWER, SZ + h, fab2, .07));
  rb(.26, .76, 3.4, sx - .38, .7 - SEAT_LOWER, SZ, fab, .1);
  [-.8, .8].forEach(h => rb(.2, .5, 1.52, sx - .2, .76 - SEAT_LOWER, SZ + h, fab2, .09, 0, 0, .14));
  [-1.82, 1.82].forEach(h => rb(1.0 - SEAT_LOWER, .6 - SEAT_LOWER + .04, .24, sx - SEAT_LOWER / 2, .36 - SEAT_LOWER + .02, SZ + h, fab, .08));
  rb(.14, .38, .38, sx - .06, .72 - SEAT_LOWER, SZ + 1.4, mustard, .08, 0, .3, .22); rb(.14, .34, .34, sx - .06, .7 - SEAT_LOWER, SZ - 1.42, mustard, .08, 0, -.25, .2);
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
    color: 0xe4eaf2, emissive: 0xcfdcff, emissiveIntensity: .9, roughness: .9, side: THREE.DoubleSide }));
  shade.position.set(lx, 1.66, lz); scene.add(shade);
  ROOM.lamp = { on: true, k: 1, shade, light: point(lx + .3, 1.45, lz + .3, 3.5, 0xd6e2ff, 7) };
  ROOM.lamp.hit = hit(.5, .7, .5, lx, 1.55, lz, 'lamp', 'Switch the lamp off');
  // a still from a shoot above the sofa
  box(.04, 1.36, 2.36, cx - X_ + .02, 2.4, SZ, M.black);
  const art = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 1.24), new THREE.MeshBasicMaterial({ map: tex(`${imgBase}/fog-stage.avif`), color: new THREE.Color(.8, .78, .74) }));
  art.rotation.y = Math.PI / 2; art.position.set(cx - X_ + .05, 2.4, SZ); scene.add(art);
  art.userData = { kind: 'photo', img: 'fog-stage', label: 'Look closer', lounge: true }; hits.push(art);
  // cool cove light along the top of the left wall, and the room light
  const cove = new THREE.Mesh(new THREE.BoxGeometry(.05, .05, F0 - B1 - .2), glow(.8, 1.2, 1.6)); cove.position.set(cx - X_ + .05, RH - .06, (F0 + B1) / 2); scene.add(cove);
  // (the mood dimmer recolours these three; they start on MOODS[0])
  ROOM.light = { cove: cove.material, side: point(cx - X_ + 2.2, RH - 1.2, SZ, 6, 0xc8d8f4, 8), main: point(cx + 1, RH - .5, SZ - 1, 18, 0xdde7ff, 14) };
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
  // crew photos load in the background; each one goes on its crew file as-is, and becomes its corridor hologram
  CREW.forEach(([, , , f], k) => {
    if (!f) return;
    const im = new Image(); im.decoding = 'async';
    im.onload = () => {
      if (disposed) return;
      crewPhotos[f] = im;
      p.userData.draw();
      HALL_BUSTS.set(k, im);
    };
    im.onerror = () => { console.warn(`crew photo not found: ${assetBase}/crew/${f}`); if (!disposed) HALL_BUSTS.set(k, crewSilhouette()); };
    im.src = `${assetBase}/crew/${f}`;
  });
  ROOM.holo = { p, mat, cards, on: 0, g: 0, i: 0 };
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

/* ===== 06 GALLERY: a domed rotunda of BTS frames you walk round in first person, the vault and the Studio door
   (galleryDome.js). While it is walked the camera is its own and he waits, out of sight, on the walkway ===== */
const screens = []; // frames that brighten under the pointer
const GALLERY = buildGalleryDome({
  scene, camera: cam, zone: ZONES[5], M, boxE, glow, shaft, spot, point, skyDisc, ceilingWithHole, vhsBoard, sign,
  hits, screens, signs, shaftMats, imgBase, texLoader: texL, reducedMotion: REDUCED_MOTION, plain: SOFT_GL, snap: () => { snapCam = true; },
  on: new Proxy(on, { get: (o, k) => k === 'gallery' ? (g => { man.visible = blob.visible = !g; o.gallery?.(g); }) : o[k] }),
});

/* ===== 07 CONTACT: open to the horizon ===== */
// The wall rises out of the top of the view and carries the get-in-touch panel: a real HTML form (ContactWall.jsx)
// mapped onto a rectangle of the wall every frame (wallPanel.js), with the social holograms floating in a row
// above it. Two layouts: 'wide' (beside the copy panel on landscape screens) and 'tall' (phones / portrait).
// Each layout records the panel's rectangle on the wall (x0, x1, y0, y1) and the box the camera fits to the free
// screen area (panel + holograms).
const CONTACT = { z: -9.48, tall: false, L: {}, social: [], k: 0, shown: false };
{
  const z = ZONES[6], cx = z.cx;
  ceilingFlat(z, -14, 14, 3.4, -6);
  // (tall enough to run out of the top of the frame from any Contact camera; it runs from just right of him to behind
  // the dark pillar, so the sky and the black hole stay open on the left, behind the copy)
  box(15.5, 60, 1, cx + 8.25, 30, -10, M.wall);
  // panel rectangles keep the aspect of the HTML panel (PANEL in wallPanel.js)
  const rect = (x0, w, y0, px) => [x0, x0 + w, y0, y0 + w * px.h / px.w];
  // (tall sits over his stop, so on a narrow screen he can show beneath it instead of off the side)
  const wide = rect(cx + 1.9, 10.4, 2, PANEL.wide), tall = rect(cx + .7, 7.4, 1, PANEL.tall);
  // social holograms: one row, centred over the panel, each on a small emitter ledge fixed to the wall
  const row = (r, gap, y) => [0, 1, 2, 3].map(k => [(r[0] + r[1]) / 2 + (k - 1.5) * gap, y]);
  CONTACT.L.wide = { rect: wide, icons: row(wide, 2, wide[3] + .35), box: [wide[0] - .1, wide[1] + .1, wide[2] - .1, wide[3] + 1.6] };
  CONTACT.L.tall = { rect: tall, icons: row(tall, 1.75, tall[3] + .35), box: [tall[0] - .1, tall[1] + .1, tall[2] - .1, tall[3] + 1.6] };

  // a hologram glyph: white on transparent, with a soft disc behind it; the shader tints, scans and flickers it
  const glyph = id => {
    const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d');
    const bg = g.createRadialGradient(128, 128, 20, 128, 128, 126);
    bg.addColorStop(0, 'rgba(255,255,255,.22)'); bg.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = bg; g.fillRect(0, 0, 256, 256);
    g.fillStyle = g.strokeStyle = '#fff'; g.lineCap = g.lineJoin = 'round';
    const rr = (x, y, w, h, r) => { g.beginPath(); if (g.roundRect) g.roundRect(x, y, w, h, r); else g.rect(x, y, w, h); };
    const cut = draw => { g.save(); g.globalCompositeOperation = 'destination-out'; draw(); g.restore(); };
    if (id === 'youtube') {
      rr(34, 70, 188, 128, 40); g.fill();
      cut(() => { g.beginPath(); g.moveTo(110, 104); g.lineTo(160, 134); g.lineTo(110, 164); g.closePath(); g.fill(); });
    } else if (id === 'facebook') {
      g.beginPath(); g.arc(128, 128, 94, 0, Math.PI * 2); g.fill();
      cut(() => {
        g.lineWidth = 24; g.lineCap = 'butt';
        g.beginPath(); g.moveTo(140, 226); g.lineTo(140, 116); g.quadraticCurveTo(140, 84, 172, 84); g.lineTo(178, 84); g.stroke();
        g.beginPath(); g.moveTo(108, 140); g.lineTo(176, 140); g.stroke();
      });
    } else if (id === 'instagram') {
      g.lineWidth = 18; rr(44, 44, 168, 168, 50); g.stroke();
      g.beginPath(); g.arc(128, 128, 40, 0, Math.PI * 2); g.stroke();
      g.beginPath(); g.arc(178, 78, 11, 0, Math.PI * 2); g.fill();
    } else {
      // a music note with a curl: stem, head and flag
      g.fillRect(132, 44, 26, 128);
      g.beginPath(); g.arc(112, 174, 42, 0, Math.PI * 2); g.fill();
      cut(() => { g.beginPath(); g.arc(112, 174, 18, 0, Math.PI * 2); g.fill(); });
      g.lineWidth = 24; g.beginPath(); g.moveTo(146, 56); g.quadraticCurveTo(160, 100, 206, 104); g.stroke();
    }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
  };
  const TINT = { youtube: [1.5, .32, .3], facebook: [.45, .75, 1.55], instagram: [1.45, .45, 1.05], tiktok: [.4, 1.4, 1.35] };
  const holoMat = (map, tint) => new THREE.ShaderMaterial({
    uniforms: { tMap: { value: map }, uC: { value: new THREE.Vector3(...tint) }, uT: { value: 0 }, uOn: { value: 0 }, uHov: { value: 0 }, uG: { value: 0 } },
    vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `uniform sampler2D tMap; uniform vec3 uC; uniform float uT,uOn,uHov,uG; varying vec2 vUv;
      float h(float n){ return fract(sin(n)*43758.5453); }
      void main(){
        vec2 uv=vUv; float band=step(.93,h(floor(uv.y*22.)+floor(uT*14.)));
        uv.x+=(band*.04+.006*sin(uv.y*40.+uT*9.))*uG;           // a brief tear now and then
        float a=texture2D(tMap,uv).a;
        float scan=.72+.28*sin(uv.y*190.-uT*7.);                  // fine scanlines drifting up
        float flick=.9+.1*sin(uT*31.+uv.y*3.);
        float build=step(vUv.y,uOn*1.02);                          // it draws in bottom-up as it powers on
        vec3 c=uC*a*scan*flick*(.75+.6*uHov)*build;
        gl_FragColor=vec4(clamp(c*uOn,0.,4.),1.); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
  });
  const beamMat = tint => new THREE.ShaderMaterial({
    uniforms: { uC: { value: new THREE.Vector3(...tint) }, uOn: { value: 0 } },
    vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `uniform vec3 uC; uniform float uOn; varying vec2 vUv;
      // (no pow(): pow(0., …) at the cone's tip is NaN on some GPUs, and bloom smears a NaN into black blocks)
      void main(){ float f=clamp(1.-vUv.y,0.,1.); gl_FragColor=vec4(clamp(uC*f*f*.22*uOn,0.,4.),1.); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
  });
  const ledge = new THREE.BoxGeometry(.5, .08, .42), puck = new THREE.CylinderGeometry(.13, .15, .05, 28);
  const beam = new THREE.CylinderGeometry(.46, .1, .62, 32, 1, true).translate(0, .31, 0);
  const iconG = new THREE.PlaneGeometry(.95, .95), hitG = new THREE.PlaneGeometry(1.3, 1.7);
  (socials || []).slice(0, 4).forEach((s, k) => {
    const tint = TINT[s.id] || [1, 1, 1], g = new THREE.Group(); scene.add(g);
    const base = new THREE.Mesh(ledge, M.dark); base.position.set(0, 0, .21); base.receiveShadow = true; g.add(base);
    const em = new THREE.Mesh(puck, glow(tint[0] * .7, tint[1] * .7, tint[2] * .7)); em.position.set(0, .065, .24); g.add(em);
    const bm = new THREE.Mesh(beam, beamMat(tint)); bm.position.set(0, .09, .24); g.add(bm);
    const icon = new THREE.Mesh(iconG, holoMat(glyph(s.id), tint)); icon.position.set(0, .72, .3); g.add(icon);
    const hit = new THREE.Mesh(hitG, new THREE.MeshBasicMaterial({ visible: false })); hit.position.set(0, .6, .32); g.add(hit);
    // no hover tag: the glyph says what it is; the glow + pointer cursor show it's clickable
    hit.userData = { kind: 'social', href: s.url, label: '' }; hits.push(hit);
    CONTACT.social.push({ g, icon, bm, hit, h: 0, k });
  });
  // the panel's headings, labels, outlines and icons carved into the wall, like the logo on the Home wall. The mask is
  // painted from the HTML panel's own layout (carveMask.js) and arrives through api.setContactCarve; it covers the
  // active layout's rectangle exactly, so the transparent HTML on top lines up with the cuts.
  const cv = carveMat(null, 0, 0, 1, 1, .6, [.005, .005, .004], 1);
  const carve = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), cv.mat);
  carve.visible = false; carve.receiveShadow = true; scene.add(carve);
  CONTACT.carve = { mesh: carve, U: cv.U, tex: null, layout: null };
  // a raking light from above left, grazing down the wall so the cut edges read (as on the logo)
  spot(cx + 3, 26, -4, cx + 7, 11, -9.5, 1300, .42, 0xfff0dc, 1);
  const pickLayout = () => {
    // 'tall' wherever the copy panel drops to the bottom (the CSS breakpoint, 820px) or the screen is portrait
    const tall = window.innerWidth <= 820 || window.innerWidth < window.innerHeight, Lo = CONTACT.L[tall ? 'tall' : 'wide'];
    CONTACT.tall = tall;
    // where he stands: centred under the wide panel; left of the wall on the tall layout
    z.stop = tall ? cx + 1 : (Lo.rect[0] + Lo.rect[1]) / 2;
    carve.visible = CONTACT.carve.layout === (tall ? 'tall' : 'wide');
    // (each group sits on the wall face at its ledge; the icon floats above it)
    CONTACT.social.forEach((s, k) => s.g.position.set(Lo.icons[k][0], Lo.icons[k][1], CONTACT.z + .02));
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
  const skyGal = GAL.shareView(GAL.mat.clone()); skyGal.transparent = true; skyGal.depthWrite = false; skyGal.blending = THREE.AdditiveBlending;
  // feather the plane's edges into the night so no rectangle shows
  skyGal.fragmentShader = GAL.mat.fragmentShader.replace('gl_FragColor=vec4(clamp(c,0.,3.),1.);',
    'vec2 e=smoothstep(0.,.24,vUv)*smoothstep(0.,.24,1.-vUv); gl_FragColor=vec4(clamp(c,0.,3.)*e.x*e.y*.85,1.);');
  shaftMats.push(skyGal);
  // (hung left of the wall, so the hole itself sits in the open sky behind the Contact copy, not behind the panel)
  const sgm = new THREE.Mesh(new THREE.PlaneGeometry(216, 122), skyGal); sgm.position.set(cx - 62, 60, -226); scene.add(sgm);
  // (kept right of Vision, so none show in the open sky beside Home; re-rolled rather than dropped to keep the density)
  const N = 2600, sp = new Float32Array(N * 3), minX = ZONES[1].cx;
  for (let i = 0; i < N; i++) {
    let x, u, v; const r = 210;
    do { u = Math.random() * Math.PI * 2; v = Math.random() * .48 + .02; x = cx + Math.cos(u) * Math.cos(v * Math.PI / 2) * r * 1.6; } while (x < minX);
    sp[i * 3] = x; sp[i * 3 + 1] = Math.sin(v * Math.PI / 2) * r * .8 + 6; sp[i * 3 + 2] = -20 - Math.abs(Math.sin(u)) * r;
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
// how much faster than the clips' natural pace he actually moves (the clips are played faster to match, so no sliding)
const PACE = 1.35;
const walkV = () => GAIT.walk * PACE, runV = () => GAIT.run * PACE;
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
// cape cloth: toon-shaded, double sided. Its shape is simulated (clothCape below), not animated in a shader.
const capeMat = () => { const m = illo(0xeeebe4, .24, .12); m.side = THREE.DoubleSide; return m; };
let heroCape = null; // the hero's cape simulation (set once he is built)
/* Cape physics: a soft Verlet cloth simulated in world space.
   - the top rows (down to the glowing clasp) are pinned to the shoulders (Spine2); everything below hangs free
   - weight and inertia: it swings when he starts, stops and turns, and keeps swinging a moment after
   - air pushes on the cloth's face (drag along its normal), so it billows and lifts behind him as he moves
   - soft bending, so it folds and creases over his back, legs and arms instead of keeping a stiff shell shape
   - tethers stop it stretching; collisions (with friction) round torso, hips, arms and legs; the floor
   - a gusty breeze with ripples; seated it eases into the gathered shape (there is no sofa collider)
   grid: (NA + 1) x (NV + 1) vertices, q = i * (NV + 1) + j; W: rest positions (rest-pose space), G: gathered for
   sitting; v: 0 at the shoulders → 1 at the hem; drop: metres below the shoulders; colliders: [boneA, boneB, r]. */
function clothCape({ mesh, anchor, NA, NV, W, G, v, ang, drop, colliders }) {
  const n = W.length / 3, R = NV + 1, geo = mesh.geometry, P = geo.attributes.position;
  const x = new Float32Array(n * 3), px = new Float32Array(n * 3), tg = new Float32Array(n * 3), tg0 = new Float32Array(n * 3);
  const nr = new Float32Array(n * 3), loc = new Float32Array(n * 3), gat = new Float32Array(n * 3);
  const im = new Float32Array(n), keep = new Float32Array(n), teth = new Int32Array(n), tethL = new Float32Array(n);
  const inv = new THREE.Matrix4().copy(anchor.matrixWorld).invert(), tmp = new V3();
  const PIN = .17; // pinned down to here (the clasp sits at .16)
  let jPin = 0; while ((jPin + 1) / NV <= PIN) jPin++;
  const dist = (A, a, b) => Math.hypot(A[a * 3] - A[b * 3], A[a * 3 + 1] - A[b * 3 + 1], A[a * 3 + 2] - A[b * 3 + 2]);
  for (let q = 0; q < n; q++) {
    tmp.fromArray(W, q * 3).applyMatrix4(inv).toArray(loc, q * 3);
    tmp.fromArray(G, q * 3).applyMatrix4(inv).toArray(gat, q * 3);
    im[q] = v[q] <= PIN ? 0 : 1;
    // only a faint memory of the tailored shape (firmer just under the shoulders), so the cloth moves freely
    keep[q] = .25 * (1 - ss(PIN, .32, v[q])) + .0012;
    // tether: no further from its column's last pinned vertex than the cloth between them allows
    const i = Math.floor(q / R), j = q % R, a = i * R + jPin;
    teth[q] = a; let L = 0; for (let jj = jPin; jj < j; jj++) L += dist(W, i * R + jj, i * R + jj + 1); tethL[q] = L * 1.03;
  }
  // constraints: structure (stiff), shear and bending (soft, so it folds and creases)
  const cA = [], cB = [], cL = [], cS = [];
  const link = (i0, j0, i1, j1, s) => {
    if (i1 > NA || j1 > NV || j1 < 0) return;
    const a = i0 * R + j0, b = i1 * R + j1; if (!im[a] && !im[b]) return;
    cA.push(a); cB.push(b); cS.push(s); cL.push(dist(W, a, b));
  };
  for (let i = 0; i <= NA; i++) for (let j = 0; j <= NV; j++) {
    link(i, j, i, j + 1, 1); link(i, j, i + 1, j, 1);
    link(i, j, i + 1, j + 1, .25); link(i, j + 1, i + 1, j, .25);
    link(i, j, i, j + 2, .1); link(i, j, i + 2, j, .1);
  }
  const C = { a: Int32Array.from(cA), b: Int32Array.from(cB), l: Float32Array.from(cL), s: Float32Array.from(cS) };
  const col = colliders.map(([a, b, r]) => ({ a, b, r, A: new V3(), B: new V3() }));
  const lastA = new V3(), toMan = new THREE.Matrix4();
  let fresh = true;
  const ITER = LOW ? 4 : 6, GRAV = -9.8, MARGIN = .014;
  const AIR_N = 2.4, AIR_T = .12, DAMP = .996; // drag on the face / along it; general velocity damping per 1/120 s
  const FRICTION = .35; // share of a touching vertex's sliding speed lost against his body
  // per-vertex cloth normal from its grid neighbours (world space)
  function normals() {
    for (let i = 0; i <= NA; i++) for (let j = 0; j <= NV; j++) {
      const l = (Math.max(0, i - 1) * R + j) * 3, r = (Math.min(NA, i + 1) * R + j) * 3;
      const u = (i * R + Math.max(0, j - 1)) * 3, d = (i * R + Math.min(NV, j + 1)) * 3, o = (i * R + j) * 3;
      const ax = x[r] - x[l], ay = x[r + 1] - x[l + 1], az = x[r + 2] - x[l + 2];
      const bx = x[d] - x[u], by = x[d + 1] - x[u + 1], bz = x[d + 2] - x[u + 2];
      let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx; const m = Math.hypot(nx, ny, nz) || 1;
      nr[o] = nx / m; nr[o + 1] = ny / m; nr[o + 2] = nz / m;
    }
  }
  function collide(q) {
    const o = q * 3;
    let X = x[o], Y = x[o + 1], Z = x[o + 2], hit = false;
    for (const c of col) {
      const ax = c.A.x, ay = c.A.y, az = c.A.z, bx = c.B.x - ax, by = c.B.y - ay, bz = c.B.z - az;
      const bb = bx * bx + by * by + bz * bz;
      const t = bb > 1e-8 ? clamp(((X - ax) * bx + (Y - ay) * by + (Z - az) * bz) / bb) : 0;
      const dx = X - (ax + bx * t), dy = Y - (ay + by * t), dz = Z - (az + bz * t), d2 = dx * dx + dy * dy + dz * dz, r = c.r + MARGIN;
      if (d2 < r * r && d2 > 1e-10) { const f = r / Math.sqrt(d2); X = ax + bx * t + dx * f; Y = ay + by * t + dy * f; Z = az + bz * t + dz * f; hit = true; }
    }
    if (Y < .008) { Y = .008; hit = true; } // the floor
    x[o] = X; x[o + 1] = Y; x[o + 2] = Z;
    if (hit) for (let e = 0; e < 3; e++) px[o + e] += (x[o + e] - px[o + e]) * FRICTION;
  }
  return {
    // dt: frame time, time: clock (for the breeze), sit: 0 standing → 1 seated
    step(dt, time, sit) {
      if (!mesh.parent?.visible) { fresh = true; return; }
      mesh.parent.updateMatrixWorld(true);
      const M = anchor.matrixWorld;
      tg0.set(tg);
      for (let o = 0; o < n * 3; o += 3) {
        tmp.set(lerp(loc[o], gat[o], sit), lerp(loc[o + 1], gat[o + 1], sit), lerp(loc[o + 2], gat[o + 2], sit)).applyMatrix4(M);
        tg[o] = tmp.x; tg[o + 1] = tmp.y; tg[o + 2] = tmp.z;
      }
      for (const c of col) { c.A.setFromMatrixPosition(c.a.matrixWorld); c.B.setFromMatrixPosition(c.b.matrixWorld); }
      // first frame, or he jumped (teleport, back from hiding): start the cloth at rest where he is
      tmp.setFromMatrixPosition(M);
      if (fresh || tmp.distanceToSquared(lastA) > .36) { x.set(tg); px.set(tg); tg0.set(tg); fresh = false; }
      lastA.copy(tmp);
      if (dt > 0) {
        const S = clamp(Math.ceil(dt * 120), 1, 4), h = dt / S, h2 = h * h, damp = Math.pow(DAMP, h * 120), sitHold = .3 * sit;
        // a gusty breeze (world space), slowly turning
        const gust = .35 + .65 * Math.max(0, Math.sin(time * .41) * Math.sin(time * .23 + 1.3)), wa = time * .07;
        const WX = Math.cos(wa) * .9 * gust, WZ = Math.sin(wa) * .5 * gust;
        for (let s = 1; s <= S; s++) {
          const f = s / S;
          normals();
          for (let q = 0, o = 0; q < n; q++, o += 3) {
            const Tx = lerp(tg0[o], tg[o], f), Ty = lerp(tg0[o + 1], tg[o + 1], f), Tz = lerp(tg0[o + 2], tg[o + 2], f);
            if (!im[q]) { x[o] = Tx; x[o + 1] = Ty; x[o + 2] = Tz; continue; }
            const d = drop[q], a = ang[q];
            // velocity, and the air relative to the cloth (breeze plus small ripples travelling down it)
            const vx = (x[o] - px[o]) / h, vy = (x[o + 1] - px[o + 1]) / h, vz = (x[o + 2] - px[o + 2]) / h;
            const rip = Math.sin(time * 2.7 + a * 3.1 - d * 6) * .35 * gust;
            const rx = vx - WX - rip * Math.cos(a), ry = vy - rip * .3, rz = vz - WZ + rip * Math.sin(a);
            const N0 = nr[o], N1 = nr[o + 1], N2 = nr[o + 2], vn = rx * N0 + ry * N1 + rz * N2;
            const ax = -AIR_N * vn * N0 - AIR_T * (rx - vn * N0);
            const ay = -AIR_N * vn * N1 - AIR_T * (ry - vn * N1) + GRAV;
            const az = -AIR_N * vn * N2 - AIR_T * (rz - vn * N2);
            const cx = x[o], cy = x[o + 1], cz = x[o + 2];
            x[o] = cx + (cx - px[o]) * damp + ax * h2; x[o + 1] = cy + (cy - px[o + 1]) * damp + ay * h2; x[o + 2] = cz + (cz - px[o + 2]) * damp + az * h2;
            px[o] = cx; px[o + 1] = cy; px[o + 2] = cz;
            const w = Math.min(1, keep[q] + sitHold);
            x[o] += (Tx - x[o]) * w; x[o + 1] += (Ty - x[o + 1]) * w; x[o + 2] += (Tz - x[o + 2]) * w;
          }
          for (let it = 0; it < ITER; it++) {
            for (let c = 0; c < C.a.length; c++) {
              const a = C.a[c] * 3, b = C.b[c] * 3, wa = im[C.a[c]], wb = im[C.b[c]];
              const dx = x[b] - x[a], dy = x[b + 1] - x[a + 1], dz = x[b + 2] - x[a + 2], l = Math.sqrt(dx * dx + dy * dy + dz * dz);
              if (l < 1e-9) continue;
              const kk = (l - C.l[c]) / (l * (wa + wb)) * C.s[c];
              x[a] += dx * kk * wa; x[a + 1] += dy * kk * wa; x[a + 2] += dz * kk * wa;
              x[b] -= dx * kk * wb; x[b + 1] -= dy * kk * wb; x[b + 2] -= dz * kk * wb;
            }
            // tethers (no stretching however hard it's pulled), then push out of his body
            for (let q = 0, o = 0; q < n; q++, o += 3) {
              if (!im[q]) continue;
              const t = teth[q] * 3, dx = x[o] - x[t], dy = x[o + 1] - x[t + 1], dz = x[o + 2] - x[t + 2], l = Math.hypot(dx, dy, dz);
              if (l > tethL[q]) { const f = tethL[q] / l; x[o] = x[t] + dx * f; x[o + 1] = x[t + 1] + dy * f; x[o + 2] = x[t + 2] + dz * f; }
              collide(q);
            }
          }
        }
      }
      // write back in the parent's (man's) space, so the mesh stays part of him (clipping, dust sampling)
      toMan.copy(mesh.parent.matrixWorld).invert();
      const arr = P.array;
      for (let o = 0; o < n * 3; o += 3) { tmp.set(x[o], x[o + 1], x[o + 2]).applyMatrix4(toMan); arr[o] = tmp.x; arr[o + 1] = tmp.y; arr[o + 2] = tmp.z; }
      P.needsUpdate = true; geo.computeVertexNormals();
    },
  };
}
/* shorter legs: the Xbot's legs are long for the astronaut's big helmet and armour, so the thigh and shin bones are cut to
   LEG of their length, in the rest pose and in every clip (each bone has its own position track there), and the hips
   come down by what the legs lost so his feet stay on the floor (their bob and sway scale with the legs). The seated
   pose is refitted so his hips land on the same seat with his feet on the floor, and the crouch over the coffee table
   so his feet stay down. Returns the figure's scale k as it was before (so the armour keeps its size) and how much the
   drop from his neck to the floor shrank (for the cape). */
const LEG = .75, BOOT = .72; // BOOT: size of the boots (1 = as built for the full-length legs)
const SIT = { drop: .41, th: 1.45, kn: 1.35, crDrop: .08 }; // (values for the full-length legs)
function shortenLegs(root, clips) {
  const J = n => root.getObjectByName(`mixamorig${n}`), Y = n => J(n).getWorldPosition(new V3()).y;
  root.updateMatrixWorld(true);
  const k = Y('HeadTop_End') / 1.8, neck = Y('Neck'), hips = J('Hips');
  const s = Y('Hips') / hips.position.y; // metres per skeleton unit
  const thigh = J('LeftLeg').position.length() * s, shin = J('LeftFoot').position.length() * s;
  const Lc = -(J('LeftLeg').position.y + J('LeftFoot').position.y), lost = (1 - LEG) * Lc * s; // straight-leg drop; metres lost
  const rest = hips.position.clone(), c = rest.y - Lc; // hips scale toward this point (at the ankles)
  for (const n of ['LeftLeg', 'LeftFoot', 'RightLeg', 'RightFoot']) J(n).position.multiplyScalar(LEG);
  hips.position.y = c + LEG * Lc;
  for (const clip of clips) for (const t of clip.tracks) {
    const [n, p] = t.name.split('.'), v = t.values;
    if (p !== 'position') continue;
    if (/^mixamorig(Left|Right)(Leg|Foot)$/.test(n)) for (let i = 0; i < v.length; i++) v[i] *= LEG;
    else if (n === 'mixamorigHips') for (let i = 0; i < v.length; i += 3) {
      v[i] = rest.x + (v[i] - rest.x) * LEG; v[i + 1] = c + (v[i + 1] - c) * LEG; v[i + 2] = rest.z + (v[i + 2] - rest.z) * LEG;
    }
  }
  // seated: thighs tipped up by th, knees bent by kn (the shins hang at th - kn). The pose keeps its near-level
  // thighs (tipping them down to reach the floor drove the knees into the seat); the shorter legs put his hips lower
  // by what the hip-to-ankle height lost, and the sofa's seat is built that much lower and shallower (SEAT_LOWER)
  const shinA = SIT.th - SIT.kn, E0 = thigh * Math.cos(SIT.th) + shin * Math.cos(shinA);
  SIT.drop = SIT.drop - lost + (1 - LEG) * E0;
  // crouch over the table: bending the legs (PT.th / PT.sh) lifts the feet and crDrop lowers him to put them back down;
  // the shorter legs lift them less, so he drops less (the feet keep the clearance they had)
  const lift = thigh + shin - thigh * Math.cos(PT.th) - shin * Math.cos(PT.th + PT.sh);
  SIT.crDrop = Math.max(0, SIT.crDrop - (1 - LEG) * lift);
  root.updateMatrixWorld(true);
  return { k, cape: Y('Neck') / neck };
}
function buildAstronaut(root, { k, cape: capeK = 1 }) {
  const J = n => root.getObjectByName(`mixamorig${n}`);
  root.updateMatrixWorld(true);
  const P = n => J(n).getWorldPosition(new V3());
  // (k: sizes below are for a 1.8 m figure; taken before the legs were shortened, so the armour keeps its size)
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
    // boots: white shaft and chunky shoe on a black sole and heel. FT scales them down to suit the shortened legs
    // (shorter toe to heel, slimmer); the sole is moved down by what it lost so it still sits on the floor
    const FT = BOOT;
    cuff(`${s}Leg`, `${s}Foot`, .8, .05 * FT, C.mech);
    seg(`${s}Leg`, `${s}Foot`, { r: [.062 * FT, .068 * FT], f: [.8, 1.02], h: .5, mat: C.plate });
    seg(`${s}Foot`, `${s}Toe_End`, { r: [.072 * FT, .062 * FT], f: [0, FT], mat: C.plate, ref: UP, scale: new V3(1.2, 1, .78) });
    seg(`${s}Foot`, `${s}Toe_End`, { r: [.076 * FT, .066 * FT], f: [-.3 * FT, 1.02 * FT], mat: C.suit, ref: UP, scale: new V3(1.25, 1, .34), off: new V3(0, -.045 - .026 * (1 - FT), 0) });
    ball(`${s}Foot`, .068 * FT, C.plate, at(`${s}Foot`, 0, -.01, -.02 * FT), new V3(1.1, .95, 1.15));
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
    const L = capeK * (.62 + .55 * ss(0, .55, t) - .22 * ss(.82, 1, t) + (Math.sin(i * 2.3) * .5 + Math.sin(i * 5.7 + 1) * .5) * .05 + (i % 7 === 3 ? .07 : 0));
    const rS = .3 + .07 * right, r = lerp(.15, rS, ss(0, .06, v)) + .07 * v + Math.sin(a * 7 + 1.3) * .014 * ss(.1, .6, v);
    return { a, d: v * L, p: new V3(Math.sin(a) * r, -v * L, Math.cos(a) * (.1 + .45 * r)).multiplyScalar(k) };
  };
  const cg = new THREE.BufferGeometry(), pos = [], aD = [], aA = [], idx = [];
  for (let i = 0; i <= NA; i++) for (let j = 0; j <= NV; j++) { const c = capeAt(i, j / NV); pos.push(c.p.x, c.p.y, c.p.z); aD.push(c.d); aA.push(c.a); }
  for (let i = 0; i < NA; i++) for (let j = 0; j < NV; j++) { const q = i * (NV + 1) + j, w = q + NV + 1; idx.push(q, w, q + 1, w, w + 1, q + 1); }
  cg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  cg.setIndex(idx); cg.computeVertexNormals();
  // simulated cloth (clothCape): lives in man's space, its vertices rewritten every frame. W: rest positions
  // (rest-pose space); G: the same gathered up for sitting (hem lifted and tucked back)
  const W = new Float32Array(pos.length), G = new Float32Array(pos.length), vs = new Float32Array(aD.length);
  for (let q = 0; q < aD.length; q++) {
    const o = q * 3, w = cTop.clone().add(new V3(pos[o], pos[o + 1], pos[o + 2])), d = aD[q] * k;
    W[o] = w.x; W[o + 1] = w.y; W[o + 2] = w.z; G[o] = w.x; G[o + 1] = w.y + d * .28; G[o + 2] = w.z - d * .16;
    vs[q] = (q % (NV + 1)) / NV; aD[q] = d;
  }
  const cape = new THREE.Mesh(cg, capeMat()); cape.name = 'cape'; cape.userData.k = k;
  cape.castShadow = true; cape.frustumCulled = false; man.add(cape);
  const cap = (a, b, r) => [J(a), J(b), r * k];
  heroCape = clothCape({
    mesh: cape, anchor: J('Spine2'), NA, NV, W, G, v: vs, ang: Float32Array.from(aA), drop: Float32Array.from(aD),
    colliders: [
      cap('Hips', 'Neck', .135), cap('Hips', 'Hips', .145),
      cap('LeftUpLeg', 'LeftLeg', .088), cap('RightUpLeg', 'RightLeg', .088),
      cap('LeftLeg', 'LeftFoot', .066), cap('RightLeg', 'RightFoot', .066),
      cap('LeftArm', 'LeftForeArm', .07), cap('RightArm', 'RightForeArm', .07),
      cap('LeftForeArm', 'LeftHand', .056), cap('RightForeArm', 'RightHand', .056),
    ],
  });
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
trackLoad(loadGLB(gltf, `${assetBase}/Xbot.glb`), 'xbot').then(B => {
  if (disposed) return;
  const root = B.scene;
  buildAstronaut(root, shortenLegs(root, B.animations));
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
// progress along the bottom track: the line starts at Home's stop and ends at Contact's
const pct = x => clamp((x - ZONES[0].stop) / (ZONES.at(-1).stop - ZONES[0].stop));
/* About: the corridor, the man (stopped on its centre line) and About's dot on the bottom track line up, like the
   Projects door does with its (middle) dot. About's dot is off-centre, so the camera stays on his line and turns
   just enough that the line x = stop lands under the dot. The track is measured (its width changes with the CSS
   breakpoints); before the overlay exists it falls back to a centred min(440px, 34vw) track. */
function aimAbout() {
  const z = ZONES[4], c = z.cam, box = canvas.getBoundingClientRect();
  const vw = box.width || window.innerWidth, vh = box.height || window.innerHeight;
  const tr = canvas.ownerDocument.querySelector('.vdb-track')?.getBoundingClientRect();
  const tw = tr?.width || Math.min(440, vw * .34), left = tr?.width ? tr.left - box.left : (vw - tw) / 2;
  const ndc = clamp(((left + pct(z.stop) * tw) / vw) * 2 - 1, -.9, .9);
  c.lx = -(c.oz - c.lz) * ndc * Math.tan(THREE.MathUtils.degToRad(42 / 2)) * (vw / vh);
}
aimAbout(); app.onResize(aimAbout);
later(aimAbout, 0); // once the overlay (and its track) has mounted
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
let hallPending = false, pressPending = false, galleryPending = false; // (galleryPending: walk the gallery on arrival)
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
  const th = -SIT.th * k + PT.th * r, kn = SIT.kn * k + PT.sh * r; // (SIT: fitted to his legs)
  turnBone(B.lUp, th); turnBone(B.rUp, th);
  turnBone(B.lLeg, kn); turnBone(B.rLeg, kn);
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
  if (!hall || hall.mode === 'out' || enRoute() || hall.water || ROOM.cup.state !== 'table') return;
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
  : { open: hall.open, i: hall.i, n: CREW.length, role: CREW[hall.i][0], focus: CREW[hall.i][1], text: CREW[hall.i][2], arrived: hall.mode === 'corr' ? false : hall.mode !== 'in' || !hall.path.length, corridor: hall.mode === 'corr', seated: !!hall.seated, watch: !!hall.watch, lamp: ROOM.lamp.on, cup: ROOM.cup.state === 'held', rec: ROOM.rec.on, walkingIn: hall.mode === 'corr' || (hall.mode === 'in' && hall.path.length > 0) };
const inRoom = () => M_.z < ROOM.z0 - .6;
// still on the way down (the corridor walked by hand, or being walked in): the lounge's furniture isn't reachable yet
const enRoute = () => hall.mode === 'corr' || (hall.mode === 'in' && !inRoom());
/* the corridor is walked by hand ('corr'): he walks up to its mouth and waits; scrolling, the arrow keys or holding on
   the floor take him down it (along its centre line) so the photos and the crew holograms can be looked at. Reaching
   the doorway at the end he carries on into the lounge; backing out past the mouth takes him back out to About. */
const CORR_SCROLL = .8; // metres down the corridor per unit of scroll
function corrTo(z) {
  if (!hall || hall.mode !== 'corr') return '';
  if (z > ROOM.mouth[1] + .3) { exitHall(); return ''; } // backed out of the mouth
  if (z <= ROOM.door[1] + .2) { corrEnter(); return ''; } // reached the doorway: on into the lounge
  hall.path = [[ROOM.door[0], z]]; hall.face = Math.PI; hall.run = false;
  return z < M_.z ? 'Walk ↑' : 'Walk ↓';
}
// a step down (dz > 0) or back up (dz < 0) the corridor, from where he is headed
function corrStep(dz) { if (hall?.mode === 'corr') corrTo((hall.path.length ? hall.path[0][1] : M_.z) - dz); }
function corrEnter() {
  if (!hall || hall.mode !== 'corr') return;
  walkTo('in', [ROOM.door, ROOM.stand], -2.3); on.hall?.(hallInfo());
}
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
  if (!hall || hall.mode === 'out' || enRoute()) return;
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
  hallPending = pressPending = galleryPending = false; endTour(); running = false; curStop = 4; lastInput = -9;
  // (also turns him round if he was on his way back out)
  if (!hall) { hall = { open: false, i: 0, pressT: -1 }; M_.s = Math.min(Math.abs(M_.v), walkV()); } // keep his momentum through the turn
  // asked for the crew files (or already in the lounge): he walks straight in; otherwise he goes up to the corridor
  // (or stops where he is in it) and it is walked by hand
  if (press || inRoom()) walkTo('in', [...(inRoom() ? [] : [ROOM.mouth, ROOM.door].filter(p => p[1] < M_.z - .5)), ROOM.stand], -2.3, true);
  else walkTo('corr', M_.z < ROOM.mouth[1] ? [] : [ROOM.mouth], Math.PI);
  hall.press = press; on.hall?.(hallInfo());
}
// the crew files: he sits down on the sofa and the big screen across from it powers on once he's settled
// (already seated: it comes straight on); asked again, the screen switches off and he stays where he is
function pressBtn() {
  if (!hall || hall.mode === 'out') return enterHall(true);
  if (hall.open || hall.watch) { hall.open = hall.watch = false; on.hall?.(hallInfo()); return; }
  if (hall.mode === 'corr') { corrEnter(); hall.press = true; return; } // (asked for the files: he walks the rest of the way)
  if (hall.mode === 'in' && !inRoom()) { hall.press = true; return; }
  if (!(hall.seated || (hall.mode === 'sofa' && !hall.path.length && ROOM.cup.state === 'table'))) sofaWalk();
  hall.watch = true; hall.seated = hall.seated || !hall.path.length; on.hall?.(hallInfo());
}
// skip the walk down the corridor: cut through black and he is standing in the lounge
let skipping = false;
function skipHall() {
  if (!hall || !(hall.mode === 'corr' || (hall.mode === 'in' && hall.path.length)) || skipping || modal) return;
  skipping = true; on.fade?.(true);
  later(() => {
    skipping = false;
    if (!hall || (hall.mode !== 'in' && hall.mode !== 'corr')) { on.fade?.(false); return; }
    if (hall.mode === 'corr') walkTo('in', [], -2.3);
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
  soul = true; beyondAcc = 0; endTour(); hallPending = pressPending = galleryPending = false; lastInput = -9;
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
// (swiped: the scroll came from a finger, see the swipe below)
function nudge(d, swiped = false) {
  if (!started || entering || modal || soul || (REB.t >= 0 && !REB.shown)) return;
  if (GALLERY.walking) return GALLERY.scroll(d); // the gallery walk: scrolling walks round the curve
  if (hall) {
    // the corridor: scrolling walks him down it (forward) or back toward the mouth
    if (hall.mode === 'corr') return corrStep(d * CORR_SCROLL);
    // in the lounge, with the display on, one scroll gesture flips one crew file; a pause of .45 s starts a new
    // gesture (trackpad inertia keeps sending events, so the gesture stays locked until they stop)
    if (!hall.open) return;
    const T = now(); if (T - hallLast > .45) { hallAcc = 0; hallLock = false; } hallLast = T;
    if (hallLock) return;
    hallAcc += d;
    if (Math.abs(hallAcc) > 1.6) { hallGo(hall.i + Math.sign(hallAcc)); hallLock = true; }
    return;
  }
  endTour(); hallPending = pressPending = galleryPending = false;
  // standing at Contact and still scrolling forward: he heads out of the building
  const lastZ = ZONES.length - 1;
  const atLast = curStop === lastZ && Math.abs(M_.x - ZONES[lastZ].stop) < .4 && Math.abs(M_.v) < .25;
  if (d > 0 && atLast) { beyondAcc += d; if (beyondAcc > BEYOND) return goBeyond(); }
  else if (d < 0) beyondAcc = 0;
  scrollRate += Math.abs(d); if (scrollRate > RUN_RATE) running = true;
  // one scroll gesture = one step to the next room; a pause of .35 s starts a new gesture (trackpad inertia keeps
  // the gesture going, so it stays locked until the events stop)
  const T = now(); if (T - stepLast > .35) { stepAcc = 0; stepLock = false; } stepLast = T;
  if (stepLock) return;
  stepAcc += d;
  if (Math.abs(stepAcc) < .25) return;
  stepLock = true; step(Math.sign(stepAcc), swiped);
}
// scroll stepping: he walks to the next room in the scroll's direction and stops there; scrolling the other way
// while he walks halts him, turned back, where he is (scroll that way again to walk back)
let stepAcc = 0, stepLast = 0, stepLock = false, halt = null; // halt: { dir, x } facing dir while he stands at x
function step(dir, swiped = false) {
  // (he comes to rest a hair either side of a room's spot: that is standing there, not still heading for it, or the
  // next scroll on would be taken for a scroll back and only halt him)
  const off = xT - M_.x, heading = (Math.abs(off) > .05 ? Math.sign(off) : 0) || (Math.abs(M_.v) > .25 ? Math.sign(M_.v) : 0);
  const halted = halt && halt.x === xT;
  if (heading && !(halted && halt.dir === dir)) {
    // already on his way there: the scroll after he arrives takes him on (a finger swiping again on the way, with no
    // scroll inertia to show it is still going, hurries him: he runs the rest)
    if (dir === heading) { if (swiped) running = true; return; }
    // scrolled back mid-walk: ease to a stop just ahead and turn round
    running = false; xT = clamp(M_.x + M_.v * .2, X0 + 1, X1); halt = { dir, x: xT };
    curStop = ZONES.reduce((b, z, i) => Math.abs(z.stop - xT) < Math.abs(ZONES[b].stop - xT) ? i : b, 0);
    lastInput = -9; return;
  }
  // standing (or already halted facing this way): on to the next room that way
  let i = -1;
  if (dir > 0) i = ZONES.findIndex(z => z.stop > M_.x + .4);
  else for (let k = ZONES.length - 1; k >= 0; k--) if (ZONES[k].stop < M_.x - .4) { i = k; break; }
  if (i < 0) return;
  halt = null; curStop = i; xT = ZONES[i].stop; lastDir = dir; lastInput = -9;
}
listen(window, 'wheel', e => {
  // (scrolling inside the Contact form's message box scrolls the text, not the building)
  if (e.target instanceof HTMLElement && e.target.closest('textarea')) return;
  const d = (e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY) || e.deltaX; nudge(clamp(d, -160, 160) * .022); }, { passive: true });
// any input counts as company: it resets his idle clock and wakes him if he dozed off
['pointerdown', 'wheel', 'keydown', 'touchstart'].forEach(ev => listen(window, ev, wake, { passive: true }));
// press and hold: he walks toward whichever side of him the cursor is on
let drag = null;
// pressing on the oculus works its iris instead: drag down closes it, drag up opens it, a click toggles
let shut = null;
// pressing on the black hole screen turns it instead: sideways spins it round, up / down tilts it over or under the disk
let spin = null;
/* touch has no wheel: swiping up or down scrolls the building the way the wheel does (the finger moving up is a scroll
   down, on to the next room; down goes back), from anywhere on the screen but the form fields. A touch becomes a swipe
   on its first clear move up or down. Sideways, or held still first, it stays the canvas's press below (he walks toward
   the finger; in the lounge, where scrolling does nothing, up / down leads him round), and a tap is still a click.
   Each swipe is a gesture of its own (one room, one crew file); walking by hand (the corridor, the gallery), a flick
   carries on for a moment after the finger lifts, as a page would. */
const TOUCH_EVENTS = 'ontouchstart' in window;
const SWIPE_SLOP = 10; // px a finger moves before it counts as a swipe or a drag
const SWIPE_PX = .022; // scroll per px of swipe (the wheel's, per px of deltaY)
const HOLD_TOUCH = .3; // s a finger rests before he follows it (a mouse: .2), so a slow start to a swipe isn't a hold
let swipe = null, fling = 0; // the finger being sorted out / swiping; fling: px / s still to scroll after a flick
const swipeScrolls = () => started && !entering && !modal && !soul && (GALLERY.walking || !hall || hall.mode === 'corr' || hall.open);
const swipeFlings = () => GALLERY.walking || hall?.mode === 'corr';
const touchOf = (list, id) => { for (let i = 0; i < list.length; i++) if (list[i].identifier === id) return list[i]; return null; };
listen(window, 'touchstart', e => {
  fling = 0; // (a finger stops a flick, as it would a page)
  const t = e.changedTouches[0], el = e.target instanceof Element ? e.target : null;
  // (not a second finger; and the form keeps its touch while it is in use: with a field focused the keyboard is up, so
  // a swipe is about the page rather than the building, and a message box with more text than fits scrolls it, as the
  // wheel does; so does the gallery's list view. An empty field in passing is part of the wall: a moving touch on it
  // neither focuses it nor clicks)
  const FIELD = 'input, textarea, select, [contenteditable="true"]', field = el?.closest(FIELD);
  if (!t || e.touches.length > 1 || el?.closest('.vdb-glist') || document.activeElement?.matches?.(FIELD)
    || (field && field.scrollHeight > field.clientHeight + 1)) { swipe = null; return; }
  swipe = { id: t.identifier, x0: t.clientX, y0: t.clientY, y: t.clientY, t: e.timeStamp, v: 0, on: false };
  stepLock = hallLock = false; stepAcc = hallAcc = 0;
}, { passive: true });
listen(window, 'touchmove', e => {
  const t = swipe && touchOf(e.changedTouches, swipe.id);
  if (!t) return;
  if (!swipe.on) {
    const dx = t.clientX - swipe.x0, dy = t.clientY - swipe.y0;
    if (Math.hypot(dx, dy) < SWIPE_SLOP) return;
    // sideways, on the oculus's iris, already leading him, or nothing here to scroll: the press carries on as a drag
    if (Math.abs(dy) < Math.abs(dx) * 1.2 || shut || drag?.follow || !swipeScrolls()) { if (drag) drag.follow = true; swipe = null; return; }
    swipe.on = true; swipe.y = swipe.y0; drag = null; // (the canvas's press stands down: no click, no walking toward the finger)
  }
  const d = swipe.y - t.clientY, ms = Math.max(1, e.timeStamp - swipe.t);
  swipe.y = t.clientY; swipe.t = e.timeStamp;
  swipe.v = swipe.v * .5 + (d / ms) * 1000 * .5; // px / s, smoothed over the last few moves
  if (d) nudge(clamp(d, -160, 160) * SWIPE_PX, true);
}, { passive: true });
function endSwipe(e) {
  if (!swipe || !touchOf(e.changedTouches, swipe.id)) return;
  // (still moving as it lifted: a flick)
  if (swipe.on && e.type === 'touchend' && e.timeStamp - swipe.t < 80 && Math.abs(swipe.v) > 250 && swipeFlings()) fling = clamp(swipe.v, -4000, 4000);
  swipe = null;
}
listen(window, 'touchend', endSwipe, { passive: true });
listen(window, 'touchcancel', endSwipe, { passive: true });
listen(canvas, 'pointerdown', e => {
  if (e.button > 0) return;
  canvas.setPointerCapture(e.pointerId);
  const kind = started && !entering && !modal ? pickAt(e.clientX, e.clientY)?.userData.kind : null;
  if (kind === 'oculus') { shut = { y0: e.clientY, o0: IRIS.t, moved: false }; return; }
  drag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t0: now(), follow: false, touch: e.pointerType === 'touch' && TOUCH_EVENTS };
});
listen(canvas, 'pointermove', e => {
  if (shut) {
    const dy = e.clientY - shut.y0; if (Math.abs(dy) > 4) shut.moved = true;
    if (shut.moved) IRIS.t = clamp(shut.o0 - dy / (window.innerHeight * .35));
    return;
  }
  if (spin) {
    // (dragging the near side down brings the top of the disk toward you, like turning a real object)
    BH_SPIN.tx = spin.sx - (e.clientX - spin.x0) / window.innerWidth * Math.PI * 1.6;
    BH_SPIN.ty = clamp(spin.sy + (e.clientY - spin.y0) / window.innerHeight * 2.4, -1.15, 1.15);
    return;
  }
  // (a finger the swipe above is still sorting out only leads him once it says so)
  if (!drag) return; drag.x = e.clientX; drag.y = e.clientY; if (!(drag.touch && swipe) && Math.hypot(drag.x - drag.sx, drag.y - drag.sy) > 6) drag.follow = true;
});
function endDrag() {
  if (shut) {
    if (!shut.moved) IRIS.t = IRIS.t > .5 ? 0 : 1;
    else if (IRIS.t < .08) IRIS.t = 0; else if (IRIS.t > .92) IRIS.t = 1; // settle when nearly shut / open
    shut = null; return;
  }
  if (spin) { spin = null; return; } // (it stays where it was left)
  const d = drag; drag = null; if (!d) return;
  if (!d.follow) return click();
  if (hall || GALLERY.walking) return;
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
  endTour(); hallPending = pressPending = galleryPending = false;
  if (hall.mode !== 'free') { hall.open = false; walkTo('free', [], M_.yaw); on.hall?.(hallInfo()); }
  if (d > .06) { hall.path = [tgt]; hall.run = d > 3; hall.face = Math.atan2(tgt[0] - M_.x, tgt[1] - M_.z); }
  return 'Walk here';
}
// press and hold in the corridor: he walks along its centre line to the point level with the cursor
// (held beyond the doorway he carries on into the lounge; held back behind him he walks back toward the mouth)
function leadInCorridor() {
  ndc.set(drag.x / window.innerWidth * 2 - 1, -(drag.y / window.innerHeight * 2 - 1)); ray.setFromCamera(ndc, cam);
  // (pointing above the horizon counts as "on down the corridor")
  const z = ray.ray.intersectPlane(FLOOR, floorHit) ? floorHit.z : ROOM.door[1];
  endTour(); hallPending = pressPending = galleryPending = false;
  if (Math.abs(z - M_.z) < .3) { hall.path = []; return ''; }
  return corrTo(Math.min(z, ROOM.mouth[1]));
}
function followCursor() {
  if (!drag || !started || entering) return '';
  if (!drag.follow && now() - drag.t0 > (drag.touch ? HOLD_TOUCH : .2)) drag.follow = true;
  if (!drag.follow || GALLERY.walking) return '';
  if (hall?.mode === 'corr') return leadInCorridor();
  if (hall) return leadInLounge();
  manScr.set(M_.x, 1.1, 0).project(cam);
  const dx = drag.x - (manScr.x * .5 + .5) * window.innerWidth;
  endTour(); running = false; lastInput = -9; hallPending = pressPending = galleryPending = false;
  if (Math.abs(dx) < 34) { xT = M_.x; return ''; }
  const dir = Math.sign(dx); lastDir = dir;
  xT = clamp(M_.x + dir * 2.4, X0 + 1, X1);
  return dir > 0 ? 'Walk →' : '← Walk';
}
listen(window, 'keydown', e => {
  if (!started || entering || modal || soul) return;
  if (e.target instanceof HTMLElement && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
  if (GALLERY.walking) {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'PageDown') { e.preventDefault(); GALLERY.step(1); }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp') { e.preventDefault(); GALLERY.step(-1); }
    if (e.key === 'Escape') { if (GALLERY.detailOpen) GALLERY.closeDetail(); else GALLERY.exit(); }
    return;
  }
  if (hall?.mode === 'corr') {
    // the corridor: up / right walks on down it, down / left back toward the mouth
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); corrStep(2.2); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); corrStep(-2.2); }
    if (e.key === 'Escape') exitHall();
    return;
  }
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
let enterT = -1, snapCam = false, jumping = false;
// mode: undefined = default (long trips cut through black), 'jump' = always cut straight to the room (top nav),
// 'walk' = never cut: he walks / runs the whole way (bottom track)
function goTo(i, keepTour, mode) {
  if (!started || entering || soul || jumping) return; if (!keepTour) endTour(); hallPending = pressPending = galleryPending = false;
  GALLERY.leave(); // (off the gallery walk first, back to him on the walkway)
  if (mode === 'jump' && !hall) {
    if (Math.abs(ZONES[i].stop - M_.x) < .5) { curStop = i; xT = ZONES[i].stop; lastInput = -9; return; }
    jumping = true; curStop = i; lastInput = -9; on.fade?.(true);
    later(() => { place(i); jumping = false; on.fade?.(false); }, 520);
    return;
  }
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
  if (mode !== 'walk' && Math.abs(d) > W * 1.6) {
    on.fade?.(true);
    later(() => { M_.x = ZONES[i].stop - Math.sign(d) * 5; M_.v = Math.sign(d) * 2; xT = ZONES[i].stop; snapCam = true; on.fade?.(false); }, 520);
  } else xT = ZONES[i].stop;
}
// bottom track: walk (or run, when far) to any point on the line, p = 0 (Home) … 1 (Contact), and stay there
function walkToPct(p) {
  if (!started || entering || soul || jumping) return;
  const x = lerp(ZONES[0].stop, ZONES.at(-1).stop, clamp(p, 0, 1));
  const near = ZONES.reduce((b, z, i) => Math.abs(z.stop - x) < Math.abs(ZONES[b].stop - x) ? i : b, 0);
  // in the lounge he has to leave it first: go to the nearest room instead
  if (hall) return goTo(near, false, 'walk');
  endTour(); hallPending = pressPending = galleryPending = false;
  curStop = near; lastInput = -9; // no snap to a room afterwards: he stays where he was sent
  running = Math.abs(x - M_.x) > 6; xT = x;
}
function enterSet() {
  if (entering) return; entering = true; endTour(); curStop = 3; xT = ZONES[3].stop;
  enterT = 0; later(() => on.fade?.(true), 1300);
  later(() => on.enterSet?.(), 2000);
}
// the Studio door: fade out, then the overlay opens the studio page (a separate static page, not a route)
function enterStudio() {
  if (entering) return; entering = true; endTour();
  on.fade?.(true);
  later(() => on.studio?.(), 900);
  // coming back with the browser's Back button can restore this page from the back/forward cache: lift the fade again
  window.addEventListener('pageshow', e => { if (e.persisted) { entering = false; on.fade?.(false); } }, { once: true });
}

/* hover + click */
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(); let hover = null;
function pick() { return pickAt(null); }
// false if the object or any of its parents is hidden
function shownInScene(o) { for (; o; o = o.parent) if (!o.visible) return false; return true; }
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
    // the Gallery's front half is hidden from the walkway (and its frames must not catch the pointer there)
    if ((k === 'gphoto' || k === 'vault' || k === 'studio' || k === 'gdoor') && !shownInScene(x.object)) return false;
    return k === 'hall' ? !hall : k === 'role' ? lounge : k === 'photo' ? !inRoom() : k === 'social' ? CONTACT.k > .5 : true;
  });
  return h && h.distance < 40 ? h.object : null;
}
function click() {
  if (!started || entering || modal) return; const o = pick(); if (!o) return; const u = o.userData;
  if (u.kind === 'set') {
    if (Math.abs(M_.x - ZONES[3].stop) > 4) return goTo(3);
    enterSet();
  }
  if (u.kind === 'testimony') {
    if (Math.abs(M_.x - ZONES[3].stop) > 4) return goTo(3);
    const r = TESTIMONIES[u.i]; on.toast?.(`${r.name} · ${r.role}`, `“${r.quote}”`);
  }
  if (u.kind === 'screen' || u.kind === 'photo') on.lightbox?.(`${imgBase}/${u.img}.avif`);
  // a frame: from the walkway it starts the gallery walk at that frame; on the walk it opens its card, then full screen
  if (u.kind === 'gphoto') { const ph = GALLERY.clickFrame(u.slot); if (ph) on.lightbox?.(ph.url, ph.caption, ph.mark); }
  // the Gallery's glass door: in through it (he walks over to it first from elsewhere)
  if (u.kind === 'gdoor') {
    if (Math.abs(M_.x - ZONES[5].stop) > 1.2) { goTo(5); galleryPending = true; return; }
    GALLERY.enter();
  }
  // the vault and the Studio door: he walks over first if he is not in the Gallery
  if (u.kind === 'vault' || u.kind === 'studio') {
    if (Math.abs(M_.x - ZONES[5].stop) > 6) return goTo(5);
    // on the walk, the first click on the Studio door opens its card; the card's button (or a second click) goes in
    if (u.kind === 'studio') { if (GALLERY.walking && !GALLERY.studioCardOpen) GALLERY.goStudio(); else enterStudio(); }
    // on the walk, the first click on the vault opens its card (square-on view, code and keypad button)
    else if (GALLERY.walking && !GALLERY.vaultCardOpen) GALLERY.goVault();
    else if (GALLERY.open) on.vaultOpened?.();
    else if (!GALLERY.opening) on.vault?.();
  }
  if (u.kind === 'hall') enterHall();
  if (u.kind === 'social' && /^https:\/\//.test(u.href)) window.open(u.href, '_blank', 'noopener,noreferrer');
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
const loaded = { man: false, fonts: false, assets: false };
let ready = false;
let warming = false;
/* real loading progress for the loading screen, reported as on.load(0..1) and never going backwards: downloads
   (every texture, the astronaut's model and animations, the 3D letter font, the logo hologram and the web fonts,
   all tracked by loadMgr) make up the first 80%, the warm-up below the last 20%; 1 only once ready */
const WARM_STEPS = ZONES.length + 2;
let assetsLoaded = 0, assetsTotal = 0, warmStep = 0, loadShown = 0;
function reportLoad() {
  if (disposed) return;
  const p = ready ? 1 : Math.min(.99, (assetsTotal ? assetsLoaded / assetsTotal : 0) * .8 + (warmStep / WARM_STEPS) * .2);
  if (p > loadShown) { loadShown = p; on.load?.(p); }
}
loadMgr.onProgress = (url, n, total) => { assetsLoaded = n; assetsTotal = total; reportLoad(); };
const assetsIn = () => { if (!loaded.assets) { loaded.assets = true; progress(); } };
loadMgr.onLoad = assetsIn;
// a request that never settles (a stalled image on a bad connection) mustn't hold the loading screen forever
later(assetsIn, 25000);
function progress() {
  if (!loaded.man || !loaded.fonts || !loaded.assets || ready || warming || disposed) return;
  warming = true;
  // hidden behind the loading screen: compile every shader and upload every texture now, then draw each room once
  // off-screen (one per frame, so the galaxy keeps moving), so walking out of the galaxy never stalls on first use
  warmUp().catch(() => {}).then(() => { if (!disposed) { ready = true; reportLoad(); on.ready?.(); } });
}
async function warmUp() {
  const frame = () => new Promise(r => requestAnimationFrame(() => r()));
  const step = () => { warmStep++; reportLoad(); };
  try { if (renderer.compileAsync) await renderer.compileAsync(scene, cam); else renderer.compile(scene, cam); } catch (e) { /* not fatal */ }
  if (disposed) return;
  step();
  // the Contact camera search (~10^5 candidate framings) used to run on the first frame he neared Contact, a visible
  // hitch mid-walk: solve it now, behind the loading screen
  await frame();
  if (disposed) return;
  contactFit(cam.aspect);
  step();
  if (startZone > 0) return;
  const rt = new THREE.WebGLRenderTarget(LOW ? 192 : 320, LOW ? 108 : 180), wc = cam.clone(), cfg = {};
  try {
    for (let i = 0; i < ZONES.length && !disposed; i++) {
      await frame();
      const x = ZONES[i].stop; camCfg(x, cfg);
      wc.position.set(x + cfg.ox, cfg.oy, cfg.oz); wc.lookAt(x + cfg.lx, cfg.ly, cfg.lz); wc.updateMatrixWorld();
      renderer.setRenderTarget(rt); renderer.render(scene, wc); renderer.setRenderTarget(null);
      step();
    }
  } finally { renderer.setRenderTarget(null); rt.dispose(); }
}
trackLoad(Promise.race([
  // the stylesheet must be registered before document.fonts.load can fetch the faces
  fontsReady.then(() => Promise.all(['300 120px "Rethink Sans"', '500 120px "Rethink Sans"', '300 120px "Rethink Sans"', '400 120px "Rethink Sans"', '400 64px "Rethink Sans"', '500 90px "Rethink Sans"'].map(f => document.fonts.load(f)))),
  new Promise(r => later(r, 6000)),
]).catch(() => {}), 'web-fonts').then(() => {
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
const fogC = new THREE.Color(), tmpC = new THREE.Color(), tmpC2 = new THREE.Color();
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
/* Contact: a camera that frames the active wall layout (panel + holograms) in the screen area left free by the overlay.
   The free areas mirror BuildingLanding.css: above 820px the copy panel is bottom-left (34px + 460px max width),
   the nav is ~92px tall and the walking track sits along the bottom; at 820px and below the copy panel spans the
   bottom (~270px at Contact, where it drops its paragraph and buttons). Distance is solved for the default 42° FOV;
   if that would put the camera too far out (into the fog, past the floor), it stays at the limit and widens the FOV. */
const CF = { p: new V3(), l: new V3(), fov: 42, key: '' };
/* He stays in the shot too: standing at his Contact stop, he shows in the overlay's copy area (behind the text).
   A level camera can't do both (anything in front of the tall wall drops below the frame), so the camera is found
   by a small search over its distance, eye height, aim and lens: a lower eye looking up at the wall from further back
   with a longer lens. It keeps the panel + holograms inside their free area as large as possible, with him inside
   his area. Runs once per screen size / layout; falls back to the flat fit if nothing works. */
function contactFit(a) {
  const W_ = window.innerWidth, H_ = window.innerHeight, key = `${W_}x${H_}:${CONTACT.tall}`;
  if (CF.key === key) return;
  CF.key = key;
  const mob = W_ <= 820, short = H_ <= 500;
  const l = mob ? 16 : Math.min(34 + 460 + 28, W_ * .5), r = W_ - (mob ? 16 : 32), t = mob ? 84 : short ? 56 : 92;
  const b = Math.max(t + 80, mob ? H_ - 290 : H_ - (short ? 40 : 100));
  const u0 = 2 * l / W_ - 1, u1 = 2 * r / W_ - 1, v0 = 1 - 2 * b / H_, v1 = 1 - 2 * t / H_;
  // his area: the copy block along the bottom on phones / portrait; on landscape screens (wide layout) the free
  // area right of the copy panel, below the wall panel (his head must clear the panel's bottom edge, see score)
  const under = !CONTACT.tall;
  const mr = under ? [u0, u1, 1 - 2 * (H_ - 24) / H_, v1]
    : mob ? [2 * 20 / W_ - 1, 2 * (W_ - 20) / W_ - 1, 1 - 2 * (H_ - 40) / H_, 1 - 2 * Math.max(b + 10, H_ - 340) / H_]
    : [2 * (l * .3) / W_ - 1, 2 * (l * .95) / W_ - 1, 1 - 2 * (H_ - 30) / H_, 1 - 2 * (H_ * .4) / H_];
  const [x0, x1, y0, y1] = CONTACT.L[CONTACT.tall ? 'tall' : 'wide'].box, zW = CONTACT.z;
  const mx = ZONES[ZONES.length - 1].stop;
  const box = [[x0, y0, zW], [x1, y0, zW], [x0, y1, zW], [x1, y1, zW]];
  const body = [[mx - .35, .02, 0], [mx + .35, .02, 0], [mx - .35, 1.95, 0], [mx + .35, 1.95, 0]];
  // camera at (xc, ye, zW + D) aimed at (xc, yl, zW): project a point to NDC (null if behind or too close)
  const proj = (p, xc, ye, D, yl, tv, out) => {
    const fy = yl - ye, fz = -D, fl = Math.hypot(fy, fz), Fy = fy / fl, Fz = fz / fl; // forward (no yaw)
    const Uy = -Fz, Uz = Fy; // up = right × forward, right = +x
    const dx = p[0] - xc, dy = p[1] - ye, dz = p[2] - (zW + D);
    const z = dy * Fy + dz * Fz; if (z < 1.5) return null;
    out[0] = dx / (z * tv * a); out[1] = (dy * Uy + dz * Uz) / (z * tv); return out;
  };
  const q = [0, 0];
  const score = (xc, ye, D, yl, fov) => {
    const tv = Math.tan(THREE.MathUtils.degToRad(fov / 2));
    let bu0 = 9, bu1 = -9, bv0 = 9, bv1 = -9;
    for (const p of box) {
      if (!proj(p, xc, ye, D, yl, tv, q) || q[0] < u0 || q[0] > u1 || q[1] < v0 || q[1] > v1) return -1;
      bu0 = Math.min(bu0, q[0]); bu1 = Math.max(bu1, q[0]); bv0 = Math.min(bv0, q[1]); bv1 = Math.max(bv1, q[1]);
    }
    let cu = 0, cv = 0, top = -9;
    for (const p of body) {
      if (!proj(p, xc, ye, D, yl, tv, q) || q[0] < mr[0] || q[0] > mr[1] || q[1] < mr[2] || q[1] > mr[3]) return -1;
      cu += q[0] / 4; cv += q[1] / 4; top = Math.max(top, q[1]);
    }
    if (under) {
      // standing under the panel: his head stays below its bottom edge; credit for keeping him centred beneath it
      if (top > bv0 - .02) return -1;
      const off = Math.abs(cu - (bu0 + bu1) / 2) / (bu1 - bu0);
      return (bu1 - bu0) * (bv1 - bv0) * (1 - .5 * off);
    }
    // the bigger the panel the better; a little credit for keeping him central in his area
    const off = Math.hypot((cu - (mr[0] + mr[1]) / 2) / (mr[1] - mr[0]), (cv - (mr[2] + mr[3]) / 2) / (mr[3] - mr[2]));
    return (bu1 - bu0) * (bv1 - bv0) * (1 - .15 * off);
  };
  let best = null, bs = 0;
  const cxw = (x0 + x1) / 2;
  for (let D = 12; D <= 32; D += 2) for (let ye = 1; ye <= 4.5; ye += .5) for (let yl = 2; yl <= 9; yl += 1)
    for (let fov = 14; fov <= 56; fov += 3) for (let xc = cxw - 8; xc <= cxw + 2; xc += 1) {
      const s = score(xc, ye, D, yl, fov); if (s > bs) { bs = s; best = [xc, ye, D, yl, fov]; }
    }
  if (best) {
    // refine around the best cell
    const st = [.5, .25, 1, .5, 1.5];
    for (let it = 0; it < 4; it++) {
      let moved = false;
      for (let k = 0; k < 5; k++) for (const sg of [-1, 1]) {
        const c = best.slice(); c[k] += sg * st[k];
        const s = score(...c); if (s > bs) { bs = s; best = c; moved = true; }
      }
      if (!moved) st.forEach((v, k) => { st[k] = v / 2; });
    }
    const [xc, ye, D, yl, fov] = best;
    CF.fov = fov; CF.p.set(xc, ye, zW + D); CF.l.set(xc, yl, zW);
    return;
  }
  // fallback: frame the wall alone, level (he may be out of shot)
  const need = (x1 - x0) / ((u1 - u0) * a) > (y1 - y0) / (v1 - v0) ? (x1 - x0) / ((u1 - u0) * a) : (y1 - y0) / (v1 - v0); // tan(fov/2) × distance
  let tv = Math.tan(THREE.MathUtils.degToRad(21)), D = need / tv;
  if (D > 24) { D = 24; tv = need / D; }
  CF.fov = Math.min(78, THREE.MathUtils.radToDeg(2 * Math.atan(tv)));
  const x = (x0 + x1) / 2 - (u0 + u1) / 2 * D * tv * a, y = (y0 + y1) / 2 - (v0 + v1) / 2 * D * tv;
  // eye height kept sensible; if clamped, it looks up / down at the same wall point instead
  CF.p.set(x, clamp(y, 1.6, 8), CONTACT.z + D); CF.l.set(x, y, CONTACT.z);
}
// the Contact panel: project the active layout's rectangle on the wall to the screen and hand the overlay a CSS
// transform that pins the HTML panel onto it (null + 0 while he is elsewhere, sent once)
const PQ = [new V3(), new V3(), new V3(), new V3()], PV = new V3();
function contactPanel() {
  const k = started && !entering ? clamp((CONTACT.k - .55) / .45) : 0;
  if (k <= 0) { if (CONTACT.shown) { CONTACT.shown = false; on.contactWall?.(null, 0, ''); } return; }
  const lay = CONTACT.tall ? 'tall' : 'wide', [x0, x1, y0, y1] = CONTACT.L[lay].rect, z = CONTACT.z + .01;
  cam.updateMatrixWorld();
  PQ[0].set(x0, y1, z); PQ[1].set(x1, y1, z); PQ[2].set(x1, y0, z); PQ[3].set(x0, y0, z);
  const W_ = window.innerWidth, H_ = window.innerHeight, px = [];
  for (const q of PQ) {
    // (a corner behind the camera can't be mapped)
    if (PV.copy(q).applyMatrix4(cam.matrixWorldInverse).z > -cam.near) { px.length = 0; break; }
    q.project(cam); px.push([(q.x * .5 + .5) * W_, (-q.y * .5 + .5) * H_]);
  }
  const m = px.length === 4 ? quadMatrix(PANEL[lay].w, PANEL[lay].h, px) : null;
  CONTACT.shown = true; on.contactWall?.(m, m ? k : 0, lay);
}
// after a resize, solve the Contact camera for the new size once resizing has settled (rather than in a frame
// near Contact; it still solves there at once if he is at Contact while the window changes)
let cfTimer = 0;
app.onResize(() => { clearTimeout(cfTimer); timers.delete(cfTimer); cfTimer = later(() => contactFit(cam.aspect), 300); });
// his Contact stop moves with the layout (pickLayout): if he is standing there, he walks over to the new spot
app.onResize(() => { if (started && !soul && !hall && curStop === ZONES.length - 1 && halt == null) xT = ZONES[curStop].stop; });
const galP = new V3(), galL = new V3(), tmpV = new V3();
let camX = M_.x, labLast = '', cursorLast = '';
camCfg(M_.x, C); camPos.set(M_.x + C.ox, C.oy, C.oz); camLook.set(M_.x + C.lx, C.ly, C.lz);

app.onFrame(({ t, dt, mouse }) => {
  shaftMats.forEach(m => { m.uniforms.uT.value = t; });
  rebirthFrame(dt); disFrame(dt); lettersFrame(t, dt); logoHoloFrame(t, dt);
  const T = now();
  // snap to a room after input stops; guided tour
  // asked for the hall from another room: once he reaches About he walks straight on in
  if (hallPending && started && !entering && !hall && curStop === 4 && Math.abs(M_.x - ZONES[4].stop) < 1.2) enterHall(pressPending);
  if (galleryPending && started && !entering && !hall && curStop === 5 && Math.abs(M_.x - ZONES[5].stop) < 1.2) { galleryPending = false; GALLERY.enter(); }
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
  // a flick's carry-on (the swipe, above): it eases off like a page coming to rest
  if (fling) {
    if (!swipeFlings() || !swipeScrolls()) fling = 0;
    else { nudge(clamp(fling * dt, -160, 160) * SWIPE_PX); fling *= Math.exp(-dt / .35); if (Math.abs(fling) < 40) fling = 0; }
  }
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
    const left = dist + rest, sT = wp ? Math.max(.35, Math.min(left * 1.5 * PACE, hall.run && left > 3 ? runV() : walkV())) : 0;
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
    const vmax = running && introT >= 1 ? runV() : walkV();
    const vT = clamp(d * 1.6 * PACE, -vmax, vmax);
    M_.v = damp(M_.v, vT, Math.abs(vT) > Math.abs(M_.v) ? 2.2 * PACE : 4 * PACE, dt);
    if (Math.abs(d) < .02 && Math.abs(M_.v) < .05) M_.v = 0;
    M_.x += M_.v * dt;
    sp = Math.abs(M_.v);
    // (halted by a back scroll he turns round as he stops, and keeps facing back a while before turning to the room)
    const turned = halt && halt.x === xT && M_.idleT < 6 ? halt.dir : 0;
    if (turned) { M_.yaw = angDamp(M_.yaw, turned > 0 ? Math.PI / 2 : -Math.PI / 2, 7, dt); if (sp > .25) M_.idleT = 0; else M_.idleT += dt; }
    else if (sp > .25) { M_.yaw = angDamp(M_.yaw, M_.v > 0 ? Math.PI / 2 : -Math.PI / 2, 7, dt); M_.idleT = 0; }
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
  man.position.set(M_.x - sitE * ROOM.seatDx, -sitE * SIT.drop - cr * SIT.crDrop, M_.z); man.rotation.y = M_.yaw;
  if (mixer) {
    // (blend thresholds sit on his actual walk / run speeds, so a brisk walk doesn't tip into the run)
    const lo = walkV() * 1.12, hi = runV() * .82;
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
    // the cape follows the final pose (clips + the pose layered on top)
    heroCape?.step(dt, t, sitE);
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
  // (and softer down the dim corridor, so the holograms read)
  key.intensity = damp(key.intensity, kLow ? 22 : kIn ? 40 : 70, 3, dt);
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
    CONTACT.k = hall ? 0 : fw;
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
  // the gallery walk: its own first-person camera round the rotunda (and square on to a frame for its card)
  if (GALLERY.walking) {
    fovT = GALLERY.detailOpen ? 42 : WALK_FOV;
    GALLERY.cameraTarget(mouse, cam.aspect, fovT); tP.copy(GALLERY.camP); tL.copy(GALLERY.camL);
  }
  if (Math.abs(cam.fov - fovT) > .01) { cam.fov = damp(cam.fov, fovT, 2.5, dt); cam.updateProjectionMatrix(); }
  if (enterT >= 0) { enterT += dt; const k = easeIO(enterT / 2); tP.lerp(new V3(ZONES[3].cx, 2.6, -8), k * .85); tL.lerp(new V3(ZONES[3].cx, 2.6, -24), k); }
  let cl = snapCam ? 100 : 3.2; snapCam = false;
  if (introT < 1) {
    // black hole screen framed edge to edge (loading screen), then pull back out of the screen into the hall
    const th = Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2);
    const dist = Math.min(GAL.h / (2 * th), GAL.w / (2 * th * cam.aspect)) * .93;
    galP.set(GAL.x + mouse.sx * .25, GAL.y + mouse.sy * .12, GAL.z + dist); galL.set(GAL.x + mouse.sx * .1, GAL.y + mouse.sy * .05, GAL.z);
    if (introT < 0) { tP.copy(galP); tL.copy(galL); cl = 100; }
    else {
      introT = Math.min(1, introT + dt / 6.2);
      const k = introT < .5 ? 16 * introT ** 5 : 1 - (-2 * introT + 2) ** 5 / 2; // slow start, long glide
      tP.lerpVectors(galP, tP, k); tP.y += Math.sin(k * Math.PI) * 1.1;
      tL.lerpVectors(galL, tL, k); cl = 100;
    }
  }
  // the black hole: close approach (inside the disk) while loading, then it pulls back to the Home framing over the
  // first ~60% of the intro, while the camera starts to glide out of the screen into the hall
  if (GAL.screen) {
    GAL.screen.uniforms.uZoom.value = introT < 0 ? 0 : easeIO(introT / .6);
    // the pointer only steers it on the loading screen; the moment the glide into the lobby starts it is frozen
    // where it was (no ease-back, so there's no window where it still drifts)
    if (introT < 0) GAL.screen.uniforms.uLook.value.set(mouse.sx, mouse.sy);
    BH_SPIN.x = damp(BH_SPIN.x, BH_SPIN.tx, spin ? 12 : 5, dt); BH_SPIN.y = damp(BH_SPIN.y, BH_SPIN.ty, spin ? 12 : 5, dt);
    GAL.screen.uniforms.uSpin.value.set(BH_SPIN.x, BH_SPIN.y);
  }
  // iris: follows the finger closely while dragged, eases on a click; the light dims with it
  IRIS.o = damp(IRIS.o, IRIS.t, shut ? 14 : 2.4, dt);
  if (Math.abs(IRIS.o - IRIS.t) < .001) IRIS.o = IRIS.t;
  if (IRIS.mat) IRIS.mat.uniforms.uOpen.value = IRIS.o;
  if (IRIS.reveal) IRIS.reveal.uniforms.uOpen.value = IRIS.o;
  if (IRIS.spot) IRIS.spot.intensity = IRIS.lux * IRIS.o;
  if (IRIS.mesh) IRIS.mesh.userData.label = IRIS.t > .5 ? 'Drag down to close the sky' : 'Drag up to open the sky';
  if (homeShaft) homeShaft.material.uniforms.uS.value = .05 * IRIS.o * clamp(introT < 0 ? 0 : introT * 1.4 - .25);
  camPos.x = damp(camPos.x, tP.x, cl, dt); camPos.y = damp(camPos.y, tP.y, cl, dt); camPos.z = damp(camPos.z, tP.z, cl, dt);
  camLook.x = damp(camLook.x, tL.x, cl, dt); camLook.y = damp(camLook.y, tL.y, cl, dt); camLook.z = damp(camLook.z, tL.z, cl, dt);
  cam.position.copy(camPos); cam.lookAt(camLook);
  scene.fog.color.copy(fogC); scene.fog.density = C.fogD;
  contactPanel();

  // room state → overlay
  if (started) setActive(Math.round(zoneF(M_.x)));
  on.progress?.(pct(M_.x));
  // the door as a beacon that calls him in. Coming from Mission it starts just as he steps off Mission's stop:
  // slow blinks that quicken the closer he gets, and twice as fast while he runs, fading out only over the last
  // ~0.6 m so it goes still as he stops at the door. Coming back from the rooms beyond (About … Contact) it is a
  // soft swell instead of sharp blinks. The rate is integrated into a phase, so speeding up never jumps or
  // stutters. Once he has reached the door it stays still until he leaves the room. Reduced motion: slow, soft
  // swells only. Hovering the door holds it steady and brighter
  const pf = Math.abs(zoneF(M_.x) - 3);
  const PJ = ZONES[3].stop, dPJ = M_.x - PJ, d = Math.abs(dPJ), fromLeft = dPJ < 0;
  const reach = fromLeft ? PJ - ZONES[2].stop - 1.5 : 20; // where the call starts (m from the door)
  if (d < .35) BEACON.done = true; else if (d > 12 || hall) BEACON.done = false;
  BEACON.on = started && !hall && !entering && !BEACON.done && d < reach;
  const doorHover = hover?.userData.kind === 'set';
  let bf = 0, bEnv = 0;
  if (BEACON.on) {
    const k = clamp(1 - d / reach); // 0 where the call starts … 1 at the door
    // blinks a second.
    //   walking: walkHz = 0.3 × R^k — it gains the same ratio with every metre closer, so the speed-up reads evenly
    //            all the way in: from Mission (R = 5) 0.3 → 1.5 a second, from the far side (R = 4) 0.3 → 1.2
    //   running: walkHz × 2 (0.6 → 3 a second from Mission). The ×2 follows his actual speed (walk pace ×1 … full
    //            run ×2), so it eases in as he breaks into a run and back out as he slows at the door
    const walkHz = .3 * Math.pow(fromLeft ? 5 : 4, k);
    const runK = clamp((Math.abs(M_.v) - walkV()) / (runV() - walkV()));
    const f = REDUCED_MOTION ? .4 : Math.min(BEACON_MAX_HZ, walkHz * (1 + runK));
    BEACON.ph = (BEACON.ph + f * dt) % 1;
    const s = .5 - .5 * Math.cos(BEACON.ph * Math.PI * 2); // a smooth 0 → 1 → 0 cycle
    // eased in where it starts and out as he arrives, so it neither pops on nor cuts off
    // (the fade-out is kept short, so the fastest blinking is still clearly visible right before he stops)
    const env = clamp((reach - d) / 2) * clamp((d - .35) / .6);
    bf = env * (REDUCED_MOTION ? s * .5 : fromLeft ? Math.pow(s, 2.2) : s * .6);
    if (entering || doorHover) bf = 0; else bEnv = env;
  } else BEACON.ph = 0;
  // while it calls, the whole door blinks: its surface drops to a dim ember between blinks and flares past the bloom
  // threshold at each peak. (dim eases in and out, so the door settles back to its resting glow once he arrives)
  BEACON.dim = damp(BEACON.dim, bEnv, 5, dt);
  // colour: amber at rest and in the tail, a pale warm white at the peak of a flash
  tmpC.setRGB(1.1, .62, .3).lerp(tmpC2.setRGB(1.15, .98, .78), clamp(bf * 1.2 - .4));
  const rest = .38 - .28 * BEACON.dim; // resting glow → a dim ember between blinks
  doorMat.color.copy(tmpC).multiplyScalar(rest + (doorHover ? .4 : 0) + bf * 1.9 + (enterT >= 0 ? enterT * 2 : 0));
  BEACON.light.color.copy(tmpC); BEACON.light.intensity = BEACON.lux * (.5 - .3 * BEACON.dim + (doorHover ? .35 : 0) + bf * 1.4);
  // the social holograms power on as he arrives at Contact; they bob, sway a little and brighten under the pointer
  CONTACT.social.forEach(s => {
    const u = s.icon.material.uniforms, on_ = clamp((CONTACT.k - .3) / .7);
    u.uOn.value = damp(u.uOn.value, on_, on_ > u.uOn.value ? 2 : 6, dt); u.uT.value = t;
    s.h = damp(s.h, hover === s.hit ? 1 : 0, 8, dt); u.uHov.value = s.h;
    u.uG.value = Math.pow(Math.max(0, Math.sin(t * .51 + s.k * 1.7)), 60) * .7;
    s.bm.material.uniforms.uOn.value = u.uOn.value * (.8 + .4 * s.h);
    s.icon.position.y = .72 + (REDUCED_MOTION ? 0 : Math.sin(t * 1.3 + s.k * 1.1) * .04);
    s.icon.rotation.y = REDUCED_MOTION ? 0 : Math.sin(t * .7 + s.k * 1.6) * .3;
    s.icon.scale.setScalar(1 + .14 * s.h);
    // (drawn, at zero, until the scene is ready, so the warm-up compiles their shaders)
    s.icon.visible = s.bm.visible = !ready || u.uOn.value > .002;
  });
  // the corridor's light frames breathe softly (the ones inside kept low; the one at the mouth a little brighter,
  // still under the bloom threshold so it outlines the entrance without glaring)
  frameMats.forEach((m, k) => { const i = m.userData.inner; m.color.setScalar((i ? .22 : .5) + (i ? .03 : .06) * Math.sin(t * 1.4 - k * .6)); });
  // the corridor holograms: the emitters pulse, and now and then one flickers with a brief tear
  HALL_BUSTS.ring.color.setRGB(.1, .18, .28).multiplyScalar(.85 + .15 * Math.sin(t * 2.3));
  HALL_BUSTS.list.forEach((b, k) => {
    if (!b?.m) return;
    const u = b.m.material.uniforms; u.uPR.value = app.pixelRatio;
    u.uG.value = Math.pow(Math.max(0, Math.sin(t * .53 + k * 1.9)), 60) * .7;
  });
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
    p.p.userData.label = hall?.open ? 'Next crew file →' : 'Sit down and watch the crew files';
    // the power LED breathes while the screen is off, flashes as it comes on, and dims once it is on
    const pr = hall && hall.pressT > 0 ? clamp(1 - (T - hall.pressT) / .5) : 0;
    ROOM.btnMat.color.setRGB(1.6, 1.2, .75).multiplyScalar((hall?.open ? .55 : .75 + .35 * Math.sin(t * 3)) + pr * 1.6);
  }

  // lounge props: the lamp dims / brightens, steam curls off the mug for a few seconds after it is clicked
  {
    const L = ROOM.lamp; L.k = damp(L.k, L.on ? 1 : 0, 5, dt);
    const nd = 1 - .6 * napK; // (it dims while he naps)
    L.light.intensity = 3.5 * L.k * nd; L.shade.material.emissiveIntensity = .04 + .86 * L.k * nd;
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
  const cur = !started ? 'default' : shut || h?.userData.kind === 'oculus' ? 'ns-resize' : spin || drag?.follow ? 'grabbing' : h?.userData.kind === 'blackhole' ? 'grab' : h ? 'pointer' : 'grab';
  if (cur !== cursorLast) { canvas.style.cursor = cur; cursorLast = cur; }
  screens.forEach(s => { s.h = damp(s.h, hover === s.s ? 1 : 0, 6, dt); s.mat.color.setScalar(.92 + s.h * .45); });
  GALLERY.update(t, dt, hover);
  // the testimony holograms power on (assembling from scattered points, inner pair first) as he comes into Projects,
  // and switch off once he has left; the emitters pulse, and now and then one flickers with a brief tear
  const tOn = started && !hall && pf < .9;
  TESTI.on = tOn ? TESTI.on + dt : 0;
  TESTI.ring.color.setRGB(.35, .7, 1.1).multiplyScalar(.8 + .2 * Math.sin(t * 2.1));
  TESTI.list.forEach((b, k) => {
    if (!b?.m) return;
    const u = b.m.material.uniforms, p = b.panel.material.uniforms;
    const tgt = tOn && TESTI.on > b.delay ? 1 : 0;
    u.uOn.value = tgt ? Math.min(1, u.uOn.value + dt / 1.6) : Math.max(0, u.uOn.value - dt * 1.5);
    p.uOn.value = clamp((u.uOn.value - .35) / .65);
    if (u.uPR) u.uPR.value = app.pixelRatio;
    u.uG.value = Math.pow(Math.max(0, Math.sin(t * .47 + k * 2.3)), 60) * .6;
    // a photo hologram turns (about the vertical) to face the camera, so it never reads as a flat cut-out
    if (b.hd) b.m.rotation.y = Math.atan2(cam.position.x - b.g.position.x, cam.position.z - b.g.position.z) - b.g.rotation.y;
    // (drawn, at zero, until the scene is ready, so the warm-up compiles their shaders)
    b.m.visible = !ready || u.uOn.value > .002; b.panel.visible = !ready || p.uOn.value > .002;
  });
});

app.start();

const api = {
  zones: ZONES.map(({ id, name, k, h, p, set, contact, gallery, stop }) => ({ id, name, k, h, p, set: !!set, contact: !!contact, gallery: !!gallery, at: pct(stop) })),
  startZone,
  enter: enterBuilding,
  goTo: i => goTo(i),
  // top nav: cut straight to the room; bottom track: walk / run there, or to any point on the line
  jumpTo: i => goTo(i, false, 'jump'),
  walkTo: i => goTo(i, false, 'walk'),
  walkToPct: p => walkToPct(p),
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
  // Contact: carve a panel layout's mask (a canvas, white = cut) into the wall; true once it is in place
  setContactCarve: (canvas, layout) => {
    const C_ = CONTACT.carve, L = CONTACT.L[layout];
    if (!C_ || !L || !canvas?.width) return false;
    C_.tex?.dispose();
    const t = new THREE.CanvasTexture(canvas); t.anisotropy = 8;
    C_.tex = t; C_.layout = layout; C_.U.uMask.value = t;
    const [x0, x1, y0, y1] = L.rect;
    C_.U.uLC.value.set((x0 + x1) / 2, (y0 + y1) / 2); C_.U.uLS.value.set(x1 - x0, y1 - y0);
    C_.mesh.scale.set(x1 - x0, y1 - y0, 1); C_.mesh.position.set((x0 + x1) / 2, (y0 + y1) / 2, CONTACT.z - .015);
    C_.mesh.visible = layout === (CONTACT.tall ? 'tall' : 'wide');
    return true;
  },
  // Gallery: hang the BTS images ([{ url, caption }]); try a vault code (true = right, the door starts to open)
  setGallery: list => GALLERY.setImages(list),
  tryVault: code => GALLERY.tryCode(code),
  // the gallery walk: start it (he goes to the Gallery first if he is elsewhere), leave it, next / previous stop (or
  // frame, with a card open), close the card, and the open card's image full screen
  galleryEnter: () => {
    if (!started || entering || soul) return;
    if (Math.abs(M_.x - ZONES[5].stop) > 1.2) { goTo(5); galleryPending = true; return; }
    GALLERY.enter();
  },
  galleryLeave: () => GALLERY.exit(),
  // the list view: the hung frames, a frame picked from it (into the walk, at its card), a stop picked on the minimap
  galleryItems: () => GALLERY.items(),
  galleryOpen: slot => {
    if (!started || entering || soul) return;
    if (!GALLERY.walking && Math.abs(M_.x - ZONES[5].stop) > 1.2) { goTo(5); galleryPending = true; return; }
    GALLERY.openSlot(slot);
  },
  galleryGo: k => GALLERY.goStop(k),
  galleryStep: d => GALLERY.step(d),
  galleryClose: () => GALLERY.closeDetail(),
  galleryVault: () => GALLERY.goVault(),
  // the vault card's button: the keypad, or the reel once it is open
  galleryVaultUse: () => (GALLERY.open ? on.vaultOpened?.() : !GALLERY.opening && on.vault?.()),
  // the Studio card's button: through the door
  galleryStudio: () => enterStudio(),
  galleryFull: () => { const ph = GALLERY.photo(GALLERY.detailSlot()); if (ph) on.lightbox?.(ph.url, ph.caption, ph.mark); },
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
