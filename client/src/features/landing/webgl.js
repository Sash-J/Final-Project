import * as THREE from 'three';

// Some machines can't give the page a WebGL context (hardware acceleration off, blocklisted GPU/driver,
// remote desktop / VM, GPU process crashed). Asking for the discrete GPU fails on a few dual-GPU laptops,
// so retry with the browser's default choice before giving up. Still throws if WebGL is unavailable.
export function createRenderer(params) {
  try {
    return new THREE.WebGLRenderer({ ...params, powerPreference: 'high-performance' });
  } catch (err) {
    return new THREE.WebGLRenderer({ ...params, powerPreference: 'default' });
  }
}
