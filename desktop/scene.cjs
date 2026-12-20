// DETR uses COCO panoptic IDs, including merged categories 184–200.
const {modelBytes,refine}=require('./object-mask.cjs');
const url='https://huggingface.co/Xenova/detr-resnet-50-panoptic/resolve/ea24b2d4e0bfae31f0a1299ba3fb892a2df064de/onnx/model_fp16.onnx';
const hash='afd9f02d864302d690356fd4bfcb2feed2397a1190bf46a7306cb430464d734a';
const labels={1:'Persona',2:'Bicicleta',3:'Vehículo',4:'Moto',5:'Avión',6:'Colectivo',7:'Tren',8:'Vehículo',9:'Barco',
  16:'Ave',17:'Gato',18:'Perro',19:'Caballo',20:'Oveja',21:'Vaca',22:'Elefante',23:'Oso',24:'Cebra',25:'Jirafa',
  64:'Vegetación',95:'Arquitectura',119:'Vegetación',128:'Arquitectura',151:'Arquitectura',
  184:'Vegetación',187:'Cielo',193:'Vegetación',197:'Arquitectura'};
const sceneLabels=new Set(['Arquitectura','Vegetación','Cielo']);

function candidates({logits,pred_masks:masks}){
  const [,count,classes]=logits.dims;
  const [,queries,h,w]=masks.dims;
  if(count!==queries||classes!==251||!h||!w)throw Error('Salida de detección incompatible');
  const list=[];
  for(let i=0;i<count;i++){
    const values=logits.data.subarray(i*classes,(i+1)*classes);
    const max=Math.max(...values),id=values.indexOf(max);
    if(id<1||id===classes-1)continue;
    const score=1/values.reduce((sum,v)=>sum+Math.exp(v-max),0);
    if(score<.5)continue;
    const name=labels[id]||(id<91?'Objeto':null);
    list.push({id,name,score,mask:masks.data.subarray(i*w*h,(i+1)*w*h)});
  }
  // Drop duplicate proposals before assigning pixels so they cannot split a person.
  const unique=[];
  for(const item of list.sort((a,b)=>b.score-a.score)){
    if(!sceneLabels.has(item.name)&&unique.some(other=>{
      if(!item.name||other.name!==item.name)return false;
      let overlap=0,union=0;
      for(let k=0;k<w*h;k++){
        const a=item.mask[k]>0,b=other.mask[k]>0;
        if(a||b)union++;
        if(a&&b)overlap++;
      }
      return overlap>.55*union;
    }))continue;
    unique.push(item);
  }
  return {list:unique,w,h};
}

function segment(output){
  const {list,w,h}=candidates(output);
  // Let all categories compete, including roads and walls, before filtering
  // the picker. A pixel cannot belong to two foreground subjects.
  const owner=new Int16Array(w*h).fill(-1),best=new Float32Array(w*h);
  list.forEach((item,index)=>{
    for(let k=0;k<owner.length;k++){
      const logit=item.mask[k];
      if(logit<=0)continue;
      const weight=item.score/(1+Math.exp(-logit));
      if(weight>best[k]){best[k]=weight;owner[k]=index;}
    }
  });
  const groups=new Map();
  for(let k=0;k<owner.length;k++){
    const item=list[owner[k]];
    if(!item?.name)continue;
    const {name,score}=item,scene=sceneLabels.has(name);
    const key=scene?name:item;
    if(!groups.has(key))groups.set(key,{name,scene,area:0,x:0,y:0,score,ids:new Set()});
    const g=groups.get(key);
    g.ids.add(owner[k]);g.area++;g.x+=k%w;g.y+=Math.floor(k/w);
  }
  const visible=[...groups.values()].filter(g=>g.area>=Math.max(12,w*h*.001));
  for(const g of visible){
    g.x=(g.x/g.area+.5)/w;g.y=(g.y/g.area+.5)/h;
    g.rank=g.area*(1-.55*Math.hypot(g.x-.5,g.y-.5))*(.7+.3*g.score);
  }
  visible.sort((a,b)=>b.rank-a.rank);
  const subjects=visible.filter(g=>!g.scene);
  const primary=subjects[0]||visible.find(g=>g.name==='Arquitectura');
  const picked=[...subjects.slice(0,12),...visible.filter(g=>g.scene)];
  const counters={};
  return picked.map(g=>{
    const grid=new Int8Array(65536).fill(-100);
    let seed,maximum=-Infinity;
    for(let i=0;i<65536;i++){
      const x=(i%256+.5)/256,y=((i>>8)+.5)/256;
      const k=Math.floor(y*h)*w+Math.floor(x*w),id=owner[k];
      if(!g.ids.has(id))continue;
      const logit=list[id].mask[k];
      grid[i]=Math.min(100,Math.max(12,Math.round(logit*8)));
      const merit=Math.min(8,logit)-6*Math.hypot(x-g.x,y-g.y);
      if(merit>maximum){maximum=merit;seed={x,y};}
    }
    if(!seed)return null;
    // Reserve an uncertain band along the contour for colour-guided upsampling.
    for(let i=0;i<grid.length;i++){
      const x=i%256,inside=grid[i]>0;
      if((x&&inside!==(grid[i-1]>0))||(x<255&&inside!==(grid[i+1]>0))||
         (i>=256&&inside!==(grid[i-256]>0))||(i<65280&&inside!==(grid[i+256]>0)))
        grid[i]=inside?32:-32;
    }
    const n=counters[g.name]=(counters[g.name]||0)+1;
    const name=picked.some(o=>o!==g&&o.name===g.name)?g.name+' '+n:g.name;
    return {name,person:g.name==='Persona',primary:g===primary,grid,seed};
  }).filter(Boolean);
}

function detector(dir){
  let session,running=false;
  return async ({rgba,width:w,height:h})=>{
    if(running||![w,h].every(n=>Number.isInteger(n)&&n>=32&&n<=1024)||
       !(rgba instanceof Uint8Array)||rgba.length!==w*h*4)throw Error('Imagen de análisis inválida');
    running=true;
    try{
      const ort=require('onnxruntime-node');
      session??=await ort.InferenceSession.create(await modelBytes(dir,hash,url),
        {executionProviders:['cpu'],enableCpuMemArena:false,enableMemPattern:false,intraOpNumThreads:4,logSeverityLevel:3});
      const size=w*h,rgb=new Float32Array(size*3);
      for(let i=0;i<size;i++){
        rgb[i]=(rgba[4*i]/255-.485)/.229;
        rgb[i+size]=(rgba[4*i+1]/255-.456)/.224;
        rgb[i+size*2]=(rgba[4*i+2]/255-.406)/.225;
      }
      // The exported graph fixes the validity mask at 64². Input is unpadded.
      const output=await session.run({
        pixel_values:new ort.Tensor('float32',rgb,[1,3,h,w]),
        pixel_mask:new ort.Tensor('int64',new BigInt64Array(4096).fill(1n),[1,64,64])
      });
      const results=[];
      for(const {name,person,primary,grid,seed} of segment(output)){
        await new Promise(resolve=>setImmediate(resolve));
        const raster=refine(grid,rgba,w,h).toString('base64');
        results.push({name,person,primary,shape:{kind:'object',hint:[seed],raster}});
      }
      return results;
    }finally{running=false;}
  };
}
module.exports={detector,segment};
