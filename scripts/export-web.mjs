// Statični spletni izvoz (za navadno spletno gostovanje, npr. Abyss/Apache) s slovenščino in znakom CDS.
//
//   node scripts/export-web.mjs                    -> izvoz za podmapo /layerling  (cassettedeck-service.com/layerling/)
//   node scripts/export-web.mjs --base=/drugo      -> izvoz za drugo podmapo
//   node scripts/export-web.mjs --base=            -> izvoz za koren naslova (brez podmape)
//
// Rezultat: web-export/ (vsebino prekopirajte na strežnik; mapo `store` na strežniku ohranite).
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyPatches } from "../patches/apply.mjs";
import { capture, hasUpstream, ourVersion, projectRoot, readUpstreamPin, run, upstreamDir } from "./lib.mjs";
import { syncUpstream } from "./sync-upstream.mjs";

const baseArg = process.argv.find((a) => a.startsWith("--base="));
const base = baseArg ? baseArg.slice("--base=".length) : "/layerling";

function pinned() {
  try {
    return readFileSync(join(upstreamDir, ".pinned-ref"), "utf8").trim() === readUpstreamPin().ref;
  } catch {
    return false;
  }
}
if (!hasUpstream() || !pinned()) syncUpstream();
try {
  run("git", ["-C", upstreamDir, "checkout", "--", "."]);
} catch {}
applyPatches(upstreamDir, { stage: "osnova" });
applyPatches(upstreamDir, { stage: "jezik" });
if (base) applyPatches(upstreamDir, { stage: "podmapa" });
if (!existsSync(join(upstreamDir, "node_modules"))) run("npm", ["ci", "--no-audit", "--no-fund"], { cwd: upstreamDir });

// Isti koraki kot `npm run export` v originalu, brez preverjanja "/_next/" korena, ki za podmapo ne more držati.
const env = {
  NEXT_TELEMETRY_DISABLED: "1",
  NEXT_PUBLIC_SOURCE_CODE_URL: process.env.NEXT_PUBLIC_SOURCE_CODE_URL || `https://github.com/${process.env.LAYERLING_DESKTOP_REPO || "andrej-cds/LayerLab"}`,
  NEXT_PUBLIC_CDS_VERSION: ourVersion(),
  ...(base ? { LAYERLING_BASE_PATH: base, NEXT_PUBLIC_LAYERLING_BASE: base } : {}) };
const nextBin = join(upstreamDir, "node_modules", "next", "dist", "bin", "next");
run(process.execPath, ["scripts/copy-occt-wasm.mjs"], { cwd: upstreamDir, env });
run(process.execPath, ["scripts/build-guide.mjs"], { cwd: upstreamDir, env });
run(process.execPath, [nextBin, "build", "apps/web"], { cwd: upstreamDir, env: { ...env, STATIC_EXPORT: "true" } });
if (!base) run(process.execPath, ["scripts/verify-static-worker-assets.mjs"], { cwd: upstreamDir, env });
run(process.execPath, ["scripts/generate-service-worker.mjs"], { cwd: upstreamDir, env });
const out = join(projectRoot, "web-export");
rmSync(out, { recursive: true, force: true });
cpSync(join(upstreamDir, "apps", "web", ".next-export"), out, { recursive: true });

