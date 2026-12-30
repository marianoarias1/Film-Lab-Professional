const W=2048, H=512;
const clamp=(x,a=0,b=1)=>Math.min(b,Math.max(a,x));
const hex=(n,len=2)=>n.toString(16).padStart(len,'0');
const columns=corner=>corner ? [[.12,.44,.56],[.5,.36,.64],[.88,.44,.56]]
  : [[.12,.4,.6],[.5,.4,.6],[.88,.4,.6]];

// Old projects used one x for both ends of each edge.
const bottoms=s=>s.bottomX??s.columns.map(c=>c[0]);
const cross=(x,y,u,v)=>x*v-y*u;
function valid(s){
  const xs=bottoms(s);
  return (s.corner?[[0,1],[1,2]]:[[0,2]]).every(([i,j])=>{
    const a=s.columns[i],b=s.columns[j];
    return b[0]-a[0]>=.009 && xs[j]-xs[i]>=.009 &&
      [i,j].every(k=>{
        const c=s.columns[k],dx=xs[k]-c[0],dy=c[2]-c[1];
        return cross(b[0]-a[0],b[1]-a[1],dx,dy)>1e-6 &&
          cross(xs[j]-xs[i],b[2]-a[2],dx,dy)>1e-6;
      });
  });
}

// Invert the bilinear guide mesh before applying perspective weighting.
export function uv(layer,x,y){
  const xs=bottoms(layer),m=layer.columns[1];
  const right=layer.corner&&cross(x-m[0],y-m[1],xs[1]-m[0],m[2]-m[1])>=0;
  const i=right?1:0,j=layer.corner&&!right?1:2;
  const a=layer.columns[i],b=layer.columns[j];
  const ex=b[0]-a[0],ey=b[1]-a[1],dx=xs[i]-a[0],dy=a[2]-a[1];
  const fx=xs[j]-b[0]-dx,fy=b[2]-b[1]-dy;
  const px=x-a[0],py=y-a[1];
  const c=cross(px,py,dx,dy),q=cross(ex,ey,dx,dy)-cross(px,py,fx,fy);
  const t=2*c/(q+Math.sqrt(Math.max(0,q*q+4*cross(ex,ey,fx,fy)*c)));
  const h=dy+t*fy,v=(py-t*ey)/h;
  if(!(t>=-1e-6&&t<=1.000001&&v>=-1e-6&&v<=1.000001))return null;
  return [clamp((i+t*(b[2]-b[1])/h)*(layer.corner?.5:1)),clamp(v)];
}

// Persist coverage so a project renders identically without the original system font.
function raster(layer){
  const c=document.createElement('canvas');
  c.width=W;c.height=H;
  const ctx=c.getContext('2d',{willReadFrequently:true});
  ctx.lineCap=ctx.lineJoin='round';
  for(const {points,size,erase} of layer.strokes){
    ctx.globalCompositeOperation=erase?'destination-out':'source-over';
    ctx.lineWidth=size;
    ctx.beginPath();
    ctx.moveTo(points[0][0]*W,points[0][1]*H);
    for(const [x,y] of points)ctx.lineTo(x*W,y*H);
    ctx.stroke();
  }
  ctx.globalCompositeOperation='source-over';
  ctx.font='bold 420px '+(layer.serif?'Georgia, serif':'Arial, sans-serif');
  ctx.textAlign='center';
  const metrics=ctx.measureText(layer.text);
  ctx.fillText(layer.text,W/2,(H+metrics.actualBoundingBoxAscent-metrics.actualBoundingBoxDescent)/2,W-32);
  const data=ctx.getImageData(0,0,W,H).data,runs=[];
  for(let i=3;i<data.length;){
    const a=data[i],begin=i;
    do{i+=4;}while(data[i]===a&&i-begin<65535*4);
    runs.push(hex((i-begin)/4,4)+hex(a));
  }
  layer.alpha=runs.join('');
}

