const assert=require('node:assert/strict');
(async()=>{
const {uv}=await import('data:text/javascript;base64,'+require('fs').readFileSync('ui/surface.js').toString('base64'));
for(const corner of [true,false]){
 const layer={corner,columns:[[0,.3,.7],[.4,0,1],[1,.2,.8]]};
 let last=-1;
 for(let i=0;i<=10000;i++){
   const [x,y]=uv(layer,i/10000,.5);
   assert(x>last && x>=0 && x<=1);assert(Math.abs(y-.5)<1e-6);
   last=x;
 }
 if(corner)assert.equal(uv(layer,.4,.5)[0],.5);
}
const tilted={corner:true,columns:[[0,.2,.8],[.4,0,1],[1,.2,.8]],bottomX:[0,.6,1]};
for(const y of [0,.25,.5,.75,1]){
 const [u,v]=uv(tilted,.4+.2*y,y);
 assert(Math.abs(u-.5)<1e-6&&Math.abs(v-y)<1e-6);
}
})()