// Slike in ikone v originalu so zapisane s potjo, ki se začne pri korenu ("/assets/..."), basePath jih ne zajame.
if (base) {
  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
  const pattern = /(["'`(])\/assets\//g;
  let changed = 0;
  for (const file of walk(out).filter((f) => /\.(js|html|txt|css|json|webmanifest|xml)$/.test(f) && !f.endsWith("sw.js"))) {
    const text = readFileSync(file, "utf8");
    let next = text.replace(pattern, (_m, q) => `${q}${base}/assets/`);
    // Navodila (statične strani in povezave iz programa) uporabljajo poti od korena.
    next = next.replace(/(["'`])\/(navodila|guide)\//g, (_m, q, d) => `${q}${base}/${d}/`);
    if (/[\\/](navodila|guide)[\\/]/.test(file)) next = next.replace(/(href|src)="\/(?!layerling\/)/g, (_m, a) => `${a}="${base}/`);
    if (next !== text) {
      writeFileSync(file, next);
      changed++;
    }
  }
  console.log(`Poti do /assets/ popravljene v ${changed} datotekah.`);
}
// Storitveni delavec (sw.js) iz originala je napisan za koren naslova; za podmapo mu vse poti dobijo predpono.
if (base) {
  const swFile = join(out, "sw.js");
  let sw = readFileSync(swFile, "utf8");
  const before = sw;
  sw = sw.replace(/const PRECACHE = (\[.*?\]);/s, (_m, json) => {
    const list = JSON.parse(json).map((p) => (p === "/" ? `${base}/` : base + p));
    return `const PRECACHE = ${JSON.stringify(list)};`;
  });
  const rep = (from, to) => {
    if (!sw.includes(from)) throw new Error(`sw.js: ni najti "${from}" (original se je spremenil?)`);
    sw = sw.split(from).join(to);
  };
  rep('path.startsWith("/_next/static/")', `path.startsWith("${base}/_next/static/")`);
  rep("/^\\/occt\\/[^/]+\\//", `/^\\${base}\\/occt\\/[^/]+\\//`);
  rep("/^\\/fonts\\/japanese\\/[^/]+\\/[^/]+$/", `/^\\${base}\\/fonts\\/japanese\\/[^/]+\\/[^/]+$/`);
  if (sw.includes('PRECACHED.has(url.pathname) ? url.pathname : "/"')) {
    rep('PRECACHED.has(url.pathname) ? url.pathname : "/"', `PRECACHED.has(url.pathname) ? url.pathname : "${base}/"`);
  } else if (sw.includes('PRECACHED.has(html) ? html : "/"')) {
    rep('PRECACHED.has(html) ? html : "/"', `PRECACHED.has(html) ? html : "${base}/"`);
  } else {
    rep('PRECACHED.has(path) ? path : "/"', `PRECACHED.has(path) ? path : "${base}/"`);
  }
  if (sw === before) throw new Error("sw.js ni bil spremenjen");
  writeFileSync(swFile, sw);
  console.log("sw.js prilagojen za podmapo.");
}
// Vodnik se je v originalu (1.217) preselil pod /guide/. Statičen izvoz nima preusmeritev, zato za vsak stari naslov
// (mapa jezika in imena strani v nemščini, nizozemščini, slovenščini) napišemo majhno stran, ki bralca pošlje naprej.
{
  const old = JSON.parse(readFileSync(join(upstreamDir, "apps", "web", "src", "lib", "guideOldAddresses.json"), "utf8"));
  const stub = (to) =>
    `<!doctype html><html><head><meta charset="utf-8"><title>LayerLab</title><meta name="robots" content="noindex">` +
    `<link rel="canonical" href="${to}"><meta http-equiv="refresh" content="0; url=${to}">` +
    `<script>location.replace(${JSON.stringify(to)}+location.hash)</script></head>` +
    `<body><p><a href="${to}">${to}</a></p></body></html>\n`;
  let stubs = 0;
  for (const [from, dest] of Object.entries(old.folders)) {
    const dir = join(out, from);
    if (existsSync(join(dir, "_next"))) continue;
    const renamed = old.pages[from] ?? {};
    const pagesOfFolder = existsSync(join(out, dest))
      ? readdirSync(join(out, dest)).filter((f) => f.endsWith(".html")).map((f) => f.slice(0, -5))
      : ["index"];
    const map = new Map(pagesOfFolder.map((name) => [name, name]));
    for (const [oldName, englishName] of Object.entries(renamed)) map.set(oldName, englishName);
    mkdirSync(dir, { recursive: true });
    for (const [oldName, name] of map) {
      writeFileSync(join(dir, `${oldName}.html`), stub(`${base}/${dest}/${name}.html`));
      stubs++;
    }
    writeFileSync(join(dir, "index.html"), stub(`${base}/${dest}/index.html`));
  }
  console.log(`Preusmeritve starih naslovov vodnika: ${stubs} strani.`);
}
console.log(`Izvoz je v web-export/ (podmapa: ${base || "koren naslova"}).`);
