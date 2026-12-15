const test=require('node:test');
const assert=require('node:assert/strict');
const {refineSuggestion}=require('../desktop/scene-refinement.cjs');
function square(x0,x1){
  const bytes=Buffer.alloc(512*512,192);
  for(let y=100;y<400;y++)bytes.fill(64,y*512+x0,y*512+x1);
  return bytes.toString('base64');
}
const raster=square(100,300);
test('interior prompts, padded box, contour changes only',async()=>{
  const next=await refineSuggestion(async({points,box})=>{
    assert.ok(points.length>1&&points.length<=5);
    assert.ok(points.every(p=>p.x*512>100&&p.x*512<300&&p.y*512>100&&p.y*512<400));
    assert.ok(box[0]*512<100&&box[2]*512>300);
    const grid=Buffer.from(square(98,302),'base64');
    grid.writeInt8(-80,250*512+200);
    grid.writeInt8(80,250*512+380);
    return {raster:grid.toString('base64')};
  },{raster});
  const data=Buffer.from(next,'base64');
  assert.ok(data.readInt8(250*512+99)>0);
  assert.equal(data.readInt8(250*512+200),64);
  assert.equal(data.readInt8(250*512+380),-64);
});
test('discard a different subject, severe losses and excessive expansion',async()=>{
  for(const other of [square(300,500),square(100,220),square(0,450)]){
    assert.equal(await refineSuggestion(async()=>({raster:other}),{raster}),null);
  }
});
test('empty or invalid suggestions do not invoke inference',async()=>{
  const reject=()=>assert.fail('unnecessary inference');
  assert.equal(await refineSuggestion(reject,{raster:square(0,0)}),null);
  await assert.rejects(refineSuggestion(reject,{raster:'bad'}),/inválida/);
});

const {scenePipeline}=require('../desktop/scene-refinement.cjs');
const detections=async()=>['a','b','c'].map(raster=>({shape:{raster}}));
test('finish every suggestion before publishing results and preserve rejected masks',async()=>{
  const progress=[],calls=[];
  const pipeline=scenePipeline(detections,null,async(_,payload)=>{
    calls.push(payload.raster);
    return payload.raster==='b'?null:payload.raster+'!';
  });
  const {items,failed}=await pipeline.analyze({},(i,n)=>progress.push([i,n]));
  assert.deepEqual(calls,['a','b','c']);
  assert.deepEqual(progress,[[1,3],[2,3],[3,3]]);
  assert.deepEqual(items.map(x=>x.shape.raster),['a!','b','c!']);
  assert.equal(failed,false);
});
test('cancel during inference discards the batch and skips pending subjects',async()=>{
  let calls=0;
  const pipeline=scenePipeline(detections,null,async()=>{
    calls++;pipeline.cancel();return 'discard';
  });
  assert.equal(await pipeline.analyze({}),null);
  assert.equal(calls,1);
});
test('offline model failure retains proposals without repeated download attempts',async()=>{
  let calls=0;
  const pipeline=scenePipeline(detections,null,async()=>{calls++;throw Error('offline');});
  const result=await pipeline.analyze({});
  assert.equal(result.failed,true);
  assert.deepEqual(result.items,await detections());
  assert.equal(calls,1);
});
