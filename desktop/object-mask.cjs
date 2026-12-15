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
  const file = path.join(dir, hash + '.onnx');
  const valid = bytes => createHash('sha256').update(bytes).digest('hex') === hash;
  const cached = await fs.readFile(file).catch(() => null);
  if (cached && valid(cached)) return cached;
  const response = await fetch('https://huggingface.co/Xenova/slimsam-77-uniform/resolve/' +
    revision + '/onnx/' + name + '_quantized.onnx', {signal: AbortSignal.timeout(120000)});
  if (!response.ok) throw Error('Modelo no disponible');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!valid(bytes)) throw Error('Modelo incompleto');
  await fs.mkdir(dir, {recursive:true});
  await fs.writeFile(file, bytes);
  return bytes;
}

function selector(dir) {
  let sessions, lastKey, embeddings, running = false;
  return async ({rgba, width:w, height:h, points}) => {
    if (running || ![w,h].every(n => Number.isInteger(n) && n > 0 && n <= 1024) ||
        !(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray) || rgba.length !== w*h*4 ||
        !Array.isArray(points) || !points.length || points.length > 16 ||
        !points.every(p => [p.x,p.y].every(t => Number.isFinite(t) && t >= 0 && t <= 1)))
      throw Error('Selección inválida');
    running = true;
    try {
      const ort = require('onnxruntime-node');
      sessions ??= await Promise.all(models.map(async model =>
        ort.InferenceSession.create(await weights(dir,model), {intraOpNumThreads:4, executionProviders:['cpu']})));
      const [encoder,decoder] = sessions;
      const key = createHash('sha256').update(rgba).digest('hex') + ':' + w;
      if (lastKey !== key) {
        const plane = 1024*1024, rgb = new Float32Array(3*plane);
        for (let y=0;y<h;y++) for(let x=0;x<w;x++) {
          const i=(y*w+x)*4, j=y*1024+x;
          rgb[j]=(rgba[i]/255-.485)/.229;
          rgb[j+plane]=(rgba[i+1]/255-.456)/.224;
          rgb[j+2*plane]=(rgba[i+2]/255-.406)/.225;
        }
        embeddings = await encoder.run({pixel_values:new ort.Tensor('float32',rgb,[1,3,1024,1024])});
        lastKey = key;
      }
      const coords = points.flatMap(p=>[p.x*w,p.y*h]);
      const labels = points.map(()=>1n);
      coords.push(0,0);
      labels.push(-1n);
      const {iou_scores, pred_masks} = await decoder.run({...embeddings,
        input_points:new ort.Tensor('float32',Float32Array.from(coords),[1,1,labels.length,2]),
        input_labels:new ort.Tensor('int64',BigInt64Array.from(labels),[1,1,labels.length])
      });
      const scores=iou_scores.data;
      const best=scores.indexOf(Math.max(...scores));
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
      return {kind:'object',hint:points,raster:grid.toString('base64')};
    } finally { running=false; }
  };
}

// Project grids are signed bytes in base64. LightCraft consumes raw DEFLATE.
function engineShape(key,value) {
  if(key!=='shape'||value?.kind!=='object') return value;
  const {hint,raster}=value;
  if(typeof raster!=='string'||raster.length!==87384) return {kind:'object',hint:[]};
  const grid=Buffer.from(raster,'base64');
  return {kind:'object',hint,seg:{side:256,data:deflateRawSync(grid).toString('base64')}};
}
module.exports={selector,engineShape};
