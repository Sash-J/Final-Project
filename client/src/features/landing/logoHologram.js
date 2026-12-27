// Vision Division — the VDV mark as a hologram, for the building.
// The same point-cloud sculpture as the Studio page (experience/world): the shield is read from the logo's alpha (the
// wordmark under it is left out), given a real bevelled, bowed volume and sampled into lit beads. Here the beads are
// tinted and scanned like the building's other holograms, and the mark gathers out of a cloud of dust (uForm 0 … 1).
import * as THREE from 'three';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const SNOISE = `
vec4 permute(vec4 x){return mod(((x*34.0)+1.0)*x,289.0);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
float snoise(vec3 v){
  const vec2 C=vec2(1.0/6.0,1.0/3.0); const vec4 D=vec4(0.0,0.5,1.0,2.0);
  vec3 i=floor(v+dot(v,C.yyy)); vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz); vec3 l=1.0-g; vec3 i1=min(g.xyz,l.zxy); vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx; vec3 x2=x0-i2+2.0*C.xxx; vec3 x3=x0-1.0+3.0*C.xxx;
  i=mod(i,289.0);
  vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
  float n_=1.0/7.0; vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.0*floor(p*ns.z*ns.z); vec4 x_=floor(j*ns.z); vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy; vec4 y=y_*ns.x+ns.yyyy; vec4 h=1.0-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy); vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0; vec4 s1=floor(b1)*2.0+1.0; vec4 sh=-step(h,vec4(0.0));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy; vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x); vec3 p1=vec3(a0.zw,h.y); vec3 p2=vec3(a1.xy,h.z); vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x; p1*=norm.y; p2*=norm.z; p3*=norm.w;
  vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0); m=m*m;
  return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}`;

