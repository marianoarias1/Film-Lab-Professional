const test = require("node:test");
const assert = require("node:assert/strict");
const {readEngine} = require("../desktop/engine.cjs");

test("preview stream separates split UTF-8, arbitrary pixels and subsequent replies", () => {
  const pixels = Buffer.from(Array.from({length:256}, (_,i)=>i));
  const data = Buffer.concat([Buffer.from('{"event":"máscara"}\n{"id":11,"bitmapBytes":256}\n'),
    pixels, Buffer.from('{"id":11,"result":{}}\n{"id":12,"error":"falló"}\n')]);
  for (const step of [1,7,64,data.length]) {
    const seen = [];
    const consume = readEngine(msg=>seen.push(msg),(id,frame)=>seen.push([id,frame]));
    for (let i=0;i<data.length;i+=step) consume(data.subarray(i,i+step));
    assert.deepEqual(seen,[{event:"máscara"},[11,pixels],{id:11,result:{}},{id:12,error:"falló"}]);
  }
});

test("reject invalid frame sizes before allocating", () => {
  for (const size of [-1,0,55.5,54+1800*1800*4+1]) {
    const consume = readEngine(()=>{},()=>{});
    assert.throws(()=>consume(Buffer.from(JSON.stringify({bitmapBytes:size})+"\n")),/límites/);
  }
});