export function mountSurface({current,detect,toast,box,preview,isVisible,commit}){
  const $=id=>document.getElementById(id),panel=$('surfacePanel'),root=$('surfaceControls'),svg=$('surfaceOverlay');
  let pending=null,tool='Ajustar',size=40,drag=null,file,show=true;
  const layer=()=>current()?.settings.surface;
  const active=()=>panel.open&&show&&!!layer()&&isVisible()&&current()?.kind==='photo';
  const el=(tag,props={})=>Object.assign(document.createElement(tag),props);
  function change(fn,paint=false){
    const f=current(),old=structuredClone(f.settings);
    fn(f.settings);
    if(paint)raster(layer());
    commit(old);draw();
  }
  panel.addEventListener('toggle',()=>{
    if(panel.open)$('motionPanel').open=false;
    draw();
  });
  $('motionPanel').addEventListener('toggle',()=>{if($('motionPanel').open)panel.open=false;});
  function draw(){
    if(file!==current()){file=current();tool='Ajustar';show=true;drag=null;}
    panel.hidden=file?.kind!=='photo';
    root.replaceChildren();refresh();
    if(panel.hidden||!panel.open)return;
    const s=layer();
    const row=(...items)=>{const div=el('div',{className:'surface-row'});div.append(...items);root.append(div);};
    const button=(textContent,onclick,on)=>{
      const btn=el('button',{type:'button',className:'outline',textContent,onclick});
      if(on!==undefined)btn.setAttribute('aria-pressed',String(on));
      return btn;
    };
    if(!s){
      const add=brush=>change(settings=>{
        tool=brush?'Pincel':'Ajustar';show=true;
        settings.surface={columns:brush?[[0,0,1],[.5,0,1],[1,0,1]]:columns(false),corner:false,opacity:100,rgb:[255,255,255],
          text:brush?'':'FilmLab',serif:false,maskId:null,strokes:[]};
      },true);
      row(button('+ Texto',()=>add(false)),button('+ Pincel',()=>add(true)));
      return;
    }
    const text=el('input',{type:'text',value:s.text,maxLength:80,placeholder:'Escribí un texto'});
    text.setAttribute('aria-label','Texto');
    const color=el('input',{type:'color',title:'Color',value:'#'+s.rgb.map(v=>hex(v)).join('')});
    const range=(value,max,title)=>el('input',{type:'range',min:1,max,value,title});
    const opacity=range(s.opacity,100,'Opacidad');
    function bind(input,fn,paint=false){
      let old;
      input.oninput=()=>{
        old??=structuredClone(file.settings);
        fn(input.value);if(paint)raster(s);preview();
      };
      input.onchange=()=>{if(old){commit(old);old=null;}};
    }
    bind(text,v=>s.text=v,true);
    bind(color,v=>s.rgb=v.slice(1).match(/../g).map(n=>parseInt(n,16)));
    bind(opacity,v=>s.opacity=Number(v));
    row(text,color);
    row(...['Sans','Serif'].map((name,i)=>button(name,()=>change(()=>s.serif=!!i,true),s.serif===!!i)));
    row('Opacidad',opacity);
    row(...['Plano','Esquina'].map((name,i)=>button(name,()=>{
      if(s.corner===!!i)return;
      change(()=>{
        s.corner=!!i;show=true;tool='Ajustar';
        if(s.corner){
          const [l,m,r]=s.columns;
          m[0]=(l[0]+r[0])/2;
          if(s.bottomX)s.bottomX[1]=(s.bottomX[0]+s.bottomX[2])/2;
          m[1]=clamp((l[1]+r[1])/2-.06);m[2]=clamp((l[2]+r[2])/2+.06);
          if(!valid(s)){m[1]=(l[1]+r[1])/2;m[2]=(l[2]+r[2])/2;}
        }
      });
    },s.corner===!!i)));
    row(...['Ajustar','Pincel','Borrar'].map(name=>button(name,()=>{tool=name;show=true;draw();},tool===name&&show)));
    const smart=button(pending?'Detectando…':'Pincel inteligente',()=>{tool='Objeto';show=true;draw();},tool==='Objeto');
    smart.disabled=!!pending;
    row(smart);
    if(tool==='Pincel'||tool==='Borrar'){
      const stroke=range(size,220,'Tamaño del pincel');
      stroke.oninput=()=>size=Number(stroke.value);
      row('Tamaño',stroke);
    }
    const masks=el('select',{title:'Recortar con máscara'});
    masks.add(new Option('Sin recorte',''));
    for(const mask of file.settings.masks||[])if(mask.visible)masks.add(new Option(mask.name,String(mask.id)));
    if(s.maskId!=null&&![...masks.options].some(o=>o.value===String(s.maskId)))masks.add(new Option('Máscara no disponible',String(s.maskId)));
    masks.value=s.maskId==null?'':String(s.maskId);
    masks.onchange=()=>change(()=>s.maskId=masks.value===''?null:Number(masks.value));
    row('Máscara',masks);
    row(button(show?'Ocultar guías':'Mostrar guías',()=>{show=!show;draw();}),button('Quitar capa',()=>change(settings=>delete settings.surface)));
    if(show)root.append(el('p',{className:'help',textContent:tool==='Objeto'?'Marcá el objeto para recortar la capa a su contorno.':tool==='Ajustar'?'Mové los puntos o arrastrá el interior.':'Pintá dentro de las guías. Usá una máscara de Objeto para respetar el contorno.'}));
  }
  function refresh(){
    svg.replaceChildren();svg.toggleAttribute('hidden',!active());
    if(!active())return;
    const {x,y,width:w,height:h}=box();
    Object.assign(svg.style,{left:x+'px',top:y+'px',width:w+'px',height:h+'px',cursor:tool==='Ajustar'?'default':'crosshair'});
    const shape=(tag,attrs)=>{
      const node=document.createElementNS('http://www.w3.org/2000/svg',tag);
      for(const [key,value] of Object.entries(attrs))node.setAttribute(key,value);
      svg.append(node);return node;
    };
    const s=layer(),indices=s.corner?[0,1,2]:[0,2];
    const point=(i,j)=>[(j===2?bottoms(s)[i]:s.columns[i][0])*w,s.columns[i][j]*h];
    const points=[...indices.map(i=>point(i,1)),...indices.slice().reverse().map(i=>point(i,2))].join(' ');
    for(const [stroke,weight] of [['#102519',3],['#deffce',1]]){
      shape('polygon',{points,stroke,'stroke-width':weight,fill:'transparent',cursor:tool==='Ajustar'?'move':'crosshair'});
      if(s.corner)shape('polyline',{points:[point(1,1),point(1,2)].join(' '),stroke,'stroke-width':weight});
    }
    if(tool==='Ajustar')for(const i of indices)for(const j of [1,2]){
      const [cx,cy]=point(i,j);
      shape('circle',{cx,cy,r:6,stroke:'#214732','stroke-width':2,fill:i===1?'#f4bf70':'white',cursor:'grab','data-pin':i+','+j});
    }
  }
  function position(e){
    const b=svg.getBoundingClientRect();
    return [(e.clientX-b.left)/b.width,(e.clientY-b.top)/b.height];
  }
  svg.onpointerdown=e=>{
    if(!active()||drag||pending||e.button!==0)return;
    const [x,y]=position(e),pin=e.target.dataset.pin?.split(',').map(Number);
    const p=uv(layer(),x,y);
    if(!pin&&!p&&tool!=='Objeto')return;
    e.preventDefault();e.stopPropagation();svg.setPointerCapture(e.pointerId);
    drag={x,y,pin,id:e.pointerId,old:structuredClone(file.settings),s:layer()};
    if(tool==='Objeto'){
      drag.samples=[{x:clamp(x),y:clamp(y)}];
      drag.path=document.createElementNS('http://www.w3.org/2000/svg','polyline');
      for(const [key,val] of Object.entries({fill:'none',stroke:'#caefae','stroke-width':6,'stroke-linecap':'round'}))drag.path.setAttribute(key,val);
      svg.append(drag.path);
    }else if(tool!=='Ajustar'){
      drag.stroke={points:[p],size,erase:tool==='Borrar'};
      layer().strokes.push(drag.stroke);
      drag.last=0;
    }
  };
  svg.onpointermove=e=>{
    if(!drag||drag.id!==e.pointerId||drag.s!==layer())return;
    const [x,y]=position(e),s=layer(),cols=s.columns,old=drag.old.surface.columns;
    if(drag.samples){
      const {width,height}=box();
      drag.samples.push({x:clamp(x),y:clamp(y)});
      drag.path.setAttribute('points',drag.samples.map(p=>[p.x*width,p.y*height]).join(' '));
      return;
    }
    if(drag.stroke){
      const p=uv(s,x,y);
      if(!p){drag.break=true;return;}
      if(drag.break){
        drag.stroke={...drag.stroke,points:[]};s.strokes.push(drag.stroke);drag.break=false;
      }
      drag.stroke.points.push(p);
      if(performance.now()-drag.last<70)return;
      drag.last=performance.now();raster(s);
    }else if(drag.pin){
      const [i,j]=drag.pin,c=cols[i];
      const candidate={...s,columns:cols.map(c=>c.slice()),bottomX:bottoms(s).slice()};
      if(j===1)candidate.columns[i][0]=clamp(x);
      else candidate.bottomX[i]=clamp(x);
      candidate.columns[i][j]=j===1?clamp(y,0,c[2]-.01):clamp(y,c[1]+.01,1);
      if(!valid(candidate))return;
      Object.assign(s,candidate);
    }else{
      const xs=bottoms(drag.old.surface);
      const dx=clamp(x-drag.x,-Math.min(old[0][0],xs[0]),1-Math.max(old[2][0],xs[2]));
      const dy=clamp(y-drag.y,-Math.min(...old.map(c=>c[1])),1-Math.max(...old.map(c=>c[2])));
      s.columns=old.map(([u,a,b])=>[u+dx,a+dy,b+dy]);
      s.bottomX=xs.map(u=>u+dx);
    }
    refresh();preview();
  };
  async function end(e,cancel){
    if(!drag||drag.id!==e.pointerId)return;
    const d=drag;drag=null;
    if(d.s!==layer())return;
    if(cancel){file.settings=d.old;draw();preview();return;}
    if(d.samples){
      if(file.settings.masks?.length>=32){refresh();toast('Máximo 32 máscaras por foto.');return;}
      pending=d;draw();
      try{
        const mask=await detect(file,d.samples);
        if(!mask||layer()!==d.s||!active()||tool!=='Objeto'||JSON.stringify(file.settings)!==JSON.stringify(d.old))return;
        (file.settings.masks??=[]).push(mask);
        d.s.maskId=mask.id;
        tool='Pincel';
        commit(d.old);
      }catch{
        if(layer()===d.s)toast('No se pudo detectar el objeto. Probá otro trazo o revisá la conexión para la descarga inicial.');
      }finally{pending=null;draw();}
      return;
    }
    if(d.stroke)raster(d.s);
    commit(d.old);refresh();
  }
  svg.onpointerup=e=>end(e,false);
  svg.onpointercancel=e=>end(e,true);
  svg.onlostpointercapture=e=>end(e,true);
  return {active,draw,refresh};
}
