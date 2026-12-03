const limit = 128 * 1024;
const width = 32, height = 40;
const encoder = new TextEncoder();
const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const pair = (value, minimum = -32768, maximum = 32767) =>
  Array.isArray(value) && value.length === 2 && value.every(v => integer(v, minimum, maximum));
const flags = {predicted: 1, observed: 2, common: 3};
const colors = ["", "#66daff", "#ffbc6b", "#9fdfa3"];

export async function sha256(text) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

function requireVisual(condition) {
  if (!condition) throw Error("E_STUDIO_VISUAL");
}

function validateMask(mask, max, inBounds) {
  requireVisual(Array.isArray(mask) && mask.length <= max);
  let previous = null;
  for (const pixel of mask) {
    requireVisual(pair(pixel) && inBounds(...pixel) &&
      (!previous || previous[0] < pixel[0] || previous[0] === pixel[0] && previous[1] < pixel[1]));
    previous = pixel;
  }
}

function comparisonPixels(predicted, observed) {
  const pixels = new Map();
  for (const [x,y] of predicted) pixels.set(x + "," + y, [x,y,flags.predicted]);
  let common = 0;
  for (const [x,y] of observed) {
    const key = x + "," + y;
    const hit = pixels.get(key);
    if (hit) {
      hit[2] = flags.common;
      common++;
    } else {
      pixels.set(key, [x,y,flags.observed]);
    }
  }
  return {
    pixels: [...pixels.values()],
    counts: {common, predicted_only: predicted.length - common, observed_only: observed.length - common}
  };
}

export async function verifyR05Observation(raw, digest, tile, reportCounts) {
  requireVisual(typeof raw === "string" && raw.length > 0 && raw.length <= limit &&
    encoder.encode(raw).length <= limit);
  if (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest) || await sha256(raw) !== digest)
    throw Error("E_STUDIO_VISUAL_DIGEST");
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw Error("E_STUDIO_VISUAL");
  }
  requireVisual(data?.schema === "fgmr-studio-r05-observation/1" &&
    data.coordinate_frame === "r05-ufo-dimetric/1" &&
    Array.isArray(data.tile) && data.tile.length === 3 && data.tile.every((v,i) => v === tile[i]) &&
    pair(data.tile_anchor));
  const {sprite} = data;
  requireVisual(sprite?.width === width && sprite.height === height &&
    sprite.transparent_index === 0 && typeof sprite.right_half === "boolean" &&
    pair(sprite.anchor) && integer(sprite.p_level, 0, 255) &&
    sprite.anchor[0] === data.tile_anchor[0] && sprite.anchor[1] === data.tile_anchor[1] - sprite.p_level &&
    typeof sprite.indices_hex === "string" && /^[0-9a-f]{2560}$/.test(sprite.indices_hex) &&
    Array.isArray(sprite.palette_rgb8) && sprite.palette_rgb8.length === 256 &&
    sprite.palette_rgb8.every(rgb => Array.isArray(rgb) && rgb.length === 3 &&
      rgb.every(channel => integer(channel, 0, 255))));
  const [tx,ty] = data.tile_anchor;
  const [sx,sy] = sprite.anchor;
  const left = sprite.right_half ? width / 2 : 0;
  // Bounds checks only. Coordinates and geometry come from the native R05.
  validateMask(data.predicted, 6144, (x,y) => Math.abs(x - tx) <= 64 && Math.abs(y - ty) <= 64);
  validateMask(data.observed, width * height,
    (x,y) => x >= sx + left && x < sx + width && y >= sy && y < sy + height);
  const {pixels, counts} = comparisonPixels(data.predicted, data.observed);
  requireVisual(Object.entries(counts).every(([key,count]) =>
    data.silhouette?.[key] === count && reportCounts?.[key] === count));
  return {sprite, pixels, indices: Uint8Array.from(sprite.indices_hex.match(/../g), byte => parseInt(byte, 16))};
}

