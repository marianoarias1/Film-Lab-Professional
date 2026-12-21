const test = require("node:test");
const assert = require("node:assert/strict");
const source = require("node:fs").readFileSync(require.resolve("../ui/scopes.js"));
const scopes = import("data:text/javascript;base64," + source.toString("base64"));

test("scope brightness tracks density independently of preview size", async () => {
  const { traceIntensity } = await scopes;
  assert.equal(traceIntensity(0, 100), 0);
  assert.equal(traceIntensity(0, 0), 0);
  assert.ok(Math.abs(traceIntensity(1, 100) - traceIntensity(10, 1000)) < 1e-12);
  assert.ok(traceIntensity(1, 1000) < traceIntensity(10, 1000));
  assert.ok(traceIntensity(10, 1000) > .4);
  assert.ok(traceIntensity(100, 1000) > .8);
  assert.ok(traceIntensity(1000, 1000, 2.5) < 1);
});

test("trace gain changes display intensity without moving RGB samples", async () => {
  const { analyzeRGB, traceIntensity } = await scopes;
  const { wave, histogram } = analyzeRGB(new Uint8ClampedArray([255, 127, 0, 255]), 1, 1, true);
  for (const [c, level] of [255, 127, 0].entries()) {
    const count = wave[c][(255 - level) * 256];
    assert.equal(count, 1);
    assert.ok(traceIntensity(count, 1, .25) < traceIntensity(count, 1, 2.5));
    assert.equal(histogram[c][level], 1);
  }
});
