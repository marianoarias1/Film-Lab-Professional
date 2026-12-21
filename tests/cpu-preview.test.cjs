const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const code = fs.readFileSync(require.resolve("../ui/cpu-preview-worker.js"),"utf8");
const adjust = vm.runInNewContext(code + "\nadjust", {self:{}});
const pixels = new Uint8ClampedArray([32,64,96,255,160,176,192,255]);
const result = new Uint8ClampedArray(8);

test("CPU interactive preview agrees with WebGL reference swatches", () => {
  const expected = {
    exposure:[47,90,133,218,240,255], contrast:[12,52,91,170,190,209],
    highlights:[32,64,96,172,188,204], shadows:[48,80,112,160,176,192],
    whites:[32,64,96,161,177,193], blacks:[39,71,103,160,176,192],
    saturation:[24,65,107,156,177,197],
  };
  for (const [key, rgb] of Object.entries(expected)) {
    adjust(pixels, result, key, key === "exposure" ? 1 : 30);
    const values = result.filter((_, i) => i%4 !== 3);
    assert.ok(values.every((value,i) => Math.abs(value-rgb[i]) <= 1), key);
    adjust(pixels, result, key, 0);
    assert.deepEqual(result,pixels);
  }
});

test("exposure preview always uses the initial frame and leaves it intact", () => {
  const original = pixels.slice();
  for (const delta of [-5, 2, 5, -2, 0]) adjust(pixels, result, "exposure", delta);
  assert.deepEqual(pixels, original);
  assert.deepEqual(result, original);
});
