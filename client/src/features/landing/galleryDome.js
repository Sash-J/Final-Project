// 06 Gallery: a domed rotunda you can walk round in first person. One ring of behind-the-scenes frames hangs at eye
// level, each under its own cone of light from a rail in the ceiling, with a small glass label beside it. Scroll walks
// the curve; clicking a frame flies up to it (the overlay shows its card). Four frames (picked at random on every visit)
// carry one digit each of the code for the vault set into the wall; the digit only shows up close. The Studio has its
// own door at the end of the walk.
// Built by buildingScene.js, which passes in its scene helpers (ctx) so the room matches every other one.
import * as THREE from 'three';

// bundled stills (under imgBase), used when the showcase has no BTS images or can't be reached
export const GALLERY_FALLBACK = [
  ['screens-crowd', 'Screens and crowd'], ['fog-stage', 'Fog on the stage'], ['robot-arms', 'Robot arms'],
  ['green-corridor', 'The green corridor'], ['ring-light', 'Ring light'], ['rotunda-oculus', 'Under the oculus'],
  ['monolith-stairs', 'Monolith stairs'], ['hand-startrails', 'Star trails'], ['kneeling-oculus', 'Kneeling figure'],
  // (light studies: stand-ins until there are more real set stills)
  ['laser-grid', 'Laser grid'], ['light-portal', 'The light portal'], ['led-tunnel', 'LED tunnel'],
  ['neon-rain', 'Rain bar'], ['drone-light', 'Drone light'], ['mirror-hall', 'Hall of mirrors'],
  ['smoke-dancer', 'Dancer in smoke'], ['desert-monolith', 'Desert monolith'], ['camera-crane', 'Camera crane'],
  ['video-village', 'Video village'], ['hologram-take', 'Hologram take'],
];
export const GALLERY_MAX = 20; // frames on the wall
const GALLERY_MIN = 20;         // topped up with bundled stills below this