/* the mark as a point cloud, 1 m tall (scale the object for its size). N beads; low = coarser grid. */
function buildMark(img, N, low) {
  const W = img.naturalWidth, H = img.naturalHeight, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const c2 = cv.getContext('2d', { willReadFrequently: true }); c2.drawImage(img, 0, 0);
  const A = c2.getImageData(0, 0, W, H).data, inked = (x, y) => A[(y * W + x) * 4 + 3] > 127;
  // the shield = the first unbroken run of inked rows from the top (the wordmark sits below a clear gap)
  let y0 = -1, y1 = H - 1, x0 = W, x1 = 0;
  for (let y = 0; y < H; y++) {
    let any = false;
    for (let x = 0; x < W; x++) if (inked(x, y)) { any = true; if (x < x0) x0 = x; if (x > x1) x1 = x; }
    if (any && y0 < 0) y0 = y; else if (!any && y0 >= 0) { y1 = y - 1; break; }
  }
  if (y0 < 0) return null;
  // rasterise it onto a grid (2 empty cells of padding all round)
  const GW = low ? 130 : 180, cs = (x1 - x0 + 1) / GW, GH = Math.ceil((y1 - y0 + 1) / cs), P = 2, NX = GW + P * 2, NY = GH + P * 2;
  const m = new Uint8Array(NX * NY);
  for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
    const px = Math.min(x1, Math.round(x0 + (i + .5) * cs)), py = Math.min(y1, Math.round(y0 + (j + .5) * cs));
    m[(j + P) * NX + i + P] = inked(px, py) ? 1 : 0;
  }
  // distance inside the shape to its outline (two-pass chamfer), in cells
  const D = new Float32Array(NX * NY); for (let i = 0; i < D.length; i++) D[i] = m[i] ? 1e6 : 0;
  const S2 = Math.SQRT2, relax = (i, j, di, dj, w) => { const k = (j + dj) * NX + i + di, v = D[k] + w; if (v < D[j * NX + i]) D[j * NX + i] = v; };
  for (let j = 1; j < NY - 1; j++) for (let i = 1; i < NX - 1; i++) if (m[j * NX + i]) { relax(i, j, -1, 0, 1); relax(i, j, 0, -1, 1); relax(i, j, -1, -1, S2); relax(i, j, 1, -1, S2); }
  for (let j = NY - 2; j > 0; j--) for (let i = NX - 2; i > 0; i--) if (m[j * NX + i]) { relax(i, j, 1, 0, 1); relax(i, j, 0, 1, 1); relax(i, j, 1, 1, S2); relax(i, j, -1, 1, S2); }
  for (let i = 0; i < D.length; i++) if (m[i]) D[i] -= .5;
  const dAt = (gx, gy) => {
    gx = clamp(gx, 0, NX - 1.001); gy = clamp(gy, 0, NY - 1.001); const i = gx | 0, j = gy | 0, fx = gx - i, fy = gy - j, k = j * NX + i;
    return (D[k] * (1 - fx) + D[k + 1] * fx) * (1 - fy) + (D[k + NX] * (1 - fx) + D[k + NX + 1] * fx) * fy;
  };
  // the volume (the Studio's proportions for a 2.6 m mark, scaled to 1 m): bevel, thickness and the shield's bow
  const S = 1 / 2.6, k = 1 / GH, hw = GW * k / 2, hh = GH * k / 2, B = .13 * S, T = .15 * S, H0 = .035 * S;
  const wx = gx => (gx - P - GW / 2 + .5) * k, wy = gy => (GH / 2 - (gy - P) - .5) * k;
  const half = d => { const t = Math.min(Math.max(d, 0) * k / B, 1); return H0 + (T - H0) * (1 - (1 - t) * (1 - t)); };
  const bow = (x, y) => (-.26 * (x / hw) * (x / hw) - .06 * (y / hh) * (y / hh)) * S;
  const surf = (gx, gy, s) => bow(wx(gx), wy(gy)) + s * half(dAt(gx, gy));
  const ins = [], edge = [];
  for (let j = 1; j < NY - 1; j++) for (let i = 1; i < NX - 1; i++) {
    const q = j * NX + i; if (!m[q]) continue; ins.push(q);
    if (!m[q - 1] || !m[q + 1] || !m[q - NX] || !m[q + NX]) edge.push(q);
  }
  const pos = new Float32Array(N * 3), nor = new Float32Array(N * 3), rnd = new Float32Array(N * 4), occ = new Float32Array(N), n3 = new THREE.Vector3();
  for (let n = 0; n < N; n++) {
    let gx, gy, z, ao;
    if (Math.random() < .13) { // the edge wall: pushed out onto the outline, facing out
      const q = edge[Math.random() * edge.length | 0]; gx = q % NX + Math.random() - .5; gy = (q / NX | 0) + Math.random() - .5;
      const ddx = dAt(gx + 1, gy) - dAt(gx - 1, gy), ddy = dAt(gx, gy + 1) - dAt(gx, gy - 1), l = Math.hypot(ddx, ddy) || 1, d = dAt(gx, gy);
      gx -= ddx / l * d; gy -= ddy / l * d; z = bow(wx(gx), wy(gy)) + (Math.random() * 2 - 1) * H0; n3.set(-ddx / l, ddy / l, 0); ao = .55;
    } else { // front or back face, normal from the surface slope
      const q = ins[Math.random() * ins.length | 0]; gx = q % NX + Math.random() - .5; gy = (q / NX | 0) + Math.random() - .5;
      const s = Math.random() < .6 ? 1 : -1; z = surf(gx, gy, s);
      const fx = (surf(gx + 1, gy, s) - surf(gx - 1, gy, s)) / (2 * k), fy = (surf(gx, gy - 1, s) - surf(gx, gy + 1, s)) / (2 * k);
      n3.set(-fx * s, -fy * s, s).normalize(); ao = .6 + .4 * Math.min(dAt(gx, gy) * k / (B * 1.4), 1);
    }
    pos[n * 3] = wx(gx); pos[n * 3 + 1] = wy(gy); pos[n * 3 + 2] = z;
    nor[n * 3] = n3.x; nor[n * 3 + 1] = n3.y; nor[n * 3 + 2] = n3.z; occ[n] = ao;
    for (let c = 0; c < 4; c++) rnd[n * 4 + c] = Math.random();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('aN', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('aR', new THREE.BufferAttribute(rnd, 4)); geo.setAttribute('aO', new THREE.BufferAttribute(occ, 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2.5); // (covers the dust cloud too)
  return { geo, w: hw * 2, h: hh * 2 };
}

/* loads the logo and builds the shared point cloud; resolves to null if the image can't be read */
export function loadLogoMark(url, { low = false } = {}) {
  return new Promise(res => {
    const im = new Image();
    im.onload = () => { try { res(buildMark(im, low ? 9000 : 18000, low)); } catch { res(null); } };
    im.onerror = () => res(null);
    im.src = url;
  });
}

/* one hologram's material. Uniforms: uT (time), uForm (0 dust … 1 the mark), uSize (bead size, world units at the
   object's scale), uScale (half the target's height in px; set per render), uK (a per-hologram seed),
   uGain (overall brightness: below ~.5 the beads stay under the bloom threshold). */
export function logoHoloMaterial(size, seed = 0, gain = 1) {
  const U = { uT: { value: 0 }, uForm: { value: 0 }, uSize: { value: size }, uScale: { value: 500 }, uK: { value: seed }, uGain: { value: gain } };
  const mat = new THREE.ShaderMaterial({
    uniforms: U, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    vertexShader: `uniform float uT,uForm,uSize,uScale,uK;
      attribute vec3 aN; attribute vec4 aR; attribute float aO;
      varying vec3 vN; varying float vO, vY, vF;
      ${SNOISE}
      void main(){
        vec3 p=position, n=aN;
        // breathing: a slow noise swell along the surface
        float nz=snoise(p*4.+vec3(0.,uT*.22,uT*.1+uK));
        p+=n*nz*.006;
        // a few loose motes slip off and drift down, then settle back in
        float loose=step(.972,aR.y), lt=fract(uT*(.05+aR.w*.05)+aR.z);
        p+=loose*vec3(sin(uT*.7+aR.w*6.28)*.1,-.42,(aR.x-.5)*.3)*lt*lt;
        // assembly: out of a drifting cloud of dust into the mark
        vec3 dir=normalize(vec3(aR.y,aR.z,aR.w)-.5+1e-3);
        vec3 cloud=dir*(.8+aR.x*1.5)+vec3(snoise(dir*2.+uT*.1),snoise(dir*2.-uT*.1),snoise(dir*3.))*.25;
        float f=smoothstep(aR.x*.55,aR.x*.55+.45,uForm);
        p=mix(cloud,p,f);
        vY=p.y; vF=f;
        vec4 mv=modelViewMatrix*vec4(p,1.);
        gl_Position=projectionMatrix*mv;
        // (the object's scale grows the beads with it)
        float sc=length(modelMatrix[0].xyz);
        float sz=uSize*sc*(.75+aR.w*.5)*(1.-loose*smoothstep(.5,1.,lt))*mix(.6,1.,f);
        gl_PointSize=max(sz*projectionMatrix[1][1]*uScale/-mv.z,1.);
        vN=normalize(normalMatrix*n); vO=aO;
      }`,
    fragmentShader: `uniform float uT,uK,uForm,uGain; varying vec3 vN; varying float vO, vY, vF;
      void main(){
        vec2 c=gl_PointCoord*2.-1.; float r2=dot(c,c); if(r2>1.) discard;
        vec3 b=vec3(c.x,-c.y,sqrt(1.-r2));                     // each bead is a tiny sphere
        vec3 sn=normalize(vN), N=normalize(mix(sn,b,.45)), V=vec3(0.,0.,1.);
        vec3 K=normalize((viewMatrix*vec4(.15,1.,.35,0.)).xyz);   // light from above
        vec3 R=normalize((viewMatrix*vec4(.4,.5,-1.,0.)).xyz);    // back rim
        float kd=max(dot(N,K),0.), rm=pow(max(dot(N,R),0.),2.);
        float sp=pow(max(dot(reflect(-K,N),V),0.),28.), fres=pow(1.-max(dot(sn,V),0.),3.);
        // the building's hologram blue, with the bead shading kept so the volume reads
        vec3 col=vec3(.42,.78,1.)*(kd*.8+.25)*vO+vec3(.7,.9,1.)*(rm*.35+sp*.5+fres*.3);
        // scanlines rolling up, a gentle flicker, a rare dropout
        col*=.65+.35*sin(vY*180.-uT*5.);
        col*=(.9+.1*sin(uT*23.+uK)*sin(uT*7.1+uK))*(1.-.6*step(.985,fract(sin(floor(uT*9.)+uK)*43758.5)));
        col*=.8+.2*b.z;
        gl_FragColor=vec4(col*mix(.55,1.,vF)*.85*uGain,1.);
      }`,
  });
  return { mat, U };
}
