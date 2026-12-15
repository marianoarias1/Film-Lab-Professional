const {modelBytes}=require('./object-mask.cjs');
const models={
  body:['segformer_b2_clothes','cb6ac44e641faa309f29561c1afe08d87ef52631','2b18fbdd196a7ee12702c2fceaa6f812fe70d1154573a43bd62667b9157ee48d'],
  face:['face-parsing','f25b9b521a8783d4e78e80e026ef4c2a15f821e0','5bab9bfb3cb979f3098ac3b934b1641dbf87f835e0b03c2ca6d88dcf18c83d27']
};
const N=512,area=N*N;
const parts=['Rostro','Piel del rostro','Piel del cuerpo','Cabello','Ojos','Iris','Cejas','Labios','Dientes','Ropa'];
const clamp=(x,max)=>Math.max(0,Math.min(x,max-1));
function bounds(mask,test){
  let x=N,y=N,r=0,b=0,n=0;
  for(let i=0;i<area;i++)if(test(mask[i])){
    x=Math.min(x,i%N);y=Math.min(y,i>>9);
    r=Math.max(r,i%N+1);b=Math.max(b,(i>>9)+1);n++;
  }
  return {x,y,w:r-x,h:b-y,n};
}
function personGrid(item){
  const raw=Buffer.from(item.shape.raster,'base64');
  if(raw.length!==area)throw Error('Tamaño de máscara inválido');
  return new Int8Array(raw.buffer,raw.byteOffset,area);
}
function eligible(item){
  if(!item.person)return false;
  const b=bounds(personGrid(item),v=>v>0);
  return b.n>=1800&&b.w>=30&&b.h>=55;
}
function pixel(image,x,y){
  return 4*(clamp(Math.floor(y*image.height/N),image.height)*image.width+clamp(Math.floor(x*image.width/N),image.width));
}

// Map a padded person or head crop back to the existing 512² mask grid.
async function classify(session,ort,image,person,box){
  const rgb=new Float32Array(3*area);
  for(let i=0;i<area;i++){
    const x=box.x+(i%N+.5)*box.w/N,y=box.y+((i>>9)+.5)*box.h/N;
    if(x<0||x>=N||y<0||y>=N||person[Math.floor(y)*N+Math.floor(x)]<=0)continue;
    const p=pixel(image,x,y),c=image.rgba;
    rgb[i]=(c[p]/255-.485)/.229;
    rgb[i+area]=(c[p+1]/255-.456)/.224;
    rgb[i+2*area]=(c[p+2]/255-.406)/.225;
  }
  const output=await session.run({pixel_values:new ort.Tensor('float32',rgb,[1,3,N,N])});
  const {dims:[,classes,h,w],data}=output.logits;
  const result=new Uint8Array(area);
  for(let i=0;i<area;i++){
    if(person[i]<=0)continue;
    const x=(i%N+.5-box.x)/box.w,y=((i>>9)+.5-box.y)/box.h;
    if(x<0||x>=1||y<0||y>=1)continue;
    const u=Math.max(0,Math.min(w-1,x*w-.5)),v=Math.max(0,Math.min(h-1,y*h-.5));
    const dx=u%1,dy=v%1;
    let best=-Infinity;
    for(let j=0;j<classes;j++){
      const k=(j*h+Math.floor(v))*w+Math.floor(u);
      const z=k+(dy?w:0),right=dx?1:0;
      const score=(data[k]*(1-dx)+data[k+right]*dx)*(1-dy)+(data[z]*(1-dx)+data[z+right]*dx)*dy;
      if(score>best){best=score;result[i]=j;}
    }
  }
  return result;
}

function portraits(dir){
  const sessions={};
  async function load(kind,ort){
    if(!sessions[kind]){
      const [name,revision,hash]=models[kind];
      const url='https://huggingface.co/Xenova/'+name+'/resolve/'+revision+'/onnx/model_quantized.onnx';
      sessions[kind]=await ort.InferenceSession.create(await modelBytes(dir,hash,url),{
        enableCpuMemArena:false,enableMemPattern:false,intraOpNumThreads:4,executionProviders:['cpu']
      });
    }
    return sessions[kind];
  }
  return async(image,item,cancelled=()=>false)=>{
    const ort=require('onnxruntime-node'),person=personGrid(item),b=bounds(person,v=>v>0);
    const body=await classify(await load('body',ort),ort,image,person,
      {x:b.x-.07*b.w,y:b.y-.06*b.h,w:b.w*1.14,h:b.h*1.12});
    if(cancelled())return [];
    const head=bounds(body,v=>v===11);
    let face=new Uint8Array(area);
    if(head.w>=22&&head.h>=25&&head.n>=450){
      // The body model labels exposed neck and chest as face. Estimate the
      // head centre from the upper portion, ignoring isolated edge pixels.
      const xs=[];
      for(let y=head.y;y<head.y+head.h*.48;y++)
        for(let x=head.x;x<head.x+head.w;x++)if(body[y*N+x]===11)xs.push(x);
      xs.sort((a,b)=>a-b);
      const quantile=q=>xs[Math.floor(xs.length*q)];
      const width=(quantile(.96)-quantile(.04)+1)*1.12;
      const w=width*1.85,h=w*image.width/image.height;
      if(xs.length>=100&&w>30&&h>32)face=await classify(await load('face',ort),ort,image,person,
        {x:quantile(.5)-w/2,y:head.y-h*.16,w,h});
    }
    return extract(image,person,body,face);
  };
}