export function paintR05(context, image, mode) {
  const [sx,sy] = image.sprite.anchor;
  let minX = sx, minY = sy, maxX = sx + width, maxY = sy + height;
  for (const [x,y] of image.pixels) {
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + 1); maxY = Math.max(maxY, y + 1);
  }
  const {width: w, height: h} = context.canvas;
  const scale = Math.max(1, Math.floor(Math.min((w - 48) / (maxX - minX), (h - 48) / (maxY - minY))));
  const offsetX = Math.floor((w - (maxX - minX) * scale) / 2) - minX * scale;
  const offsetY = Math.floor((h - (maxY - minY) * scale) / 2) - minY * scale;
  const cell = (x,y) => context.fillRect(offsetX + x * scale, offsetY + y * scale, scale, scale);
  if (mode === "original") {
    const palette = image.sprite.palette_rgb8.map(rgb => "rgb(" + rgb.join(",") + ")");
    for (const [i,index] of image.indices.entries()) {
      if (index === 0) continue;
      context.fillStyle = palette[index];
      cell(sx + i % width, sy + Math.floor(i / width));
    }
    return;
  }
  for (const [x,y,flag] of image.pixels) {
    if ((mode === "reconstructed" || mode === "collision") && !(flag & flags.predicted)) continue;
    if (mode === "difference" && flag === flags.common) continue;
    context.fillStyle = mode === "collision" ? "#e3afff" :
      mode === "reconstructed" ? colors[flags.predicted] : colors[flag];
    cell(x,y);
  }
}

