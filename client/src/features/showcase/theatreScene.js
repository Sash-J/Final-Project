// Vision Division: "The Theatre", behind the door in Our Projects.
// First person from a seat in a cinema. A hand holds a remote with Prev / Play / Next buttons; Play lowers the
// remote, dims the house lights and projects the film onto a large curved screen. Everything three.js lives here;
// the React overlay (Theatre.jsx) talks to it through the API returned at the bottom.
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { CSS3DRenderer, CSS3DObject } from 'three/examples/jsm/renderers/CSS3DRenderer.js';
import { createRenderer } from '../landing/webgl';
import { youTubeId, youTubeThumb, loadYouTubeApi } from './youtube';

const LOW = (() => {
  const n = window.navigator;
  return !!(window.matchMedia?.('(pointer: coarse)').matches || (n.deviceMemory && n.deviceMemory <= 4) || (n.hardwareConcurrency && n.hardwareConcurrency <= 4));
})();
const REDUCED = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const easeIO = t => { t = clamp(t); return t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
const damp = (a, b, l, dt) => lerp(a, b, 1 - Math.exp(-l * dt));
const V3 = THREE.Vector3;
const crossOrigin = url => { try { return new URL(url, window.location.href).origin !== window.location.origin; } catch { return false; } };

/* ---------------- auditorium layout (metres) ---------------- */
const ROWS = 8, ROW0 = -3.6, ROW_D = 1.75, RISE = .34;
const SEAT_ROW = 6; // the viewer's row (the centre seat)
const rowZ = r => ROW0 + r * ROW_D, rowY = r => r * RISE;
const EYE = new V3(0, rowY(SEAT_ROW) + 1.18, rowZ(SEAT_ROW));
// the curved screen: a slice of a cylinder around a point behind the viewer
const SCR = { R: 18, W: 16.4, H: 9.2, y: 6.1, cz: 4.4 };
SCR.half = SCR.W / 2 / SCR.R; // half the arc angle
SCR.z = SCR.cz - SCR.R; // centre of the screen surface
const SCREEN_CENTRE = new V3(0, SCR.y, SCR.z);
const BOOTH = new V3(0, 9.4, 14);

/**
 * films: [{ title, artist, year, logline, video_url, poster_url, slug }]
 * on: { ready(), state({ mode, index, paused, time, duration, muted, loading }), select(i), videoError(film), ended() }
 */
export function createTheatreScene(canvas, { films = [], startIndex = 0, fontsReady = Promise.resolve(), debug = false, on = {} } = {}) {
  let disposed = false;
  const cleanups = [];
  const listen = (t, ev, fn, o) => { t.addEventListener(ev, fn, o); cleanups.push(() => t.removeEventListener(ev, fn, o)); };
  const textures = new Set();
  const track = t => { textures.add(t); return t; };

  /* ---------------- renderer + post ---------------- */
  const renderer = createRenderer({ canvas, antialias: false });
  const pr = Math.min(window.devicePixelRatio || 1, LOW ? 1 : 1.5);
  renderer.setPixelRatio(pr);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x030304);
  scene.fog = new THREE.FogExp2(0x060608, .011);
  const cam = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, .02, 200);
  scene.add(cam); // the hand and remote ride on the camera
  const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: renderer.capabilities.isWebGL2 && !LOW ? 4 : 0 });
  const composer = new EffectComposer(renderer, target);
  composer.setPixelRatio(pr);
  composer.addPass(new RenderPass(scene, cam));
  const bloom = LOW ? null : new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), .42, .55, .86);
  if (bloom) composer.addPass(bloom);
  composer.addPass(new OutputPass());

  /* ---------------- materials ---------------- */
  const std = (color, roughness = .9, metalness = 0, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
  const M = {
    wall: std(0x141519, .95),
    panel: std(0x2a1519, 1),
    floor: std(0x15141a, .95),
    seat: std(0x6e121b, .78),
    seatBack: std(0x5a0f17, .8),
    arm: std(0x0c0c0e, .45, .2),
    stage: std(0x0d0d10, .6),
    curtain: std(0x520b12, .82, 0, { side: THREE.DoubleSide }),
    black: new THREE.MeshBasicMaterial({ color: 0x000000 }),
    sconce: new THREE.MeshBasicMaterial({ color: 0xffd9a0 }),
    step: new THREE.MeshBasicMaterial({ color: new THREE.Color(.9, .5, .2) }),
  };
  const box = (w, h, d, mat, x, y, z) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, y, z); scene.add(m); return m; };

  /* ---------------- the room ---------------- */
  // stepped floor: one platform per row, rising toward the back
  box(20, .04, 12, M.floor, 0, -.02, -9.6);
  for (let r = 0; r < ROWS + 2; r++) {
    const y = rowY(r);
    if (y > 0) box(20, y, ROW_D, M.floor, 0, y / 2, rowZ(r));
  }
  box(20, rowY(ROWS + 1), 8, M.floor, 0, rowY(ROWS + 1) / 2, rowZ(ROWS + 1) + 4); // back of the house
  box(.4, 13, 30, M.wall, -10.2, 6.5, 0); box(.4, 13, 30, M.wall, 10.2, 6.5, 0);
  box(20.8, .3, 30, M.wall, 0, 12.8, 0);
  box(20.8, 13, .4, M.wall, 0, 6.5, -14.8); box(20.8, 13, .4, M.wall, 0, 6.5, 14.8);
  // acoustic panels and wall sconces down both side walls
  const sconces = [];
  for (let z = -10.4; z < 13; z += 2.7) {
    [-1, 1].forEach(s => {
      box(.12, 5.6, 2.3, M.panel, s * 9.94, 6.2, z);
      if (z + 1.35 < 13) sconces.push(box(.05, .55, .16, M.sconce, s * 9.95, 3.9 + rowY(clamp(Math.round((z + 1.35 - ROW0) / ROW_D), 0, ROWS)) * .5, z + 1.35));
    });
  }
  // stage, with a thin light along its edge
  box(20, .85, 2.6, M.stage, 0, .425, -13.4);
  box(18.4, .025, .025, M.step, 0, .86, -12.1);
  // aisle step lights (they stay on, dimly, through the film)
  for (let r = 0; r < ROWS + 2; r++) [-5.15, 5.15].forEach(x => box(.18, .03, .05, M.step, x, rowY(r) + .06, rowZ(r) + ROW_D / 2 - .02));

  // seats: instanced backs, cushions and arms
  const seatXs = [];
  for (let i = -7; i <= 7; i++) seatXs.push(i * .62);
  for (let j = 0; j < 5; j++) seatXs.push(5.95 + j * .62, -(5.95 + j * .62));
  const seats = [];
  for (let r = 0; r <= SEAT_ROW; r++) for (const x of seatXs) if (!(r === SEAT_ROW && Math.abs(x) < .1)) seats.push([x, rowY(r), rowZ(r)]);
  const inst = (geo, mat, place) => {
    const im = new THREE.InstancedMesh(geo, mat, seats.length);
    const o = new THREE.Object3D();
    seats.forEach((s, k) => { place(o, ...s); o.updateMatrix(); im.setMatrixAt(k, o.matrix); });
    scene.add(im); return im;
  };
  inst(new RoundedBoxGeometry(.54, .64, .13, 2, .05), M.seatBack, (o, x, y, z) => { o.position.set(x, y + .8, z + .3); o.rotation.set(-.14, 0, 0); });
  inst(new RoundedBoxGeometry(.52, .13, .48, 2, .04), M.seat, (o, x, y, z) => { o.position.set(x, y + .44, z + .02); o.rotation.set(0, 0, 0); });
  inst(new THREE.BoxGeometry(.06, .07, .5), M.arm, (o, x, y, z) => { o.position.set(x - .31, y + .64, z + .05); });

  // the screen: a slice of a cylinder seen from inside, with black masking around it
  const flipU = g => { const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setX(i, 1 - uv.getX(i)); return g; };
  const screenGeo = flipU(new THREE.CylinderGeometry(SCR.R, SCR.R, SCR.H, 96, 1, true, Math.PI - SCR.half, SCR.half * 2));
  const screenMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.BackSide, fog: false, toneMapped: false });
  const screen = new THREE.Mesh(screenGeo, screenMat);
  screen.position.set(0, SCR.y, SCR.cz); scene.add(screen);
  const mask = new THREE.Mesh(new THREE.CylinderGeometry(SCR.R + .06, SCR.R + .06, SCR.H + .9, 96, 1, true, Math.PI - SCR.half - .035, SCR.half * 2 + .07), new THREE.MeshBasicMaterial({ color: 0x000000, side: THREE.BackSide }));
  mask.position.copy(screen.position); scene.add(mask);

  // velvet curtains either side of the screen and a valance above it
  const edgeX = SCR.R * Math.sin(SCR.half), edgeZ = SCR.cz - SCR.R * Math.cos(SCR.half);
  const curtainGeo = (() => {
    const g = new THREE.PlaneGeometry(2.8, 12, 56, 1), p = g.attributes.position;
    for (let i = 0; i < p.count; i++) { const x = p.getX(i); p.setZ(i, Math.sin(x * 9.5) * .09 + Math.sin(x * 23) * .025); }
    g.computeVertexNormals(); return g;
  })();
  [-1, 1].forEach(s => { const c = new THREE.Mesh(curtainGeo, M.curtain); c.position.set(s * (edgeX + 1.55), 6, edgeZ - .35); scene.add(c); });
  box(20, 1.5, .4, M.curtain, 0, SCR.y + SCR.H / 2 + 1.05, edgeZ - .5);

  // starlit ceiling
  const stars = (() => {
    const n = LOW ? 160 : 320, pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { pos[i * 3] = (Math.random() - .5) * 19; pos[i * 3 + 1] = 12.62; pos[i * 3 + 2] = (Math.random() - .5) * 28; }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const m = new THREE.PointsMaterial({ color: 0xfff1dc, size: .05, transparent: true, opacity: .8, depthWrite: false });
    const p = new THREE.Points(g, m); scene.add(p); return m;
  })();

  // the projector beam from the booth behind the audience, and the dust floating in it
  const beamLen = BOOTH.distanceTo(SCREEN_CENTRE);
  const beamU = { uOp: { value: 0 }, uT: { value: 0 } };
  const beam = new THREE.Mesh(new THREE.ConeGeometry(6.6, beamLen, 48, 1, true), new THREE.ShaderMaterial({
    uniforms: beamU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    vertexShader: `varying float vH; varying vec3 vN; varying vec3 vV;
      void main(){ vH = position.y / ${beamLen.toFixed(3)} + .5; vec4 mv = modelViewMatrix * vec4(position, 1.);
        vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform float uOp, uT; varying float vH; varying vec3 vN; varying vec3 vV;
      void main(){ float f = pow(abs(dot(vN, vV)), 1.6);
        // clamp: pow() of a slightly negative height is NaN, and bloom smears a NaN over the whole frame
        float h = clamp(vH, 0., 1.);
        float a = uOp * f * (.05 + .18 * pow(h, 2.2)) * (.85 + .15 * sin(uT * 23. + h * 40.));
        gl_FragColor = vec4(vec3(.78, .86, 1.) * a, a); }`,
  }));
  beam.position.copy(BOOTH).lerp(SCREEN_CENTRE, .5);
  beam.quaternion.setFromUnitVectors(new V3(0, 1, 0), BOOTH.clone().sub(SCREEN_CENTRE).normalize()); // tip at the booth
  scene.add(beam);
  const dustU = { uOp: { value: 0 }, uT: { value: 0 } };
  (() => {
    const n = LOW ? 220 : 520, pos = new Float32Array(n * 3), seed = new Float32Array(n);
    const dir = SCREEN_CENTRE.clone().sub(BOOTH), side = new V3(1, 0, 0), up = new V3().crossVectors(dir.clone().normalize(), side);
    for (let i = 0; i < n; i++) {
      const t = .15 + Math.random() * .8, rad = 6.6 * t * Math.sqrt(Math.random()), a = Math.random() * Math.PI * 2;
      const p = BOOTH.clone().addScaledVector(dir, t).addScaledVector(side, Math.cos(a) * rad).addScaledVector(up, Math.sin(a) * rad * .6);
      pos.set([p.x, p.y, p.z], i * 3); seed[i] = Math.random() * 100;
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
    scene.add(new THREE.Points(g, new THREE.ShaderMaterial({
      uniforms: dustU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `uniform float uT; attribute float seed; varying float vA;
        void main(){ vec3 p = position + vec3(sin(uT * .13 + seed), sin(uT * .09 + seed * 1.7), cos(uT * .11 + seed)) * .35;
          vec4 mv = modelViewMatrix * vec4(p, 1.); gl_PointSize = 22. / -mv.z; vA = .5 + .5 * sin(uT * .7 + seed * 3.);
          gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform float uOp; varying float vA;
        void main(){ float d = length(gl_PointCoord - .5); float a = smoothstep(.5, 0., d) * uOp * vA * .55; gl_FragColor = vec4(vec3(.9, .95, 1.) * a, a); }`,
    })));
  })();

  /* ---------------- lights ---------------- */
  const hemi = new THREE.HemisphereLight(0xffe4c8, 0x0c0c10, .6); scene.add(hemi);
  const downs = [-4.5, 4.5].map(x => {
    const s = new THREE.SpotLight(0xffd7a8, 0, 0, .75, .9, 2); s.position.set(x, 12.4, 3); s.target.position.set(x * .6, 0, 1); scene.add(s, s.target); return s;
  });
  const screenLight = new THREE.PointLight(0xffffff, 0, 45, 2); screenLight.position.set(0, 5.2, SCR.z + 3.5); scene.add(screenLight);
  const handLight = new THREE.PointLight(0xfff0e0, 0, 1.2, 2); handLight.position.set(-.12, .16, -.08); cam.add(handLight);

  /* ---------------- the hand and the remote (camera space) ---------------- */
  const canvasTex = (w, h, draw) => {
    const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
    const t = track(new THREE.CanvasTexture(c)); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    t.userData.canvas = c; t.userData.draw = draw; return t;
  };
  const redraw = t => { const c = t.userData.canvas, g = c.getContext('2d'); g.clearRect(0, 0, c.width, c.height); t.userData.draw(g, c.width, c.height); t.needsUpdate = true; };
  const glyph = kind => canvasTex(128, 128, (g, w, h) => {
    g.fillStyle = kind === 'play' ? '#141416' : '#f2efe8';
    const tri = (x, y, s, dir) => { g.beginPath(); g.moveTo(x - s * dir * .5, y - s * .58); g.lineTo(x + s * dir * .5, y); g.lineTo(x - s * dir * .5, y + s * .58); g.closePath(); g.fill(); };
    if (kind === 'play') tri(w * .54, h / 2, 46, 1);
    else { const d = kind === 'next' ? 1 : -1; tri(w / 2 - d * 14, h / 2, 30, d); tri(w / 2 + d * 12, h / 2, 30, d); g.fillRect(w / 2 + d * 30 - 4, h / 2 - 18, 8, 36); }
  });
  const remote = new THREE.Group(); remote.scale.setScalar(.86); cam.add(remote);
  const rig = new THREE.Group(); remote.add(rig); // the hand + remote, posed inside `remote`
  const body = new THREE.Mesh(new RoundedBoxGeometry(.054, .018, .2, 4, .008), std(0x16171a, .42, .25));
  rig.add(body);
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(.044, .17), std(0x23252a, .32, .6)); plate.rotation.x = -Math.PI / 2; plate.position.y = .00905; rig.add(plate);
  const buttons = [];
  // prev/next side by side near the centre (within the face plate, ±.022), play on its own row below
  [['prev', -.0105, -.034, .0072, 0x2b2d33], ['next', .0105, -.034, .0072, 0x2b2d33], ['play', 0, -.006, .011, 0xebe6dc]].forEach(([action, x, z, r, col]) => {
    const g = new THREE.Group(); g.position.set(x, .0092, z);
    const capMat = std(col, .5, .1);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 1.04, .005, 32), capMat); cap.position.y = .0025; g.add(cap);
    const icoMat = new THREE.MeshBasicMaterial({ map: glyph(action), transparent: true, toneMapped: false, color: 0xffffff });
    const ico = new THREE.Mesh(new THREE.CircleGeometry(r * .8, 32), icoMat); ico.rotation.x = -Math.PI / 2; ico.position.y = .0052; g.add(ico);
    cap.userData.action = ico.userData.action = action;
    rig.add(g); buttons.push({ action, g, cap, capMat, icoMat, base: new THREE.Color(col), press: 0 });
  });
  // label strips (canvas x as a fraction of the .044-wide plate): PREV/NEXT under their row, PLAY under the play button
  const labelRow = (items, z) => {
    const tex = canvasTex(256, 32, (g, w, h) => {
      g.fillStyle = 'rgba(236,235,231,.55)'; g.font = '500 17px "Rethink Sans", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      items.forEach(([s, x]) => g.fillText(s, w * (.5 + x / .044), h / 2));
    });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(.044, .0058), new THREE.MeshBasicMaterial({ map: tex, transparent: true, toneMapped: false }));
    m.rotation.x = -Math.PI / 2; m.position.set(0, .0092, z); rig.add(m);
    return tex;
  };
  const labels = [labelRow([['PREV', -.0105], ['NEXT', .0105]], -.0226), labelRow([['PLAY', 0]], .0094)];
  // a small OLED strip at the top: which film is selected
  let oled = null;
  const oledMesh = new THREE.Mesh(new THREE.PlaneGeometry(.04, .011), new THREE.MeshBasicMaterial({ transparent: true, toneMapped: false }));
  oledMesh.rotation.x = -Math.PI / 2; oledMesh.position.set(0, .0092, -.068); rig.add(oledMesh);
  const power = new THREE.Mesh(new THREE.CylinderGeometry(.0035, .0035, .004, 20), new THREE.MeshBasicMaterial({ color: 0x7a1f1f }));
  power.position.set(.017, .0105, -.084); rig.add(power);
  const irMat = new THREE.MeshBasicMaterial({ color: 0x220808, toneMapped: false });
  const ir = new THREE.Mesh(new THREE.SphereGeometry(.0035, 12, 8), irMat); ir.position.set(0, 0, -.1); rig.add(ir);
  const logo = canvasTex(128, 32, (g, w, h) => {
    g.fillStyle = 'rgba(236,235,231,.42)'; g.font = '500 18px "Rethink Sans", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('V D V', w / 2, h / 2);
  });
  const logoPlane = new THREE.Mesh(new THREE.PlaneGeometry(.028, .007), new THREE.MeshBasicMaterial({ map: logo, transparent: true }));
  logoPlane.rotation.x = -Math.PI / 2; logoPlane.position.set(0, .0092, .06); rig.add(logoPlane);

  // the hand: palm under the remote, fingers wrapped round its left edge, thumb resting by the buttons
  const skin = std(0xb47e64, .58, 0, { emissive: new THREE.Color(0x2a1208), emissiveIntensity: .25 });
  const sleeve = std(0x1b1e24, .95);
  const capsule = (r, len, mat) => new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 6, 12), mat);
  const palm = new THREE.Mesh(new RoundedBoxGeometry(.072, .032, .092, 3, .014), skin); palm.position.set(.004, -.027, .048); rig.add(palm);
  [[0, .0084, .028], [1, .0086, .03], [2, .0082, .027], [3, .0074, .022]].forEach(([k, r, len]) => {
    const z = -.004 + k * .021;
    // up the left side, the tips just curling over the edge
    const f1 = capsule(r, len, skin); f1.position.set(-.0325, -.004, z); f1.rotation.z = -.1; rig.add(f1);
    const f2 = capsule(r * .9, len * .3, skin); f2.position.set(-.0295, .0105, z); f2.rotation.z = -.9; rig.add(f2);
  });
  const thumbPivot = new V3(.037, -.006, .068);
  const thumb = new THREE.Group(); thumb.position.copy(thumbPivot); rig.add(thumb);
  const thumbMesh = capsule(.0098, .048, skin); thumbMesh.rotation.x = Math.PI / 2; thumbMesh.position.z = -.03; thumb.add(thumbMesh);
  const thumbTip = capsule(.0092, .012, skin); thumbTip.rotation.x = Math.PI / 2; thumbTip.position.set(0, .002, -.058); thumb.add(thumbTip);
  const THUMB_REST = new V3(.031, .018, -.004);
  const thumbAim = THUMB_REST.clone();
  const arm = new THREE.Group(); arm.position.set(.008, -.034, .09); arm.rotation.x = -.42; rig.add(arm);
  const wrist = new THREE.Mesh(new THREE.CylinderGeometry(.027, .031, .12, 20), skin); wrist.rotation.x = Math.PI / 2; wrist.position.z = .05; arm.add(wrist);
  const cuff = new THREE.Mesh(new THREE.CylinderGeometry(.04, .047, .36, 24), sleeve); cuff.rotation.x = Math.PI / 2; cuff.position.z = .27; arm.add(cuff);

  // pose: held low and to the right, top face tilted toward the eye, front pointing at the screen
  const REMOTE_UP = { y: -.122, z: -.36, rx: .98, ry: -.1, rz: .14 };
  let remoteX = .1;
  function placeRemote() {
    const halfH = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) * -REMOTE_UP.z, halfW = halfH * cam.aspect;
    remoteX = Math.min(.1, Math.max(.03, halfW - .06));
  }

  /* ---------------- films, title cards and video ---------------- */
  let list = films.slice();
  let index = clamp(startIndex | 0, 0, Math.max(0, list.length - 1));
  if (list.some(f => youTubeId(f.video_url))) loadYouTubeApi().catch(() => {}); // warm up, so Play starts quickly
  const cards = new Map(); // film → CanvasTexture
  const art = new Map(); // film → HTMLImageElement | HTMLCanvasElement (poster or a frame from the reel)

  function drawCard(film, i) {
    const tex = cards.get(film);
    const c = tex.userData.canvas, g = c.getContext('2d'), w = c.width, h = c.height;
    const img = art.get(film);
    g.fillStyle = '#07080a'; g.fillRect(0, 0, w, h);
    if (img) {
      const s = Math.max(w / (img.naturalWidth || img.width), h / (img.naturalHeight || img.height));
      const iw = (img.naturalWidth || img.width) * s, ih = (img.naturalHeight || img.height) * s;
      g.globalAlpha = .62; g.drawImage(img, (w - iw) / 2, (h - ih) / 2, iw, ih); g.globalAlpha = 1;
    } else {
      const gr = g.createRadialGradient(w * .7, h * .4, 0, w * .7, h * .4, w * .7);
      gr.addColorStop(0, '#2b2218'); gr.addColorStop(1, '#07080a'); g.fillStyle = gr; g.fillRect(0, 0, w, h);
    }
    const shade = g.createLinearGradient(0, 0, w * .75, 0);
    shade.addColorStop(0, 'rgba(0,0,0,.78)'); shade.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = shade; g.fillRect(0, 0, w, h);
    const x = w * .075;
    g.textBaseline = 'alphabetic';
    g.fillStyle = 'rgba(255,217,160,.9)'; g.font = '500 30px "Rethink Sans", sans-serif';
    g.fillText(`NOW SELECTING  ·  ${String(i + 1).padStart(2, '0')} / ${String(list.length).padStart(2, '0')}`, x, h * .32);
    g.fillStyle = '#f4f1ea'; g.font = '500 112px "Rethink Sans", sans-serif';
    const title = film.title.length > 22 ? `${film.title.slice(0, 21)}…` : film.title;
    g.fillText(title.toUpperCase(), x - 6, h * .5);
    g.fillStyle = 'rgba(244,241,234,.82)'; g.font = 'italic 64px "Rethink Sans", sans-serif';
    g.fillText([film.artist, film.year].filter(Boolean).join(' · '), x, h * .6);
    if (film.logline) {
      g.fillStyle = 'rgba(244,241,234,.62)'; g.font = '300 32px "Rethink Sans", sans-serif';
      const words = film.logline.split(/\s+/); let line = '', y = h * .69, lines = 0;
      for (const wd of words) {
        if (g.measureText(`${line} ${wd}`).width > w * .5 && line) { g.fillText(line, x, y); y += 44; line = wd; if (++lines === 2) { line = `${line}…`; break; } } else line = line ? `${line} ${wd}` : wd;
      }
      if (lines < 3) g.fillText(line, x, y);
    }
    g.fillStyle = 'rgba(236,235,231,.7)'; g.font = '500 26px "Rethink Sans", sans-serif';
    g.fillText('▶  PRESS PLAY', x, h * .88);
    tex.needsUpdate = true;
  }
  function card(i) {
    const film = list[i];
    if (!cards.has(film)) {
      cards.set(film, canvasTex(1600, 900, () => {}));
      drawCard(film, i);
      loadArt(film).then(img => { if (disposed || !img) return; art.set(film, img); drawCard(film, list.indexOf(film)); });
    }
    return cards.get(film);
  }
  // poster if there is one, then YouTube's thumbnail, otherwise a frame grabbed from the reel (same-origin or CORS-enabled hosts only)
  function loadArt(film) {
    return new Promise(resolve => {
      const yt = youTubeId(film.video_url);
      const srcs = film.poster_url ? [film.poster_url] : yt ? [youTubeThumb(yt), youTubeThumb(yt, 'hqdefault')] : [];
      if (srcs.length) {
        const next = () => {
          const src = srcs.shift(); if (!src) return resolve(null);
          const im = new Image(); im.crossOrigin = 'anonymous'; im.decoding = 'async';
          im.onload = () => resolve(im); im.onerror = next; im.src = src;
        };
        return next();
      }
      if (!film.video_url) return resolve(null);
      const v = document.createElement('video');
      let done = false;
      const finish = out => { if (done) return; done = true; clearTimeout(to); v.removeAttribute('src'); v.load(); resolve(out); };
      const to = setTimeout(() => finish(null), 9000);
      if (crossOrigin(film.video_url)) v.crossOrigin = 'anonymous';
      v.muted = true; v.playsInline = true; v.preload = 'auto';
      v.onloadedmetadata = () => { v.currentTime = Math.min(2.5, (v.duration || 4) * .25); };
      v.onseeked = () => {
        try {
          const c = document.createElement('canvas'); c.width = 640; c.height = Math.round(640 * (v.videoHeight / v.videoWidth || 9 / 16));
          const g = c.getContext('2d'); g.drawImage(v, 0, 0, c.width, c.height); g.getImageData(0, 0, 1, 1); // throws if tainted
          finish(c);
        } catch { finish(null); }
      };
      v.onerror = () => finish(null);
      v.src = film.video_url;
    });
  }
  function refreshOled() {
    const film = list[index];
    if (!oled) oled = canvasTex(256, 70, () => {});
    const c = oled.userData.canvas, g = c.getContext('2d');
    g.clearRect(0, 0, c.width, c.height); g.fillStyle = '#05080a'; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#8fe8ff'; g.font = '500 22px "Rethink Sans", sans-serif'; g.textBaseline = 'middle';
    g.fillText(`${String(index + 1).padStart(2, '0')}/${String(list.length).padStart(2, '0')}`, 12, 22);
    g.fillStyle = 'rgba(143,232,255,.75)'; g.font = '500 20px "Rethink Sans", sans-serif';
    const t = (film?.title || '').toUpperCase(); g.fillText(t.length > 18 ? `${t.slice(0, 17)}…` : t, 12, 50);
    oled.needsUpdate = true; oledMesh.material.map = oled; oledMesh.material.needsUpdate = true;
  }

  // The film being played, behind one interface:
  //  · 'html': a <video> drawn onto the curved screen as a texture
  //  · 'yt':   a YouTube player (an iframe can't be a WebGL texture), laid over the screen with CSS3DRenderer
  let player = null, vtex = null, muted = false; // muted: the viewer's choice, kept across films
  let volume = 1; // 0..1, also kept across films
  let css = null, ytK = 0; // CSS3D layer (made on first YouTube film) · YouTube picture fade
  function unloadVideo() {
    if (!player) return;
    player.destroy();
    vtex?.dispose(); textures.delete(vtex); player = null; vtex = null;
  }
  function htmlPlayer(film) {
    const v = document.createElement('video');
    if (crossOrigin(film.video_url)) v.crossOrigin = 'anonymous';
    v.playsInline = true; v.setAttribute('playsinline', ''); v.preload = 'auto'; v.muted = muted; v.volume = volume;
    v.src = film.video_url;
    const p = {
      kind: 'html', el: v,
      get paused() { return v.paused; }, get time() { return v.currentTime || 0; }, get duration() { return v.duration || 0; },
      get muted() { return v.muted; }, get loading() { return v.readyState < 3 && !v.paused; },
      get hasFrame() { return v.readyState >= 2; }, get silent() { return isSilent(v); },
      play() {
        // sound refused (no user gesture yet): play this film muted, but keep the viewer's choice for the next one
        v.play().catch(() => { if (player !== p) return; v.muted = true; v.play().catch(() => {}); report(true); });
      },
      pause() { v.pause(); }, setMuted(m) { v.muted = m; }, setVolume(x) { v.volume = x; }, seek(t) { v.currentTime = t; },
      destroy() { v.pause(); v.removeAttribute('src'); v.load(); },
    };
    v.addEventListener('ended', () => { if (player === p) on.ended?.(); });
    v.addEventListener('error', () => { if (player !== p) return; stop(); on.videoError?.(film); });
    ['play', 'pause', 'waiting', 'playing', 'loadedmetadata'].forEach(ev => v.addEventListener(ev, () => { if (player === p) report(true); }));
    vtex = track(new THREE.VideoTexture(v)); vtex.colorSpace = THREE.SRGBColorSpace;
    return p;
  }
  function ensureCss() {
    if (css) return;
    css = new CSS3DRenderer();
    css.setSize(window.innerWidth, window.innerHeight);
    Object.assign(css.domElement.style, { position: 'fixed', left: '0', top: '0', pointerEvents: 'none' });
    css.domElement.className = 'vdt-css3d';
    canvas.parentNode.insertBefore(css.domElement, canvas.nextSibling); // under the page's overlays
  }
  function ytPlayer(film, id) {
    ensureCss();
    // a flat panel across the screen's chord, so its corners meet the curved screen's corners
    const PX = 100, chord = 2 * SCR.R * Math.sin(SCR.half);
    const wrap = document.createElement('div');
    Object.assign(wrap.style, { width: `${Math.round(chord * PX)}px`, height: `${Math.round(SCR.H * PX)}px`, background: '#000', pointerEvents: 'none', opacity: '0', overflow: 'hidden' });
    // The player is taller than the screen and clipped: YouTube's title bar (top) and share / "More videos" / logo bar
    // (bottom) sit in the letterbox strips outside the screen. A 16:9 or wider picture still fits whole inside.
    const CROP = 140;
    const box = document.createElement('div');
    Object.assign(box.style, { position: 'absolute', left: '0', right: '0', top: `${-CROP}px`, bottom: `${-CROP}px` });
    const holder = document.createElement('div'); box.appendChild(holder); wrap.appendChild(box);
    const obj = new CSS3DObject(wrap); obj.position.set(0, SCR.y, edgeZ); obj.scale.setScalar(1 / PX); scene.add(obj);
    // CSS3DObject turns pointer events back on; keep the mouse out of YouTube's iframe, or hovering brings up its
    // title / share / "More videos" / logo overlay. Our own bar and keys drive the player.
    wrap.style.pointerEvents = 'none';
    let yt = null, state = -1, dur = 0, want = true, mute = muted, dead = false, started = false, guard = 0;
    const p = {
      kind: 'yt', el: wrap,
      get paused() { return !want; }, get time() { return yt?.getCurrentTime?.() || 0; },
      get duration() { return dur || yt?.getDuration?.() || 0; }, get muted() { return mute; },
      get loading() { return want && state !== 1 && state !== 2; }, get hasFrame() { return started; }, get silent() { return false; },
      // actually playing (or briefly buffering): YouTube's pause / end screens never show, the title card does
      get live() { return started && want && (state === 1 || state === 3); },
      play() { want = true; yt?.playVideo?.(); report(true); },
      pause() { want = false; yt?.pauseVideo?.(); report(true); },
      setMuted(m) { mute = m; if (yt?.mute) { if (m) yt.mute(); else yt.unMute(); } },
      setVolume(x) { yt?.setVolume?.(Math.round(x * 100)); },
      seek(t) { yt?.seekTo?.(t, true); },
      destroy() { dead = true; clearTimeout(guard); try { yt?.destroy?.(); } catch { /* already gone */ } scene.remove(obj); wrap.remove(); },
    };
    const fail = () => { if (player !== p) return; stop(); on.videoError?.(film); };
    loadYouTubeApi().then(YT => {
      if (dead) return;
      yt = new YT.Player(holder, {
        width: '100%', height: '100%', videoId: id,
        playerVars: { autoplay: 1, controls: 0, disablekb: 1, fs: 0, rel: 0, playsinline: 1, iv_load_policy: 3, modestbranding: 1, origin: window.location.origin },
        events: {
          onReady: () => {
            if (dead) return;
            const f = yt.getIframe?.(); if (f) { f.style.pointerEvents = 'none'; f.tabIndex = -1; }
            if (mute) yt.mute(); else yt.unMute();
            yt.setVolume?.(Math.round(volume * 100));
            if (want) yt.playVideo();
            // if the browser refused sound, YouTube just doesn't start: try again muted (the Sound on button undoes it)
            guard = setTimeout(() => { if (!dead && want && state !== 1 && state !== 3) { mute = true; yt.mute(); yt.playVideo(); report(true); } }, 2500);
            report(true);
          },
          onStateChange: e => {
            if (dead) return;
            state = e.data;
            if (state === 1) { started = true; dur = yt.getDuration() || dur; }
            if (state === 0 && player === p) on.ended?.();
            report(true);
          },
          onError: fail,
        },
      });
    }).catch(fail);
    return p;
  }
  function loadVideo(film) {
    unloadVideo();
    const id = youTubeId(film.video_url);
    player = id ? ytPlayer(film, id) : htmlPlayer(film);
    return player;
  }

  /* ---------------- state ---------------- */
  let mode = 'remote'; // 'remote' | 'playing'
  let playK = 0; // 0: house lights up, remote raised · 1: lights down, film on
  let screenK = 1; // brightness of the screen while swapping cards
  let swapTo = -1; // a card swap in progress (fade out, swap, fade in)
  let intro = REDUCED ? 1 : 0, remoteIn = REDUCED ? 1 : 0;
  let hover = null, irT = 0;
  const lum = new THREE.Color(1, .95, .9); // what the screen throws back onto the room

  // true once we can tell the file has no audio track at all (nothing to unmute)
  function isSilent(v) {
    if (!v || v.readyState < 2) return false;
    if (v.mozHasAudio === false) return true;
    if (v.audioTracks && v.audioTracks.length === 0) return true;
    return !v.muted && v.currentTime > 1.5 && v.webkitAudioDecodedByteCount === 0;
  }
  function report(force) {
    const p = player;
    const s = { mode, index, paused: p ? p.paused : true, time: p?.time || 0, duration: p?.duration || 0, muted: p ? p.muted : muted, volume, silent: !!p?.silent, loading: !!p?.loading };
    if (force || mode === 'playing') on.state?.(s);
  }
  function pressFx(action) {
    const b = buttons.find(x => x.action === action); if (b) b.press = 1;
    irT = .25;
    if (b) thumbAim.copy(b.g.position).add(new V3(0, .012, .008));
  }
  function select(i, { keepPlaying = false } = {}) {
    if (!list.length) return;
    index = (i + list.length) % list.length;
    refreshOled();
    on.select?.(index);
    if (keepPlaying && mode === 'playing') {
      // the old film's picture (or card) must not linger: show this film's card until its own picture arrives
      swapTo = -1; screenMat.map = card(index); screenMat.needsUpdate = true;
      startFilm(); return;
    }
    swapTo = index;
    report(true);
  }
  function startFilm() {
    const film = list[index]; if (!film?.video_url) return;
    const p = loadVideo(film);
    mode = 'playing';
    p.play();
    report(true);
  }
  function stop() {
    unloadVideo(); mode = 'remote'; swapTo = index; report(true);
  }

  /* ---------------- input: the remote's buttons ---------------- */
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  const pickables = buttons.flatMap(b => [b.cap, ...b.g.children]);
  function pickButton(x, y) {
    if (mode !== 'remote' || remoteIn < .9 || playK > .1) return null;
    ndc.set(x / window.innerWidth * 2 - 1, -(y / window.innerHeight * 2 - 1));
    ray.setFromCamera(ndc, cam);
    const h = ray.intersectObjects(pickables, false)[0];
    return h ? h.object.userData.action : null;
  }
  function pickScreen(x, y) {
    ndc.set(x / window.innerWidth * 2 - 1, -(y / window.innerHeight * 2 - 1));
    ray.setFromCamera(ndc, cam);
    return ray.intersectObject(screen, false).length > 0;
  }
  const mouse = { x: 0, y: 0, sx: 0, sy: 0 };
  listen(window, 'pointermove', e => {
    mouse.x = e.clientX / window.innerWidth * 2 - 1; mouse.y = -(e.clientY / window.innerHeight * 2 - 1);
    hover = pickButton(e.clientX, e.clientY);
    canvas.style.cursor = hover || (mode === 'remote' && pickScreen(e.clientX, e.clientY)) ? 'pointer' : '';
  });
  listen(canvas, 'click', e => {
    const a = pickButton(e.clientX, e.clientY);
    if (a) return api[a]();
    if (mode === 'remote' && pickScreen(e.clientX, e.clientY)) return api.play();
    if (mode === 'playing') api.toggle();
  });

  /* ---------------- resize ---------------- */
  // tan of the half-angle from the seat to the screen's side edges, with a little margin. On narrow (portrait)
  // windows the vertical FOV widens until the horizontal one takes the whole screen in; the old fixed ramp
  // (50 + (1 - aspect) * 34) left a phone at ~35 deg across and cut the title card off at the sides.
  const SCREEN_FIT_TAN = (SCR.R * Math.sin(SCR.half)) / (EYE.z - (SCR.cz - SCR.R * Math.cos(SCR.half))) * 1.06;
  function resize() {
    const w = window.innerWidth, h = window.innerHeight;
    renderer.setSize(w, h, false); composer.setSize(w, h); css?.setSize(w, h);
    cam.aspect = w / h;
    const fitFov = THREE.MathUtils.radToDeg(2 * Math.atan(SCREEN_FIT_TAN / cam.aspect));
    cam.fov = clamp(fitFov, 50, 90); // landscape stays at 50
    cam.updateProjectionMatrix();
    placeRemote();
  }
  listen(window, 'resize', resize);
  resize();

  /* ---------------- frame loop ---------------- */
  const sample = document.createElement('canvas'); sample.width = sample.height = 6;
  const sctx = sample.getContext('2d', { willReadFrequently: true });
  const camFrom = new V3(4.8, rowY(ROWS + 1) + 1.9, rowZ(ROWS + 1) + 2.5); // walking in down the aisle
  const look = new V3(), lookAt = new V3(0, SCR.y - .4, SCR.z);
  const tmpQ = new THREE.Quaternion(), tmpV = new V3(), FWD = new V3(0, 0, -1);
  let frame = 0, last = performance.now(), T = 0, raf = 0, reportT = 0;
  function tick() {
    raf = requestAnimationFrame(tick);
    const now = performance.now(), dt = Math.min(.05, (now - last) / 1000); last = now; T += dt; frame++;
    mouse.sx = damp(mouse.sx, mouse.x, 3, dt); mouse.sy = damp(mouse.sy, mouse.y, 3, dt);

    // the walk in, then the remote comes up into view
    if (intro < 1) intro = Math.min(1, intro + dt / 3.2);
    if (intro > .72 && remoteIn < 1) remoteIn = Math.min(1, remoteIn + dt / 1.1);
    const k = easeIO(intro);
    cam.position.lerpVectors(camFrom, EYE, k);
    cam.position.y += Math.sin(k * Math.PI * 5) * .03 * (1 - k); // footsteps
    look.copy(lookAt); look.x += mouse.sx * 1.6 * k; look.y += mouse.sy * 1.1 * k;
    cam.lookAt(look);

    // remote vs film
    playK = damp(playK, mode === 'playing' ? 1 : 0, mode === 'playing' ? 1.6 : 2.4, dt);
    const down = clamp(Math.max(1 - easeIO(remoteIn), easeIO(playK * 1.3)));
    remote.visible = down < .995;
    const sway = REDUCED ? 0 : 1;
    remote.position.set(remoteX + Math.sin(T * .7) * .0015 * sway, REMOTE_UP.y - down * .26 + Math.sin(T * 1.1) * .0018 * sway, REMOTE_UP.z);
    remote.rotation.set(REMOTE_UP.rx - down * .7, REMOTE_UP.ry + Math.sin(T * .5) * .01 * sway, REMOTE_UP.rz + down * .25);

    // buttons: hover glow, press travel, IR flash, thumb follows
    buttons.forEach(b => {
      b.press = Math.max(0, b.press - dt * 4.5);
      const hv = hover === b.action ? 1 : 0;
      b.g.position.y = .0092 - Math.sin(b.press * Math.PI) * .0022;
      b.capMat.emissive.copy(b.base).multiplyScalar(.15 + hv * .55);
      b.icoMat.color.setScalar(1 + hv * .6 + b.press * .8);
    });
    irT = Math.max(0, irT - dt); irMat.color.setRGB(.15 + irT * 8, .03, .03);
    if (!buttons.some(b => b.press > .05)) thumbAim.lerp(hover ? buttons.find(b => b.action === hover).g.position.clone().add(new V3(.004, .02, .012)) : THUMB_REST, 1 - Math.exp(-6 * dt));
    tmpV.copy(thumbAim).sub(thumbPivot).normalize();
    tmpQ.setFromUnitVectors(FWD, tmpV); thumb.quaternion.slerp(tmpQ, 1 - Math.exp(-14 * dt));

    // the screen: title cards while choosing (cross-faded through black), the film once playing
    if (swapTo >= 0) {
      screenK = Math.max(0, screenK - dt * 5);
      if (screenK === 0) { screenMat.map = card(swapTo); screenMat.needsUpdate = true; swapTo = -1; }
    } else screenK = Math.min(1, screenK + dt * 3);
    if (mode === 'playing' && vtex && player?.hasFrame && screenMat.map !== vtex) { screenMat.map = vtex; screenMat.needsUpdate = true; }
    if (!screenMat.map && list.length) { screenMat.map = card(index); screenMat.needsUpdate = true; }
    // a YouTube film: fade its panel in over the screen once it has a picture, the screen behind goes dark
    const ytOn = mode === 'playing' && player?.kind === 'yt' && player.live;
    ytK = ytOn ? damp(ytK, 1, 4, dt) : 0; // fades in, but hides at once (before YouTube draws its pause overlay)
    if (player?.kind === 'yt') player.el.style.opacity = ytK.toFixed(3);
    const idleDim = mode === 'playing' ? 1 : .82;
    screenMat.color.setScalar(screenK * idleDim * (list.length ? 1 : .2) * (1 - ytK * .96));
    const filmOn = mode === 'playing' && (screenMat.map === vtex || ytOn);

    // average screen colour, a few times a second, so the film lights the room
    if (ytOn) lum.setRGB(.55 + Math.sin(T * .9) * .12, .5 + Math.sin(T * 1.3 + 1) * .08, .58 + Math.sin(T * .6 + 2) * .12); // can't read YouTube's pixels: a gentle drift
    else if (frame % 8 === 0 && screenMat.map) {
      try {
        const vid = player?.kind === 'html' ? player.el : null;
        const src = screenMat.map === vtex ? vid : screenMat.map.userData.canvas;
        if (src && (src !== vid || vid.readyState >= 2)) {
          sctx.drawImage(src, 0, 0, 6, 6);
          const d = sctx.getImageData(0, 0, 6, 6).data; let r = 0, g = 0, b = 0;
          for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
          const n = d.length / 4 * 255; lum.setRGB(r / n, g / n, b / n);
        }
      } catch { lum.setRGB(.6, .6, .65); }
    }
    const house = lerp(1, .04, playK);
    hemi.intensity = .05 + house * .5;
    downs.forEach(s => { s.intensity = house * 260; });
    M.sconce.color.setRGB(1, .85, .63).multiplyScalar(.12 + house * 1.5);
    stars.opacity = .25 + house * .6;
    screenLight.color.copy(lum); screenLight.intensity = (90 + playK * 160) * screenK * (.4 + lum.r + lum.g + lum.b);
    handLight.intensity = (1 - down) * .9;
    beamU.uOp.value = beamU.uOp.value + ((filmOn ? 1 : 0) * (.6 + (lum.r + lum.g + lum.b) * .3) - beamU.uOp.value) * (1 - Math.exp(-3 * dt));
    dustU.uOp.value = beamU.uOp.value; beamU.uT.value = dustU.uT.value = T;
    if (bloom) bloom.strength = .32 + playK * .2;

    reportT += dt; if (reportT > .25) { reportT = 0; report(); }
    composer.render(dt);
    if (css && (player?.kind === 'yt' || ytK > .001)) css.render(scene, cam);
  }

  // first card + OLED once the fonts are in (canvas text needs them loaded)
  Promise.resolve(fontsReady).then(() => Promise.all(['500 30px "Rethink Sans"', '500 112px "Rethink Sans"', 'italic 64px "Rethink Sans"', '300 32px "Rethink Sans"']
    .map(f => document.fonts?.load(f).catch(() => {})))).finally(() => {
    if (disposed) return;
    cards.forEach((t, f) => drawCard(f, list.indexOf(f)));
    refreshOled();
    labels.forEach(redraw); redraw(logo); // relabel in the loaded fonts
    on.ready?.();
  });
  refreshOled();
  tick();
  if (debug) window.__theatre = { scene, cam, renderer, composer, screenMat, remote, get player() { return player; }, get state() { return { mode, playK, screenK, intro, remoteIn, index }; } };
  cleanups.push(() => { if (window.__theatre?.scene === scene) delete window.__theatre; });

  /* ---------------- API ---------------- */
  const api = {
    get index() { return index; },
    get mode() { return mode; },
    prev() { pressFx('prev'); select(index - 1, { keepPlaying: true }); },
    next() { pressFx('next'); select(index + 1, { keepPlaying: true }); },
    play() {
      if (!list.length) return;
      if (mode === 'playing') { if (player?.paused) player.play(); return; }
      pressFx('play'); startFilm();
    },
    pause() { player?.pause(); },
    toggle() { if (!player) return; if (player.paused) player.play(); else player.pause(); },
    stop() { if (mode === 'playing') stop(); },
    select(i) { select(i); },
    setMuted(v) { muted = !!v; player?.setMuted(muted); report(true); },
    // turning the volume up from silence also unmutes
    setVolume(v) {
      volume = Math.round(clamp(Number(v) || 0) * 10) / 10;
      player?.setVolume(volume);
      if (volume > 0 && (muted || player?.muted)) { muted = false; player?.setMuted(false); }
      report(true);
    },
    seek(f) { if (player?.duration) player.seek(clamp(f) * player.duration); },
    setFilms(next, i = 0) {
      unloadVideo(); mode = 'remote';
      cards.forEach(t => { t.dispose(); textures.delete(t); }); cards.clear(); art.clear();
      list = next.slice(); index = clamp(i | 0, 0, Math.max(0, list.length - 1));
      screenMat.map = null; screenMat.needsUpdate = true; refreshOled(); report(true);
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      unloadVideo();
      css?.domElement.remove();
      cleanups.forEach(f => f());
      scene.traverse(o => {
        o.geometry?.dispose();
        (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => m?.dispose());
      });
      textures.forEach(t => t.dispose());
      target.dispose(); composer.dispose?.(); renderer.dispose();
    },
  };
  return api;
}
