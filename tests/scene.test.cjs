const test=require('node:test');
const assert=require('node:assert/strict');
const {segment,detector}=require('../desktop/scene.cjs');

function predictions(entries){
  const n=entries.length,w=64,h=32;
  const logits=new Float32Array(n*251),masks=new Float32Array(n*w*h).fill(-8);
  entries.forEach(([id,left,right,confidence=15],i)=>{
    logits[i*251+id]=confidence;
    for(let y=0;y<h;y++)masks.fill(8,(i*h+y)*w+left,(i*h+y)*w+right);
  });
  return {logits:{dims:[1,n,251],data:logits},pred_masks:{dims:[1,n,h,w],data:masks}};
}
test('two people remain distinct, with duplicates and wall removed',()=>{
  const items=segment(predictions([[1,0,22],[1,0,22,13],[1,24,43],[199,43,64]]));
  assert.deepEqual(items.map(x=>x.name),['Persona 1','Persona 2']);
  assert.ok(items[0].primary);
  assert.ok(items[0].seed.x>.4&&items[1].seed.x<.4);
  for(let i=0;i<65536;i++)assert.ok(items[0].grid[i]<0||items[1].grid[i]<0);
});
test('vehicle beats bystander, stuff is grouped, sky is separate',()=>{
  const items=segment(predictions([[1,0,3],[8,4,34],[184,34,40],[193,41,46],[187,46,55],[197,55,64]]));
  assert.equal(items.find(i=>i.primary).name,'Vehículo');
  assert.deepEqual(items.map(i=>i.name).sort(),['Arquitectura','Cielo','Persona','Vegetación','Vehículo']);
  assert.equal(segment(predictions([[17,2,50]]))[0].name,'Gato');
  assert.equal(segment(predictions([[18,2,50]]))[0].name,'Perro');
});
test('empty, low-confidence and unsupported regions do not create a subject',()=>{
  assert.deepEqual(segment(predictions([[250,0,20],[1,20,35,2],[191,35,64]])),[]);
  assert.equal(segment(predictions([[187,0,64]]))[0].primary,false);
});
test('invalid image rejected before model download',async()=>{
  await assert.rejects(detector('')({width:1024,height:1024,rgba:new Uint8Array(3)}),/inválida/);
});
