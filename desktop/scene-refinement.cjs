// Both detectors use signed logits on the same normalized square.
const side=512, count=side*side;
function decode(raster){
  if(typeof raster!=='string'||raster.length!==349528)throw Error('Máscara inválida');
  const data=Buffer.from(raster,'base64');
  if(data.length!==count)throw Error('Máscara inválida');
  return new Int8Array(data.buffer,data.byteOffset,count);
}

// Manhattan distance to the closest pixel of the other class. The image
// boundary itself doesn't imply a contour (subjects may extend off screen).
function distances(grid){
  const d=new Uint16Array(count).fill(side*2);
  function step(i,j){
    d[i]=Math.min(d[i],(grid[i]>0)===(grid[j]>0)?d[j]+1:1);
  }
  for(let i=0;i<count;i++){
    if(i%side)step(i,i-1);
    if(i>=side)step(i,i-side);
  }
  for(let i=count-1;i>=0;i--){
    if(i%side<side-1)step(i,i+1);
    if(i<count-side)step(i,i+side);
  }
  return d;
}

function prompts(grid,d){
  let left=side,right=0,top=side,bottom=0,area=0;
  for(let i=0;i<count;i++)if(grid[i]>0){
    const x=i%side,y=i>>9;
    left=Math.min(left,x);right=Math.max(right,x+1);
    top=Math.min(top,y);bottom=Math.max(bottom,y+1);area++;
  }
  if(!area||area===count)return null;
  const pad=Math.max(5,Math.ceil(Math.max(right-left,bottom-top)*.06));
  const box=[left-pad,top-pad,right+pad,bottom+pad].map(x=>Math.min(1,Math.max(0,x/side)));
  // Take well-separated interior samples, favouring points far from edges.
  const points=[],radius=Math.max(5,Math.sqrt(area)*.26);
  for(let n=0;n<5;n++){
    let best=0,index=-1;
    for(let y=top;y<bottom;y+=2)for(let x=left;x<right;x+=2){
      const i=y*side+x;
      if(grid[i]<=0||d[i]<=best)continue;
      if(points.some(p=>(x-p.x)**2+(y-p.y)**2<radius*radius))continue;
      best=d[i];index=i;
    }
    if(index<0||best<2)break;
    points.push({x:index%side,y:index>>9});
  }
  if(!points.length)return null;
  return {box,points:points.map(p=>({x:(p.x+.5)/side,y:(p.y+.5)/side}))};
}

function mergeContour(base,candidate,d){
  let original=0,updated=0,overlap=0;
  for(let i=0;i<count;i++){
    if(base[i]>0)original++;
    if(candidate[i]>0)updated++;
    if(base[i]>0&&candidate[i]>0)overlap++;
  }
  if(!overlap||overlap<.8*original||overlap<.8*updated)return null;
  const width=Math.min(16,Math.max(3,Math.round(Math.sqrt(original)*.05)));
  const out=Buffer.alloc(count);
  for(let i=0;i<count;i++){
    const weight=Math.max(0,Math.min(1,2-2*d[i]/width));
    out.writeInt8(Math.round(base[i]+weight*(candidate[i]-base[i])),i);
  }
  return out.toString('base64');
}

async function refineSuggestion(select,{rgba,width,height,raster}){
  const grid=decode(raster),d=distances(grid),prompt=prompts(grid,d);
  if(!prompt)return null;
  const candidate=await select({rgba,width,height,...prompt});
  return mergeContour(grid,decode(candidate.raster),d);
}
module.exports={refineSuggestion};

// One image per batch. The selector reuses the image embedding between
// prompts. Serialize manual requests with individual passes, not the batch.
function scenePipeline(detect,select,refine=refineSuggestion,portrait=null){
  let active=null,tail=Promise.resolve();
  function selectOne(payload){
    const task=tail.then(()=>select(payload));
    tail=task.catch(()=>{});
    return task;
  }
  async function analyze(image,progress=()=>{}){
    if(active)throw Error('Análisis en curso');
    const job=active={cancelled:false};
    try{
      const items=await detect(image);
      let failed=false;
      for(let i=0;i<items.length;i++){
        if(job.cancelled)return null;
        progress(i+1,items.length);
        const item=items[i];
        try{
          const raster=await refine(selectOne,{...image,raster:item.shape.raster});
          if(raster)item.shape={...item.shape,raster};
        }catch(error){
          if(error.message?.includes('Selección vacía'))continue;
          // Avoid retrying a failed model download for every detection.
          failed=true;break;
        }
      }
      if(job.cancelled)return null;
      let portraitFailed=false;
      if(portrait){
        const people=items.filter(portrait.eligible);
        for(let i=0;i<people.length;i++){
          if(job.cancelled)return null;
          progress(i+1,people.length,'portrait');
          try{
            people[i].parts=await portrait.parse(image,people[i],()=>job.cancelled);
          }catch{
            portraitFailed=true;
            break;
          }
        }
      }
      return job.cancelled?null:{items,failed,portraitFailed};
    }finally{active=null;}
  }
  return {analyze,selectOne,cancel(){if(active)active.cancelled=true;}};
}
module.exports.scenePipeline=scenePipeline;
