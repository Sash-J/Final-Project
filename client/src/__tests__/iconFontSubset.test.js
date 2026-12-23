/**
 * public/index.html loads Material Symbols with `icon_names=` so slow connections download ~65 KB instead of
 * ~1.1 MB. An icon missing from that list renders as its plain-text name, so this test fails when a name
 * used in an icon position isn't in the list. Fix: `npm run icons:sync`.
 */
const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "..");
const INDEX_HTML = path.join(__dirname, "..", "..", "public", "index.html");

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

// String literals in an expression, minus comparison operands: in `status === "open" ? "lock" : "lock_open"`
// only "lock" and "lock_open" are icon names.
const literals = (expr) =>
  [
    ...expr
      .replace(/(===|!==|==|!=)\s*["'`][^"'`]*["'`]/g, "")
      .replace(/["'`][^"'`]*["'`]\s*(===|!==|==|!=)/g, "")
      .matchAll(/["'`]([a-z0-9_]+)["'`]/g),
  ].map((m) => m[1]);

function iconNamesUsed() {
  const used = new Map(); // name -> first file:line
  const add = (name, file, src, index) => {
    if (!used.has(name)) {
      const line = src.slice(0, index).split("\n").length;
      used.set(name, `${path.relative(SRC, file)}:${line}`);
    }
  };
  for (const file of sourceFiles(SRC)) {
    const src = fs.readFileSync(file, "utf8");
    // <Icon name="home" /> and <Icon name={open ? "expand_less" : "expand_more"} />
    for (const m of src.matchAll(/<Icon\b[^>]*?\bname=("[^"]*"|\{[^}]*\})/g)) {
      const expr = m[1].startsWith('"') ? `"${m[1].slice(1, -1)}"` : m[1];
      literals(expr).forEach((n) => add(n, file, src, m.index));
    }
    // icon: "home" / icon: cond ? "a" : "b" in data objects, and icon="home" props on wrappers (NeoButton, ...)
    // (values that are JSX, e.g. icon: <Icon name="x" />, are covered by the <Icon> pattern above)
    for (const m of src.matchAll(/\bicon(?::|=\{?)\s*(?![\s<])([^,}\n]*)/g)) {
      literals(m[1]).forEach((n) => add(n, file, src, m.index));
    }
    // <span className="material-symbols-outlined">home</span>
    for (const m of src.matchAll(/material-symbols-outlined[^>]*>\s*([a-z0-9_]+)\s*</g)) {
      add(m[1], file, src, m.index);
    }
  }
  return used;
}

test("every icon used in src is included in the Material Symbols subset in public/index.html", () => {
  const html = fs.readFileSync(INDEX_HTML, "utf8");
  const lists = [...html.matchAll(/family=Material\+Symbols\+Outlined:[^"]*?&icon_names=([a-z0-9_,]+)/g)].map(
    (m) => m[1],
  );
  expect(lists.length).toBeGreaterThan(0);
  const subset = new Set(lists[0].split(","));
  lists.forEach((list) => expect(list).toBe(lists[0])); // preload and stylesheet URLs must match

  const missing = [...iconNamesUsed()].filter(([name]) => !subset.has(name)).map(([name, at]) => `${name} (${at})`);
  if (missing.length) {
    throw new Error(`Icons missing from the font subset, run \`npm run icons:sync\`:\n  ${missing.join("\n  ")}`);
  }
});