// Facial parsing supplies the eye and mouth outlines. Iris and teeth are
// conservative estimates within those outlines, never global colour keys.
function extract(image,person,body,face){
  const zones=new Uint16Array(area),light=new Uint8Array(area);
  const skin=bounds(face,v=>v===1||v===2);
  const valid=skin.n>=130&&skin.h>=16&&skin.w>=16;
  for(let i=0;i<area;i++){
    if(person[i]<=0)continue;
    const f=valid?face[i]:0,b=body[i];
    const pixels=image.rgba,p=pixel(image,i%N+.5,(i>>9)+.5);
    const r=pixels[p],g=pixels[p+1],blue=pixels[p+2];
    light[i]=Math.round(.299*r+.587*g+.114*blue);
    if(f>=1&&f<=12){
      zones[i]=1;
      if(f===1||f===2||f===8||f===9)zones[i]|=2;
      if(f===4||f===5)zones[i]|=16;
      if(f===6||f===7)zones[i]|=64;
      if(f===11||f===12)zones[i]|=128;
      if(f===10&&Math.min(r,g,blue)>130&&Math.max(r,g,blue)-Math.min(r,g,blue)<58)zones[i]|=256;
    }else if(f===13||(!f&&b===2))zones[i]=8;
    else if(f===17||(!f&&((b>=12&&b<=15)||(valid&&b===11&&(i>>9)>skin.y+skin.h))))zones[i]=4;
    else if(f===18||(!f&&((b>=4&&b<=8)||b===17)))zones[i]=512;
  }
  for(const id of [4,5]){
    const eye=bounds(face,v=>v===id);
    if(!valid||eye.n<20||eye.w<8||eye.h<4)continue;
    const indices=[];
    for(let y=eye.y;y<eye.y+eye.h;y++)for(let x=eye.x;x<eye.x+eye.w;x++){
      const i=y*N+x;
      if(face[i]===id&&(zones[i]&16))indices.push(i);
    }
    indices.sort((a,b)=>light[a]-light[b]);
    const dark=indices.slice(0,Math.ceil(indices.length*.3));
    if(!dark.length||light[indices[Math.floor(indices.length*.85)]]-light[dark[0]]<22)continue;
    const cx=dark.reduce((s,i)=>s+i%N,0)/dark.length;
    const cy=dark.reduce((s,i)=>s+(i>>9),0)/dark.length;
    const radius=Math.min(eye.w*image.width*.23,eye.h*image.height*.65);
    for(const i of indices)if(Math.hypot((i%N-cx)*image.width,((i>>9)-cy)*image.height)<=radius)zones[i]|=32;
  }
  const results=[];
  for(let k=0;k<parts.length;k++){
    const bit=1<<k,region=bounds(zones,v=>v&bit);
    if(region.n<[130,100,50,60,18,8,12,16,12,90][k])continue;
    const grid=Buffer.alloc(area,156);
    let seed=-1,best=-1;
    for(let i=0;i<area;i++)if(zones[i]&bit){
      const x=i%N,y=i>>9;
      const nearby=(x>0&&!!(zones[i-1]&bit))+(x<511&&!!(zones[i+1]&bit))+
        (y>0&&!!(zones[i-N]&bit))+(y<511&&!!(zones[i+N]&bit));
      if(!nearby)continue;
      grid[i]=Math.min(person[i],nearby===4?96:36);
      const score=nearby-Math.hypot(x-region.x-region.w/2,y-region.y-region.h/2)/N;
      if(score>best){best=score;seed=i;}
    }
    if(seed<0)continue;
    const hint=[{x:(seed%N+.5)/N,y:((seed>>9)+.5)/N}];
    results.push({name:parts[k],estimated:k===5||k===8,shape:{kind:'object',hint,raster:grid.toString('base64')}});
  }
  return results;
}
module.exports={portraits,eligible,extract};
