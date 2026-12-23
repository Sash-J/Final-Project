import * as THREE from 'three';

// Some machines can't give the page a WebGL context (hardware acceleration off, blocklisted GPU/driver,
// remote desktop / VM, GPU process crashed). Asking for the discrete GPU fails on a few dual-GPU laptops,
// so retry with the browser's default choice before giving up. Still throws if WebGL is unavailable.
// The host doesn't compress .glb responses, but meshopt models still shrink ~5x under gzip (Xbot: 171 KB -> 34 KB).
// The build writes `<model>.glb.gz` next to each model (scripts/postbuild.js); fetch that and inflate it here.
// Falls back to the plain .glb when DecompressionStream is missing, the copy isn't there (dev server, or the SPA
// rewrite answering with index.html), or anything else goes wrong. Concurrent callers share one download.
const glbBuffers = new Map();
const isGlb = b => b.length > 4 && b[0] === 0x67 && b[1] === 0x6c && b[2] === 0x54 && b[3] === 0x46; // 'glTF'
function fetchGzippedGlb(url) {
  if (!glbBuffers.has(url)) {
    glbBuffers.set(url, (async () => {
      if (typeof DecompressionStream !== 'function') return null;
      const res = await fetch(`${url}.gz`);
      if (!res.ok) return null;
      let bytes = new Uint8Array(await res.arrayBuffer());
      // some servers add Content-Encoding: gzip for .gz files, in which case the browser already inflated it
      if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
        bytes = new Uint8Array(await new Response(stream).arrayBuffer());
      }
      return isGlb(bytes) ? bytes.buffer : null;
    })().catch(() => null));
  }
  return glbBuffers.get(url);
}

export async function loadGLB(loader, url) {
  const buffer = await fetchGzippedGlb(url);
  if (buffer) {
    try {
      // each caller parses its own copy of the shared download
      return await loader.parseAsync(buffer.slice(0), url.slice(0, url.lastIndexOf('/') + 1));
    } catch (e) { /* fall through to the plain file */ }
  }
  return loader.loadAsync(url);
}

export function createRenderer(params) {
  try {
    return new THREE.WebGLRenderer({ ...params, powerPreference: 'high-performance' });
  } catch (err) {
    return new THREE.WebGLRenderer({ ...params, powerPreference: 'default' });
  }
}
