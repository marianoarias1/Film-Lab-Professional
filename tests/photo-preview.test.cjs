const test = require("node:test");
const assert = require("node:assert/strict");
const source = require("node:fs").readFileSync(require.resolve("../ui/preview-queue.js"));
const ready = import("data:text/javascript;base64," + source.toString("base64"));
const tick = () => new Promise(resolve => setImmediate(resolve));
const photo = (contrast, gpu, interactive=true) => ({
  id:"DSC01900.JPG", time:0, draft:false, interactive, refinement:!interactive, gpu,
  settings:{contrast, exposure:-0.7, highlights:-9, shadows:-14, whites:10, blacks:-3},
});

for (const gpu of [true,false]) {
  test("reuse contrast 91 during render and after presentation, gpu=" + gpu, async () => {
    const {PreviewQueue} = await ready;
    const calls = [], shown = [];
    const gate = Promise.withResolvers();
    const queue = new PreviewQueue({
      render: job => { calls.push(structuredClone(job)); return gate.promise; },
      present: (_, job) => { shown.push(job); },
    });
    queue.requestPhoto(photo(91,gpu));
    await tick();
    assert.equal(queue.requestPhoto(photo(91,gpu,false)),true);
    gate.resolve();
    await tick();
    assert.equal(queue.requestPhoto(photo(91,gpu,false)),true);
    await tick();
    assert.equal(calls.length,1);
    assert.equal(calls[0].draft,false);
    assert.equal(shown.length,1);
    assert.equal(shown[0].refinement,true);
    assert.equal(shown[0].settings.contrast,91);
    assert.equal(queue.requestPhoto(photo(91,!gpu)),false);
    queue.invalidate();
    assert.equal(queue.requestPhoto(photo(91,gpu)),false);
  });
}

test("replace pending inputs and suppress an obsolete frame after release", async () => {
  const {PreviewQueue} = await ready;
  const gate = Promise.withResolvers(), calls = [], shown = [];
  const queue = new PreviewQueue({
    render: job => { calls.push(job.settings.contrast); return gate.promise; },
    present: (_,job) => { shown.push(job.settings.contrast); },
  });
  queue.requestPhoto(photo(10,true));
  await tick();
  for (let n=11;n<=91;n++) queue.requestPhoto(photo(n,true));
  assert.equal(queue.requestPhoto(photo(91,true,false)),true);
  gate.resolve();
  await tick();
  assert.deepEqual(calls,[10,91]);
  assert.deepEqual(shown,[91]);
});
