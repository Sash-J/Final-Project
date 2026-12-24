import { useEffect, useRef } from "react";
import { Renderer, Program, Mesh, Triangle } from "ogl";
import { requestContext, dropContext, loseContext } from "../effects/glContextPool";
import "./Grainient.css";

const hexToRgb = (hex) => {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  if (!result) return [1, 1, 1];
  return [
    parseInt(result[1], 16) / 255,
    parseInt(result[2], 16) / 255,
    parseInt(result[3], 16) / 255,
  ];
};

const vertex = `#version 300 es
in vec2 position;
void main() {
  gl_Position = vec4(position, 0.0, 1.0);
}
`;

const fragment = `#version 300 es
precision highp float;
uniform vec2 iResolution;
uniform float iTime;
uniform float uTimeSpeed;
uniform float uColorBalance;
uniform float uWarpStrength;
uniform float uWarpFrequency;
uniform float uWarpSpeed;
uniform float uWarpAmplitude;
uniform float uBlendAngle;
uniform float uBlendSoftness;
uniform float uRotationAmount;
uniform float uNoiseScale;
uniform float uGrainAmount;
uniform float uGrainScale;
uniform float uGrainAnimated;
uniform float uContrast;
uniform float uGamma;
uniform float uSaturation;
uniform vec2 uCenterOffset;
uniform float uZoom;
uniform vec3 uColor1;
uniform vec3 uColor2;
uniform vec3 uColor3;
uniform vec2 uCardOffset;
uniform vec2 uCardResolution;
out vec4 fragColor;
#define S(a,b,t) smoothstep(a,b,t)
mat2 Rot(float a){float s=sin(a),c=cos(a);return mat2(c,-s,s,c);}
vec2 hash(vec2 p){p=vec2(dot(p,vec2(2127.1,81.17)),dot(p,vec2(1269.5,283.37)));return fract(sin(p)*43758.5453);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p),u=f*f*(3.0-2.0*f);float n=mix(mix(dot(-1.0+2.0*hash(i+vec2(0.0,0.0)),f-vec2(0.0,0.0)),dot(-1.0+2.0*hash(i+vec2(1.0,0.0)),f-vec2(1.0,0.0)),u.x),mix(dot(-1.0+2.0*hash(i+vec2(0.0,1.0)),f-vec2(0.0,1.0)),dot(-1.0+2.0*hash(i+vec2(1.0,1.0)),f-vec2(1.0,1.0)),u.x),u.y);return 0.5+0.5*n;}
void mainImage(out vec4 o, vec2 C){
  float t=iTime*uTimeSpeed;
  vec2 cardCoord = C + uCardOffset;
  vec2 res = max(uCardResolution, vec2(1.0));
  vec2 uv = cardCoord / res;
  float ratio = res.x / res.y;
  vec2 tuv = uv - 0.5 + uCenterOffset;
  tuv /= max(uZoom, 0.001);

  float degree=noise(vec2(t*0.1,tuv.x*tuv.y)*uNoiseScale);
  tuv.y*=1.0/ratio;
  tuv*=Rot(radians((degree-0.5)*uRotationAmount+180.0));
  tuv.y*=ratio;

  float frequency=uWarpFrequency;
  float ws=max(uWarpStrength,0.001);
  float amplitude=uWarpAmplitude/ws;
  float warpTime=t*uWarpSpeed;
  tuv.x+=sin(tuv.y*frequency+warpTime)/amplitude;
  tuv.y+=sin(tuv.x*(frequency*1.5)+warpTime)/(amplitude*0.5);

  vec3 colLav=uColor1;
  vec3 colOrg=uColor2;
  vec3 colDark=uColor3;
  float b=uColorBalance;
  float s=max(uBlendSoftness,0.0);
  mat2 blendRot=Rot(radians(uBlendAngle));
  float blendX=(tuv*blendRot).x;
  float edge0=-0.3-b-s;
  float edge1=0.2-b+s;
  float v0=0.5-b+s;
  float v1=-0.3-b-s;
  vec3 layer1=mix(colDark,colOrg,S(edge0,edge1,blendX));
  vec3 layer2=mix(colOrg,colLav,S(edge0,edge1,blendX));
  vec3 col=mix(layer1,layer2,S(v0,v1,tuv.y));

  vec2 grainUv=uv*max(uGrainScale,0.001);
  if(uGrainAnimated>0.5){grainUv+=vec2(iTime*0.05);}
  float grain=fract(sin(dot(grainUv,vec2(12.9898,78.233)))*43758.5453);
  col+=(grain-0.5)*uGrainAmount;

  col=(col-0.5)*uContrast+0.5;
  float luma=dot(col,vec3(0.2126,0.7152,0.0722));
  col=mix(vec3(luma),col,uSaturation);
  col=pow(max(col,0.0),vec3(1.0/max(uGamma,0.001)));
  col=clamp(col,0.0,1.0);

  o=vec4(col,1.0);
}
void main(){
  vec4 o=vec4(0.0);
  mainImage(o,gl_FragCoord.xy);
  fragColor=o;
}
`;

