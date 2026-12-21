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

test("display the native image without applying a second adjustment", async () => {
  const { createRenderer } = await moduleReady;
  let uploads = 0, lost = false;

  const gl = new Proxy({
    getParameter: () => "Hardware",
    getProgramParameter: () => true,
    getError: () => 0, NO_ERROR: 0,
    texImage2D: () => uploads++,
    isContextLost: () => lost,
    uniform1f: () => assert.fail("unexpected correction"),

  }, {get: (obj, key) => obj[key] ?? (() => {})});
  const canvas = {getContext: () => gl};
  const draw = createRenderer(canvas);
  const image = {naturalWidth: 640, naturalHeight: 420};
  draw(image);
  draw(image);
  draw(image);
  assert.equal(uploads,1);
  draw({...image});
  assert.equal(uploads,2);

  lost = true;
  assert.throws(() => draw(image), /Contexto/);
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
  t.after(() => { global.document = old; });
  const view = mountGpuPreview(id=>elements[id],()=>{});
  const image = {naturalWidth:1200,naturalHeight:1800};
  view.present(image,{photoBackend:"gpu",adapter:"Test GPU"});
  assert.equal(view.enabled,true); // WebGL failure must not disable native compute.
  assert.match(elements.gpuStatus.textContent,/Test GPU/);

  assert.equal(layers[1].hidden,false);
  assert.equal(layers[1].height,1800);
  assert.deepEqual(draws,[image]);
  view.stop();
  assert.ok(layers.every(layer=>layer.hidden));
});
