import assert from "node:assert/strict";
import { eraseConnectedZone, eraseZoneCells } from "../zone-erase-logic.js";

const brushGrid = [
  ["AAA", "AAA", "BBB"],
  ["AAA", "BBB", "BBB"],
];
assert.equal(
  eraseZoneCells(brushGrid, [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }], (x) => x !== 1),
  2,
);
assert.deepEqual(brushGrid[0], ["___", "AAA", "___"]);

const magicGrid = [
  ["AAA", "AAA", "BBB", "AAA"],
  ["AAA", "BBB", "BBB", "AAA"],
  ["CCC", "CCC", "BBB", "AAA"],
];
assert.equal(eraseConnectedZone(magicGrid, 0, 0, () => true), 3);
assert.equal(magicGrid[0][3], "AAA", "diagonal/separate same color must remain");
assert.equal(magicGrid[2][0], "CCC");
assert.equal(eraseConnectedZone(magicGrid, 0, 0, () => true), 0);

console.log("zone-erase-logic: all tests passed");
