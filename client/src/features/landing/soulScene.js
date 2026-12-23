// Vision Division — "Finding your own soul": the particle scene past the Contact room.
// A night of dunes drawn in dust. The astronaut, made of light, walks in and meets his own faint soul, who reaches
// back; then both scatter into dust and the building rebuilds him at Home. It is a transition: it plays straight
// through on its own (~7 s) and takes no scroll input.
// Mounted by BuildingLanding.jsx on its own canvas while the building's render loop is paused.
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { createRenderer, loadGLB } from './webgl';

const LOW = (() => {
  const n = window.navigator;
  return !!(window.matchMedia?.('(pointer: coarse)').matches || (n.deviceMemory && n.deviceMemory <= 4) || (n.hardwareConcurrency && n.hardwareConcurrency <= 4));
})();
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const damp = (a, b, l, dt) => lerp(a, b, 1 - Math.exp(-l * dt));
const ss = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const V3 = THREE.Vector3;

// seeded random, so the dunes are the same on every visit
let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
const gauss = () => { let u = 0, v = 0; while (!u) u = rnd(); while (!v) v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };

/* ---------------- terrain ---------------- */
// rolling dunes; along z = 0 they flatten into a gentle ridge path that is symmetric about x = 0,
// so the man and his mirrored soul stand at the same height and their hands meet exactly
const dune = (x, z) => .9 * Math.sin(x * .16 + z * .07 + .6) + .55 * Math.sin(x * .07 - z * .21 + 2.1)
  + .3 * Math.sin(x * .33 + z * .29) + .15 * Math.sin(x * .6 - z * .45 + 1.3);
const path = x => .35 * Math.cos(x * .18);
const H = (x, z) => lerp(dune(x, z) - .6, path(x), Math.exp(-z * z / 3));

/* ---------------- timeline (s = 0 … 1, advanced by time) ---------------- */
const REST = .64;          // the hands have met (the camera finishes its push-in here)
const WALK = [.06, .42];   // he walks in
const LOCK = .8;           // from here both dissolve
const FACE = .5;           // standing, both turn this far (radians) from profile toward the camera

const POINT_V = `
  attribute float aB; attribute float aR; attribute vec3 aDir;
  uniform float uTime, uSize, uPR, uOp, uNear, uFar, uMax, uForm, uDis, uTw; uniform vec3 uC;
  varying float vA, vE;
  void main(){
    vec3 p = position;
    // scattered (soul not yet formed) → formed, and a soft shimmer
    p += aDir * (1. - uForm) * (1.5 + aR * 2.5);
    p += aDir * .012 * sin(uTime * 3. + aR * 30.);
    vec4 wp = modelMatrix * vec4(p, 1.);
    // the dissolve spreads out from where their hands touch (uC): each mote flares like an ember as it lets go,
    // then drifts up and away on a slow, turbulent wind, cooling and thinning as it goes
    float a = 0.;
    if (uDis > 0.) {
      float rel = clamp(distance(wp.xyz, uC) / 2.4, 0., 1.) * .72 + aR * .28;
      a = max(0., uDis * 1.45 - rel);
      float tk = min(a * 2.2, 1.6);
      wp.xyz += aDir * a * .45 + vec3(-.45 - aR * .6, 1.1 + aR * 1.4, -.35) * a * a * 3.;
      wp.xyz += vec3(sin(wp.y * 2.6 + uTime * 1.4 + aR * 7.), sin(wp.z * 2.2 + uTime * 1.1 + aR * 5.) * .5,
        cos(wp.x * 2.4 + uTime * 1.6 + aR * 3.)) * .22 * tk * tk;
    }
    vec4 mv = viewMatrix * wp;
    float d = -mv.z;
    gl_PointSize = clamp(uSize * uPR * (6. / d) * (.6 + aR * .8) * (1. - min(a, .6) * .5), uPR, uMax * uPR);
    float tw = 1. - uTw + uTw * (.5 + .5 * sin(uTime * (1. + aR * 2.) + aR * 40.));
    vE = uDis > 0. ? smoothstep(0., .015, a) * (1. - smoothstep(.03, .2, a)) : 0.;
    float fade = uDis > 0. ? 1. - smoothstep(.12, .62, a) : 1.;
    vA = aB * tw * uOp * (1. - smoothstep(uNear, uFar, d)) * fade * (1. + vE * 1.6) * mix(.15, 1., uForm);
    gl_Position = projectionMatrix * mv;
  }`;
