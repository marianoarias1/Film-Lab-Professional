const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { deflateRawSync } = require('node:zlib');

const revision = '5850ab45f587c112167512ffef949107115e26a0';
const models = [
  ['vision_encoder', 'cce23c7b2e5d4f330932738fb67ba518e04b0d99ccdd1cccd22a7da4e01f2971'],
  ['prompt_encoder_mask_decoder', 'cb90b279f549d2cab7fd6e20c38522438c65d84bdcca3d2a764cff7d857fdce2']
];
async function weights(dir, [name, hash]) {
  return modelBytes(dir,hash,'https://huggingface.co/Xenova/slimsam-77-uniform/resolve/' +
    revision + '/onnx/' + name + '_quantized.onnx');
}
async function modelBytes(dir,hash,url) {
  const file = path.join(dir, hash + '.onnx');
  const valid = bytes => createHash('sha256').update(bytes).digest('hex') === hash;
  const cached = await fs.readFile(file).catch(() => null);
  if (cached && valid(cached)) return cached;
  const response = await fetch(url, {signal: AbortSignal.timeout(120000)});
  if (!response.ok) throw Error('Modelo no disponible');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!valid(bytes)) throw Error('Modelo incompleto');
  await fs.mkdir(dir, {recursive:true});
  await fs.writeFile(file, bytes);
  return bytes;
}

function detailCrop(grid,points){
  let left=1,top=1,right=0,bottom=0;
  function include(x,y){
    left=Math.min(left,x);right=Math.max(right,x);
    top=Math.min(top,y);bottom=Math.max(bottom,y);
  }
  for(let i=0;i<grid.length;i++)if(grid[i]>0)include((i%256+.5)/256,((i>>8)+.5)/256);
  for(const p of points)include(p.x,p.y);
  const size=Math.max(.2,1.45*Math.max(right-left,bottom-top));
  if(size>.82)return null;
  const origin=mid=>Math.min(1-size,Math.max(0,mid-size/2));
  return {x:origin((left+right)/2),y:origin((top+bottom)/2),size};
}

function consistent(coarse,fine,crop){
  let intersection=0,union=0;
  for(let i=0;i<65536;i++){
    const x=Math.floor(crop.x*256+(i%256+.5)*crop.size);
    const y=Math.floor(crop.y*256+((i>>8)+.5)*crop.size);
    const a=coarse[y*256+x]>0,b=fine[i]>0;
    if(a||b)union++;
    if(a&&b)intersection++;
  }
  return intersection>.6*union;
}

// Joint bilateral upsampling. Give nearby samples with matching colours more
// weight, with a narrower colour range in shadows. Preserve confident interiors.
function refine(coarse,rgba,w,h,fine,crop){
  const out=Buffer.alloc(512*512);
  const pixel=(x,y)=>4*(Math.min(h-1,Math.floor(y*h))*w+Math.min(w-1,Math.floor(x*w)));
  for(let y=0;y<512;y++)for(let x=0;x<512;x++){
    const u=(x+.5)/512,v=(y+.5)/512;
    const inside=fine&&u>=crop.x&&v>=crop.y&&u<crop.x+crop.size&&v<crop.y+crop.size;
    const grid=inside?fine:coarse, scale=inside?crop.size:1;
    const ox=inside?crop.x:0,oy=inside?crop.y:0;
    const a=(u-ox)*256/scale-.5,b=(v-oy)*256/scale-.5;
    const cx=Math.round(a),cy=Math.round(b),center=grid[cy*256+cx];
    let value=center;
    if(Math.abs(center)<70){
      const p=pixel(u,v),range=9+(rgba[p]+rgba[p+1]+rgba[p+2])*.035;
      let sum=0,total=0;
      for(let j=Math.max(0,cy-2);j<=Math.min(255,cy+2);j++)
        for(let i=Math.max(0,cx-2);i<=Math.min(255,cx+2);i++){
          const q=pixel(ox+(i+.5)*scale/256,oy+(j+.5)*scale/256);
          const color=(rgba[p]-rgba[q])**2+(rgba[p+1]-rgba[q+1])**2+(rgba[p+2]-rgba[q+2])**2;
          const weight=Math.exp(-.65*((a-i)**2+(b-j)**2)-color/(3*range*range));
          total+=weight;sum+=grid[j*256+i]*weight;
        }
      if(total>1e-6)value=sum/total;
    }
    out.writeInt8(Math.round(value),y*512+x);
  }
  return out;
}