// a soft, low-frequency gradient: 1.5x looks the same as 2x on high-density screens and draws ~44% fewer pixels
const MAX_DPR = 1.5;
const dprNow = () => Math.min(window.devicePixelRatio || 1, MAX_DPR);

/**
 * Animated gradient (one WebGL context per instance, managed by glContextPool).
 * `active` (default true): animate while on screen. Pass false while the effect is not actually shown (e.g. a
 * hover overlay at opacity 0); it then draws nothing, and its context is only created once it is first active.
 */
const Grainient = ({
  timeSpeed = 0.75,
  colorBalance = 0.0,
  warpStrength = 1.0,
  warpFrequency = 5.0,
  warpSpeed = 2.0,
  warpAmplitude = 50.0,
  blendAngle = 0.0,
  blendSoftness = 0.05,
  rotationAmount = 500.0,
  noiseScale = 1,
  grainAmount = 0,
  grainScale = 0,
  grainAnimated = false,
  contrast = 1.5,
  gamma = 1.0,
  saturation = 1.0,
  centerX = 0.0,
  centerY = 0.0,
  zoom = 0.9,
  color1 = "#00c6e6",
  color2 = "#0969da",
  color3 = "#00c6e680",
  active = true,
  className = "",
  style = {},
}) => {
  const containerRef = useRef(null);
  const ctlRef = useRef(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  // latest prop values, applied whenever a context is (re)built
  const paramsRef = useRef(null);
  paramsRef.current = {
    timeSpeed, colorBalance, warpStrength, warpFrequency, warpSpeed, warpAmplitude, blendAngle, blendSoftness,
    rotationAmount, noiseScale, grainAmount, grainScale, grainAnimated, contrast, gamma, saturation,
    centerX, centerY, zoom, color1, color2, color3,
  };

  // the WebGL context is built lazily (only once the effect is wanted), drawn only while it is shown,
  // and given back to the pool when another effect needs the slot
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;

    let renderer = null;
    let program = null;
    let mesh = null;
    let ro = null;
    let raf = 0;
    let inView = false;
    let pageVisible = !document.hidden;
    let failed = false;
    let disposed = false;
    let relost = 0; // contexts asked for again after a loss from outside (bounded)
    let retryTimer = 0;
    const t0 = performance.now();

    const wanted = () => activeRef.current && inView && pageVisible;

    const applyParams = () => {
      const p = paramsRef.current;
      const u = program.uniforms;
      u.uTimeSpeed.value = p.timeSpeed;
      u.uColorBalance.value = p.colorBalance;
      u.uWarpStrength.value = p.warpStrength;
      u.uWarpFrequency.value = p.warpFrequency;
      u.uWarpSpeed.value = p.warpSpeed;
      u.uWarpAmplitude.value = p.warpAmplitude;
      u.uBlendAngle.value = p.blendAngle;
      u.uBlendSoftness.value = p.blendSoftness;
      u.uRotationAmount.value = p.rotationAmount;
      u.uNoiseScale.value = p.noiseScale;
      u.uGrainAmount.value = p.grainAmount;
      u.uGrainScale.value = p.grainScale;
      u.uGrainAnimated.value = p.grainAnimated ? 1.0 : 0.0;
      u.uContrast.value = p.contrast;
      u.uGamma.value = p.gamma;
      u.uSaturation.value = p.saturation;
      u.uCenterOffset.value = new Float32Array([p.centerX, p.centerY]);
      u.uZoom.value = p.zoom;
      u.uColor1.value = new Float32Array(hexToRgb(p.color1));
      u.uColor2.value = new Float32Array(hexToRgb(p.color2));
      u.uColor3.value = new Float32Array(hexToRgb(p.color3));
    };

    const draw = (t) => {
      program.uniforms.iTime.value = (t - t0) * 0.001;
      renderer.render({ scene: mesh });
    };

    const setSize = () => {
      if (!renderer || !container.isConnected) return;
      const gl = renderer.gl;
      const rect = container.getBoundingClientRect();
      const w = Math.max(1, Math.ceil(rect.width));
      const h = Math.max(1, Math.ceil(rect.height));
      renderer.setSize(w, h);

      // Force canvas to stretch using CSS to eliminate sub-pixel gaps between adjacent containers
      gl.canvas.style.width = "100%";
      gl.canvas.style.height = "100%";

      const res = program.uniforms.iResolution.value;
      res[0] = gl.drawingBufferWidth;
      res[1] = gl.drawingBufferHeight;

      const card = container.closest(".composite-bento-card");
      if (card) {
        const cardRect = card.getBoundingClientRect();
        const dpr = renderer.dpr;
        program.uniforms.uCardResolution.value[0] = cardRect.width * dpr;
        program.uniforms.uCardResolution.value[1] = cardRect.height * dpr;
        program.uniforms.uCardOffset.value[0] = (rect.left - cardRect.left) * dpr;
        program.uniforms.uCardOffset.value[1] = (cardRect.bottom - rect.bottom) * dpr;
      } else {
        program.uniforms.uCardResolution.value[0] = res[0];
        program.uniforms.uCardResolution.value[1] = res[1];
        program.uniforms.uCardOffset.value[0] = 0;
        program.uniforms.uCardOffset.value[1] = 0;
      }

      draw(performance.now());
    };

    const loop = (t) => {
      raf = requestAnimationFrame(loop);
      draw(t);
    };

    const stop = () => {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    };

    // start / stop drawing to match whether the effect is shown; ask the pool for a context when first needed
    const sync = () => {
      if (disposed) return;
      const want = wanted();
      if (want || raf) holder.lastUsed = performance.now();
      if (!renderer) {
        if (want && !failed) requestContext(holder);
        else dropContext(holder);
        return;
      }
      if (want) {
        if (!raf) raf = requestAnimationFrame(loop);
      } else {
        stop();
      }
    };

    const teardown = () => {
      stop();
      if (!renderer) return;
      const gl = renderer.gl;
      ro?.disconnect();
      ro = null;
      gl.canvas.removeEventListener("webglcontextlost", onLost);
      loseContext(gl);
      gl.canvas.remove();
      renderer = null;
      program = null;
      mesh = null;
    };

    // lost from outside (GPU reset, the browser's context limit): drop it, and shortly ask the pool for a new one
    // if it is still shown (a few times at most, in case the GPU keeps failing) rather than staying blank until
    // the next scroll / hover / tab switch
    const onLost = (e) => {
      e.preventDefault();
      dropContext(holder);
      teardown();
      clearTimeout(retryTimer);
      if (relost < 3) {
        relost += 1;
        retryTimer = setTimeout(sync, 1000 * relost);
      }
    };

    const build = () => {
      if (disposed || failed) return false;
      if (renderer) return true;
      // WebGL can be unavailable (acceleration off, blocklisted GPU); the effect is decorative, so just skip it
      try {
        renderer = new Renderer({ webgl: 2, alpha: true, antialias: false, dpr: dprNow() });
      } catch {
        renderer = null;
      }
      if (!renderer || !renderer.gl) {
        renderer = null;
        failed = true;
        return false;
      }

      const gl = renderer.gl;
      const canvas = gl.canvas;
      canvas.style.width = "100%";
      canvas.style.height = "100%";
      canvas.style.display = "block";
      canvas.addEventListener("webglcontextlost", onLost);
      container.appendChild(canvas);

      const geometry = new Triangle(gl);
      program = new Program(gl, {
        vertex,
        fragment,
        uniforms: {
          iTime: { value: 0 },
          iResolution: { value: new Float32Array([1, 1]) },
          uTimeSpeed: { value: 0.25 },
          uColorBalance: { value: 0.0 },
          uWarpStrength: { value: 1.0 },
          uWarpFrequency: { value: 5.0 },
          uWarpSpeed: { value: 2.0 },
          uWarpAmplitude: { value: 50.0 },
          uBlendAngle: { value: 0.0 },
          uBlendSoftness: { value: 0.05 },
          uRotationAmount: { value: 500.0 },
          uNoiseScale: { value: 2.0 },
          uGrainAmount: { value: 0.1 },
          uGrainScale: { value: 2.0 },
          uGrainAnimated: { value: 0.0 },
          uContrast: { value: 1.5 },
          uGamma: { value: 1.0 },
          uSaturation: { value: 1.0 },
          uCenterOffset: { value: new Float32Array([0, 0]) },
          uZoom: { value: 0.9 },
          uColor1: { value: new Float32Array([1, 1, 1]) },
          uColor2: { value: new Float32Array([1, 1, 1]) },
          uColor3: { value: new Float32Array([1, 1, 1]) },
          uCardOffset: { value: new Float32Array([0, 0]) },
          uCardResolution: { value: new Float32Array([1, 1]) },
        },
      });
      mesh = new Mesh(gl, { geometry, program });
      applyParams();

      ro = new ResizeObserver(setSize);
      ro.observe(container);
      setSize();
      sync();
      return true;
    };

    const holder = {
      lastUsed: 0,
      inUse: () => wanted(),
      create: build,
      release: teardown,
    };

    const io = new IntersectionObserver(
      ([entry]) => {
        inView = entry.isIntersecting;
        sync();
      },
      { threshold: 0, rootMargin: "100px" },
    );
    io.observe(container);

    const onVisibility = () => {
      pageVisible = !document.hidden;
      sync();
    };
    document.addEventListener("visibilitychange", onVisibility);

    ctlRef.current = {
      sync,
      update: () => {
        if (!renderer) return;
        applyParams();
        if (!raf) draw(performance.now());
      },
    };

    return () => {
      disposed = true;
      clearTimeout(retryTimer);
      ctlRef.current = null;
      io.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      dropContext(holder);
      teardown();
    };
  }, []);

  useEffect(() => {
    ctlRef.current?.sync();
  }, [active]);

  // sync props to uniforms (no context rebuild)
  useEffect(() => {
    ctlRef.current?.update();
  }, [
    timeSpeed,
    colorBalance,
    warpStrength,
    warpFrequency,
    warpSpeed,
    warpAmplitude,
    blendAngle,
    blendSoftness,
    rotationAmount,
    noiseScale,
    grainAmount,
    grainScale,
    grainAnimated,
    contrast,
    gamma,
    saturation,
    centerX,
    centerY,
    zoom,
    color1,
    color2,
    color3,
  ]);

  return (
    <div
      ref={containerRef}
      className={`grainient-container ${className}`.trim()}
      style={style}
    />
  );
};

export default Grainient;
