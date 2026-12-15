const test=require('node:test');
const assert=require('node:assert/strict');
const {eligible,extract}=require('../desktop/portrait.cjs');
const {scenePipeline}=require('../desktop/scene-refinement.cjs');
const {engineShape}=require('../desktop/object-mask.cjs');
const area=512*512;
function rect(map,x,y,w,h,label){
  for(let j=y;j<y+h;j++)map.fill(label,j*512+x,j*512+x+w);
}
function item(size){
  const bytes=Buffer.alloc(area,156);
  rect(bytes,10,10,size,size,80);
  return {person:true,shape:{raster:bytes.toString('base64')}};
}
test('skip tiny people and non-person categories',()=>{
  assert.equal(eligible(item(20)),false);
  assert.equal(eligible(item(160)),true);
  assert.equal(eligible({...item(160),person:false}),false);
});
test('parts stay inside the person, exclude clothing from skin and use native object format',()=>{
  const person=new Int8Array(area).fill(-100),body=new Uint8Array(area),face=new Uint8Array(area);
  rect(person,10,10,160,300,80);
  rect(body,0,180,300,150,4);
  rect(body,60,165,20,20,15);
  rect(face,20,20,100,100,1);
  rect(face,35,50,20,10,4);
  rect(face,35,40,25,5,6);
  rect(face,40,90,30,5,11);
  rect(face,40,95,30,5,10);
  rect(face,20,10,120,10,13);
  const image={rgba:Buffer.alloc(area*4,190),width:512,height:512};
  const parts=extract(image,person,body,face);
  const named=Object.fromEntries(parts.map(p=>[p.name,p]));
  const contains=(name,x,y)=>Buffer.from(named[name].shape.raster,'base64').readInt8(y*512+x)>0;
  assert.ok(contains('Rostro',40,53)&&!contains('Piel del rostro',40,53));
  assert.ok(contains('Ojos',40,53)&&contains('Labios',50,92)&&contains('Cejas',42,42));
  assert.ok(contains('Cabello',60,15)&&contains('Piel del cuerpo',70,180));
  assert.ok(contains('Ropa',110,205)&&!contains('Ropa',200,205));
  assert.equal(named.Dientes.estimated,true);
  assert.equal(named.Iris,undefined);
  for(const part of parts)assert.equal(engineShape('shape',part.shape).seg.side,512);
});
test('finish portrait processing after refinement and preserve scene on model failure',async()=>{
  const progress=[];
  const pipe=scenePipeline(async()=>[item(160),item(160)],null,async()=>null,{
    eligible,parse:async(_,person)=>{
      if(progress.length===4)throw Error('offline');
      return [{name:'Cabello',shape:person.shape}];
    }
  });
  const result=await pipe.analyze({},(i,n,stage)=>progress.push(stage));
  assert.deepEqual(progress,[undefined,undefined,'portrait','portrait']);
  assert.equal(result.items[0].parts[0].name,'Cabello');
  assert.equal(result.items.length,2);
  assert.equal(result.portraitFailed,true);
});
test('switching photos discards pending portrait suggestions',async()=>{
  const pipe=scenePipeline(async()=>[item(100)],null,async()=>null,{
    eligible,parse:async()=>{pipe.cancel();return [];}
  });
  assert.equal(await pipe.analyze({}),null);
});