// Retain only islands reached by a positive prompt. Keep a narrow transition
// around the retained contour but suppress residual opacity elsewhere.
function isolate(grid,points,box){
  const side=512,seen=new Uint8Array(grid.length),queue=new Int32Array(grid.length);
  let tail=0;
  const inside=(x,y)=>!box||((x+.5)/side>=box[0]&&(x+.5)/side<=box[2]&&(y+.5)/side>=box[1]&&(y+.5)/side<=box[3]);
  function visit(i){
    if(!seen[i]&&grid[i]>0&&grid[i]<128&&inside(i%side,i>>9)){
      seen[i]=1;queue[tail++]=i;
    }
  }
  for(const p of points){
    if(p.negative)continue;
    const x=Math.min(511,Math.floor(p.x*512)),y=Math.min(511,Math.floor(p.y*512));
    const start=tail;
    for(let r=0;r<=4&&tail===start;r++){
      for(let j=Math.max(0,y-r);j<=Math.min(511,y+r);j++)
        for(let i=Math.max(0,x-r);i<=Math.min(511,x+r);i++)visit(j*512+i);
    }
  }
  if(!tail)throw Error('Selección vacía');
  for(let head=0;head<tail;head++){
    const i=queue[head],x=i%512,y=i>>9;
    if(x)visit(i-1);
    if(x<511)visit(i+1);
    if(y)visit(i-512);
    if(y<511)visit(i+512);
  }
  for(let i=0;i<grid.length;i++){
    if(seen[i])continue;
    const x=i%512,y=i>>9;
    if(!inside(x,y)||grid[i]<128){grid[i]=129;continue;}
    if(!(x&&seen[i-1]||x<511&&seen[i+1]||y&&seen[i-512]||y<511&&seen[i+512]))
      grid[i]=Math.max(129,Math.min(176,grid[i]));
  }
  return grid;
}

// Corrections are monotone. Excluding background cannot add a wall elsewhere,
// and including a sleeve cannot remove the face. Older projects use 256².
function correct(grid,prior,negative){
  if(typeof prior!=='string'||![87384,349528].includes(prior.length))return grid;
  const old=Buffer.from(prior,'base64');
  if(![65536,262144].includes(old.length))return grid;
  const combine=negative?Math.min:Math.max;
  for(let i=0;i<grid.length;i++){
    const j=old.length===grid.length?i:(i>>10)*256+((i%512)>>1);
    grid.writeInt8(combine(grid.readInt8(i),old.readInt8(j)),i);
  }
  return grid;
}

