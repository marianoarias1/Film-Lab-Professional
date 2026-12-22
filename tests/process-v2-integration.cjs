const {Engine}=require('../desktop/engine.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {deflateSync}=require('node:zlib');
function chunk(name,data){
 const tag=Buffer.from(name),n=Buffer.alloc(4),crc=Buffer.alloc(4);n.writeUInt32BE(data.length);
 let v=0xffffffff;for(const b of Buffer.concat([tag,data])){v^=b;for(let i=0;i<8;i++)v=(v>>>1)^((v&1)?0xedb88320:0);}crc.writeUInt32BE((v^0xffffffff)>>>0);
 return Buffer.concat([n,tag,data,crc]);
}
function chart(){
 const w=384,h=256,scan=Buffer.alloc((w*3+1)*h);let seed=22;
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  seed=(Math.imul(seed,1664525)+1013904223)>>>0;
  const n=(seed>>>27)-16,i=y*(w*3+1)+1+x*3,base=x<w/2?90:170;
  scan[i]=base+n;scan[i+1]=base;scan[i+2]=base-n;
 }
 const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(w);ihdr.writeUInt32BE(h,4);ihdr[8]=8;ihdr[9]=2;
 return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(scan)),chunk('IEND',Buffer.alloc(0))]);
}
(async()=>{
 const out=path.resolve('tests/fixtures/results');await fs.mkdir(out,{recursive:true});
 const source=path.join(out,'process-noise.png');await fs.writeFile(source,chart());
 const e=new Engine(process.env.FILMLAB_ENGINE||path.resolve('native/target/release/filmlab-professional-engine'+(process.platform==='win32'?'.exe':'')));
 try{
  await e.start();await e.request('open',{key:'v2',kind:'photo',path:source});
  const streamOutput=path.join(out,'unused-'+Date.now()+'.png');
  for(const gpu of [false,true]){
   const frame=await e.request('preview',{key:'v2',settings:{contrast:91,exposure:-.7},gpu,
    edge:384,streamBitmap:true,output:streamOutput});
   assert.equal(frame.bitmap.toString('ascii',0,2),'BM');
   assert.equal(frame.bitmap.length,54+frame.width*frame.height*4);
   assert.equal(frame.bitmap.readInt32LE(22),-frame.height);
   await assert.rejects(fs.stat(streamOutput),{code:'ENOENT'});
  }
  const common={denoise:65,denoiseColor:85,sharpness:30,sharpenRadius:1.2,exposure:.2,highlights:-35,shadows:25,saturation:25};
  const preview=async(version,suffix,draft=false)=>{
   const output=path.join(out,'process-'+suffix+'.png');
   const r=await e.request('preview',{key:'v2',settings:{...common,...(version?{processVersion:version}:{})},edge:384,draft,output});
   assert.equal(r.previewDiagnostics.processVersion,2);assert.equal(r.previewDiagnostics.photoDetailRevision,1);return fs.readFile(output);
  };
  for(const draft of [false,true]){
   const legacy=await preview(null,'legacy-'+draft,draft),v1=await preview(1,'v1-'+draft,draft),v2=await preview(2,'v2-'+draft,draft);
   assert.deepEqual(legacy,v1);assert.deepEqual(v1,v2);
   assert.deepEqual(v1,await preview(1,'back-v1-'+draft,draft));
   assert.deepEqual(v2,await preview(2,'back-v2-'+draft,draft));
  }
  for(const version of [1,2]){
   await e.request('open',{key:'v2',kind:'photo',path:source});
   const output=path.join(out,'process-v'+version+'-export.png');
   const r=await e.request('export',{key:'v2',path:source,settings:{...common,processVersion:version},output});
   assert.equal(r.diagnostics.processVersion,2);assert.equal(r.diagnostics.photoDetailRevision,1);assert.equal(r.diagnostics.settings.processVersion,2);
   const direct=path.join(out,'direct-'+version+'.png');
   const batch=await e.request('export',{key:'unopened',directPhoto:true,path:source,settings:common,output:direct});
   assert.equal(batch.diagnostics.photoBackend,'cpu');
   assert.equal(batch.diagnostics.directPhoto,true);
   const bytes=await fs.readFile(output);
   assert.deepEqual(await fs.readFile(direct),bytes);
   assert.equal(bytes[24],16);assert(bytes.includes(Buffer.from('iCCP')));
   await e.request('open',{key:'reopen',kind:'photo',path:output});
   await e.request('preview',{key:'reopen',settings:{},edge:384,output:path.join(out,'process-reopened-'+version+'.png')});
  }
  await e.request('open',{key:'v2',kind:'photo',path:source});
  const jpeg=await e.request('export',{key:'unopened',directPhoto:true,gpu:true,path:source,settings:common,output:path.join(out,'batch.jpg')});
  assert.ok(['gpu','cpu'].includes(jpeg.diagnostics.photoBackend));
  assert.equal(jpeg.diagnostics.gpuRequested,true);
  const input=path.join(out,'batch.jpg');
  const settings={contrast:91,exposure:-.7};
  const job={directPhoto:true,key:'unopened',path:input,settings,gpu:false};
  const reference=path.join(out,'serial.jpg');
  await e.request('export',{...job,output:reference});
  for(const gpu of [false,true]){
   const first=await e.request('export',{...job,gpu,pipeline:true,settings:{contrast:12},
    nextPhoto:{path:input,settings},followingPath:input,output:path.join(out,'first.jpg')});
   const second=await e.request('export',{...job,gpu,pipeline:true,nextPhoto:{path:input,settings},
    output:path.join(out,'second.jpg')});
   assert.equal(second.diagnostics.prefetched,true);
   if(first.diagnostics.photoBackend==='gpu') assert.equal(second.diagnostics.overlappedGrade,true);
   if(!gpu) assert.deepEqual(await fs.readFile(reference),await fs.readFile(path.join(out,'second.jpg')));
   const third=await e.request('export',{...job,gpu,pipeline:true,settings:{contrast:-12},output:path.join(out,'third.jpg')});
   assert.equal(third.diagnostics.overlappedGrade,false);
   assert.notDeepEqual(await fs.readFile(path.join(out,'third.jpg')),await fs.readFile(path.join(out,'second.jpg')));
   await e.request('batch-end');
  }
  const detail=path.join(out,'process-detail.png'),before=path.join(out,'process-before.png');
  const details=[];
  for(const version of [1,2,1]){
   await e.request('detail-preview',{key:'v2',path:source,x:.5,y:.5,width:192,height:128,settings:{...common,processVersion:version},output:detail,beforeOutput:before});
   details.push(await fs.readFile(detail));
  }
  assert.deepEqual(details[0],details[1]);assert.deepEqual(details[0],details[2]);
  await assert.rejects(()=>e.request('preview',{key:'v2',settings:{processVersion:3},edge:384,output:detail}),/proceso/);
  await e.request('open',{key:'video',kind:'video',path:path.resolve('tests/fixtures/clip.mp4')});
  const vr=await e.request('preview',{key:'video',settings:{processVersion:2},time:.1,edge:160,output:path.join(out,'process-video.png')});
  assert.equal(vr.previewDiagnostics.processVersion,1);
  console.log('Photos always V2: missing/legacy/current markers, Full/Draft/export/detail, PNG16 ICC and reopening: OK');
 }finally{e.stop();}
})().catch(err=>{console.error(err);process.exitCode=1;});
