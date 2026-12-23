// npm run icons:sync
//
// Material Symbols is a ~1.1 MB font with ~4,300 icons; the app uses a couple of hundred. Google Fonts can
// serve just those (`icon_names=`), which is ~65 KB. This script collects every string in src/ that is a real
// Material Symbols name (deliberately generous: icon names are often picked at runtime from data objects
// and ternaries, and an extra name costs a few hundred bytes) and writes the sorted list into the Material
// Symbols URLs in public/index.html.
//
// Run it after adding a new icon. src/__tests__/iconFontSubset.test.js fails when a name used in an icon
// position is missing from the list; without it, that icon would render as its plain-text name.
const fs = require("fs");
const path = require("path");
const https = require("https");

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "src");
const INDEX_HTML = path.join(ROOT, "public", "index.html");
const CODEPOINTS_URL =
  "https://raw.githubusercontent.com/google/material-design-icons/master/variablefont/MaterialSymbolsOutlined%5BFILL,GRAD,opsz,wght%5D.codepoints";

// Names that are always kept even if no literal is found (e.g. referenced only from CSS or the backend).
const ALWAYS = [];

function get(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          resolve(get(res.headers.location));
          return;
        }
        if (res.statusCode !== 200) {
          reject(new Error(`GET ${url} -> ${res.statusCode}`));
          return;
        }
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve(body));
      })
      .on("error", reject);
  });
}

function sourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "__tests__") sourceFiles(p, out);
    } else if (/\.(jsx?|tsx?)$/.test(entry.name)) {
      out.push(p);
    }
  }
  return out;
}

async function main() {
  const valid = new Set(
    (await get(CODEPOINTS_URL))
      .split(/\r?\n/)
      .map((line) => line.split(" ")[0])
      .filter(Boolean),
  );
  if (valid.size < 1000) throw new Error(`codepoints list looks wrong (${valid.size} names)`);

  const used = new Set(ALWAYS);
  for (const file of sourceFiles(SRC)) {
    const src = fs.readFileSync(file, "utf8");
    // any quoted lowercase token: "home", 'home', `home`
    for (const m of src.matchAll(/["'`]([a-z0-9_]+)["'`]/g)) if (valid.has(m[1])) used.add(m[1]);
    // bare JSX text inside <span className="material-symbols-outlined">home</span>
    for (const m of src.matchAll(/material-symbols-outlined[^>]*>\s*([a-z0-9_]+)\s*</g)) if (valid.has(m[1])) used.add(m[1]);
  }

  const names = [...used].sort(); // Google requires alphabetical order
  let html = fs.readFileSync(INDEX_HTML, "utf8");
  let count = 0;
  html = html.replace(/(family=Material\+Symbols\+Outlined:[^"&]*)(&icon_names=[a-z0-9_,]*)?/g, (_, base) => {
    count += 1;
    return `${base}&icon_names=${names.join(",")}`;
  });
  if (!count) throw new Error("no Material Symbols URL found in public/index.html");
  fs.writeFileSync(INDEX_HTML, html);
  console.log(`icons:sync: ${names.length} icons written to ${count} URL(s) in public/index.html`);
}

main().catch((err) => {
  console.error(`icons:sync failed: ${err.message}`);
  process.exit(1);
});
