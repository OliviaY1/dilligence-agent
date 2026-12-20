// Writes src/sizes.json: the byte size of every video in public/, for the Range handling in src/worker.js.
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
const root = "public", out = {};
const walk = (d) => readdirSync(d).forEach((f) => {
  const p = join(d, f), s = statSync(p);
  if (s.isDirectory()) walk(p);
  else if (/\.(mp4|m4v|webm|mov)$/i.test(f)) out["/" + relative(root, p).split("\\").join("/")] = s.size;
});
walk(root);
writeFileSync("src/sizes.json", JSON.stringify(out, null, 2) + "\n");
console.log(out);