const R = 13;          // rotunda radius
const CZ = -3;         // its centre (the walkway runs along z = 0, in front of it)
const HS = 7;          // height of the wall (the dome springs from here)
const DOME = 5;        // dome rise above the wall
const OC = 2.4;        // oculus radius
const TH0 = Math.asin(OC / R);
const FY = 1.95;       // frame centre height (eye level)
const FW = 1.75, FH = 1.25; // smallest frame box (each is fitted to its image inside it; wider spacing grows it)
const FW_MAX = 2.3;
// the room is a full circle with one doorway at the front (a = 0, facing the walkway). The walk runs all the way
// round, from just left of the doorway (A0) round the back to just right of it (A1)
// (three.js cylinder convention: x = sin a, z = cos a; a = PI is the back of the room)
const DOOR = .2;       // half-angle of the doorway
const A0 = Math.PI * 2 - .4, A1 = .4;
// the front half of the wall (and what hangs on it) only exists while the camera is inside the circle: from the
// walkway it would block the view in (its faces point inward, but frames and fittings don't)
const isFront = a => Math.cos(a) > 0;
const BOOT = 1.2;      // seconds of the plan loader on the first walk of a visit (longer while images still load)
const BOOT_MAX = 6;
const INTRO_KEY = 'vdv-gallery-lit';
const RC = R - 5.6;    // the walking camera's distance from the centre
export const WALK_FOV = 52; // a wider lens on the walk, so the curve of the wall and the light rail read
const CODE_LEN = 4;
// the vault's card view fits this box (local to the vault: its keypad, left, to the door's right edge; floor to plaque)
const VAULT_BOX = { w: 3.8, h: 3.3, x: -.34, y: 1.95 };
// ...and the Studio door's card view fits its door, frame and ON AIR lamp
const STUDIO_BOX = { w: 2.8, h: 3.8, x: 0, y: 1.8 };
const CORNERS = ['tl', 'tr', 'bl', 'br'];

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const damp = (a, b, l, dt) => lerp(a, b, 1 - Math.exp(-l * dt));
const easeIO = t => { t = clamp(t); return t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const now = () => performance.now() / 1000;

// turn a geometry inside out (normals and winding), so a cylinder / sphere is lit and drawn from inside
function inward(g) {
  const idx = g.index.array;
  for (let i = 0; i < idx.length; i += 3) { const b = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = b; }
  const n = g.attributes.normal.array;
  for (let i = 0; i < n.length; i++) n[i] = -n[i];
  return g;
}

export function buildGalleryDome(ctx) {
  const { scene, camera, zone, M, boxE, glow, shaft, spot, point, skyDisc, ceilingWithHole, vhsBoard, sign,
    hits, screens, signs, shaftMats, imgBase, texLoader, reducedMotion = false, plain = false, snap, on = {} } = ctx;
  // (snap: the next camera move is a cut, not a glide)
  // (plain: no GPU, so the walk skips its entrance intro)
  const cx = zone.cx, H = zone.H;
  const wallPt = (a, r, y = 0, v = new THREE.Vector3()) => v.set(cx + r * Math.sin(a), y, CZ + r * Math.cos(a));
  // place an object on the wall at angle a, r from the centre, facing into the room
  const onWall = (o, a, r) => { wallPt(a, r, o.position.y, o.position); o.rotation.y = a + Math.PI; return o; };
  const add = (geo, mat, parent = scene) => { const m = new THREE.Mesh(geo, mat); m.receiveShadow = true; parent.add(m); return m; };
  // a flat ring on the floor running round the back of the rotunda only (wall angles PI/2 - e .. 3PI/2 + e)
  // (RingGeometry's theta t lands at wall angle a = t + PI/2 once it is laid flat)
  const floorArc = (r0, r1, e = .07) => new THREE.RingGeometry(r0, r1, 200, 1, -e, Math.PI + 2 * e).rotateX(-Math.PI / 2);
  // ...and the same between any two wall angles a0 < a1
  const floorArcA = (r0, r1, a0, a1) => new THREE.RingGeometry(r0, r1, Math.max(24, Math.round((a1 - a0) * 64)), 1, a0 - Math.PI / 2, a1 - a0).rotateX(-Math.PI / 2);
  // a thin tube along the wall from angle a0 to a1, r from the centre, at height y (world coordinates)
  const arcTube = (r, y, a0, a1, rad, mat, parent) => {
    const N = Math.max(8, Math.round((a1 - a0) * 40)), pts = [];
    for (let k = 0; k <= N; k++) pts.push(wallPt(lerp(a0, a1, k / N), r, y, new THREE.Vector3()));
    return add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), N * 2, rad, 6), mat, parent);
  };
  // the front half of the room (see isFront): shown only while the camera is inside the circle
  const front = new THREE.Group(); front.visible = false; scene.add(front);

  /* ---- the shell: curved wall, dome with an oculus, the slab above it, jambs either side of the opening ---- */
  ceilingWithHole(zone, h => h.absarc(0, -CZ, OC + .05, 0, Math.PI * 2, true));
  const ext = .07; // the back wall wraps a little past the half circle, back to the jambs
  add(inward(new THREE.CylinderGeometry(R, R, HS, 160, 1, true, Math.PI / 2 - ext, Math.PI + 2 * ext)), M.wall).position.set(cx, HS / 2, CZ);
  // the front wall, either side of the doorway, and the wall over it (the doorway is DOOR_H high)
  const DOOR_H = 3.6, frontLen = Math.PI / 2 - ext + .01 - DOOR;
  add(inward(new THREE.CylinderGeometry(R, R, HS, 48, 1, true, DOOR, frontLen)), M.wall, front).position.set(cx, HS / 2, CZ);
  add(inward(new THREE.CylinderGeometry(R, R, HS, 48, 1, true, Math.PI * 2 - DOOR - frontLen, frontLen)), M.wall, front).position.set(cx, HS / 2, CZ);
  add(inward(new THREE.CylinderGeometry(R, R, HS - DOOR_H, 16, 1, true, -DOOR, 2 * DOOR)), M.wall, front).position.set(cx, (HS + DOOR_H) / 2, CZ);
  // the doorway: dark jambs with a cool light strip down each inner edge and along the lintel
  {
    const strip = glow(.7, .95, 1.2);
    [-DOOR, DOOR].forEach(a => {
      const j = onWall(new THREE.Group(), a, R - .2); j.position.y = 0; front.add(j);
      // (local +x runs along the wall toward smaller angles, so toward the opening for a = +DOOR, away for -DOOR;
      // local +z points into the room)
      const s = Math.sign(a);
      add(new THREE.BoxGeometry(.36, DOOR_H + .2, .7), M.dark, j).position.set(-s * .12, (DOOR_H + .2) / 2, 0);
      add(new THREE.BoxGeometry(.03, DOOR_H, .03), strip, j).position.set(s * .07, DOOR_H / 2, .36);
    });
    arcTube(R - .4, DOOR_H + .02, -DOOR + .02, DOOR - .02, .02, strip, front);
  }
  const domeG = inward(new THREE.SphereGeometry(R, 160, 28, 0, Math.PI * 2, TH0, Math.PI / 2 - TH0));
  domeG.scale(1, DOME / R, 1);
  add(domeG, M.ceil).position.set(cx, HS, CZ);
  const jz = CZ + R * Math.sin(ext) + .1, jx = R * Math.cos(ext) - .05;
  // (seen from the walkway only: from inside, the closed front wall takes over and they would poke through it)
  const jambs = [boxE(cx - 14.2, cx - jx, 0, H + .8, jz - 1, jz, M.dark), boxE(cx + jx, cx + 14.2, 0, H + .8, jz - 1, jz, M.dark)];

  /* ---- the way in: a tinted glass front across the opening, with a sliding door in the middle. Click the door
     and it parts, the camera walks up to it and through (a short fade), and the walk starts inside ---- */
  const FZ = jz - .5;            // the glass line
  const DW = 1.5, DH = 3.4;      // the door: half-width and height of its opening
  const facade = new THREE.Group(); scene.add(facade);
  {
    const glass = new THREE.MeshStandardMaterial({ color: 0x9cc2e4, metalness: .9, roughness: .06, transparent: true, opacity: .09, depthWrite: false });
    const pane = (x0, x1, y0, y1) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, y1 - y0), glass);
      m.position.set(cx + (x0 + x1) / 2, (y0 + y1) / 2, FZ); m.renderOrder = 2; facade.add(m);
    };
    const e = DW + .14; // (the door frame's outer edge)
    pane(-jx, -e, 0, H); pane(e, jx, 0, H); pane(-e, e, DH + .3, H);
    // mullions, a transom at door height and a light line along the sill
    const mull = (x, w = .07) => add(new THREE.BoxGeometry(w, H, .1), M.black, facade).position.set(cx + x, H / 2, FZ);
    [4.6, 7.4, 10.2].forEach(x => { mull(x); mull(-x); });
    add(new THREE.BoxGeometry(2 * jx, .08, .1), M.black, facade).position.set(cx, DH + .3, FZ);
    add(new THREE.BoxGeometry(2 * jx, .02, .02), glow(.7, .95, 1.2), facade).position.set(cx, .02, FZ + .08);
    // the door frame: dark posts and header, a cool light strip round the opening
    const strip = glow(.8, 1.05, 1.3);
    [-1, 1].forEach(s => {
      add(new THREE.BoxGeometry(.28, DH + .3, .36), M.dark, facade).position.set(cx + s * e, (DH + .3) / 2, FZ);
      add(new THREE.BoxGeometry(.025, DH, .025), strip, facade).position.set(cx + s * (DW + .02), DH / 2, FZ + .19);
    });
    add(new THREE.BoxGeometry(2 * e + .28, .3, .36), M.dark, facade).position.set(cx, DH + .15, FZ);
    add(new THREE.BoxGeometry(2 * DW + .04, .025, .025), strip, facade).position.set(cx, DH - .01, FZ + .19);
    // its label, on the header (the room's own GALLERY board hangs behind, right above it from the walkway)
    const word = sign(['ENTER THE GALLERY'], { font: '500 40px "IBM Plex Mono"', k: .0032, color: '#ffd9a0', op: .85, ls: '6px' });
    facade.add(word); word.position.set(cx, DH + .15, FZ + .19);
  }
  // the two leaves: they slide apart behind the fixed glass
  const doorMat = new THREE.MeshStandardMaterial({ color: 0x15171b, metalness: .75, roughness: .3 });
  const SEAM = new THREE.Color(.8, 1.05, 1.3), seamMat = glow(SEAM.r, SEAM.g, SEAM.b);
  const leaves = [-1, 1].map(s => {
    const g = new THREE.Group(); g.position.set(cx + s * DW / 2, 0, FZ - .08); facade.add(g);
    const slab = add(new THREE.BoxGeometry(DW, DH, .08), doorMat, g); slab.position.y = DH / 2;
    add(new THREE.BoxGeometry(.02, DH - .3, .02), seamMat, g).position.set(-s * (DW / 2 - .05), DH / 2, .05); // meeting edge
    add(new THREE.BoxGeometry(.5, .02, .02), seamMat, g).position.set(-s * (DW / 2 - .35), 1.15, .05);          // handle light
    slab.userData = { kind: 'gdoor', label: 'Enter the gallery' }; hits.push(slab);
    return { g, s, slab };
  });
  const DOOR_S = { k: 0 }; // how far open the door is (0 closed … 1 open)
  const doorLed = glow(1.6, .3, .2);
  add(new THREE.SphereGeometry(.04, 12, 8), doorLed, facade).position.set(cx, DH + .3, FZ + .2);
  // ribs running up the dome to the oculus
  for (let i = 0; i < 20; i++) {
    const lam = i / 20 * Math.PI * 2, pts = [];
    for (let k = 0; k <= 16; k++) {
      const ph = Math.PI / 2 - k / 16 * (Math.PI / 2 - TH0), rr = (R - .06) * Math.sin(ph);
      pts.push(new THREE.Vector3(cx + rr * Math.sin(lam), HS + (DOME - .04) * Math.cos(ph), CZ + rr * Math.cos(lam)));
    }
    add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 32, .07, 6), M.dark);
  }
  const ring = (r, tube, y, mat, seg = 200) => { const m = add(new THREE.TorusGeometry(r, tube, 8, seg), mat); m.rotation.x = Math.PI / 2; m.position.set(cx, y, CZ); return m; };
  ring(R - .08, .1, HS, M.dark);                         // springline
  ring(R - .22, .025, HS - .16, glow(1.3, 1.2, 1.05));  // warm cove under it
  // the light line where the wall meets the floor (cool, like the emitters), and its glow on the floor; both run
  // only along the wall (arc from a = PI/2 - ext round the back to 3PI/2 + ext), not across the open front
  {
    const g = new THREE.TorusGeometry(R - .06, .035, 8, 200, Math.PI + 2 * ext);
    g.rotateZ(-Math.PI - ext); g.rotateX(Math.PI / 2);
    const baseLine = add(g, glow(.7, .9, 1.15)); baseLine.position.set(cx, .05, CZ);
    // (and round the front, either side of the doorway)
    arcTube(R - .06, .05, DOOR, Math.PI / 2 - ext, .035, baseLine.material, front);
    arcTube(R - .06, .05, Math.PI * 1.5 + ext, Math.PI * 2 - DOOR, .035, baseLine.material, front);
  }
  {
    const mat = new THREE.ShaderMaterial({
      uniforms: { uR0: { value: R - 1.6 }, uR1: { value: R - .05 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
      vertexShader: `varying vec3 vP; void main(){ vP=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
      fragmentShader: `uniform float uR0,uR1; varying vec3 vP;
        void main(){ float t=(length(vP.xz)-uR0)/(uR1-uR0); gl_FragColor=vec4(vec3(.35,.5,.7)*pow(clamp(t,0.,1.),6.)*.28,1.); }`,
    });
    const m = new THREE.Mesh(floorArc(R - 1.6, R - .05), mat);
    m.position.set(cx, .01, CZ); scene.add(m);
    [[DOOR, Math.PI / 2 - ext], [Math.PI * 1.5 + ext, Math.PI * 2 - DOOR]].forEach(([a0, a1]) => {
      const f = new THREE.Mesh(floorArcA(R - 1.6, R - .05, a0, a1), mat); f.position.set(cx, .01, CZ); front.add(f);
    });
  }
  ring(OC, .09, HS + DOME * Math.cos(TH0), M.metal, 64);
  // daylight through the oculus: a pale disc above it, a soft shaft and a spot on the floor medallion
  skyDisc(cx, H + 1.4, CZ, OC + .1, OC + .1, 1.2);
  shaft(cx, 0, HS + DOME * Math.cos(TH0), CZ, 1, 1.3, OC * .95, OC * .95, 0xe9eeff, .05);
  spot(cx, H + 4, CZ, cx, 0, CZ, 650, .3, 0xf1f4ff, .6);
  point(cx, 4.2, CZ - 4, 16, 0xfff1dc, 18);
  // floor: an inlaid ring tracing the walk and a medallion under the oculus
  const floorMat = new THREE.MeshStandardMaterial({ color: 0x18181a, roughness: .35, metalness: .6 });
  const inlay = (geo, parent = scene) => { const m = add(geo, floorMat, parent); m.position.set(cx, .008, CZ); };
  inlay(floorArc(RC - .05, RC + .05, .25)); // (the line of the walk: round the back, and the front while inside)
  inlay(floorArcA(RC - .05, RC + .05, Math.PI * 1.5 + .25, Math.PI * 2.5 - .25), front);
  inlay(new THREE.RingGeometry(2.3, 2.4, 96).rotateX(-Math.PI / 2)); inlay(new THREE.RingGeometry(2.7, 2.74, 96).rotateX(-Math.PI / 2));
  // the light rail: a ring hung just inside the wall top
  const railR = R - 1.25, railY = HS - .35;
  ring(railR, .045, railY, M.black);
  // the room's board, at the back above the light cones (z: nudged forward so its ends clear the curve)
  vhsBoard(cx, 6.3, CZ - R + .35, 'GALLERY', 'VDV · GALLERY');

  /* ---- light cones: an additive wash on the wall above each stop, as if from an emitter on the rail ---- */
  const poolMat = new THREE.ShaderMaterial({
    uniforms: { uC: { value: new THREE.Color(.95, 1, 1.08) }, uS: { value: .5 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    // a downlight close to the wall: a soft arch-shaped pool with a brighter rim, fading slowly down to the frame
    fragmentShader: `uniform vec3 uC; uniform float uS; varying vec2 vUv;
      void main(){
        vec2 p=vec2((vUv.x-.5)*3.,(vUv.y-1.)*4.6);              // metres from the plane's top centre
        float d=(-2.05-.75*p.x*p.x)-p.y;                        // distance below the arch-shaped top edge (~1.3 m over the frame)
        float inside=smoothstep(-.1,.3,d);
        float rim=exp(-d*d*14.)*step(-.3,d);
        float body=exp(-max(d,0.)*1.05);
        float beam=exp(-p.x*p.x*30.)*smoothstep(-2.2,-.1,p.y)*.1*step(d,0.); // faint beam down from the emitter
        float side=exp(-p.x*p.x*1.8)*smoothstep(1.5,1.,abs(p.x));
        float bottom=smoothstep(-4.6,-3.2,p.y);
        gl_FragColor=vec4(uC*((inside*body*.45+rim*.22)*side*bottom+beam)*uS,1.); }`,
  });
  const headMat = new THREE.MeshStandardMaterial({ color: 0x0c0c0e, metalness: .7, roughness: .35 });
  const LENS = new THREE.Color(1.6, 1.7, 1.85);
  // every stop's light is its own (pool and lens), so the entrance intro can switch them on one by one
  const lights = [];
  function lightFor(parent) {
    // (from just under the frame's centre up to the rail; the bright scalloped edge lands just above the frame)
    const pm = poolMat.clone(), lensMat = glow(LENS.r, LENS.g, LENS.b);
    const pool = add(new THREE.PlaneGeometry(3, 4.6), pm, parent); pool.position.set(0, 1.8, -.04);
    pool.renderOrder = 1;
    const L = { pm, lensMat }; lights.push(L); parent.userData.light = L;
    // the emitter on the rail, tipped down at the wall
    const head = new THREE.Group(); head.position.set(0, railY - FY - .12, railR - R + 1.25 + 1.12); parent.add(head);
    head.rotation.x = .9; // (its lens, at the bottom, tips down toward the wall)
    add(new THREE.CylinderGeometry(.07, .09, .26, 16), headMat, head);
    add(new THREE.CircleGeometry(.065, 16).rotateX(Math.PI / 2), lensMat, head).position.y = -.131;
    add(new THREE.BoxGeometry(.02, .2, .02), M.black, head).position.set(0, .2, 0);
  }

  /* ---- frames ---- */
  const lineMat = glow(.7, .95, 1.2);
  const plateMat = new THREE.MeshStandardMaterial({ color: 0x0b0c0e, roughness: .25, metalness: .4 });
  const stampTex = [];
  const slots = [];
  for (let i = 0; i < GALLERY_MAX; i++) {
    const g = new THREE.Group(); g.position.y = FY; scene.add(g);
    const back = add(new THREE.BoxGeometry(1, 1, .07), M.black, g); back.position.z = .02;
    const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(.92, .92, .92) });
    const pic = add(new THREE.PlaneGeometry(1, 1), mat, g); pic.position.z = .06;
    const line = add(new THREE.PlaneGeometry(1, .012), lineMat, g);
    lightFor(g);
    // the label beside it: number, title, film (canvas, redrawn when the web fonts arrive)
    const lc = document.createElement('canvas'); lc.width = 512; lc.height = 300;
    const lt = new THREE.CanvasTexture(lc); lt.colorSpace = THREE.SRGBColorSpace; lt.anisotropy = 8;
    const plate = add(new THREE.BoxGeometry(.5, .3, .02), plateMat, g);
    const label = add(new THREE.PlaneGeometry(.48, .28), new THREE.MeshBasicMaterial({ map: lt, transparent: true }), g);
    // the vault digit, printed faintly into a corner of the frame; it fades in only up close
    const sc = document.createElement('canvas'); sc.width = 256; sc.height = 96;
    const st = new THREE.CanvasTexture(sc); st.colorSpace = THREE.SRGBColorSpace; stampTex.push(st);
    const stamp = add(new THREE.PlaneGeometry(.3, .1125), new THREE.MeshBasicMaterial({ map: st, transparent: true, opacity: 0, depthWrite: false }), g);
    stamp.visible = false;
    const s = { i, g, back, pic, mat, line, plate, label, lc, lt, stamp, sc, st, item: null, w: FW, h: FH, a: 0 };
    pic.userData = { kind: 'gphoto', slot: i, label: 'Look closer' };
    hits.push(pic); screens.push({ s: pic, mat, h: 0 });
    label.userData.draw = () => drawLabel(s); signs.push(label);
    slots.push(s);
  }
  // size a frame to its image (inside the BOX, which layout() grows when the frames are spread wide), then lay its
  // bezel, light line, label and stamp round it
  const BOX = { w: FW, h: FH };
  function fit(s, aspect = s.asp || FW / FH) {
    s.asp = aspect;
    let w = BOX.w, h = BOX.w / aspect; if (h > BOX.h) { h = BOX.h; w = BOX.h * aspect; }
    s.w = w; s.h = h;
    s.pic.scale.set(w, h, 1); s.back.scale.set(w + .1, h + .1, 1);
    s.line.scale.x = w; s.line.position.set(0, -h / 2 - .14, .02);
    s.plate.position.set(w / 2 + .42, -h / 2 + .15, .02); s.label.position.set(w / 2 + .42, -h / 2 + .15, .035);
    placeStamp(s);
  }
  function placeStamp(s) {
    const c = CODE.corners[CODE.slots.indexOf(s.i)] || 'br';
    s.stamp.position.set((c[1] === 'l' ? -1 : 1) * (s.w / 2 - .2), (c[0] === 't' ? 1 : -1) * (s.h / 2 - .1), .065);
  }
  function drawLabel(s) {
    const g = s.lc.getContext('2d'), it = s.item; if (!it) return;
    g.clearRect(0, 0, 512, 300);
    g.fillStyle = '#ffd9a0'; g.font = '500 26px "Rethink Sans", sans-serif'; g.letterSpacing = '4px';
    g.fillText(`NO. ${String(s.i + 1).padStart(2, '0')} · BTS`, 26, 52);
    g.fillStyle = '#ecebe7'; g.font = '300 40px "Rethink Sans", sans-serif'; g.letterSpacing = '0px';
    const words = (it.title || 'Behind the scenes').split(' '); let line = '', y = 118;
    for (const w of words) {
      const t = line ? `${line} ${w}` : w;
      if (g.measureText(t).width > 460 && line) { g.fillText(line, 26, y); line = w; y += 48; if (y > 170) break; } else line = t;
    }
    if (y <= 170) g.fillText(line, 26, y);
    g.fillStyle = 'rgba(236,235,231,.56)'; g.font = '400 24px "Rethink Sans", sans-serif'; g.letterSpacing = '2px';
    g.fillText((it.film || 'Vision Division').toUpperCase().slice(0, 30), 26, 262);
    s.lt.needsUpdate = true;
  }
  function drawStamp(s) {
    const n = CODE.slots.indexOf(s.i), g = s.sc.getContext('2d');
    g.clearRect(0, 0, 256, 96); s.stamp.visible = n >= 0; if (n < 0) return;
    g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(0, 0, 256, 96);
    g.textBaseline = 'middle'; g.fillStyle = '#ffd9a0';
    g.font = '500 34px "Rethink Sans", sans-serif'; g.fillText(`${n + 1}/${CODE_LEN} ·`, 18, 50);
    g.font = '600 56px "Rethink Sans", sans-serif'; g.fillText(String(CODE.digits[n]), 176, 50);
    s.st.needsUpdate = true; placeStamp(s);
  }

  /* ---- the vault: a round steel door set into the wall, a keypad beside it ---- */
  const vault = new THREE.Group(); scene.add(vault);
  const vaultIn = new THREE.Group(); vaultIn.position.y = 1.85; vault.add(vaultIn);
  const steel = new THREE.MeshStandardMaterial({ color: 0x777b80, metalness: .9, roughness: .34 });
  const steelDark = new THREE.MeshStandardMaterial({ color: 0x3a3d41, metalness: .85, roughness: .45 });
  add(new THREE.TorusGeometry(1.34, .13, 16, 72), steelDark, vaultIn).position.z = .2;
  const tunnel = new THREE.ShaderMaterial({
    uniforms: { uT: { value: 0 }, uOpen: { value: 0 } }, fog: false,
    vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `uniform float uT,uOpen; varying vec2 vUv;
      void main(){ vec2 p=vUv*2.-1.; float r=length(p); if(r>1.) discard;
        float d=1./max(r,.04), rings=.5+.5*sin(d*2.6-uT*1.6), core=exp(-r*3.2);
        vec3 c=vec3(1.,.74,.42)*(rings*.35*r*r+core*1.9)*uOpen+vec3(.012,.012,.014)*(1.-uOpen);
        gl_FragColor=vec4(clamp(c,0.,3.),1.); }`,
  });
  shaftMats.push(tunnel);
  add(new THREE.CircleGeometry(1.24, 64), tunnel, vaultIn).position.z = .22;
  const hinge = new THREE.Group(); hinge.position.set(1.24, 0, .3); vaultIn.add(hinge);
  const door = new THREE.Group(); door.position.x = -1.24; hinge.add(door);
  const leaf = add(new THREE.CylinderGeometry(1.2, 1.2, .2, 72), steel, door); leaf.rotation.x = Math.PI / 2;
  add(new THREE.TorusGeometry(.95, .035, 8, 72), steelDark, door).position.z = .1;
  for (let i = 0; i < 12; i++) {
    const a = i / 12 * Math.PI * 2, b = add(new THREE.CylinderGeometry(.045, .045, .06, 12), steelDark, door);
    b.rotation.x = Math.PI / 2; b.position.set(Math.cos(a) * 1.06, Math.sin(a) * 1.06, .11);
  }
  const wheel = new THREE.Group(); wheel.position.z = .16; door.add(wheel);
  add(new THREE.TorusGeometry(.42, .035, 10, 48), steel, wheel);
  for (let i = 0; i < 3; i++) add(new THREE.BoxGeometry(.84, .05, .05), steel, wheel).rotation.z = i * Math.PI / 3;
  add(new THREE.CylinderGeometry(.09, .09, .08, 24), steelDark, wheel).rotation.x = Math.PI / 2;
  const ledMat = glow(1.6, .2, .12);
  add(new THREE.SphereGeometry(.035, 12, 8), ledMat, vaultIn).position.set(0, 1.5, .3);
  const padC = document.createElement('canvas'); padC.width = 256; padC.height = 384;
  {
    const g = padC.getContext('2d');
    g.fillStyle = '#0b0c0e'; g.fillRect(0, 0, 256, 384);
    g.fillStyle = '#1b1f17'; g.fillRect(24, 22, 208, 56);
    g.fillStyle = '#9fe08a'; g.font = '500 34px "Rethink Sans", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('_ _ _ _', 128, 52);
    g.font = '500 30px "Rethink Sans", sans-serif';
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '↵'].forEach((k, i) => {
      const x = 28 + (i % 3) * 70, y = 98 + Math.floor(i / 3) * 70;
      g.fillStyle = '#26292e'; g.fillRect(x, y, 60, 60);
      g.fillStyle = '#d7d4cd'; g.fillText(k, x + 30, y + 31);
    });
  }
  const padTex = new THREE.CanvasTexture(padC); padTex.colorSpace = THREE.SRGBColorSpace; padTex.anisotropy = 8;
  const padMat = new THREE.MeshBasicMaterial({ map: padTex, color: new THREE.Color(.85, .85, .85) });
  add(new THREE.BoxGeometry(.5, .72, .06), M.black, vaultIn).position.set(-1.9, .05, .33);
  const pad = add(new THREE.PlaneGeometry(.42, .63), padMat, vaultIn); pad.position.set(-1.9, .05, .365);
  const vaultHit = { kind: 'vault', label: 'The vault · enter the code' };
  leaf.userData = vaultHit; pad.userData = vaultHit; hits.push(leaf, pad);
  const plaque = sign(['THE VAULT · FOUR FRAMES · FOUR DIGITS'], { font: '500 44px "Rethink Sans"', k: .0042, color: '#ffd9a0', op: .8, ls: '6px' });
  vaultIn.add(plaque); plaque.position.set(0, 1.66, .3);
  const vaultLight = new THREE.PointLight(0xffc27a, 0, 7, 2); vaultLight.position.set(0, 0, 1.2); vaultIn.add(vaultLight);
  lightFor(vaultIn);

  /* ---- the Studio door: a soundproofed door with an ON AIR lamp ---- */
  const studio = new THREE.Group(); scene.add(studio);
  const trim = new THREE.MeshStandardMaterial({ color: 0x2a2c30, metalness: .7, roughness: .4 });
  [[.14, 3.06, .3, -.93, 1.53], [.14, 3.06, .3, .93, 1.53], [2, .14, .3, 0, 3.06]].forEach(([w, h, d, x, y]) => {
    add(new THREE.BoxGeometry(w, h, d), trim, studio).position.set(x, y, .12);
  });
  const sLeaf = add(new THREE.BoxGeometry(1.72, 2.98, .1), new THREE.MeshStandardMaterial({ color: 0x141518, roughness: .55, metalness: .2 }), studio);
  sLeaf.position.set(0, 1.49, .08);
  add(new THREE.CircleGeometry(.17, 32), glow(.45, .5, .58), studio).position.set(0, 2.25, .135);
  add(new THREE.BoxGeometry(1.1, .05, .06), M.metal, studio).position.set(0, 1.08, .17);
  const word = sign(['STUDIO'], { font: '300 120px "Rethink Sans"', k: .0026, color: '#e9e6df', op: .82, ls: '8px' });
  studio.add(word); word.position.set(0, 1.7, .14);
  add(new THREE.BoxGeometry(.86, .26, .1), M.black, studio).position.set(0, 3.36, .14);
  const onAir = sign(['ON AIR'], { font: '600 80px "Rethink Sans"', k: .0024, color: '#ff4a3a', op: .9, ls: '8px' });
  studio.add(onAir); onAir.position.set(0, 3.36, .2);
  sLeaf.userData = { kind: 'studio', label: 'The Studio · try a shoot yourself' }; hits.push(sLeaf);
  const studioPool = new THREE.Group(); studioPool.position.y = FY; studio.add(studioPool); lightFor(studioPool);

  /* ---- images: cover-free (each frame takes its image's shape), cached by url; a failed one falls back ---- */
  const fallback = GALLERY_FALLBACK.map(([n, title]) => ({ url: `${imgBase}/${n}.avif`, title, film: 'Vision Division', caption: title }));
  const cache = new Map(), failed = new Set(), loaded = new Set();
  function texture(url) {
    if (cache.has(url)) return cache.get(url);
    const t = texLoader.load(url, () => {
      loaded.add(url);
      slots.forEach(s => { if (s.item?.url === url) fit(s, t.image.width / t.image.height); });
    }, undefined, () => {
      if (failed.has(url)) return; failed.add(url);
      console.warn(`gallery image unavailable: ${url}`);
      slots.forEach(s => {
        if (s.item?.url !== url) return;
        const used = new Set(slots.map(o => o.item?.url));
        show(s, fallback.find(f => !used.has(f.url)) || fallback[0]);
      });
    });
    t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; cache.set(url, t);
    return t;
  }
  function show(s, item) {
    s.item = item; const t = texture(item.url);
    s.mat.map = t; s.mat.needsUpdate = true;
    fit(s, t.image?.width ? t.image.width / t.image.height : FW / FH);
    drawLabel(s);
  }

  /* ---- the walk: every frame, the vault and the Studio door are stops spaced evenly round the curve ---- */
  let stops = [], n = 0;
  function layout() {
    stops = slots.slice(0, n).map(s => ({ kind: 'frame', s }));
    stops.splice(Math.round(n * .62), 0, { kind: 'vault' }); // the vault two-thirds of the way round
    stops.push({ kind: 'studio' });                          // the Studio door at the end
    // the gaps either side of the vault are wider (its keypad and plaque stand out past the door)
    const gaps = stops.slice(1).map((st, k) => (st.kind === 'vault' || stops[k].kind === 'vault' ? 1.5 : 1));
    const total = gaps.reduce((a, b) => a + b, 0);
    // frames grow with the space between them (fewer frames round the loop: bigger ones)
    const span = (A0 - A1) / total * R;
    BOX.w = clamp(span * .42, FW, FW_MAX); BOX.h = BOX.w * FH / FW;
    let run = 0;
    stops.forEach((st, k) => {
      if (k) run += gaps[k - 1];
      st.a = lerp(A0, A1, run / total);
      // (whatever hangs on the front half lives in the front group, shown only from inside)
      const o = st.kind === 'frame' ? st.s.g : st.kind === 'vault' ? vault : studio;
      (isFront(st.a) ? front : scene).add(o);
      if (st.kind === 'frame') { st.s.a = st.a; st.s.g.visible = true; onWall(st.s.g, st.a, R - .1); fit(st.s); }
      if (st.kind === 'vault') { vault.position.y = 0; onWall(vault, st.a, R - .12); }
      if (st.kind === 'studio') { studio.position.y = 0; onWall(studio, st.a, R - .08); }
    });
    slots.slice(n).forEach(s => { s.g.visible = false; });
  }

  /* ---- the code: four digits, one in each of four frames showing different images ---- */
  // found: which of the four digits the visitor has seen (up close on the wall, or full screen), for the collector
  const CODE = { digits: [], slots: [], corners: [], found: new Set(), seen: false, opening: false, open: false, k: 0 };
  function rollCode() {
    CODE.found.clear();
    CODE.digits = Array.from({ length: CODE_LEN }, () => Math.floor(Math.random() * 10));
    CODE.slots = shuffle(slots.slice(0, n).map(s => s.i)).slice(0, CODE_LEN);
    CODE.corners = CODE.slots.map(() => CORNERS[Math.floor(Math.random() * CORNERS.length)]);
    slots.forEach(drawStamp);
  }
  // hang the list (topped up with bundled stills to at least GALLERY_MIN, capped at GALLERY_MAX). Once someone has
  // found a digit the wall is left as it is, so the code they've started collecting stays valid.
  function setImages(list) {
    if (CODE.seen || CODE.opening || CODE.open) return;
    const own = (list || []).filter(it => it?.url), min = own.length ? GALLERY_MIN : fallback.length;
    const seen = new Set(), items = [];
    for (const it of [...own, ...fallback]) {
      if (seen.has(it.url)) continue;
      if (items.length >= GALLERY_MAX || (items.length >= min && !own.includes(it))) break;
      seen.add(it.url); items.push(it);
    }
    n = items.length;
    items.forEach((it, i) => show(slots[i], it));
    layout(); rollCode();
    if (W.on) emit(true);
  }

  /* ---- walking it in first person ---- */
  const W = { on: false, door: false, t0: 0, slot: -1, faded: false, intro: true, leaveAt: 0, f: A0, fT: A0, detail: -1, last: 0, sent: '' };
  const DOOR_FADE = reducedMotion ? .3 : 1.05; // seconds from the click to the fade at the threshold
  const nearest = f => stops.reduce((b, st, k) => Math.abs(st.a - f) < Math.abs(stops[b].a - f) ? k : b, 0);
  // the first walk of a visit: 'boot' (dark room, the overlay's plan loader, until the frames' images are in), then
  // 'intro' (the emitters on the rail power up one by one round the loop), then 'lit'
  const P = { phase: 'lit', t0: 0 };
  const readyFrac = () => (n ? slots.slice(0, n).filter(s => loaded.has(s.item?.url) || failed.has(s.item?.url)).length / n : 1);
  const lightOf = st => (st.kind === 'frame' ? st.s.g : st.kind === 'vault' ? vaultIn : studioPool).userData.light;
  // the visitor on the floor plan (the overlay's minimap): position and heading in its 60 × 60 viewBox
  const dirV = new THREE.Vector3();
  function me() {
    camera.getWorldDirection(dirV);
    let px = (camera.position.x - cx) / R, pz = (camera.position.z - CZ) / R;
    const l = Math.hypot(px, pz); if (l > 1.25) { px *= 1.25 / l; pz *= 1.25 / l; }
    return [Math.round((30 + 22 * px) * 10) / 10, Math.round((30 + 22 * pz) * 10) / 10, Math.round(Math.atan2(dirV.x, -dirV.z) * 180 / Math.PI / 2) * 2];
  }
  function info() {
    if (!W.on) return null;
    const k = W.detail >= 0 ? W.detail : nearest(W.f), st = stops[k];
    const frame = s => ({ i: s.i, title: s.item?.title || 'Behind the scenes', film: s.item?.film || '', artist: s.item?.artist || '', caption: s.item?.caption || '' });
    return {
      n, stop: k, stops: stops.length, kind: st.kind, at: st.kind === 'frame' ? st.s.i : -1,
      progress: Math.round(clamp((A0 - W.f) / (A0 - A1)) * 100) / 100,
      phase: P.phase, ready: Math.round(readyFrac() * 20) / 20,
      // the floor plan: every stop's kind (f / v / s) and wall angle, and where the visitor stands and looks
      plan: stops.map(o => [o.kind[0], Math.round(o.a * 100) / 100]), me: me(),
      // the vault code as collected so far, in order (null = not found yet), and whether the vault is open
      code: CODE.digits.map((d, i) => (CODE.found.has(i) ? d : null)),
      vaultOpen: CODE.open || CODE.opening,
      // the open card: a frame's details, or the vault's / the Studio door's own card (stops in the card sequence too)
      detail: W.detail < 0 ? null : stops[W.detail].kind === 'frame' ? { kind: 'frame', ...frame(stops[W.detail].s) } : { kind: stops[W.detail].kind },
    };
  }
  function emit(force = false) {
    const i = info(), key = JSON.stringify(i);
    if (force || key !== W.sent) { W.sent = key; on.gallery?.(i); }
  }
  // into the walk: from outside it goes through the glass door first (W.door: it slides open, the camera walks up to
  // it and through, a short fade, then arrive() starts the walk just inside the room's own doorway)
  function enter(slot = -1, { intro = true } = {}) {
    if (W.on) {
      W.detail = -1;
      if (slot >= 0) openDetail(stops.findIndex(st => st.kind === 'frame' && st.s.i === slot));
      return emit(true);
    }
    W.slot = slot;
    if (W.door) return;
    W.door = true; W.t0 = now(); W.faded = false; W.intro = intro; W.leaveAt = 0;
  }
  function arrive() {
    W.door = false; W.on = true; W.f = W.fT = A0 + .12; W.detail = -1; // (a step back from the first frame)
    let first = false;
    try { first = !sessionStorage.getItem(INTRO_KEY); sessionStorage.setItem(INTRO_KEY, '1'); } catch { /* no storage: no intro */ }
    if (first && W.intro && !reducedMotion && !plain) { P.phase = 'boot'; P.t0 = now(); }
    snap?.(); // (cut straight to the inside, under the fade)
    if (W.slot >= 0) openDetail(stops.findIndex(st => st.kind === 'frame' && st.s.i === W.slot));
    emit(true);
  }
  // straight out (other rooms' transitions call this and bring their own fade)
  function leave() {
    if (W.door && W.faded) on.fade?.(false);
    W.door = false; W.leaveAt = 0;
    if (!W.on) return;
    W.on = false; W.detail = -1; P.phase = 'lit'; emit(true);
  }
  // out through the door: a fade, then back out on the walkway in front of it (the Leave button, Escape)
  function exit() {
    if (W.door) return leave();
    if (!W.on || W.leaveAt) return;
    on.fade?.(true); W.leaveAt = now() + .55;
  }
  // walk (not fly) to a stop, e.g. from the minimap
  function goStop(k) { if (!W.on || !stops[k]) return; W.detail = -1; W.fT = stops[k].a; W.last = now(); emit(); }
  // every stop has a card: the frames, the vault and the Studio door
  const carded = k => !!stops[k];
  function openDetail(k) {
    if (k < 0 || !carded(k)) return;
    W.detail = k; W.fT = stops[k].a; emit();
  }
  function closeDetail() { if (W.detail < 0) return; W.detail = -1; emit(); }
  // next / previous: card to card (frames and the vault, in wall order), stop to stop while walking
  function step(d) {
    if (W.detail >= 0) {
      let k = W.detail;
      do { k = (k + d + stops.length) % stops.length; } while (!carded(k));
      return openDetail(k);
    }
    const k = clamp(nearest(W.fT) + d, 0, stops.length - 1); W.fT = stops[k].a; W.last = now(); emit();
  }
  function scroll(d) {
    if (W.detail >= 0) W.detail = -1;
    W.fT = clamp(W.fT - d * .045, A1, A0 + .12); W.last = now(); emit();
  }

  // the camera for the walk: standing back from the wall, looking along it the way he's walking; for a frame's card,
  // square on in front of it with the frame left of centre (above centre on portrait screens, where the card is below)
  const camP = new THREE.Vector3(), camL = new THREE.Vector3(), tmp = new THREE.Vector3(), fw = new THREE.Vector3(), rt = new THREE.Vector3();
  function cameraTarget(mouse, aspect, fov) {
    // through the door: up to it, then on through the opening (the fade cuts to the walk inside)
    if (W.door) {
      camP.set(cx + mouse.sx * .05, 1.8, now() - W.t0 < .55 ? FZ + 2.6 : FZ - .6);
      camL.set(cx, 1.85, FZ - 12);
      return;
    }
    if (W.detail >= 0) {
      // what to fit: a frame (with room for its label), or the vault's door and keypad together
      const st = stops[W.detail], a = st.a, th = Math.tan(THREE.MathUtils.degToRad(fov) / 2), por = aspect < 1;
      const box = st.kind === 'vault' ? VAULT_BOX : st.kind === 'studio' ? STUDIO_BOX : { w: st.s.w + .9, h: st.s.h, x: 0, y: FY };
      const wFrac = por ? .86 : .5, hFrac = por ? .46 : .64;
      const D = Math.max(box.h / (2 * th * hFrac), box.w / (2 * th * aspect * wFrac), 1.6);
      fw.set(Math.sin(a), 0, Math.cos(a)); rt.set(-Math.cos(a), 0, Math.sin(a));
      wallPt(a, R - .04, box.y, tmp).addScaledVector(rt, box.x);
      camP.copy(tmp).addScaledVector(fw, -D);
      if (por) camP.y -= 2 * D * th * .16; else camP.addScaledVector(rt, 2 * D * th * aspect * .14);
      camP.addScaledVector(rt, mouse.sx * .05); camP.y += mouse.sy * .03;
      camL.copy(camP).add(fw);
      return;
    }
    // (standing back toward the centre and looking ahead along the curve, so the wall sweeps away to the right
    // and the stop in focus sits left of centre)
    const f = W.f;
    // (from RC at f + .2, a look at f - .2 puts the stop in focus ~22° left of centre: about a quarter in from the left.
    // Narrower screens see less to the side, so the offset shrinks with the aspect, to square on in portrait)
    const s = clamp((aspect - .6) / 1.1);
    wallPt(f + lerp(.03, .2, s), RC, 1.75 + mouse.sy * .08, camP);
    wallPt(f - lerp(.01, .2, s) - mouse.sx * .05, R, 2.45 + mouse.sy * .15, camL);
  }

  /* ---- per frame ---- */
  let done = false;
  function update(t, dt, hover) {
    tunnel.uniforms.uT.value = t;
    // the door: through it (fade at the threshold, then the walk starts inside), or out (fade, back on the walkway)
    if (W.door) {
      const e = now() - W.t0;
      if (e > DOOR_FADE && !W.faded) { W.faded = true; on.fade?.(true); }
      if (e > DOOR_FADE + .55) { arrive(); on.fade?.(false); }
    }
    if (W.leaveAt && now() >= W.leaveAt) { leave(); snap?.(); on.fade?.(false); }
    // it parts for the way in, and opens a crack under the pointer
    const hoverDoor = leaves.some(l => l.slab === hover);
    DOOR_S.k = damp(DOOR_S.k, W.door || W.on ? 1 : hoverDoor ? .12 : 0, W.door ? 4 : 6, dt);
    leaves.forEach(l => { l.g.position.x = cx + l.s * (DW / 2 + DOOR_S.k * DW * .96); });
    if (W.door || W.on || hoverDoor) doorLed.color.setRGB(.25, 1.5, .55); else doorLed.color.setRGB(1.6, .3, .2);
    seamMat.color.copy(SEAM).multiplyScalar(hoverDoor ? 1.5 : 1);
    // inside: the room's own front half; outside: the glass front, its door and the jambs
    front.visible = W.on;
    facade.visible = !W.on;
    jambs.forEach(j => { j.visible = !W.on; });
    // the entrance intro: boot (all dark) until the images are in, then the emitters power up stop by stop
    if (P.phase === 'boot') {
      const e = now() - P.t0;
      if ((e > BOOT && readyFrac() >= 1) || e > BOOT_MAX) { P.phase = 'intro'; P.t0 = now(); }
    } else if (P.phase === 'intro' && now() - P.t0 > .4 + stops.length * .14 + .6) P.phase = 'lit';
    const e = now() - P.t0;
    stops.forEach((st, k) => {
      const L = lightOf(st); if (!L) return;
      let p = 1;
      if (P.phase === 'boot') p = 0;
      else if (P.phase === 'intro') {
        p = clamp((e - .4 - k * .14) / .35);
        // a holo-style stutter while it catches
        if (p > 0 && p < 1) p *= Math.sin(t * 70 + k * 13) > -.2 ? 1 : .15;
      }
      L.pm.uniforms.uS.value = .5 * p;
      L.lensMat.color.copy(LENS).multiplyScalar(.06 + .94 * p);
      // (the frames' colours are reset every frame by the hover pass before this runs)
      if (st.kind === 'frame') st.s.mat.color.multiplyScalar(.12 + .88 * p);
    });
    if (CODE.opening && CODE.k < 1) CODE.k = Math.min(1, CODE.k + dt / 2.6);
    const k = CODE.k;
    wheel.rotation.z = -easeIO(k / .35) * Math.PI * 2;
    hinge.rotation.y = easeIO((k - .35) / .65) * 1.75;
    tunnel.uniforms.uOpen.value = clamp((k - .3) / .5);
    vaultLight.intensity = 9 * clamp((k - .3) / .5);
    if (k > .3) ledMat.color.setRGB(.25, 1.5, .5);
    else ledMat.color.setRGB(1.6, .2, .12).multiplyScalar(reducedMotion ? 1 : .7 + .3 * Math.sin(t * 3));
    if (k >= 1 && !done) { done = true; CODE.open = true; CODE.opening = false; on.vaultOpened?.(); }
    padMat.color.setScalar(hover === pad || hover === leaf ? 1.15 : .85);
    leaf.userData.label = CODE.open ? 'The vault · play the reel' : 'The vault · enter the code';
    onAir.material.opacity = reducedMotion ? .85 : .55 + .4 * (.5 + .5 * Math.sin(t * 2.2));
    // the walk: glide toward the target; after a pause, settle in front of the nearest stop
    if (W.on) {
      if (W.detail < 0 && now() - W.last > .7 && stops.length) W.fT = damp(W.fT, stops[nearest(W.fT)].a, 3, dt);
      W.f = damp(W.f, W.fT, 2.6, dt);
      emit();
    }
    // a digit fades in only once the camera has flown up to its frame's card (how far back that is depends on the
    // frame's shape and the screen, so it goes by arrival, not distance); hovered / open frames read "Full screen"
    const near = W.on && W.detail >= 0 && camera.position.distanceTo(camP) < .35 ? stops[W.detail].s || null : null;
    slots.forEach(s => {
      if (s.stamp.visible) {
        s.stamp.material.opacity = damp(s.stamp.material.opacity, s === near ? .6 : 0, s === near ? 2.5 : 6, dt);
        // read up close: the digit is collected (and from now on the wall stays as it is)
        if (s.stamp.material.opacity > .3) { CODE.seen = true; CODE.found.add(CODE.slots.indexOf(s.i)); emit(); }
      }
      s.pic.userData.label = W.on && W.detail >= 0 && stops[W.detail].s === s ? 'Full screen' : 'Look closer';
    });
  }

  setImages([]);

  return {
    update,
    setImages,
    cameraTarget,
    camP, camL,
    // (true from the click on the door: the camera is the gallery's from then on)
    get walking() { return W.on || W.door; },
    get detailOpen() { return W.detail >= 0; },
    get vaultCardOpen() { return W.detail >= 0 && stops[W.detail].kind === 'vault'; },
    get studioCardOpen() { return W.detail >= 0 && stops[W.detail].kind === 'studio'; },
    // open the Studio door's card (a click on the door while walking)
    goStudio() { if (W.on) openDetail(stops.findIndex(st => st.kind === 'studio')); },
    enter, leave, exit, step, scroll, closeDetail, goStop,
    // the hung frames, in wall order, for the overlay's list view
    items() { return slots.slice(0, n).map(s => ({ i: s.i, url: s.item?.url || '', title: s.item?.title || 'Behind the scenes', film: s.item?.film || '' })); },
    // a frame picked in the list view: into the walk (without the entrance intro) at its card
    openSlot(slot) {
      if (!W.on) return enter(slot, { intro: false });
      openDetail(stops.findIndex(st => st.kind === 'frame' && st.s.i === slot));
    },
    // open the vault's card (the collector's button once the code is complete)
    goVault() { if (W.on) openDetail(stops.findIndex(st => st.kind === 'vault')); },
    // a click on a frame: from the walkway it starts the walk at that frame; on the walk it opens its card, and on
    // the open card it shows the image full screen (returns the lightbox payload in that case)
    clickFrame(slot) {
      if (!W.on) { enter(slot); return null; }
      const k = stops.findIndex(st => st.kind === 'frame' && st.s.i === slot);
      if (W.detail === k) return this.photo(slot);
      openDetail(k); return null;
    },
    get open() { return CODE.open; },
    get opening() { return CODE.opening; },
    // what the lightbox shows for a frame; a code frame adds its digit (and counts as found)
    photo(slot) {
      const s = slots[slot]; if (!s?.item) return null;
      const c = CODE.slots.indexOf(slot);
      if (c >= 0) { CODE.seen = true; CODE.found.add(c); }
      return { url: s.item.url, caption: s.item.caption || s.item.title || '', mark: c >= 0 ? { n: c + 1, of: CODE_LEN, d: CODE.digits[c], corner: CODE.corners[c] } : null };
    },
    // the frame whose card is open (for the overlay's Full screen button)
    detailSlot() { return W.detail >= 0 && stops[W.detail].s ? stops[W.detail].s.i : -1; },
    // true when the code is right (the door starts to open; on.vaultOpened fires once it is fully open)
    tryCode(code) {
      if (CODE.open || CODE.opening) return true;
      if (String(code) !== CODE.digits.join('')) return false;
      CODE.opening = true; return true;
    },
  };
}
