// Runs automatically after `npm run build` (npm "postbuild" hook).
// Writes a gzip copy next to every .glb in build/ because the host (LiteSpeed) doesn't compress
// model/gltf-binary responses. src/features/landing/webgl.js#loadGLB fetches the .gz and inflates it
// in the browser, falling back to the plain .glb. Generated from the build output, so it never goes stale.
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const buildDir = path.join(__dirname, "..", "build");

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (entry.name.endsWith(".glb")) out.push(p);
  }
  return out;
}

if (!fs.existsSync(buildDir)) {
  console.error("postbuild: build/ not found");
  process.exit(1);
}

for (const file of walk(buildDir)) {
  const raw = fs.readFileSync(file);
  const gz = zlib.gzipSync(raw, { level: 9 });
  fs.writeFileSync(`${file}.gz`, gz);
  console.log(
    `postbuild: ${path.relative(buildDir, file)} ${Math.round(raw.length / 1024)} KB -> ${Math.round(gz.length / 1024)} KB gzip`,
  );
}
