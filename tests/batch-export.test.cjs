const test = require("node:test");
const assert = require("node:assert/strict");
const code = require("node:fs").readFileSync(require.resolve("../ui/export-progress.js"));
const ready = import("data:text/javascript;base64," + code.toString("base64"));

test("224 photos advance monotonically and only finish after committing", async () => {
  const {progressView} = await ready;
  let last=0;
  for(let n=0;n<224;n++) {
    for(const fraction of [0,.2,.7,.95,1]) {
      const view=progressView({fileTotal:224,fileIndex:n,fraction,elapsedSeconds:2*n,completedSeconds:2*n});
      assert.ok(view.fraction>=last && view.fraction<1);
      if(n) assert.ok(view.eta);
      last=view.fraction;
    }
    last=progressView({fileTotal:224,fileIndex:n,committed:true,elapsedSeconds:2*n+2}).fraction;
    assert.equal(last,(n+1)/224);
  }
});

test("show only confirmed backend, distinguish fallback and intentional CPU",async()=>{
  const {progressView,exportSummary}=await ready;
  assert.equal(progressView({gpuRequested:true}).encoder,"");
  assert.match(progressView({photoBackend:"gpu",adapter:"RTX 4060"}).encoder,/RTX 4060/);
  assert.match(progressView({photoBackend:"cpu",gpuRequested:true}).fallback,/respaldo/);
  assert.equal(progressView({photoBackend:"cpu",gpuRequested:false}).fallback,"");
  assert.match(exportSummary(["gpu","cpu","gpu"].map(photoBackend=>({diagnostics:{photoBackend}}))),/2 GPU \/ 1 CPU/);
});