// OP2a: bounded optical proposal, not a native R05/C05 replacement or a
// certified R07 renderer. Geometry is one box plus three spheres.
const opClamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const opQuarter=x=>Math.round(x*4)/4;
const opProject=([x,y,z])=>[16+x-y,20+(x+y)/2-z];
const opCenter=(u,v)=>[8+(u-16)/2,8-(u-16)/2,28-v];
function opParameters(p) {
  const limits=[[-8,40],[-64,48],[1,40],[.5,4],[1,14],[0,12],[0,10],[-6,6]];
  const q=p.map((v,i)=>opQuarter(opClamp(v,...limits[i])));
  q[5]=Math.min(q[5],q[4]);q[6]=Math.min(q[6],opQuarter(q[4]*.6));
  q[7]=opClamp(q[7],-opQuarter(q[4]/2),opQuarter(q[4]/2));
  return q;
}
function opShapes([u,bottom,height,half,r,spread,lift,shift]) {
  const v=bottom-height,topRadius=Math.max(1,opQuarter(r*.8));
  return [{kind:"box",center:opCenter(u,bottom-height/2),half:[half,half,height/2],material:"wood"},
    {kind:"sphere",center:opCenter(u+shift-spread,v+lift),radius:r,material:"foliage"},
    {kind:"sphere",center:opCenter(u+shift+spread,v+lift),radius:r,material:"foliage"},
    {kind:"sphere",center:opCenter(u+shift,v-lift),radius:topRadius,material:"foliage"}];
}
function opSilhouette(shapes) {
  const bounds=shapes.map(s=>{
    const [u,v]=opProject(s.center);
    const [a,b]=s.kind==="box"?[s.half[0]+s.half[1],(s.half[0]+s.half[1])/2+s.half[2]]:
      [s.radius*Math.SQRT2,s.radius*Math.sqrt(1.5)];
    return [u-a,v-b,u+a,v+b];
  });
  const minX=Math.floor(Math.min(...bounds.map(b=>b[0]))),maxX=Math.ceil(Math.max(...bounds.map(b=>b[2])));
  const minY=Math.floor(Math.min(...bounds.map(b=>b[1]))),maxY=Math.ceil(Math.max(...bounds.map(b=>b[3])));
  if(maxX-minX>160||maxY-minY>160)throw Error("E_OP2_LIMIT");
  const out=[];
  for(let x=minX;x<maxX;x++)for(let y=minY;y<maxY;y++){
    const u=x+.5,v=y+.5,d=u-16,h=v-20;
    if(shapes.some(s=>{
      if(s.kind==="sphere"){
        const [a,b]=opProject(s.center);
        return 3*(u-a)**2+4*(v-b)**2<6*s.radius**2;
      }
      const [a,b,c]=s.center,[i,j,k]=s.half;
      return Math.max(a-i,b-j+d,c-k+d/2+h)<Math.min(a+i,b+j+d,c+k+d/2+h);
    }))out.push([x,y]);
  }
  return out;
}
const opKey=(x,y)=>x+","+y;
function opMeasure(predicted,observed) {
  const common=predicted.reduce((n,[x,y])=>n+Number(observed.has(opKey(x,y))),0);
  return {common,union:predicted.length+observed.size-common,predicted:predicted.length,observed:observed.size};
}
export function fitTreeOptical(image) {
  if(!image||!image.sprite||image.sprite.right_half||image.sprite.p_level>64)
    throw Error("E_OP2_FULL_SPRITE_REQUIRED");
  const {sprite,indices,pixels}=image;
  if(indices?.length!==1280||!Array.isArray(pixels))throw Error("E_OP2_INPUT");
  const origin=[sprite.anchor[0],sprite.anchor[1]+sprite.p_level];
  const observed=pixels.filter(p=>p[2]&2).map(([x,y])=>[x-origin[0],y-origin[1]]);
  const set=new Set(observed.map(p=>opKey(...p)));
  // Verify that the native observed mask agrees with the indexed sprite.
  let visible=0;
  for(let i=0;i<1280;i++){
    const present=indices[i]!==0;
    if(present)visible++;
    if(present!==set.has(opKey(i%32,Math.floor(i/32)-sprite.p_level)))throw Error("E_OP2_MASK_BINDING");
  }
  if(visible!==set.size||set.size!==observed.length)throw Error("E_OP2_MASK_BINDING");
  if(visible<12)throw Error("E_OP2_SMALL_MASK");
  const minX=Math.min(...observed.map(p=>p[0])),maxX=Math.max(...observed.map(p=>p[0]));
  const minY=Math.min(...observed.map(p=>p[1])),maxY=Math.max(...observed.map(p=>p[1]));
  const w=maxX-minX+1,h=maxY-minY+1;
  if(w<3||h<5)throw Error("E_OP2_SMALL_MASK");
  const bottom=observed.filter(p=>p[1]>=maxY-Math.max(1,Math.floor(h*.12)));
  const u=bottom.reduce((a,p)=>a+p[0]+.5,0)/bottom.length;
  const start=[u,maxY+.5,h*.65,Math.max(.5,w*.08),Math.min(w*.28,h*.28),w*.15,h*.09,(minX+maxX+1)/2-u];
  let best=null,attempts=0;
  const seen=new Set();
  const tryParams=p=>{
    const params=opParameters(p),key=params.join(",");
    if(seen.has(key))return;
    seen.add(key);attempts++;
    const shapes=opShapes(params),predicted=opSilhouette(shapes),score=opMeasure(predicted,set);
    if(!best||score.common*best.score.union>best.score.common*score.union)
      best={params,shapes,predicted,score};
  };
  tryParams(start);
  for(const factor of [.75,1.25]){const p=[...start];p[4]*=factor;tryParams(p)}
  for(const step of [2,1,.5,.25])for(let i=0;i<8;i++){
    const p=[...best.params];
    const delta=step*(i===3?.5:1);
    for(const sign of [-1,1]){const q=[...p];q[i]+=sign*delta;tryParams(q)}
  }
  const baseline=opMeasure(pixels.filter(p=>p[2]&1).map(([x,y])=>[x-origin[0],y-origin[1]]),set);
  const average=region=>{
    let n=0,sums=[0,0,0];
    for(const [x,y] of observed){
      if(!region(y))continue;
      const rgb=sprite.palette_rgb8[indices[(y+sprite.p_level)*32+x]];
      for(let a=0;a<3;a++)sums[a]+=rgb[a];n++;
    }
    return n?sums.map(v=>Math.round(v/n)):[130,130,130];
  };
  const split=minY+h*.72;
  return {...best,baseline,attempts,origin,palette:{wood:average(y=>y>=split),foliage:average(y=>y<split)}};
}
export async function opticalTreePackage(fit,visualSha,loftSha) {
  if(!/^[a-f0-9]{64}$/.test(visualSha)||!/^[a-f0-9]{64}$/.test(loftSha))throw Error("E_OP2_SOURCE_SHA");
  const generation={algorithm:"op2_tree_hypothesis",version:"0.1.0",parameters:{
    trunk_center:fit.shapes[0].center,trunk_half:fit.shapes[0].half,
    crown_0:fit.shapes[1].center,crown_1:fit.shapes[2].center,crown_2:fit.shapes[3].center,
    crown_radius:fit.shapes[1].radius,top_radius:fit.shapes[3].radius
  },resources:{observed_r05:visualSha,collision_model:loftSha}};
  const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==="object"?
    Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
  const contributions=fit.shapes.map((s,i)=>({
    id:"part_"+i,material:s.material,priority:0,field:{op:"program",parameters:{},program:{version:"fgm-0",root:"translated",nodes:[
      {id:"size",op:"constant",type:s.kind==="box"?"vec3":"length",value:s.kind==="box"?s.half:s.radius},
      s.kind==="box"?{id:"shape",op:"box",halfSize:"size"}:{id:"shape",op:"sphere",radius:"size"},
      {id:"offset",op:"constant",type:"vec3",value:s.center},
      {id:"translated",op:"translate",field:"shape",offset:"offset"}
    ]}}}));
  const seed=await sha256(JSON.stringify(canonical(["fgm:seed:1",{generation,purpose:"model"}])));
  return JSON.stringify(canonical({format:"fgm-package/1",interpreter:"fgm-0/1",generation,model:{seed,volumes:{},contributions}}));
}
export function paintTreeComparison(ctx,image,fit) {
  const observed=image.pixels.filter(p=>p[2]&2).map(p=>p.slice(0,2));
  const predicted=fit.predicted.map(([x,y])=>[x+fit.origin[0],y+fit.origin[1]]);
  paintR05(ctx,{...image,pixels:comparisonPixels(predicted,observed).pixels},"overlay");
}
function opHit(s,o,d) {
  if(s.kind==="sphere"){
    const q=o.map((x,i)=>x-s.center[i]),b=q.reduce((n,x,i)=>n+x*d[i],0);
    const c=q.reduce((n,x)=>n+x*x,0)-s.radius*s.radius,k=b*b-c;
    if(k<=0)return null;
    const t=-b-Math.sqrt(k);
    if(t<0)return null;
    return {t,normal:q.map((x,i)=>(x+t*d[i])/s.radius)};
  }
  let enter=-Infinity,leave=Infinity,axis=0,sign=0;
  for(let i=0;i<3;i++){
    const lo=s.center[i]-s.half[i],hi=s.center[i]+s.half[i];
    if(Math.abs(d[i])<1e-14){if(o[i]<lo||o[i]>hi)return null;continue}
    const a=(lo-o[i])/d[i],b=(hi-o[i])/d[i],t=Math.min(a,b);
    if(t>enter){enter=t;axis=i;sign=d[i]>0?-1:1}
    leave=Math.min(leave,Math.max(a,b));
  }
  if(enter<0||leave<=enter)return null;
  const normal=[0,0,0];normal[axis]=sign;return {t:enter,normal};
}
export function paintTreeOptical(ctx,image,fit,yaw,pitch,zoom) {
  // CPU diagnostic analytic rays: first intersection of the union from outside.
  // This is a visual approximation, not the exact R0-B certificate kernel.
  const shapes=fit.shapes,lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
  for(const s of shapes)for(let i=0;i<3;i++){
    const r=s.kind==="sphere"?s.radius:s.half[i];
    lo[i]=Math.min(lo[i],s.center[i]-r);hi[i]=Math.max(hi[i],s.center[i]+r);
  }
  const focus=lo.map((x,i)=>(x+hi[i])/2),extent=Math.hypot(...lo.map((x,i)=>hi[i]-x));
  const c=Math.cos(yaw),s=Math.sin(yaw),cp=Math.cos(pitch),sp=Math.sin(pitch);
  const right=[c,-s,0],down=[s*sp,c*sp,-cp],forward=[s*cp,c*cp,sp],d=forward.map(x=>-x);
  const w=280,h=210,scale=extent/(Math.min(w,h)*.82*zoom);
  const raster=document.createElement("canvas");raster.width=w;raster.height=h;
  const rc=raster.getContext("2d"),im=rc.createImageData(w,h);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const a=(x+.5-w/2)*scale,b=(y+.5-h/2)*scale;
    const o=focus.map((v,i)=>v+right[i]*a+down[i]*b+forward[i]*(extent+1));
    let nearest=null,material=null;
    for(const shape of shapes){const hit=opHit(shape,o,d);if(hit&&(!nearest||hit.t<nearest.t)){nearest=hit;material=shape.material}}
    const k=4*(y*w+x);
    if(!nearest){im.data.set([16,27,43,255],k);continue}
    const [nx,ny,nz]=nearest.normal,shade=.42+.58*Math.max(0,(nx*-0.4+ny*0.3+nz*0.85));
    const rgb=fit.palette[material].map(v=>Math.round(v*shade));
    im.data.set([...rgb,255],k);
  }
  rc.putImageData(im,0,0);ctx.imageSmoothingEnabled=true;
  ctx.drawImage(raster,0,0,ctx.canvas.width,ctx.canvas.height);
  ctx.imageSmoothingEnabled=false;
  // Actual observed sprite stays visible alongside the inferred shape.
  const k=3,ox=12,oy=30;
  ctx.fillStyle="#101b2b";ctx.fillRect(6,5,112,151);
  ctx.fillStyle="#bed0e0";ctx.font="12px system-ui";ctx.textAlign="left";ctx.fillText("Оригинал R04",ox,20);
  for(let i=0;i<1280;i++){const index=image.indices[i];if(!index)continue;
    ctx.fillStyle="rgb("+image.sprite.palette_rgb8[index].join(",")+")";
    ctx.fillRect(ox+(i%32)*k,oy+Math.floor(i/32)*k,k,k);
  }
}


