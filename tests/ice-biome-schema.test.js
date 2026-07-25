import assert from "node:assert/strict";
import { terrainProfileForBiome, validateTerrainProfile } from "../biome-schema.js";

const grounded = {
  elevation: 1800,
  relief: "flat",
  surfaceElevation: 1800,
  bedElevation: -700,
  iceThickness: 2500,
  surfaceRelief: "flat",
  bedRelief: "rolling",
  iceGrounding: "grounded",
};
assert.deepEqual(validateTerrainProfile(grounded), []);

const floating = {
  elevation: 50,
  relief: "flat",
  surfaceElevation: 50,
  bedElevation: -600,
  iceThickness: 450,
  iceGrounding: "floating",
};
assert.deepEqual(validateTerrainProfile(floating), []);

const ordinary = terrainProfileForBiome({ elevation: 400, relief: "rolling" });
assert.deepEqual(ordinary, {
  surface_elevation: 400,
  bed_elevation: 400,
  ice_thickness: 0,
  surface_relief: "rolling",
  bed_relief: "rolling",
  ice_grounding: "none",
});

assert.ok(validateTerrainProfile({ ...grounded, iceThickness: 2400 }).length > 0);
assert.ok(validateTerrainProfile({ ...floating, bedElevation: -300 }).length > 0);

console.log("ice-biome-schema: all tests passed");