const POINT_F = `
  uniform vec3 uColor; varying float vA, vE;
  void main(){
    vec2 c = gl_PointCoord - .5; float r = dot(c, c);
    if (r > .25) discard;
    gl_FragColor = vec4(mix(uColor, vec3(1.5, .82, .42), vE), vA * smoothstep(.25, .02, r));
  }`;

export function createSoulScene(container, { assetBase = '/building', debug = false, on = {} } = {}) {
  let disposed = false;
  const cleanups = [];
  const listen = (t, ev, fn, o) => { t.addEventListener(ev, fn, o); cleanups.push(() => t.removeEventListener(ev, fn, o)); };

  // a fresh canvas per visit (a canvas whose context was released can't be given a new one)
  const canvas = document.createElement('canvas');
  canvas.className = 'vdb-soul-canvas';
  container.appendChild(canvas);
  const PR = Math.min(window.devicePixelRatio || 1, LOW ? 1.25 : 1.75);
  let renderer;
  try {
    renderer = createRenderer({ canvas, antialias: false });
  } catch (err) {
    canvas.remove(); // nothing else has been set up yet; let the overlay fall back
    throw err;
  }
  renderer.setPixelRatio(PR);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.setClearColor(0x000000, 1);
  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(38, window.innerWidth / window.innerHeight, .1, 400);
  const composer = new EffectComposer(renderer);
  composer.setPixelRatio(PR);
  composer.addPass(new RenderPass(scene, cam));
  const bloom = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), .6, .45, .35);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  const mats = [];
  function pointMat(o) {
    const m = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 }, uSize: { value: o.size }, uPR: { value: PR }, uOp: { value: o.op ?? 1 },
        uNear: { value: o.near ?? 200 }, uFar: { value: o.far ?? 400 }, uMax: { value: o.max ?? 3 },
        uForm: { value: 1 }, uDis: { value: 0 }, uTw: { value: o.tw ?? .25 }, uC: { value: new THREE.Vector3() },
        uColor: { value: new THREE.Color(...(o.color || [1, 1, 1])) },
      },
      vertexShader: POINT_V, fragmentShader: POINT_F,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    mats.push(m); return m;
  }
  // a cloud of points: pos / b (brightness) arrays; aR random, aDir random direction
  function cloud(pos, b, mat, dynamic = false) {
    const n = b.length, g = new THREE.BufferGeometry(), r = new Float32Array(n), dir = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      r[i] = rnd();
      const u = rnd() * 2 - 1, a = rnd() * Math.PI * 2, s = Math.sqrt(1 - u * u);
      dir[i * 3] = s * Math.cos(a); dir[i * 3 + 1] = u; dir[i * 3 + 2] = s * Math.sin(a);
    }
    const pa = new THREE.BufferAttribute(pos, 3); if (dynamic) pa.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', pa); g.setAttribute('aB', new THREE.BufferAttribute(b, 1));
    g.setAttribute('aR', new THREE.BufferAttribute(r, 1)); g.setAttribute('aDir', new THREE.BufferAttribute(dir, 3));
    const p = new THREE.Points(g, mat); p.frustumCulled = !dynamic; scene.add(p); return p;
  }

  /* ---------------- the dunes, the flowing streaks, the ridge path, the stars ---------------- */
  seed = 7;
  {
    const NT = LOW ? 32000 : 75000, NS = LOW ? 700 : 1500, NP = LOW ? 2500 : 5000, STREAKS = 11;
    const total = NT + NS * STREAKS + NP, pos = new Float32Array(total * 3), b = new Float32Array(total);
    let k = 0;
    const put = (x, y, z, br) => { pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = z; b[k] = br; k++; };
    for (let i = 0; i < NT; i++) {
      const x = (rnd() * 2 - 1) * 46, z = -42 + rnd() * 50, y = H(x, z), e = .35;
      // crests (negative curvature) catch more light, like the ridgelines in moonlight
      const lap = (H(x + e, z) + H(x - e, z) + H(x, z + e) + H(x, z - e) - 4 * y) / (e * e);
      let br = .16 + .75 * ss(0, .5, -lap) * (.4 + .6 * rnd());
      if (rnd() < .03) br = 1;
      put(x, y + gauss() * .015, z, br);
    }
    for (let c = 0; c < STREAKS; c++) {
      const z0 = -7 + rnd() * 14, A = .4 + rnd() * 1.6, f = .05 + rnd() * .12, ph = rnd() * 6.28, br = .45 + rnd() * .45;
      for (let i = 0; i < NS; i++) {
        const x = (rnd() * 2 - 1) * 32, z = z0 + A * Math.sin(f * x + ph) + gauss() * .05;
        put(x, H(x, z) + .01, z, br * (.6 + .4 * rnd()));
      }
    }
    for (let i = 0; i < NP; i++) {
      const x = gauss() * 7, z = gauss() * .32;
      put(x, H(x, z) + .01, z, (.35 + .6 * rnd()) * Math.exp(-x * x / 120));
    }
    cloud(pos, b, pointMat({ size: 1.3, near: 18, far: 60, max: 2.6, tw: .2 }));
  }
  {
    const N = LOW ? 1400 : 2600, pos = new Float32Array(N * 3), b = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const a = rnd() * Math.PI * 2, y = Math.pow(rnd(), .7) * .95 + .02, s = Math.sqrt(1 - y * y), R = 180;
      pos[i * 3] = Math.cos(a) * s * R; pos[i * 3 + 1] = y * R - 8; pos[i * 3 + 2] = Math.sin(a) * s * R;
      b[i] = rnd() < .06 ? 1 : .2 + rnd() * .45;
    }
    cloud(pos, b, pointMat({ size: 45, max: 2.2, tw: .7 }));
  }

  /* ---------------- the two figures: dust bound to the astronaut's own skeleton (and animation clips) ---------------- */
  // Xbot.glb carries only the rig and its clips, so the body is a set of soft capsules laid along the bones
  // (sizes for a 1.8 m figure); every mote is fixed in its bone's space and moves with it
  const FIG = { ready: false, nM: LOW ? 5000 : 9500, nS: LOW ? 3500 : 6500 };
  const manMat = pointMat({ size: 1.7, max: 2, tw: .2, op: .5, color: [1, 1, 1.02] });
  const soulMat = pointMat({ size: 1.7, max: 2, tw: .5, op: .3, color: [.8, .84, .92] });
  const glowMat = pointMat({ size: 2.5, max: 2.6, tw: .5, op: 0, color: [1, .93, .8] });
  let manPts = null, soulPts = null, glowPts = null, figXM = 1;
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  loadGLB(loader, `${assetBase}/Xbot.glb`).then(G => {
    if (disposed) return;
    const root = G.scene;
    const clip = re => G.animations.find(a => re.test(a.name));
    const walkC = clip(/walk/i), idleC = clip(/idle/i);
    const mixer = new THREE.AnimationMixer(root);
    const bone = n => root.getObjectByName(`mixamorig${n}`);
    const hips = bone('Hips');
    if (!hips) return;
    const tmp = new V3();

    // body parts in the rest pose: [bone it rides on, A, B, radius at A, radius at B, depth (front-back squash)]
    root.updateMatrixWorld(true);
    const P = n => bone(n)?.getWorldPosition(new V3());
    const top = P('HeadTop_End'), foot = P('LeftToeBase');
    const k = top ? (top.y - Math.min(0, foot ? foot.y : 0)) / 1.8 : 1;
    const parts = [];
    const seg = (on, a, b, r0, r1, depth = 1, ext = 0) => {
      const A = P(a), B = P(b), o = bone(on);
      if (!A || !B || !o) return;
      if (ext) B.sub(A).multiplyScalar(1 + ext).add(A);
      parts.push({ o, A, B, r0: r0 * k, r1: r1 * k, depth });
    };
    seg('Hips', 'Hips', 'Spine', .16, .15, .68);
    seg('Spine', 'Spine', 'Spine1', .15, .155, .66);
    seg('Spine1', 'Spine1', 'Spine2', .155, .17, .64);
    seg('Spine2', 'Spine2', 'Neck', .175, .12, .6);
    seg('Neck', 'Neck', 'Head', .055, .06);
    {
      const A = P('Head'), B = top;
      if (A && B) {
        // the head: a slightly tall ball, from the base of the skull up to the crown
        const c = A.clone().lerp(B, .5);
        parts.push({ o: bone('Head'), A: c.clone().addScaledVector(new V3(0, 1, 0), -.07 * k), B: c.clone().addScaledVector(new V3(0, 1, 0), .03 * k), r0: .1 * k, r1: .1 * k, depth: .95, ball: true });
      }
    }
    ['Left', 'Right'].forEach(S => {
      seg(`${S}Shoulder`, `${S}Shoulder`, `${S}Arm`, .065, .06);
      seg(`${S}Arm`, `${S}Arm`, `${S}ForeArm`, .058, .046);
      seg(`${S}ForeArm`, `${S}ForeArm`, `${S}Hand`, .044, .034);
      seg(`${S}Hand`, `${S}Hand`, `${S}HandMiddle1`, .038, .034, .5);
      seg(`${S}HandMiddle1`, `${S}HandMiddle1`, `${S}HandMiddle3`, .026, .02, .55, .35);
      seg(`${S}UpLeg`, `${S}UpLeg`, `${S}Leg`, .088, .062);
      seg(`${S}Leg`, `${S}Leg`, `${S}Foot`, .058, .042);
      seg(`${S}Foot`, `${S}Foot`, `${S}ToeBase`, .046, .04, .7);
      seg(`${S}ToeBase`, `${S}ToeBase`, `${S}Toe_End`, .038, .03, .6);
    });
    // area-weighted sampling over the capsule surfaces (a few motes inside, so the body reads as solid)
    let area = 0;
    parts.forEach(p => { p.L = p.A.distanceTo(p.B); area += Math.PI * (p.r0 + p.r1) * (p.L + (p.r0 + p.r1) * .5); p.acc = area; });
    const FWD = new V3(0, 0, 1), RIGHT = new V3(1, 0, 0), inv = new THREE.Matrix4();
    parts.forEach(p => {
      p.y = p.B.clone().sub(p.A).normalize();
      const ref = Math.abs(p.y.dot(FWD)) > .9 ? RIGHT : FWD;
      p.z = ref.clone().addScaledVector(p.y, -ref.dot(p.y)).normalize(); p.x = new V3().crossVectors(p.y, p.z);
      p.inv = inv.copy(p.o.matrixWorld).invert().clone();
    });
    const bones = [...new Set(parts.map(p => p.o))];
    const samples = n => {
      const out = [];
      for (let i = 0; i < n; i++) {
        const r = rnd() * area, p = parts.find(q => q.acc >= r) || parts[parts.length - 1];
        // t past 0 / 1 rounds the ends off
        const e0 = p.r0 / Math.max(p.L, 1e-4), e1 = p.r1 / Math.max(p.L, 1e-4);
        const t = -e0 * .8 + rnd() * (1 + (e0 + e1) * .8);
        const over = t < 0 ? -t / (e0 * .8) : t > 1 ? (t - 1) / (e1 * .8) : 0;
        const a = rnd() * Math.PI * 2, rr = lerp(p.r0, p.r1, clamp(t)) * Math.sqrt(Math.max(0, 1 - over * over)) * (rnd() < .12 ? Math.pow(rnd(), .5) : 1);
        const q = p.A.clone().addScaledVector(p.y, t * p.L).addScaledVector(p.x, Math.cos(a) * rr).addScaledVector(p.z, Math.sin(a) * rr * p.depth);
        out.push([bones.indexOf(p.o), q.applyMatrix4(p.inv)]);
      }
      return out;
    };
    const SM = samples(FIG.nM), SS = SM.filter((_, i) => i % Math.ceil(FIG.nM / FIG.nS) === 0);
    // bake the current pose for both sample sets ([man, soul]), in root space with the hips held over the origin
    const pick = (S, cx, cz) => {
      const out = new Float32Array(S.length * 3);
      S.forEach(([bi, l], i) => {
        tmp.copy(l).applyMatrix4(bones[bi].matrixWorld);
        out[i * 3] = tmp.x - cx; out[i * 3 + 1] = tmp.y; out[i * 3 + 2] = tmp.z - cz;
      });
      return out;
    };
    const both = (cx, cz) => { root.updateMatrixWorld(true); return [pick(SM, cx, cz), pick(SS, cx, cz)]; };
    const hipsXZ = () => { root.updateMatrixWorld(true); hips.getWorldPosition(tmp); return [tmp.x, tmp.z]; };

    // idle
    if (idleC) { mixer.stopAllAction(); mixer.clipAction(idleC).play(); mixer.setTime(1.3); }
    let [hx, hz] = hipsXZ();
    const idle = both(hx, hz);
    // reach: the left arm (the side toward the camera) held out in front of him, a little in and down
    const dir = new V3(-.12, -.18, 1).normalize(), qa = new THREE.Quaternion(), qb = new THREE.Quaternion();
    const aim = (b, c) => {
      if (!b || !c) return;
      root.updateMatrixWorld(true);
      const from = c.getWorldPosition(new V3()).sub(b.getWorldPosition(new V3())).normalize();
      const q = new THREE.Quaternion().setFromUnitVectors(from, dir);
      b.getWorldQuaternion(qa); b.parent.getWorldQuaternion(qb);
      b.quaternion.copy(qb.invert().multiply(q.multiply(qa)));
    };
    aim(bone('LeftArm'), bone('LeftForeArm')); aim(bone('LeftForeArm'), bone('LeftHand')); aim(bone('LeftHand'), bone('LeftHandMiddle1'));
    const reach = both(hx, hz);
    // the walk cycle, frame by frame, and its ground speed from the planted foot (so his feet don't slide)
    const NF = LOW ? 24 : 36, walk = [];
    let speed = 1.4, dur = 1;
    if (walkC) {
      mixer.stopAllAction(); const act = mixer.clipAction(walkC); act.reset().play(); dur = walkC.duration;
      for (let f = 0; f < NF; f++) { mixer.setTime(f / NF * dur); [hx, hz] = hipsXZ(); walk.push(both(hx, hz)); }
      const L = bone('LeftToeBase'), R = bone('RightToeBase'), v = [];
      if (L && R) {
        let prev = null;
        for (let i = 0; i <= dur * 60; i++) {
          mixer.setTime(i / 60); root.updateMatrixWorld(true);
          const a = L.getWorldPosition(new V3()), b = R.getWorldPosition(new V3());
          if (prev) { const useA = a.y < b.y; v.push(((useA ? prev.a : prev.b).z - (useA ? a : b).z) * 60); }
          prev = { a, b };
        }
        v.sort((x, y) => x - y); speed = v[Math.floor(v.length / 2)] || 0;
      }
    }
    mixer.stopAllAction(); mixer.uncacheRoot(root);

    // normalise: feet on the ground, 1.8 m tall (the walk frames get the same transform)
    let minY = Infinity, maxY = -Infinity;
    for (let i = 1; i < idle[0].length; i += 3) { minY = Math.min(minY, idle[0][i]); maxY = Math.max(maxY, idle[0][i]); }
    const sc = 1.8 / Math.max(.01, maxY - minY);
    const norm = a => { for (let i = 0; i < a.length; i += 3) { a[i] *= sc; a[i + 1] = (a[i + 1] - minY) * sc; a[i + 2] *= sc; } };
    [idle, reach, ...walk].forEach(([m, s]) => { norm(m); norm(s); });
    speed = speed > 0 ? clamp(speed * sc, .8, 2.6) : 1.4;
    // the fingertip of the reaching hand (furthest forward point of the reach pose)
    const R = reach[0]; let fx = 0, fy = 0, fz = -Infinity;
    for (let i = 0; i < R.length; i += 3) if (R[i + 2] > fz) { fx = R[i]; fy = R[i + 1]; fz = R[i + 2]; }
    // standing, he is turned a little toward the camera (a three-quarter view); he stands where that puts his
    // fingertip just right of x = 0, and the soul is his mirror image across x = 0, so their fingertips meet
    const yaw = -Math.PI / 2 + FACE, c = Math.cos(yaw), sn = Math.sin(yaw);
    figXM = .012 - (fx * c + fz * sn);
    const bri = n => { const b = new Float32Array(n); for (let i = 0; i < n; i++) b[i] = rnd() < .08 ? 1 : .3 + .4 * rnd(); return b; };
    manPts = cloud(new Float32Array(idle[0]), bri(SM.length), manMat, true);
    soulPts = cloud(new Float32Array(idle[1]), bri(SS.length), soulMat, true);
    manPts.rotation.y = -Math.PI / 2;
    soulPts.matrixAutoUpdate = false;
    soulPts.matrix.makeScale(-1, 1, 1).multiply(new THREE.Matrix4().compose(
      new V3(figXM, path(figXM), 0), new THREE.Quaternion().setFromAxisAngle(new V3(0, 1, 0), yaw), new V3(1, 1, 1)));
    {
      const N = 420, p = new Float32Array(N * 3), b = new Float32Array(N);
      for (let i = 0; i < N; i++) { const r = Math.pow(rnd(), 2) * .35; p[i * 3] = gauss() * r; p[i * 3 + 1] = gauss() * r; p[i * 3 + 2] = gauss() * r; b[i] = .4 + .6 * rnd(); }
      glowPts = cloud(p, b, glowMat);
      glowPts.position.set(0, path(figXM) + fy, -fx * sn + fz * c);
      // the dissolve starts from this point, where their fingertips meet
      [manMat, soulMat, glowMat].forEach(m => m.uniforms.uC.value.copy(glowPts.position));
    }
    Object.assign(FIG, { idle, reach, walk, speed, dur, ready: true });
  }).catch(e => { if (!disposed) console.error(e); });

  // mix the baked poses into a figure's position buffer
  function pose(pts, which, walkW, phase, reachK) {
    const out = pts.geometry.attributes.position.array, I = FIG.idle[which], Rp = FIG.reach[which];
    let A = null, B = null, f = 0;
    if (walkW > 0 && FIG.walk.length) {
      const x = phase * FIG.walk.length, i0 = Math.floor(x) % FIG.walk.length;
      A = FIG.walk[i0][which]; B = FIG.walk[(i0 + 1) % FIG.walk.length][which]; f = x - Math.floor(x);
    }
    for (let i = 0; i < out.length; i++) {
      let v = I[i] + (Rp[i] - I[i]) * reachK;
      if (A) v += (A[i] + (B[i] - A[i]) * f - v) * walkW;
      out[i] = v;
    }
    pts.geometry.attributes.position.needsUpdate = true;
  }

  /* ---------------- timeline: a transition that plays through on its own (no input, no stop) ---------------- */
  let s = 0, finished = false, phaseLast = '';
  // s per second: a slow, calm walk-in (~6.5 s), the reach and a held beat while the hands touch (~3 s),
  // the dissolve (~2.8 s)
  const rate = x => x < WALK[1] ? WALK[1] / 6.5 : x < LOCK ? (LOCK - WALK[1]) / 3 : (1 - LOCK) / 2.8;
  const mouse = { x: 0, y: 0, sx: 0, sy: 0 };
  listen(window, 'pointermove', e => { mouse.x = e.clientX / window.innerWidth * 2 - 1; mouse.y = -(e.clientY / window.innerHeight * 2 - 1); });
  function resize() {
    renderer.setSize(window.innerWidth, window.innerHeight, false); composer.setSize(window.innerWidth, window.innerHeight);
    cam.aspect = window.innerWidth / window.innerHeight; cam.updateProjectionMatrix();
  }
  listen(window, 'resize', resize);

  /* ---------------- frame loop ---------------- */
  const camP = new V3(), camL = new V3(), tP = new V3(), tL = new V3();
  let walked = 0, lastX = null, raf = 0, last = performance.now(), t = 0;
  camP.set(2.4, 2.9, 10.5); camL.set(-.4, 1.1, 0);
  function frame() {
    raf = requestAnimationFrame(frame);
    const nowT = performance.now(), dt = Math.min(.05, (nowT - last) / 1000); last = nowT; t += dt;
    // play through (held at the start until the figures are ready)
    if (FIG.ready || s < .05) s = Math.min(1, s + rate(s) * dt);
    if (!finished && s > .985) { finished = true; on.done?.(); }
    const ph = s < .45 ? 'arrive' : s < LOCK ? 'meet' : 'end';
    if (ph !== phaseLast) { phaseLast = ph; on.phase?.(ph); }
    mouse.sx = damp(mouse.sx, mouse.x, 1.6, dt); mouse.sy = damp(mouse.sy, mouse.y, 1.6, dt);

    const dis = ss(LOCK, .98, s), disL = clamp((s - LOCK) / (.98 - LOCK)), touch = ss(.55, .6, s) * (1 - dis);
    if (FIG.ready) {
      // he walks in from the right at an unhurried pace and eases gently to a stop in front of the soul
      const w = ss(WALK[0], WALK[1], s), k = 1 - Math.pow(1 - w, 1.35);
      const x = figXM + 6.5 * (1 - k);
      if (lastX !== null) walked += Math.abs(lastX - x); lastX = x;
      const phase = (walked / (FIG.speed * FIG.dur)) % 1;
      const walkW = 1 - ss(WALK[1] - .07, WALK[1] + .01, s);
      const reachK = ss(.44, .56, s);
      pose(manPts, 0, walkW, phase, reachK);
      pose(soulPts, 1, 0, 0, reachK);
      manPts.position.set(x, path(x), 0);
      manPts.rotation.y = -Math.PI / 2 + FACE * (1 - walkW);
      manMat.uniforms.uDis.value = disL; soulMat.uniforms.uDis.value = disL;
      soulMat.uniforms.uForm.value = ss(.12, .44, s);
      soulMat.uniforms.uOp.value = .3 + .05 * Math.sin(t * 1.7);
      glowMat.uniforms.uOp.value = touch * (.8 + .2 * Math.sin(t * 4));
      glowMat.uniforms.uDis.value = disL;
    }
    mats.forEach(m => { m.uniforms.uTime.value = t; });
    bloom.strength = .6 + touch * .2;

    // camera: drifts in as he walks, then rises toward the sky as everything turns to dust
    const w = ss(0, REST, s);
    // (eased and softly damped so the whole move reads as one slow, calm glide)
    const we = w * w * (3 - 2 * w);
    tP.set(lerp(2.6, 1.0, we) + mouse.sx * .3, lerp(2.9, 2.1, we) + dis * 1.2 + mouse.sy * .12, lerp(10.5, 7.4, we) - dis * 1.5);
    tL.set(lerp(-.1, -.7, we) + mouse.sx * .12, lerp(1.1, 1.05, we) + dis * 3 + mouse.sy * .08, 0);
    camP.lerp(tP, 1 - Math.exp(-1.6 * dt)); camL.lerp(tL, 1 - Math.exp(-1.6 * dt));
    cam.position.copy(camP); cam.lookAt(camL);
    composer.render(dt);
  }
  resize(); frame();
  if (debug) window.__soul = { FIG, scene, cam, bloom, get state() { return { s: +s.toFixed(3), ready: FIG.ready, xm: figXM, man: manPts?.position.toArray() }; } };

  return {
    dispose() {
      if (disposed) return; disposed = true;
      cancelAnimationFrame(raf);
      cleanups.forEach(f => f());
      scene.traverse(o => { o.geometry?.dispose(); });
      mats.forEach(m => m.dispose());
      composer.dispose(); bloom.dispose?.();
      renderer.dispose(); renderer.forceContextLoss(); canvas.remove();
    },
  };
}
