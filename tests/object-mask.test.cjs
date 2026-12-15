const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const {inflateRawSync} = require('node:zlib');
const {engineShape,selector} = require('../desktop/object-mask.cjs');
const {ProjectStore,ENGINE} = require('../desktop/project-store.cjs');

test('object coverage, composition, save and LightCraft wire format', async t=>{
  const {maskCoverage}=await import('../ui/mask-geometry.js');
  const dir=await fs.mkdtemp(path.join(require('node:os').tmpdir(),'object-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const grid=Buffer.alloc(65536,192);
  for(let y=0;y<256;y++)grid.fill(64,y*256,y*256+128);
  const shape={kind:'object',hint:[{x:.1,y:.4}],raster:grid.toString('base64')};
  const mask={components:[{op:'add',shape}]};
  const project={schemaVersion:1,engineVersion:ENGINE,files:[{id:'a',path:__filename,kind:'photo',settings:{masks:[mask]}}]};
  const store=new ProjectStore(), file=path.join(dir,'test.flpro');
  await store.save(file,project);
  const copy=(await store.read(file)).files[0].settings.masks[0];
  assert.deepEqual(copy,mask);
  const b={width:3,height:2};
  const a=maskCoverage(copy,b);
  assert.ok(a[0]>.99 && a[1]===.5 && a[5]<.01);
  const wire=JSON.parse(JSON.stringify(copy,engineShape)).components[0].shape;
  assert.equal(wire.seg.side,256);
  assert.deepEqual(inflateRawSync(Buffer.from(wire.seg.data,'base64')),grid);
  copy.components.push({op:'subtract',shape});
  assert.ok(maskCoverage(copy,b)[0]<.01);
  copy.components[1].op='intersect';
  assert.ok(maskCoverage(copy,b)[0]>.99);
  copy.invert=true;
  assert.ok(maskCoverage(copy,b)[0]<.01);
});

test('reject invalid points before downloading weights',async()=>{
  await assert.rejects(selector('')({rgba:new Uint8Array(4),width:1,height:1,points:[{x:2,y:0}]}),/inválida/);
});

test('local SlimSAM click and stroke', {skip:!process.env.FILMLAB_TEST_MODELS}, async()=>{
  const select=selector(process.env.FILMLAB_TEST_MODELS);
  const rgba=new Uint8Array(1024*768*4).fill(255);
  for(let i=0;i<1024*768;i++)if(Math.hypot(i%1024-512,Math.floor(i/1024)-384)<220)rgba[i*4+1]=rgba[i*4+2]=0;
  for(const points of [[{x:.5,y:.5}],[{x:.4,y:.5},{x:.6,y:.5}]]){
    const result=await select({rgba,width:1024,height:768,points});
    const data=Buffer.from(result.raster,'base64');
    assert.ok(data.readInt8(32896)>0 && data.readInt8(0)<0);
  }
});
