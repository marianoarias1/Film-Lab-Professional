const test = require("node:test");
const assert = require("node:assert/strict");
const source = require("node:fs").readFileSync(require.resolve("../ui/gpu-preview.js"));
const moduleReady = import("data:text/javascript;base64," + source.toString("base64"));

test("software WebGL adapters fall back to the native preview", async () => {
  const { hardwareRenderer } = await moduleReady;
  for (const name of ["ANGLE (Google SwiftShader)", "llvmpipe", "Microsoft Basic Render Driver", "WARP", ""]) {
    assert.equal(hardwareRenderer(name), false);
  }
  assert.equal(hardwareRenderer("ANGLE (NVIDIA GeForce RTX 4060 Direct3D11)"), true);
});

test("upload the frozen preview once per source and use absolute gesture deltas", async () => {
  const { createRenderer } = await moduleReady;
  let uploads = 0, lost = false;
  const changes = [], controls = [];
  const gl = new Proxy({
    getParameter: () => "Hardware",
    getProgramParameter: () => true,
    getError: () => 0, NO_ERROR: 0,
    texImage2D: () => uploads++,
    isContextLost: () => lost,
    uniform1f: (_, value) => changes.push(value),
    uniform1i: (_, value) => controls.push(value),
  }, {get: (obj, key) => obj[key] ?? (() => {})});
  const canvas = {getContext: () => gl};
  const draw = createRenderer(canvas);
  const image = {naturalWidth: 640, naturalHeight: 420};
  draw(image, "exposure", .5);
  draw(image, "exposure", 1);
  draw(image, "exposure", 0);
  assert.equal(uploads,1);
  draw({...image}, "saturation", 15);
  assert.equal(uploads,2);
  assert.deepEqual(changes,[.5,1,0,15]);
  assert.deepEqual(controls,[0,0,0,6]);
  lost = true;
  assert.throws(() => draw(image, "contrast", 5), /Contexto/);
  assert.throws(() => createRenderer({getContext:()=>null}), /WebGL/);
});

test("final frame stays on the same canvas without blocking background previews", async t => {
  const {mountGpuPreview} = await moduleReady;
  const layers = [], draws = [];
  const elements = {gpuEnabled:{checked:true},gpuStatus:{},imageWrap:{append:layer=>layers.push(layer)}};
  const old = global.document;
  global.document = {createElement:()=>({
    style:{}, setAttribute(){}, addEventListener(){},
    getContext: type => type === "webgl2" ? null : {drawImage:image=>draws.push(image)},
  })};
  global.cancelAnimationFrame = () => {};
  t.after(() => { global.document = old; delete global.cancelAnimationFrame; });
  const view = mountGpuPreview(id=>elements[id],()=>{});
  const image = {naturalWidth:1200,naturalHeight:1800};
  view.present(image,{photoBackend:"gpu",adapter:"Test GPU"});
  assert.equal(view.enabled,true); // WebGL failure must not disable native compute.
  assert.match(elements.gpuStatus.textContent,/Test GPU/);
  assert.equal(view.visible,false);
  assert.equal(layers[1].hidden,false);
  assert.equal(layers[1].height,1800);
  assert.deepEqual(draws,[image]);
  view.stop();
  assert.ok(layers.every(layer=>layer.hidden));
});
