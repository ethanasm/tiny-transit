// Create a private file:// entry for the case where no HTTP document
// can load. No service worker, browser cache or running server required.
import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const manifest = JSON.parse(await read("data/manifest.json"));
const files = {};
for (const [name, entry] of Object.entries(manifest.files)) {
  const data = await read("data/" + name);
  if (createHash("sha256").update(data).digest("hex") !== entry.sha256)
    throw Error("Recompile before packaging " + name);
  files[name.replace(/\.json$/, "")] = JSON.parse(data);
}
const { outputFiles } = await build({
  entryPoints: ["viewer.mjs"],
  bundle: true,
  format: "iife",
  minify: true,
  write: false,
  define: { "globalThis.localStudy": JSON.stringify(files) },
});
const style = await read("style.css");
const code = outputFiles[0].text.replaceAll(/<\/script/gi, "<\\/script");
const html = (await read("index.html"))
  .replace('<link rel="stylesheet" href="style.css" />', () => "<style>" + style + "</style>")
  .replace('<script type="module" src="viewer.mjs"></script>', () => "<script>" + code + "</script>");
await writeFile("data/offline.html", html);
console.log("Open data/offline.html locally. Keep this generated file private.");