// G1: observed baked palette, bound to an optical hypothesis, not a new material
// or a certificate for arbitrary FGM. Interval endpoints enclose each operation.
// Unresolved events are never assigned a source color.
const exact=v=>[v,v], widen=(a,b=a)=>[
  a-(Math.abs(a)*2*Number.EPSILON+Number.MIN_VALUE),
  b+(Math.abs(b)*2*Number.EPSILON+Number.MIN_VALUE)];
const add=(a,b)=>widen(a[0]+b[0],a[1]+b[1]);
const neg=a=>[-a[1],-a[0]], sub=(a,b)=>add(a,neg(b));
function mul(a,b){const x=a[0]*b[0],y=a[0]*b[1],z=a[1]*b[0],w=a[1]*b[1];return widen(Math.min(x,y,z,w),Math.max(x,y,z,w))}
function div(a,b){return mul(a,widen(1/b[1],1/b[0]))}
function sq(a){const x=a[0]*a[0],y=a[1]*a[1];return widen(a[0]<=0&&a[1]>=0?0:Math.min(x,y),Math.max(x,y))}
const sum=a=>a.reduce(add,exact(0));
const UNKNOWN={status:"UNRESOLVED"}, MISS={status:"MISS"};
const SOURCE_D=[-1,-1,-1], L=128;
function sourceOrigin(u,v){
  const x=u-16,y=v-20;
  return [L,L-x,L-x/2-y];
}
function intervalHit(s,o,d){
  if(s.kind==="sphere"){
    const q=o.map((x,i)=>sub(x,exact(s.center[i])));
    const a=sum(d.map(x=>sq(exact(x)))),b=sum(q.map((x,i)=>mul(x,exact(d[i]))));
    const c=sub(sum(q.map(sq)),sq(exact(s.radius)));
    const k=sub(sq(b),mul(a,c));
    if(k[1]<0)return MISS;
    if(k[0]<=0||a[0]<=0)return UNKNOWN;
    const root=widen(Math.sqrt(k[0]),Math.sqrt(k[1]));
    const t=div(sub(neg(b),root),a),exit=div(add(neg(b),root),a);
    if(exit[1]<0)return MISS;
    if(t[0]<=0)return UNKNOWN;
    return {status:"HIT",t};
  }
  let enter=[],leave=[];
  for(let i=0;i<3;i++){
    const lo=sub(exact(s.center[i]),exact(s.half[i])),hi=add(exact(s.center[i]),exact(s.half[i]));
    if(d[i]===0){
      if(o[i][1]<lo[0]||o[i][0]>hi[1])return MISS;
      if(o[i][0]<=lo[1]||o[i][1]>=hi[0])return UNKNOWN;
      continue;
    }
    const a=div(sub(lo,o[i]),exact(d[i])),b=div(sub(hi,o[i]),exact(d[i]));
    enter.push({t:d[i]>0?a:b,axis:i,sign:d[i]>0?-1:1});
    leave.push(d[i]>0?b:a);
  }
  if(!enter.length)return UNKNOWN;
  const e=[Math.max(...enter.map(x=>x.t[0])),Math.max(...enter.map(x=>x.t[1]))];
  const f=[Math.min(...leave.map(x=>x[0])),Math.min(...leave.map(x=>x[1]))];
  if(e[0]>f[1]||f[1]<0)return MISS;
  if(e[0]<=0||e[1]>=f[0])return UNKNOWN;
  const face=enter.find(x=>enter.every(y=>x===y||x.t[0]>y.t[1]));
  if(!face)return UNKNOWN;
  return {status:"HIT",t:e,axis:face.axis,sign:face.sign};
}
// In the admitted union of convex bodies, an external ray's first regular
// boundary is the unique earliest entry. No array-order owner at a tie.
function firstInterval(shapes,o,d,indices=null){
  let hits=[];
  for(const i of indices??shapes.keys()){
    const h=intervalHit(shapes[i],o,d);
    if(h.status==="UNRESOLVED")return UNKNOWN;
    if(h.status==="HIT")hits.push({...h,owner:i});
  }
  if(!hits.length)return MISS;
  const hit=hits.find(x=>hits.every(y=>x===y||x.t[1]<y.t[0]));
  if(!hit)return UNKNOWN;
  return {...hit,p:o.map((x,i)=>add(x,mul(exact(d[i]),hit.t)))};
}
// Conservative ray-invariant projection bounds. For every point on a ray,
// p_i*d_k-p_k*d_i is constant. Use the containing AABB, not a sampled mask.
export function intervalTracer(shapes,d){
  const k=[0,1,2].reduce((a,b)=>Math.abs(d[b])>Math.abs(d[a])?b:a,0);
  const axes=[0,1,2].filter(i=>i!==k);
  const ranges=shapes.map(s=>axes.map(i=>{
    const half=j=>s.kind==="sphere"?s.radius:s.half[j];
    const a=add(exact(s.center[i]),[-half(i),half(i)]),b=add(exact(s.center[k]),[-half(k),half(k)]);
    return sub(mul(a,exact(d[k])),mul(b,exact(d[i])));
  }));
  return o=>{
    const projected=axes.map(i=>sub(widen(o[i]*d[k]),widen(o[k]*d[i])));
    const indices=[];
    for(let i=0;i<ranges.length;i++)if(projected.every((p,j)=>p[0]<=ranges[i][j][1]&&p[1]>=ranges[i][j][0]))indices.push(i);
    return indices.length?firstInterval(shapes,o.map(exact),d,indices):MISS;
  };
}
export function observedRay(shapes,o,d){
  if(!Array.isArray(shapes)||shapes.length<1||shapes.length>4||
    o.length!==3||d.length!==3||![...o,...d].every(v=>Number.isFinite(v)&&Math.abs(v)<=512)||
    d.every(v=>v===0)||d.some(v=>v!==0&&Math.abs(v)<2**-100)||shapes.some(s=>!["sphere","box"].includes(s.kind)||
      s.center?.length!==3||!s.center.every(v=>Number.isFinite(v)&&Math.abs(v)<=128)||
      (s.kind==="sphere"?!(s.radius>0&&s.radius<=64):
        !(s.half?.length===3&&s.half.every(v=>v>0&&v<=64)))))return {status:"UNSUPPORTED_DOMAIN"};
  return firstInterval(shapes,o.map(exact),d);
}
function paletteAt(image,x,y){
  const row=y+image.sprite.p_level;
  if(x<0||x>=32||row<0||row>=40)return {status:"OUTSIDE"};
  const index=image.indices[row*32+x];
  return index?{status:"OBSERVED",index,rgb:image.sprite.palette_rgb8[index]}:{status:"TRANSPARENT",index:0};
}
// A current ray already identifies a unique regular point on a convex primitive.
// Its outward orientation towards source proves it is that primitive's entry,
// not its far side. Re-trace all other primitives through the *fractional* point.
// Overlap of depth enclosures alone is NOT used as a proof of visibility.
export function observedColor(image,shapes,hit){
  if(hit.status!=="HIT")return {status:hit.status};
  const s=shapes[hit.owner],p=hit.p;
  const facing=s.kind==="sphere"?sum(p.map((x,i)=>sub(x,exact(s.center[i])))):exact(hit.sign);
  if(facing[1]<=0)return {status:"HIDDEN"};
  if(facing[0]<=0)return UNKNOWN;
  const origin=p.map(x=>add(x,exact(L)));
  const source=firstInterval(shapes,origin,SOURCE_D);
  if(source.status!=="HIT")return UNKNOWN;
  if(source.owner!==hit.owner)return {status:"HIDDEN"};
  if(source.t[0]>L||source.t[1]<L)return UNKNOWN;
  const u=add(exact(16),sub(p[0],p[1]));
  const v=add(exact(20),sub(mul(add(p[0],p[1]),exact(.5)),p[2]));
  const x=Math.floor(u[0]),y=Math.floor(v[0]);
  if(x!==Math.floor(u[1])||y!==Math.floor(v[1]))return UNKNOWN;
  return {...paletteAt(image,x,y),source:[x+image.sprite.anchor[0],y+image.sprite.anchor[1]+image.sprite.p_level],owner:hit.owner};
}
function sourceSample(image,shapes,x,y){
  const hit=firstInterval(shapes,sourceOrigin(x+.5,y+.5).map(exact),SOURCE_D);
  return hit.status==="HIT"?{...paletteAt(image,x,y),owner:hit.owner,hit}:hit;
}
function oldColor(fit,x,y){
  const o=sourceOrigin(x+.5,y+.5),d=SOURCE_D.map(v=>v/Math.sqrt(3));
  let nearest=null,material=null;
  for(const shape of fit.shapes){const hit=opHit(shape,o,d);if(hit&&(!nearest||hit.t<nearest.t)){nearest=hit;material=shape.material}}
  if(!nearest)return null;
  const [nx,ny,nz]=nearest.normal,shade=.42+.58*Math.max(0,-.4*nx+.3*ny+.85*nz);
  return fit.palette[material].map(v=>Math.round(v*shade));
}
export function surfaceComparison(image,fit){
  const map=new Map();
  for(const [x,y] of fit.predicted)map.set(opKey(x,y),{x,y,p:true,o:false});
  for(const [a,b,f] of image.pixels)if(f&2){
    const x=a-fit.origin[0],y=b-fit.origin[1],key=opKey(x,y);
    const row=map.get(key)??{x,y,p:false,o:false};row.o=true;map.set(key,row);
  }
  const counts={union:map.size,observed:0,predicted:0,common:0,bound:0,missing:0,
    extra:0,unresolved:0,outside:0,transparent:0,mismatch:0};
  let oldError=0,newError=0;
  for(const row of map.values()){
    const {x,y,p,o}=row;
    counts.observed+=+o;counts.predicted+=+p;counts.common+=+(p&&o);
    counts.missing+=+(!p&&o);counts.extra+=+(p&&!o);
    const orig=paletteAt(image,x,y);row.original=orig.rgb??null;
    const sample=sourceSample(image,fit.shapes,x,y);
    row.owner=sample.owner??null;row.index=sample.index??null;
    row.status=!p?"MISSING":sample.status;
    if(sample.status==="UNRESOLVED"){counts.unresolved++;row.status="UNRESOLVED"}
    else if((sample.status==="MISS")===p){counts.mismatch++;row.status="UNRESOLVED"}
    if(p&&sample.status==="OUTSIDE")counts.outside++;
    if(p&&sample.status==="TRANSPARENT")counts.transparent++;
    row.color=null;row.old=p?oldColor(fit,x,y):null;let oe=1,ne=1;
    if(o&&row.old&&orig.rgb)oe=row.old.reduce((n,v,i)=>n+Math.abs(v-orig.rgb[i]),0)/765;
    if(p&&sample.hit){
      if(o&&sample.status==="OBSERVED"&&orig.rgb){
        row.color=sample.rgb;counts.bound++;
        ne=row.color.reduce((n,v,i)=>n+Math.abs(v-orig.rgb[i]),0)/765;
      }
    }
    oldError+=oe;newError+=ne;
  }
  return {rows:[...map.values()],counts,oldError:map.size?oldError/map.size:null,
    newError:map.size?newError/map.size:null};
}
export async function surfaceRecipe(fit,image,model,proof,binding){
  if(![proof.report_sha256,proof.r05_visual_sha256,proof.model_sha256].every(x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x)))throw Error("E_OP2_SOURCE_SHA");
  return JSON.stringify({schema:"fgm-op2-observed-surface/1",algorithm:"projected-visible-palette/1",
    reportSha256:proof.report_sha256,
    modelSha256:await sha256(model),observationSha256:proof.r05_visual_sha256,
    loftSha256:proof.model_sha256,paletteSha256:await sha256(JSON.stringify(image.sprite.palette_rgb8)),
    binding,parameters:fit.params});
}
const surfaceColors={HIDDEN:[75,88,108],UNRESOLVED:[212,156,79],OUTSIDE:[133,106,164],
  TRANSPARENT:[91,124,145],MISS:[16,27,43],UNSUPPORTED_DOMAIN:[212,156,79]};
