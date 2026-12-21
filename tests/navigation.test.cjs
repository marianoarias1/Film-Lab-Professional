const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createThumbnails } = require("../desktop/thumbnails.cjs");
const source = fs.readFileSync(require.resolve("../ui/navigation.js"),"utf8");
const moduleReady = import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
const files = Array.from({ length: 224 }, (_, id) => ({
  id, path: id + ".jpg", kind: "photo", settings: { exposure: id },
}));

test("prefetch respects direction, bounds, missing originals and edits", async () => {
  const {Navigation} = await moduleReady;
  const calls = [];
  const nav = new Navigation({ready:()=>true,request:async id=>{calls.push(id);return {id};}});
  nav.plan(files,files[100],-1);
  clearTimeout(nav.timer);
  await nav.pump();
  assert.deepEqual(calls,[99,101,98,102]);
  assert.equal(nav.get(files[99]).id,99);
  files[99].settings.exposure++;
  assert.equal(nav.get(files[99]),null);
  files[98].path = "replacement.jpg";
  assert.equal(nav.get(files[98]),null);
  const copy = files.slice();
  copy[1] = {...files[1],missing:true};
  nav.plan(copy,copy[0],1);
  clearTimeout(nav.timer);
  await nav.pump();
  assert.deepEqual(calls,[99,101,98,102,2]);
  for (const f of files) nav.remember(f,f.settings,{id:f.id});
  assert.equal(nav.cache.size,10);
  assert.equal(nav.get(files[0]),null);
});

test("switching during a decode discards stale background results",async()=>{
  const {Navigation} = await moduleReady;
  let finish;
  const nav = new Navigation({ready:()=>true,request:()=>new Promise(resolve=>{finish=resolve;})});
  nav.plan(files,files[50],1);
  clearTimeout(nav.timer);
  const running=nav.pump();
  nav.cancel();
  finish({id:51});
  await running;
  assert.equal(nav.cache.size,0);
});

test("navigation uses the auxiliary renderer with adjustments even for JPEG",async()=>{
  let shell = 0;
  const worker = {async start(){this.child=true;},async request(){},stop(){this.child=false;}};
  const service = createThumbnails({worker,platform:"win32",
    nativeImage:{createThumbnailFromPath(){shell++;}},
    render:async (engine,id,detail,settings)=>[engine===worker,id,detail,settings]});
  try {
    assert.deepEqual(await service.prefetch(files[3],files[3].settings),[true,3,false,{exposure:3}]);
    assert.equal(shell,0);
  } finally {service.stop();}
});
