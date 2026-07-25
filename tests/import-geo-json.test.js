import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chunkString, detectMapGeometry } from "../map-io.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const geoPath = path.join(__dirname, "../output/geo_biome_world_1440x720.json");

// 現行 BIOMES（app.js から code だけ抜く）
const appSrc = fs.readFileSync(path.join(__dirname, "../app.js"), "utf8");
const biomesBlock = appSrc.slice(appSrc.indexOf("const BIOMES"), appSrc.indexOf("];", appSrc.indexOf("const BIOMES")) + 1);
const biomeCodes = new Set([...biomesBlock.matchAll(/code: "([A-Z0-9]{3})"/g)].map((m) => m[1]));

assert.ok(fs.existsSync(geoPath), "sample geo json exists");
const data = JSON.parse(fs.readFileSync(geoPath, "utf8"));

assert.equal(data.scheme, "map-maker-v2");
assert.equal(data.width, 1440);
assert.equal(data.height, 720);
assert.ok(Array.isArray(data.rows));
assert.equal(data.rows.length, 720);

const geometry = detectMapGeometry(data.rows);
assert.ok(geometry);
assert.equal(geometry.cellWidth, 3);
assert.equal(geometry.width, 1440);
assert.equal(geometry.height, 720);

const usedCodes = new Set();
for (const row of data.rows) {
  assert.equal(typeof row, "string");
  assert.equal(row.length, 1440 * 3);
  for (const code of chunkString(row, 3)) {
    assert.ok(biomeCodes.has(code), `unknown biome: ${code}`);
    usedCodes.add(code);
  }
}
for (const code of biomeCodes) {
  if (code === "TWN" || code === "MDW" || code === "LAK" || code === "SLK") continue;
  assert.ok(usedCodes.has(code), `required world biome is absent: ${code}`);
}

console.log(`import-geo-json: ok (${usedCodes.size}/${biomeCodes.size} biomes; TWN/MDW excluded)`);
