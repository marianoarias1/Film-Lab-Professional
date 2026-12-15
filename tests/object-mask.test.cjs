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
  for(const points of [[{x:.5,y:.5}],[{x:.4,y:.5},{x:.6,y:.5},{x:.8,y:.5,negative:true}]]){
    const result=await select({rgba,width:1024,height:768,points});
    const data=Buffer.from(result.raster,'base64');
    assert.ok(data.readInt8(131328)>0 && data.readInt8(0)<0);
  }
});

test('dark colour boundary guides upsampling and softness matches engine',async()=>{
  const {refine}=require('../desktop/object-mask.cjs');
  const {maskCoverage}=await import('../ui/mask-geometry.js');
  const rgba=Buffer.alloc(512*512*4);
  const logits=new Int8Array(65536);
  for(let i=0;i<65536;i++)logits[i]=i%256<128?32:-32;
  for(let i=0;i<512*512;i++)rgba.fill(i%512<256?10:32,i*4,i*4+4);
  const guided=refine(logits,rgba,512,512);
  const flat=refine(logits,rgba.fill(10),512,512);
  assert.ok(guided.readInt8(255)>flat.readInt8(255));
  assert.ok(guided.readInt8(256)<flat.readInt8(256));
  const shape={kind:'object',raster:guided.toString('base64'),hint:[{x:.2,y:.5},{x:.7,y:.5,negative:true}]};
  for(const softness of [-50,0,50]){
    shape.softness=softness;
    const wire=engineShape('shape',shape);
    assert.equal(wire.hint.length,1);
    assert.equal(wire.seg.side,512);
    const grid=inflateRawSync(Buffer.from(wire.seg.data,'base64'));
    const alpha=maskCoverage({components:[{shape}]},{width:512,height:512});
    assert.ok(Math.abs(alpha[255]-1/(1+Math.exp(-grid.readInt8(255)/8)))<1e-6);
  }
});

test('zoom only for compact objects and reject a conflicting second pass',()=>{
  const {detailCrop,consistent}=require('../desktop/object-mask.cjs');
  const coarse=new Int8Array(65536).fill(-20);
  for(let y=80;y<176;y++)coarse.fill(20,y*256+80,y*256+176);
  const crop=detailCrop(coarse,[{x:.5,y:.5}]);
  assert.ok(crop.size<.6);
  assert.equal(consistent(coarse,new Int8Array(65536),crop),false);
  assert.equal(detailCrop(coarse.fill(20),[]),null);
});

test('only keep prompted islands and respect a tight frame',()=>{
  const {isolate}=require('../desktop/object-mask.cjs');
  const grid=Buffer.alloc(512*512,222);
  for(let y=100;y<400;y++){
    grid.fill(40,y*512+30,y*512+200);
    grid.fill(40,y*512+300,y*512+490);
  }
  const left={x:.25,y:.5},right={x:.75,y:.5};
  const one=isolate(Buffer.from(grid),[left]);
  assert.ok(one.readInt8(256*512+128)>0);
  assert.ok(one.readInt8(256*512+384)<0);
  const two=isolate(Buffer.from(grid),[left,right],[.15,.1,.90,.9]);
  assert.ok(two.readInt8(256*512+384)>0);
  assert.ok(two.readInt8(256*512+50)<0);
  assert.throws(()=>isolate(grid,[left],[.6,0,1,1]),/vacía/);
});

test('corrections keep prior coverage in the requested direction',()=>{
  const {correct}=require('../desktop/object-mask.cjs');
  for(const side of [256,512]){
    const old=Buffer.alloc(side*side,40);
    old.fill(216,old.length/2);
    const next=Buffer.alloc(512*512,220);
    next.fill(36,next.length/2);
    const add=correct(Buffer.from(next),old.toString('base64'),false);
    const remove=correct(Buffer.from(next),old.toString('base64'),true);
    assert.deepEqual([add.readInt8(0),add.readInt8(add.length-1)],[40,36]);
    assert.deepEqual([remove.readInt8(0),remove.readInt8(remove.length-1)],[-36,-40]);
  }
});
