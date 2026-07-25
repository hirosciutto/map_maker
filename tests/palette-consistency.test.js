import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appSource = fs.readFileSync(path.join(root, "app.js"), "utf8");
const generatorSource = fs.readFileSync(
  path.join(root, "scripts/generate_geo_biome_world.py"),
  "utf8",
);

const biomeStart = appSource.indexOf("const BIOMES");
const biomeEnd = appSource.indexOf("];", biomeStart);
const biomeSource = appSource.slice(biomeStart, biomeEnd + 2);
const appColors = new Map(
  [...biomeSource.matchAll(/code: "([A-Z0-9]{3})"[^\n]*color: "(#[0-9a-fA-F]{6})"/g)]
    .map((match) => [match[1], match[2].toLowerCase()]),
);
const generatorColors = new Map(
  [...generatorSource.matchAll(/^\s+"([A-Z0-9]{3})": \{[^\n]*"color": "(#[0-9a-fA-F]{6})"/gm)]
    .map((match) => [match[1], match[2].toLowerCase()]),
);

assert.equal(appColors.size, 67, "Map Maker palette contains 67 biomes");
assert.equal(generatorColors.size, 67, "generator palette contains 67 biomes");
assert.deepEqual([...generatorColors.keys()].sort(), [...appColors.keys()].sort());
for (const [code, color] of appColors) {
  assert.equal(generatorColors.get(code), color, `${code} color must match Map Maker`);
}

const appVolcano = biomeSource.match(/code: "VOL"[^\n]*/)?.[0] ?? "";
const generatorVolcano = generatorSource.match(/^\s+"VOL": \{[^\n]*/m)?.[0] ?? "";
for (const [label, source] of [["Map Maker", appVolcano], ["generator", generatorVolcano]]) {
  assert.match(source, /prominence(?::|\")\s*:?\s*1800/, `${label} VOL prominence must be 1800m`);
  assert.match(source, /base_elevation/, `${label} VOL must inherit base_elevation`);
  assert.match(source, /climate_cover/, `${label} VOL must inherit climate_cover`);
}

console.log("palette-consistency: all 67 colors match");