function selector(dir) {
  let sessions, lastKey, embeddings, running = false;
  return async ({rgba, width:w, height:h, points, box, prior}) => {
    if (running || ![w,h].every(n => Number.isInteger(n) && n > 0 && n <= 1024) ||
        !(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray) || rgba.length !== w*h*4 ||
        !Array.isArray(points) || !points.length || points.length > 32 || points[0]?.negative ||
        !points.every(p => p && (p.negative===undefined || typeof p.negative==='boolean') && [p.x,p.y].every(t => Number.isFinite(t) && t >= 0 && t <= 1)))
      throw Error('Selección inválida');
    if(box!==undefined&&(!Array.isArray(box)||box.length!==4||
        !box.every(n=>Number.isFinite(n)&&n>=0&&n<=1)||box[2]-box[0]<.01||box[3]-box[1]<.01))
      throw Error('Encuadre inválido');
    running = true;
    try {
      const ort = require('onnxruntime-node');
      sessions ??= await Promise.all(models.map(async model =>
        ort.InferenceSession.create(await weights(dir,model), {enableCpuMemArena:false,enableMemPattern:false,intraOpNumThreads:4, executionProviders:['cpu']})));
      const [encoder,decoder] = sessions;
      async function predict(rgba,w,h,points,cache) {
        const key = createHash('sha256').update(rgba).digest('hex') + ':' + w;
        let features=embeddings;
        if (!cache || lastKey !== key) {
          const plane = 1024*1024, rgb = new Float32Array(3*plane);
          for (let y=0;y<h;y++) for(let x=0;x<w;x++) {
            const i=(y*w+x)*4, j=y*1024+x;
            rgb[j]=(rgba[i]/255-.485)/.229;
            rgb[j+plane]=(rgba[i+1]/255-.456)/.224;
            rgb[j+2*plane]=(rgba[i+2]/255-.406)/.225;
          }
          features = await encoder.run({pixel_values:new ort.Tensor('float32',rgb,[1,3,1024,1024])});
          if(cache){embeddings=features;lastKey=key;}
        }
        const coords = points.flatMap(p=>[p.x*w,p.y*h]);
        const labels = points.map(p=>p.negative?0n:1n);
        if(box){
          coords.push(box[0]*w,box[1]*h,box[2]*w,box[3]*h);
          labels.push(2n,3n);
        }else{
          coords.push(0,0);
          labels.push(-1n);
        }
        const {iou_scores, pred_masks} = await decoder.run({...features,
          input_points:new ort.Tensor('float32',Float32Array.from(coords),[1,1,labels.length,2]),
          input_labels:new ort.Tensor('int64',BigInt64Array.from(labels),[1,1,labels.length])
        });
        const scores=iou_scores.data;
        // A candidate that ignores a correction should lose to one respecting it.
        const rank=Array.from(scores,(score,i)=>{
          for(const p of points){
            const x=Math.min(255,Math.floor(p.x*w/4)), y=Math.min(255,Math.floor(p.y*h/4));
            if((pred_masks.data[i*65536+y*256+x]>0)===!!p.negative)score-=1;
          }
          if(box){
            let area=0,spill=0;
            for(let y=0;y<h/4;y+=2)for(let x=0;x<w/4;x+=2){
              if(pred_masks.data[i*65536+y*256+x]<=0)continue;
              area++;
              if(x*4/w<box[0]||x*4/w>box[2]||y*4/h<box[1]||y*4/h>box[3])spill++;
            }
            score-=spill/Math.max(1,area);
          }
          return score;
        });
        const best=rank.indexOf(Math.max(...rank));
        if (best<0 || pred_masks.data.length!==scores.length*65536) throw Error('Salida inválida');
        // Remove the encoder padding and resample the logits over the full oriented frame.
        const grid=Buffer.alloc(65536), data=pred_masks.data;
        for(let y=0;y<256;y++) for(let x=0;x<256;x++){
          const u=Math.max(0,(x+.5)*w/1024-.5), v=Math.max(0,(y+.5)*h/1024-.5);
          const k=best*65536+Math.floor(v)*256+Math.floor(u);
          const dx=u%1, dy=v%1;
          const row=i=>data[i]*(1-dx)+data[i+(dx?1:0)]*dx;
          const value=row(k)*(1-dy)+row(k+(dy?256:0))*dy;
          grid.writeInt8(Math.max(-127,Math.min(127,Math.round(value*8))),y*256+x);
        }
        if(!grid.some(byte=>byte>0 && byte<128)) throw Error('Selección vacía');
        return new Int8Array(grid.buffer,grid.byteOffset,grid.length);
      }
      const coarse=await predict(rgba,w,h,points,true);
      const crop=box?null:detailCrop(coarse,points);
      let fine;
      if(crop){
        const view=new DataView(rgba.buffer,rgba.byteOffset,rgba.byteLength);
        const pixels=Buffer.alloc(w*h*4);
        for(let y=0;y<h;y++)for(let x=0;x<w;x++){
          const src=4*(Math.floor(crop.y*h+y*crop.size)*w+Math.floor(crop.x*w+x*crop.size));
          pixels.writeUInt32LE(view.getUint32(src,true),4*(y*w+x));
        }
        const local=points.map(p=>({...p,x:(p.x-crop.x)/crop.size,y:(p.y-crop.y)/crop.size}));
        fine=await predict(pixels,w,h,local,false).catch(()=>null);
        if(fine && !consistent(coarse,fine,crop))fine=null;
      }
      const grid=isolate(refine(coarse,rgba,w,h,fine,crop),points,box);
      correct(grid,prior,points.at(-1).negative);
      return {kind:'object',hint:points,box,detailPass:!!fine,raster:grid.toString('base64')};
    } finally { running=false; }
  };
}

// Project grids are signed bytes in base64. LightCraft consumes raw DEFLATE.
function engineShape(key,value) {
  if(key!=='shape'||value?.kind!=='object') return value;
  const {hint,raster}=value;
  const side=raster?.length===349528?512:256;
  if(typeof raster!=='string'||(side===256&&raster.length!==87384)) return {kind:'object',hint:[]};
  const grid=Buffer.from(raster,'base64');
  const gain=2**(-Math.min(100,Math.max(-100,Number(value.softness)||0))/50);
  if(gain!==1)for(let i=0;i<grid.length;i++)grid.writeInt8(Math.max(-127,Math.min(127,Math.round(grid.readInt8(i)*gain))),i);
  return {kind:'object',hint:Array.isArray(hint)?hint.filter(p=>p&&!p.negative):[],seg:{side,data:deflateRawSync(grid).toString('base64')}};
}
module.exports={modelBytes,selector,engineShape,isolate,correct,refine,detailCrop,consistent};