const rgbStyle=rgb=>"rgb("+rgb.join(",")+")";
export function paintSurfaceComparison(ctx,image,fit,comparison,errorMode=false){
  // Reset the full drawing state before the fixed source-grid view.
  // This is a new image of the same immutable comparison, not a rescaled orbit.
  ctx.canvas.width=ctx.canvas.width;
  const {width:w,height:h}=ctx.canvas;
  ctx.fillStyle="#101b2b";ctx.fillRect(0,0,w,h);
  const minX=Math.min(0,...comparison.rows.map(p=>p.x)),maxX=Math.max(32,...comparison.rows.map(p=>p.x+1));
  const minY=Math.min(-image.sprite.p_level,...comparison.rows.map(p=>p.y));
  const maxY=Math.max(40-image.sprite.p_level,...comparison.rows.map(p=>p.y+1));
  const panel=Math.floor(w/3),scale=Math.max(1,Math.floor(Math.min((panel-12)/(maxX-minX),(h-56)/(maxY-minY))));
  const baseY=Math.floor((h-28-(maxY-minY)*scale)/2)+28-minY*scale;
  const origins=[0,1,2].map(i=>i*panel+Math.floor((panel-(maxX-minX)*scale)/2)-minX*scale);
  // Captions are DOM text in Studio; the comparison canvas contains only image data.
  ctx.imageSmoothingEnabled=false;
  for(const row of comparison.rows){
    const {x,y}=row;
    const err=row.status==="UNRESOLVED"?surfaceColors.UNRESOLVED:!row.p?[255,188,107]:!row.o?[102,218,255]:row.color?[159,223,163]:surfaceColors.HIDDEN;
    const vals=[row.original,row.old??(row.p?surfaceColors.UNRESOLVED:null),
      errorMode?err:row.color??(row.p?surfaceColors[row.status]??surfaceColors.UNRESOLVED:null)];
    for(let i=0;i<3;i++)if(vals[i]){
      ctx.fillStyle=rgbStyle(vals[i]);ctx.fillRect(origins[i]+x*scale,baseY+y*scale,scale,scale);
    }
  }
  return (x,y)=>{
    const i=Math.floor(x/panel);if(i<0||i>2)return null;
    const a=Math.floor((x-origins[i])/scale),b=Math.floor((y-baseY)/scale);
    const row=comparison.rows.find(p=>p.x===a&&p.y===b);
    return row?{status:row.status,owner:row.owner,index:row.index,
      source:[a+fit.origin[0],b+fit.origin[1]]}:null;
  };
}
export function surfaceCamera(fit,yaw,pitch,zoom,w=280,h=210){
  const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
  for(const s of fit.shapes)for(let i=0;i<3;i++){
    const r=s.kind==="sphere"?s.radius:s.half[i];
    lo[i]=Math.min(lo[i],s.center[i]-r);hi[i]=Math.max(hi[i],s.center[i]+r);
  }
  const focus=lo.map((x,i)=>(x+hi[i])/2),extent=Math.hypot(...lo.map((x,i)=>hi[i]-x));
  const c=Math.cos(yaw),s=Math.sin(yaw),cp=Math.cos(pitch),sp=Math.sin(pitch);
  const right=[c,-s,0],down=[s*sp,c*sp,-cp],forward=[s*cp,c*cp,sp],d=forward.map(x=>-x);
  const scale=extent/(Math.min(w,h)*.82*zoom);
  return (x,y)=>{
    const a=(x+.5-w/2)*scale,b=(y+.5-h/2)*scale;
    return {o:focus.map((v,i)=>v+right[i]*a+down[i]*b+forward[i]*(extent+1)),d};
  };
}
export function paintObservedOptical(ctx,image,fit,yaw,pitch,zoom,provenance=false){
  const w=280,h=210,camera=surfaceCamera(fit,yaw,pitch,zoom,w,h);
  const trace=intervalTracer(fit.shapes,camera(0,0).d);
  const at=(x,y)=>{
    const {o}=camera(x,y);
    return observedColor(image,fit.shapes,trace(o));
  };
  const raster=document.createElement("canvas");raster.width=w;raster.height=h;
  const rc=raster.getContext("2d"),im=rc.createImageData(w,h);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const s=at(x,y),rgb=s.status==="OBSERVED"?(provenance?[159,223,163]:s.rgb):
      surfaceColors[s.status]??surfaceColors.UNRESOLVED;
    im.data.set([...rgb,255],4*(y*w+x));
  }
  rc.putImageData(im,0,0);ctx.imageSmoothingEnabled=false;
  ctx.drawImage(raster,0,0,ctx.canvas.width,ctx.canvas.height);
  return (x,y)=>at(Math.floor(x*w/ctx.canvas.width),Math.floor(y*h/ctx.canvas.height));
}
