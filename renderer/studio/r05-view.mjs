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
        if(s.clip!==undefined){
          // Exact analytic line/ball test constrained by the horizontal slab.
          const q=[-s.center[0],-d-s.center[1],-d/2-h-s.center[2]];
          const t=Math.max(-s.clip-q[2],Math.min(s.clip-q[2],-(q[0]+q[1]+q[2])/3));
          return q.reduce((n,x)=>n+(x+t)**2,0)<s.radius**2;
        }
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
    let t=-b-Math.sqrt(k),exit=-b+Math.sqrt(k),plane=false;
    if(s.clip!==undefined){
      if(d[2]===0){if(Math.abs(q[2])>=s.clip)return null}
      else{
        const a=(-s.clip-q[2])/d[2],z=(s.clip-q[2])/d[2];
        const enter=Math.min(a,z);exit=Math.min(exit,Math.max(a,z));
        if(enter>t){t=enter;plane=true}
      }
    }
    if(t<0||t>=exit)return null;
    return {t,normal:plane?[0,0,-Math.sign(d[2])]:q.map((x,i)=>(x+t*d[i])/s.radius)};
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
    if(s.clip!==undefined){
      const lo=sub(exact(s.center[2]),exact(s.clip)),hi=add(exact(s.center[2]),exact(s.clip));
      if(d[2]===0){
        if(o[2][1]<lo[0]||o[2][0]>hi[1])return MISS;
        if(o[2][0]<=lo[1]||o[2][1]>=hi[0])return UNKNOWN;
      }else{
        const a=div(sub(lo,o[2]),exact(d[2])),b=div(sub(hi,o[2]),exact(d[2]));
        const enter=d[2]>0?a:b,leave=d[2]>0?b:a;
        const e=[Math.max(t[0],enter[0]),Math.max(t[1],enter[1])];
        const f=[Math.min(exit[0],leave[0]),Math.min(exit[1],leave[1])];
        if(e[0]>f[1]||f[1]<0)return MISS;
        if(e[0]<=0||e[1]>=f[0])return UNKNOWN;
        if(t[0]>enter[1])return {status:"HIT",t:e};
        if(enter[0]>t[1])return {status:"HIT",t:e,axis:2,sign:d[2]>0?-1:1};
        return UNKNOWN;
      }
    }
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
      (s.kind==="sphere"?!(s.radius>0&&s.radius<=64&&(s.clip===undefined||(s.clip>0&&s.clip<s.radius))):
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
  const facing=s.kind==="sphere"&&hit.axis===undefined?sum(p.map((x,i)=>sub(x,exact(s.center[i])))):exact(hit.sign);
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
const surfaceColors={INFERRED:[174,125,203],HIDDEN:[75,88,108],UNRESOLVED:[212,156,79],OUTSIDE:[133,106,164],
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
export function surfaceCamera(fit,yaw,pitch,zoom,w=280,h=210,pan=[0,0,0]){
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
    return {o:focus.map((v,i)=>v+pan[i]+right[i]*a+down[i]*b+forward[i]*(extent+1)),d};
  };
}
// Move the orthographic focus so that the selected screen ray remains fixed.
// Normalized coordinates use a 4:3 viewport; no perspective or texture scaling.
export function galleryPan(fit,yaw,pitch,oldZoom,newZoom,pan,from,to){
  const a=surfaceCamera(fit,yaw,pitch,oldZoom,840,630,pan)(from[0]*840-.5,from[1]*630-.5).o;
  const b=surfaceCamera(fit,yaw,pitch,newZoom,840,630,pan)(to[0]*840-.5,to[1]*630-.5).o;
  // Bounded translation is a navigation limit, not a change to model coordinates.
  return pan.map((v,i)=>Math.max(-64,Math.min(64,v+a[i]-b[i])));
}
export function renderObservedBuffer(image,fit,yaw,pitch,zoom,provenance=false,w=280,h=210,pan=[0,0,0]){
  const camera=surfaceCamera(fit,yaw,pitch,zoom,w,h,pan);
  const trace=intervalTracer(fit.shapes,camera(0,0).d);
  const at=(x,y)=>{
    const {o}=camera(x,y),hit=trace(o);
    if(!image){
      if(hit.status!=="HIT")return {status:hit.status};
      const shape=fit.shapes[hit.owner];
      const n=hit.axis!==undefined?[0,1,2].map(i=>i===hit.axis?hit.sign:0):
        hit.p.map((p,i)=>((p[0]+p[1])/2-shape.center[i])/shape.radius);
      const light=.42+.58*Math.max(0,.35*n[0]+.4*n[1]+.85*n[2]);
      return {status:"INFERRED",owner:hit.owner,rgb:[160,183,205].map(v=>Math.round(v*light))};
    }
    const sample=observedColor(image,fit.shapes,hit);
    // Inferred, locally sampled colors are only a preview for genuinely hit,
    // unobserved areas; never change the geometric error or source attribution.
    if(fit.prototype&&hit.status==="HIT"&&["HIDDEN","OUTSIDE","TRANSPARENT"].includes(sample.status)){
      const shape=fit.shapes[hit.owner];
      return {status:"INFERRED",reason:sample.status,owner:hit.owner,rgb:fit.palette[shape.material]};
    }
    return sample;
  };
  const data=new Uint8ClampedArray(w*h*4),counts={};
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const s=at(x,y);counts[s.status]=(counts[s.status]??0)+1;
    const rgb=s.status==="OBSERVED"?(provenance?[159,223,163]:s.rgb):
      s.status==="INFERRED"&&!provenance?s.rgb:surfaceColors[s.status]??surfaceColors.UNRESOLVED;
    data.set([...rgb,255],4*(y*w+x));
  }
  return {data,counts,at,width:w,height:h};
}
export function paintObservedOptical(ctx,image,fit,yaw,pitch,zoom,provenance=false,pan=[0,0,0]){
  const rendered=renderObservedBuffer(image,fit,yaw,pitch,zoom,provenance,280,210,pan),{width:w,height:h}=rendered;
  const raster=document.createElement("canvas");raster.width=w;raster.height=h;
  const rc=raster.getContext("2d"),im=rc.createImageData(w,h);im.data.set(rendered.data);
  rc.putImageData(im,0,0);ctx.imageSmoothingEnabled=false;
  ctx.drawImage(raster,0,0,ctx.canvas.width,ctx.canvas.height);
  return (x,y)=>rendered.at(Math.floor(x*w/ctx.canvas.width),Math.floor(y*h/ctx.canvas.height));
}

// R4a: bounded, explicitly synthetic MARS27 preview. No change to R1 or export.
function makeMicro({exact,widen,add,sub,mul,div,sq,sum,intervalHit,firstInterval,intervalTracer,UNKNOWN,MISS}){
  const X=11.375,Y=10.875,Z=9.625,amplitudes=[1/16,1/64,1/256],colors=[8,2,.5];
  const B=t=>16*t*t*(1-t)*(1-t),B1=t=>32*t*(1-t)*(1-2*t);
  const bound=n=>amplitudes.slice(0,n).reduce((a,b)=>a+b,0);
  function point(x,y,n){
    let h=0,hx=0,hy=0,c=0;
    if(x<=X||x>=X+2||y<=Y||y>=Y+2)return {h,hx,hy,c};
    for(let k=0;k<n;k++){
      const s=2**k,a=(x-X)*s,b=(y-Y)*s,i=Math.floor(a),j=Math.floor(b);
      const u=a-i,v=b-j,bu=B(u),bv=B(v),pu=bu*(2*u-1),pv=bv*(2*v-1),sg=(i+j+k)%2?-1:1;
      h+=sg*amplitudes[k]*pu*bv;hx+=sg*amplitudes[k]*s*(B1(u)*(2*u-1)+2*bu)*bv;
      hy+=sg*amplitudes[k]*s*pu*B1(v);c+=sg*colors[k]*bu*pv;
    }
    return {h,hx,hy,c};
  }
  function height(x,y,n){
    let h=exact(0);
    for(let k=0;k<n;k++){
      const s=2**k,a=mul(sub(x,exact(X)),exact(s)),b=mul(sub(y,exact(Y)),exact(s)),m=2*s,A=amplitudes[k];
      if(a[1]<0||b[1]<0||a[0]>m||b[0]>m)continue;
      const i=Math.max(0,Math.floor(a[0])),j=Math.max(0,Math.floor(b[0]));
      const I=Math.min(m-1,Math.floor(a[1])),J=Math.min(m-1,Math.floor(b[1]));
      if(i>I||j>J)continue;
      let v=a[0]<=0||b[0]<=0||a[1]>=m||b[1]>=m?[0,0]:null;
      if((I-i+1)*(J-j+1)>4){h=add(h,[-A,A]);continue}
      const bump=t=>mul(exact(16),mul(sq(t),sq(sub(exact(1),t))));
      for(let u=i;u<=I;u++)for(let w=j;w<=J;w++){
        const aa=sub(a,exact(u)),bb=sub(b,exact(w));
        const p=[Math.max(0,aa[0]),Math.min(1,aa[1])],q=[Math.max(0,bb[0]),Math.min(1,bb[1])];
        if(p[0]>p[1]||q[0]>q[1])continue;
        const row=mul(exact((u+w+k)%2?-A:A),mul(mul(bump(p),sub(mul(exact(2),p),exact(1))),bump(q)));
        v=v?[Math.min(v[0],row[0]),Math.max(v[1],row[1])]:row;
      }
      if(v)h=add(h,[Math.max(-A,v[0]),Math.min(A,v[1])]);
    }
    return h;
  }
  // Forward ray interval conservatively containing every point in a closed box.
  function boxRange(o,d,lo,hi){
    let l=0,h=Infinity;
    for(let k=0;k<3;k++){
      if(d[k]===0){if(o[k]<lo[k]||o[k]>hi[k])return null;continue}
      const a=div(sub(exact(lo[k]),exact(o[k])),exact(d[k])),b=div(sub(exact(hi[k]),exact(o[k])),exact(d[k]));
      l=Math.max(l,Math.min(a[0],b[0]));h=Math.min(h,Math.max(a[1],b[1]));
      if(l>h)return null;
    }
    return [l,h];
  }
  const pos=(o,d,t)=>o.map((v,i)=>add(exact(v),mul(exact(d[i]),t)));
  const top=(o,d,t,n)=>{const p=pos(o,d,t);return sub(sub(p[2],exact(Z)),height(p[0],p[1],n))};
  function upper(shapes,o,d,n,index){
    const s=shapes[index],lo=s.center[2]-s.clip,H=bound(n);
    const sphere=p=>sub(sum(p.map((v,i)=>sq(sub(v,exact(s.center[i]))))),exact(s.radius*s.radius));
    const cs=t=>{
      const p=pos(o,d,t),a=sphere(p),b=sub(exact(lo),p[2]);
      if(a[0]>0||b[0]>0)return [a,b,[1,1]];
      return [a,b,sub(sub(p[2],exact(Z)),height(p[0],p[1],n))];
    };
    const classify=t=>{const c=cs(t);return c.some(v=>v[0]>0)?1:c.every(v=>v[1]<0)?-1:0};
    const emit=t=>{
      const p=pos(o,d,t),c=cs(t);
      const active=c.map((v,j)=>({v,j})).filter(({j})=>c.every((v,k)=>k===j||v[1]<0));
      if(active.length!==1)return UNKNOWN;
      const j=active[0].j;
      if(j===0)return {status:"HIT",t,owner:index,p};
      return {status:"HIT",t,owner:index,p,axis:2,sign:j===1?-1:1,micro:j===2};
    };
    // Monotone downward graph: a numerical estimate is only a proposal.
    // Accept only after strict interval signs and sphere/lower containment.
    const slope=amplitudes.slice(0,n).reduce((a,b,k)=>a+b*2**k,0);
    if(d[2]<-slope*(2*Math.abs(d[0])+4*Math.abs(d[1]))&&o[2]>Z+H){
      let t=(Z-o[2])/d[2];
      for(let i=0;i<8;i++){
        const p=o.map((v,j)=>v+d[j]*t),g=point(p[0],p[1],n);
        const dt=(p[2]-Z-g.h)/(d[2]-g.hx*d[0]-g.hy*d[1]);t-=dt;
        if(Math.abs(dt)<1e-8)break;
      }
      const e=2**-19,bracket=[t-e,t+e],p=pos(o,d,bracket);
      if(bracket[0]>0&&sphere(p)[1]<0&&p[2][0]>lo&&top(o,d,exact(bracket[0]),n)[0]>0&&top(o,d,exact(bracket[1]),n)[1]<0)
        return {status:"HIT",t:bracket,owner:index,p,axis:2,sign:1,micro:true};
    }
    const aabb=boxRange(o,d,[s.center[0]-s.radius,s.center[1]-s.radius,lo],[s.center[0]+s.radius,s.center[1]+s.radius,Z+H]);
    if(!aabb)return MISS;
    if(classify([0,0])!==1)return UNKNOWN;
    const eps=2**-20,limit=1200,todo=[aabb];let count=0;
    while(todo.length){
      if(++count>limit)return UNKNOWN;
      const [a,b]=todo.pop();if(classify([a,b])===1)continue;
      if(b-a>eps){const m=(a+b)/2;if(!(a<m&&m<b))return UNKNOWN;todo.push([m,b],[a,m]);continue}
      for(let k=1;k<=8;k++){
        const c=Math.min(aabb[1],a+k*eps);
        if(c>a&&classify([c,c])===-1)return emit([a,c]);
      }
      return UNKNOWN;
    }
    return MISS;
  }
  function tracer(shapes,d,n){
    const ordinary=intervalTracer(shapes,d),index=shapes.findIndex(s=>s.id==="upper_plate");
    const H=bound(n);
    if(!n||index<0)return ordinary;
    const others=shapes.map((_,i)=>i).filter(i=>i!==index);
    const traceOthers=intervalTracer(others.map(i=>shapes[i]),d);
    const slope=amplitudes.slice(0,n).reduce((a,b,k)=>a+b*2**k,0);
    const downward=d[2]<-slope*(2*Math.abs(d[0])+4*Math.abs(d[1]));
    return o=>{
      const patch=boxRange(o,d,[X,Y,Z-H],[X+2,Y+2,Z+H]);
      if(!patch)return ordinary(o);
      if(!downward){
        const baseline=ordinary(o);
        if(baseline.status==="HIT"&&baseline.t[1]<patch[0])return baseline;
      }
      const a=upper(shapes,o,d,n,index),other=traceOthers(o);
      const b=other.status==="HIT"?{...other,owner:others[other.owner]}:other;
      if(a.status==="UNRESOLVED"||b.status==="UNRESOLVED"){
        const baseline=ordinary(o);
        return baseline.status==="HIT"&&baseline.t[1]<patch[0]?baseline:UNKNOWN;
      }
      if(a.status==="MISS")return b;if(b.status==="MISS")return a;
      if(a.t[1]<b.t[0])return a;if(b.t[1]<a.t[0])return b;
      return UNKNOWN;
    };
  }
  return {point,height,tracer};
}
const microKernel=makeMicro({exact,widen,add,sub,mul,div,sq,sum,intervalHit,firstInterval,intervalTracer,UNKNOWN,MISS});
export const marsMicroPoint=microKernel.point;
// Fixed experimental profile; the patch and source-visibility proof do not
// apply to arbitrary prototypes with a similarly named contribution.
function marsMicroEligible(shapes){
  const profile=[
    ["lower_plate","sphere",[12.1875,12.0625,1],6.75,1],
    ["upper_plate","sphere",[12.375,11.875,6.875],6.75,2.75],
    ["upright","box",[6.5,10.75,12.875],[.75,4.25,8.75]],
    ["stem","box",[12.3125,12,3.0625],[1.25,1.25,1.3125]]
  ];
  return Array.isArray(shapes)&&shapes.length===4&&profile.every(([id,kind,center,size,clip])=>{
    const s=shapes.find(q=>q.id===id);
    return s?.kind===kind&&JSON.stringify(s.center)===JSON.stringify(center)&&
      (kind==="sphere"?s.radius===size&&s.clip===clip:JSON.stringify(s.half)===JSON.stringify(size));
  });
}
export function marsMicroRay(shapes,o,d,levels){
  if(!marsMicroEligible(shapes)||!Number.isInteger(levels)||levels<0||levels>3||
    o?.length!==3||d?.length!==3||![...o,...d].every(v=>Number.isFinite(v)&&Math.abs(v)<=512)||
    !d.some(v=>Math.abs(v)>=2**-10)||d.some(v=>v!==0&&Math.abs(v)<2**-100))return {status:"UNSUPPORTED_DOMAIN"};
  return microKernel.tracer(shapes,d,levels)(o);
}
// Conservative geometric residual at reference raster 280×210; extent ≥32.
export function marsMicroLevels(zoom){
  const a=[1/16,1/64,1/256];for(let n=0;n<3;n++)if(.287*a.slice(n).reduce((s,v)=>s+v,0)*210*.82*zoom/32<=.25)return n;return 3;
}
function marsMicroFrame(image,fit,yaw,pitch,zoom,w,h,pan){
  if(!marsMicroEligible(fit.shapes))throw Error("E_MARS_MICRO_PROFILE");
  const levels=marsMicroLevels(zoom),camera=surfaceCamera(fit,yaw,pitch,zoom,w,h,pan);
  const trace=microKernel.tracer(fit.shapes,camera(0,0).d,levels),data=new Uint8ClampedArray(w*h*4),counts={};
  const at=(x,y)=>{
    const hit=trace(camera(x,y).o);
    if(hit.status!=="HIT")return {status:hit.status};
    const s=fit.shapes[hit.owner],p=hit.p.map(v=>(v[0]+v[1])/2);
    const patch=hit.micro&&hit.p[0][0]>11.375&&hit.p[0][1]<13.375&&hit.p[1][0]>10.875&&hit.p[1][1]<12.875;
    const g=hit.micro?microKernel.point(p[0],p[1],levels):{hx:0,hy:0,c:0};
    let n=hit.micro?[-g.hx,-g.hy,1]:hit.axis!==undefined?[0,1,2].map(i=>i===hit.axis?hit.sign:0):p.map((v,i)=>v-s.center[i]);
    const len=Math.hypot(...n);n=n.map(v=>v/len);
    const light=.42+.58*Math.max(0,.35*n[0]+.4*n[1]+.85*n[2]);
    let base=fit.palette?.[s.material]??[160,183,205],source=false;
    // The top patch is source-facing: |hx|+|hy|≤.65625<1.
    // Other three bodies cannot occlude it along +(1,1,1) by x/z bounds.
    // A unique source pixel supplies only a base colour, never observed detail.
    if(image&&patch){
      const u=add(exact(16),sub(hit.p[0],hit.p[1])),v=add(exact(20),sub(mul(add(hit.p[0],hit.p[1]),exact(.5)),hit.p[2]));
      const a=Math.floor(u[0]),b=Math.floor(v[0]);
      if(a===Math.floor(u[1])&&b===Math.floor(v[1])){
        const q=paletteAt(image,a,b);if(q.status==="OBSERVED"){base=q.rgb;source=true}
      }
    }
    const shade=source?Math.max(.7,Math.min(1.3,light/(.42+.58*.85))):light;
    return {status:"SYNTHESIZED",owner:hit.owner,micro:!!patch,sourceBase:source,rgb:base.map(v=>Math.max(0,Math.min(255,Math.round(v*shade+g.c))))};
  };
  let offset=0;
  function step(limit){
    const end=Math.min(w*h,offset+limit);
    while(offset<end){
      const v=at(offset%w,Math.floor(offset/w));counts[v.status]=(counts[v.status]??0)+1;
      if(v.micro)counts.micro=(counts.micro??0)+1;
      if(v.sourceBase)counts.sourceBase=(counts.sourceBase??0)+1;
      data.set([...(v.rgb??surfaceColors[v.status]??surfaceColors.UNRESOLVED),255],4*offset++);
    }
    return offset<w*h;
  }
  return {data,counts,at,width:w,height:h,levels,step};
}
export function renderMarsMicro(image,fit,yaw,pitch,zoom,w=280,h=210,pan=[0,0,0]){
  if(!marsMicroLevels(zoom))return {...renderObservedBuffer(image,fit,yaw,pitch,zoom,false,w,h,pan),levels:0};
  const r=marsMicroFrame(image,fit,yaw,pitch,zoom,w,h,pan);while(r.step(w)){}return r;
}
export async function paintMarsMicro(ctx,image,fit,yaw,pitch,zoom,pan,cancelled){
  let r;
  if(!marsMicroLevels(zoom))r=renderMarsMicro(image,fit,yaw,pitch,zoom,280,210,pan);
  else{
    r=marsMicroFrame(image,fit,yaw,pitch,zoom,280,210,pan);
    let more=true;
    while(more){
      const start=performance.now();
      do{if(cancelled())return null;more=r.step(8)}while(more&&performance.now()-start<12);
      if(more)await new Promise(requestAnimationFrame);
    }
  }
  if(cancelled())return null;
  const c=document.createElement("canvas");c.width=r.width;c.height=r.height;
  const rc=c.getContext("2d"),im=rc.createImageData(r.width,r.height);im.data.set(r.data);rc.putImageData(im,0,0);
  ctx.imageSmoothingEnabled=false;ctx.drawImage(c,0,0,ctx.canvas.width,ctx.canvas.height);return r;
}


// R4b.2: shared shader for the diagnostic oracle and opt-in direct preview.
// Fixed profile; approximate f32, synthetic colour, amber unresolved rays.
export const marsMicroGpuShader=`// Fixed MARS27 research kernel. f32 preview, not interval certificate.
struct Ray { o: vec4f, d: vec4f }
struct Result { hit: vec4f, normal: vec4f, color: vec4f }
struct Span { lo: f32, hi: f32, face: vec3f, state: u32 }
@group(0) @binding(0) var<storage,read> rays: array<Ray>;
@group(0) @binding(1) var<storage,read_write> results: array<Result>;
const Z: f32 = 9.625;
const EPS: f32 = 0.00004;
const MAXT: f32 = 64.0;
fn bump(t: f32) -> f32 { return 16.0*t*t*(1.0-t)*(1.0-t); }
fn deriv(t: f32) -> f32 { return 32.0*t*(1.0-t)*(1.0-2.0*t); }
fn micro(p: vec2f, n: u32) -> vec4f {
  let q=p-vec2f(11.375,10.875);
  if any(q<=vec2f(0)) || any(q>=vec2f(2)) { return vec4f(0); }
  var acc=vec4f(0);
  for(var k=0u;k<n;k++){
    let s=f32(1u<<k); let a=q*s; let i=floor(a); let uv=a-i;
    let u=uv.x; let v=uv.y; let b=bump(u); let c=bump(v);
    let sg=select(1.0,-1.0,((u32(i.x+i.y)+k)&1u)==1u);
    let A=0.0625/(s*s); let C=8.0/(s*s);
    acc+=sg*vec4f(A*b*(2*u-1)*c,A*s*(deriv(u)*(2*u-1)+2*b)*c,A*s*b*(2*u-1)*deriv(v),C*b*c*(2*v-1));
  }
  return acc;
}
fn miss()->Span {return Span(1,0,vec3f(0),0u);}
fn range_box(o:vec3f,d:vec3f,lo:vec3f,hi:vec3f)->Span{
  var r=Span(0,MAXT,vec3f(0),1u);
  for(var k=0u;k<3u;k++){
    if abs(d[k])<1e-12 {
      if o[k]<lo[k] || o[k]>hi[k] {return miss();}
      if abs(o[k]-lo[k])<=EPS || abs(o[k]-hi[k])<=EPS {r.state=2u;}
    } else {
      let a=(lo[k]-o[k])/d[k];let b=(hi[k]-o[k])/d[k];let t=min(a,b);
      if t>r.lo {r.lo=t;r.face=vec3f(0);r.face[k]=-sign(d[k]);}
      r.hi=min(r.hi,max(a,b));
      if r.hi<r.lo-EPS{return miss();}
    }
  }
  if r.hi-r.lo<=EPS || r.lo<=EPS {r.state=2u;}
  return r;
}
fn ball(o:vec3f,d:vec3f,c:vec3f)->Span{
  let q=o-c; let a=dot(d,d); let mid=-dot(q,d)/a;
  let closest=q+mid*d; let r2=45.5625-dot(closest,closest);
  if r2 < -EPS{return miss();}
  let h=sqrt(max(r2,0.0)/a);let l=max(0.0,mid-h);let u=min(MAXT,mid+h);
  if u<l-EPS{return miss();}
  return Span(l,u,normalize(q+l*d),select(1u,2u,r2<=EPS || l<=EPS || u-l<=EPS));
}
fn cut(r0:Span,o:vec3f,d:vec3f,zlo:f32,zhi:f32)->Span{
  var r=r0;if r.state==0u{return r;}
  if abs(d.z)<1e-12 {if o.z<zlo-EPS || o.z>zhi+EPS{return miss();} if abs(o.z-zlo)<=EPS || abs(o.z-zhi)<=EPS{r.state=2u;}return r;}
  let a=(zlo-o.z)/d.z;let b=(zhi-o.z)/d.z;let t=min(a,b);
  if t>r.lo {r.lo=t;r.face=vec3f(0,0,-sign(d.z));}
  r.hi=min(r.hi,max(a,b));
  if r.hi<r.lo-EPS{return miss();}
  if r.hi-r.lo<=EPS || r.lo<=EPS{r.state=2u;}
  return r;
}
fn top(o:vec3f,d:vec3f,t:f32,n:u32)->f32{let p=o+d*t;return p.z-Z-micro(p.xy,n).x;}
fn upper(o:vec3f,d:vec3f,n:u32)->Span{
  let s=ball(o,d,vec3f(12.375,11.875,6.875));
  if n==0u{return cut(s,o,d,4.125,Z);}
  var H=0.0;var slope=0.0;
  for(var k=0u;k<n;k++){let scale=f32(1u<<k);H+=0.0625/(scale*scale);slope+=0.0625/scale;}
  let patchSpan=range_box(o,d,vec3f(11.375,10.875,Z-H),vec3f(13.375,12.875,Z+H));
  if patchSpan.state==0u{return cut(s,o,d,4.125,Z);}
  // Only monotone descending graph crossings. Other possible patch
  // intersections are left unresolved for a CPU fallback.
  if d.z>=-slope*(2*abs(d.x)+4*abs(d.y)) {
    let baseline=cut(s,o,d,4.125,Z);
    if baseline.state==1u && baseline.lo<patchSpan.lo-EPS {return baseline;}
    let earliest=select(patchSpan.lo,min(baseline.lo,patchSpan.lo),baseline.state!=0u);
    return Span(earliest,patchSpan.hi,vec3f(0),2u);
  }
  var r=cut(s,o,d,4.125,Z+H);
  if r.state!=1u{return r;}
  if top(o,d,r.lo,n)<-EPS {return r;}
  if top(o,d,r.hi,n)>EPS{return miss();}
  var a=r.lo;var b=r.hi;
  for(var i=0u;i<28u;i++){let m=(a+b)*0.5;if top(o,d,m,n)>0.0{a=m;}else{b=m;}}
  r.lo=(a+b)*0.5;
  if r.hi-r.lo<=EPS {r.state=2u;return r;}
  let h=micro((o+d*r.lo).xy,n);r.face=normalize(vec3f(-h.y,-h.z,1));
  return r;
}
fn traceRay(o:vec3f,d:vec3f,n:u32)->Result{
  if dot(d,d)<1e-12 || n>3u {return Result(vec4f(0,-1,2,0),vec4f(0),vec4f(0));}
  let a=cut(ball(o,d,vec3f(12.1875,12.0625,1)),o,d,0,2);
  let b=upper(o,d,n);
  let c=range_box(o,d,vec3f(5.75,6.5,4.125),vec3f(7.25,15,21.625));
  let e=range_box(o,d,vec3f(11.0625,10.75,1.75),vec3f(13.5625,13.25,4.375));
  let spans=array<Span,4>(a,b,c,e);
  var best=MAXT+1;var owner=-1;var normal=vec3f(0);var uncertain=MAXT+1;
  for(var k=0u;k<4u;k++){
    let s=spans[k];
    if s.state==2u {uncertain=min(uncertain,s.lo);}
    if s.state==1u {
      if abs(s.lo-best)<=EPS {uncertain=min(uncertain,s.lo);}
      if s.lo<best {best=s.lo;owner=i32(k);normal=s.face;}
    }
  }
  if uncertain<=MAXT && uncertain<=best+EPS {return Result(vec4f(uncertain,-1,2,0),vec4f(0),vec4f(0));}
  if owner<0 {return Result(vec4f(0,-1,0,0),vec4f(0),vec4f(16,27,43,255));}
  let p=o+best*d;let h=select(0.0,micro(p.xy,n).w,owner==1 && normal.z>0.5);
  let shade=0.42+0.58*max(0.0,dot(normal,vec3f(.35,.4,.85)));
  return Result(vec4f(best,f32(owner),1,0),vec4f(normal,0),vec4f(clamp(vec3f(160,183,205)*shade+h,vec3f(0),vec3f(255)),255));
}

// Diagnostic entry point retained; frame entry has no per-ray buffers.
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u){
  let i=id.x;if i>=arrayLength(&rays){return;}
  let ray=rays[i];results[i]=traceRay(ray.o.xyz,ray.d.xyz,u32(ray.o.w));
}
struct Camera { origin:vec4f, stepX:vec4f, stepY:vec4f, direction:vec4f }
@group(1) @binding(0) var<uniform> camera: Camera;
@group(1) @binding(1) var frameImage: texture_storage_2d<rgba8unorm,write>;
fn cameraRay(id:vec2u)->Ray{
  let o=camera.origin.xyz+f32(id.x)*camera.stepX.xyz+f32(id.y)*camera.stepY.xyz;
  return Ray(vec4f(o,camera.origin.w),camera.direction);
}
@compute @workgroup_size(8,8)
fn frame(@builtin(global_invocation_id) id:vec3u){
  if any(id.xy>=textureDimensions(frameImage)){return;}
  let r=cameraRay(id.xy);
  let v=traceRay(r.o.xyz,r.d.xyz,u32(r.o.w));
  let rgba=select(v.color,vec4f(212,156,79,255),v.hit.z==2.0);
  textureStore(frameImage,vec2i(id.xy),rgba/255.0);
}
@group(0) @binding(2) var displayImage:texture_2d<f32>;
@vertex fn displayVertex(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{
  let p=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));
  return vec4f(p[i],0,1);
}
@fragment fn displayFragment(@builtin(position) p:vec4f)->@location(0) vec4f{
  return textureLoad(displayImage,vec2i(p.xy),0);
}
`;
const marsGpuBounds=Object.freeze({
  lo:[5.4375,5.125,-5.75],hi:[19.125,18.8125,21.625]
});
export function marsGpuCamera({yaw,pitch,zoom,pan=[0,0,0],width,height}){
  if(![yaw,pitch,zoom,...pan].every(Number.isFinite)||Math.abs(yaw)>1e6||Math.abs(pitch)>1.5||
    zoom<.3||zoom>100||pan.length!==3||pan.some(v=>Math.abs(v)>64)||
    ![width,height].every(x=>Number.isInteger(x)&&x>=1&&x<=2048)||width/height>4||height/width>4)
    throw Error("E_MARS_GPU_CAMERA");
  const {lo,hi}=marsGpuBounds,center=lo.map((x,i)=>(x+hi[i])/2),extent=Math.hypot(...lo.map((x,i)=>hi[i]-x));
  const c=Math.cos(yaw),s=Math.sin(yaw),cp=Math.cos(pitch),sp=Math.sin(pitch);
  const right=[c,-s,0],down=[s*sp,c*sp,-cp],d=[-s*cp,-c*cp,-sp];
  const scale=extent/(Math.min(width,height)*.82*zoom),dx=right.map(v=>v*scale),dy=down.map(v=>v*scale);
  // Same orthographic lines, rebased to a plane 24 units in front of the
  // model centre. Full AABB lies within radius <17; all depths in [0,64].
  const along=pan.reduce((a,v,i)=>a+v*d[i],0);
  const o=center.map((v,i)=>v+pan[i]-d[i]*(along+24)+dx[i]*(.5-width/2)+dy[i]*(.5-height/2));
  return new Float32Array([...o,marsMicroLevels(zoom),...dx,0,...dy,0,...d,0]);
}
async function marsGpuChecked(device,action){
  const scopes=["internal","out-of-memory","validation"];for(const s of scopes)device.pushErrorScope(s);
  let result,error;
  try{result=await action()}catch(e){error=e}
  const errors=await Promise.all(scopes.map(()=>device.popErrorScope().catch(e=>e)));
  if(error)throw error;
  if(errors.some(Boolean))throw Error("E_MARS_GPU_FRAME: "+errors.filter(Boolean).map(e=>e.message).join("; "));
  return result;
}
export async function createMarsMicroGpu(canvas,fit,onLoss){
  if(!marsMicroEligible(fit.shapes))throw Error("E_MARS_MICRO_PROFILE");
  return createGalleryGpu(canvas,marsMicroGpuShader,marsGpuCamera,onLoss);
}
// Common Canvas session; the model-specific inputs are shader and camera.
export function analyticRasterSize(cssWidth,dpr=1,software=false){
  seatNeed(Number.isFinite(cssWidth)&&cssWidth>0&&Number.isFinite(dpr)&&dpr>0,"E_ANALYTIC_RASTER");
  const width=Math.max(280,Math.min(software?420:840,4*Math.ceil(cssWidth*Math.min(dpr,2)/4)));
  return {width,height:width*3/4};
}
async function createGalleryGpu(canvas,shader,cameraParameters,onLoss,packetData=null,displayBinding=2,roundingData=null,reliefData=null,viewport=null,recover=null,previewShader=null){
  const api=globalThis.navigator?.gpu;if(!api)throw Error("E_MARS_GPU_UNAVAILABLE");
  const adapter=await api.requestAdapter();if(!adapter)throw Error("E_MARS_GPU_ADAPTER");
  if(viewport&&reliefData){
    const info=adapter.info,software=info?.isFallbackAdapter===true||/swiftshader|llvmpipe|software/i.test([info?.architecture,info?.device,info?.description].join(" "));
    const size=analyticRasterSize(viewport.cssWidth,viewport.dpr,software);
    canvas.width=size.width;canvas.height=size.height;
  }else if(viewport){canvas.width=280;canvas.height=210;}
  const {width,height}=canvas;
  cameraParameters({yaw:0,pitch:0,zoom:1,width,height});
  const device=await adapter.requestDevice();
  let context,texture,uniform,modelBuffer,roundingBuffer,reliefBuffer,readback,closed=false,lost=false,configured=false,busy=false,stage="context",lossDetail="",uncaptured="",ready=false;
  device.addEventListener("uncapturederror",event=>{uncaptured=event.error?.message??"unknown GPU error"});
  function gpuError(error){return (error?.message??String(error))+(lossDetail?" · "+lossDetail:"")+(uncaptured?" · "+uncaptured:"")}
  function dispose(){
    if(closed)return;closed=true;
    try{texture?.destroy()}finally{try{uniform?.destroy()}finally{try{modelBuffer?.destroy()}finally{try{roundingBuffer?.destroy()}finally{try{reliefBuffer?.destroy()}finally{try{readback?.destroy()}finally{try{if(configured)context?.unconfigure()}finally{if(!lost)device.destroy()}}}}}}}
  }
  void device.lost.then(info=>{
    if(closed)return;
    lost=true;lossDetail="E_MARS_GPU_LOST["+stage+"/"+info.reason+"]: "+info.message;
    // During initialization/render the rejecting operation reports its stage.
    // Notify only for an idle admitted session, never replace a primary error.
    if(ready&&!busy){try{dispose()}finally{onLoss?.(lossDetail)}}
  });
  try{
    context=canvas.getContext("webgpu");const format=api.getPreferredCanvasFormat();
    if(!context)throw Error("E_MARS_GPU_CONTEXT");
    stage="shader";
    const module=device.createShaderModule({code:shader}),report=await module.getCompilationInfo();
    const errors=report.messages.filter(m=>m.type==="error");
    if(errors.length)throw Error(errors.map(m=>m.lineNum+": "+m.message).join("\n"));
    // Same auto layout as the successful diagnostic frame entry. No unused
    // bind group or parallel hand-maintained declaration of shader bindings.
    stage="compute-pipeline";
    const compute=await device.createComputePipelineAsync({layout:"auto",compute:{module,entryPoint:"frame"}});
    let previewCompute=null;
    if(previewShader){
      stage="preview-shader";
      const pm=device.createShaderModule({code:previewShader}),pr=await pm.getCompilationInfo();
      const pe=pr.messages.filter(m=>m.type==="error");
      if(pe.length)throw Error(pe.map(m=>m.lineNum+": "+m.message).join("\n"));
      previewCompute=await device.createComputePipelineAsync({layout:"auto",compute:{module:pm,entryPoint:"frame"}});
    }
    stage="display-pipeline";
    const present=await device.createRenderPipelineAsync({layout:"auto",
      vertex:{module,entryPoint:"displayVertex"},fragment:{module,entryPoint:"displayFragment",targets:[{format}]},primitive:{topology:"triangle-list"}});
    if(closed||lost)throw Error("E_MARS_GPU_LOST");
    stage="resources";
    const rowBytes=Math.ceil(width*4/256)*256;
    const resources=await marsGpuChecked(device,()=>{
      uniform=device.createBuffer({size:64,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
      texture=device.createTexture({size:[width,height],format:"rgba8unorm",usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.TEXTURE_BINDING|(recover?(GPUTextureUsage.COPY_SRC|GPUTextureUsage.COPY_DST):0)});
      if(recover)readback=device.createBuffer({size:rowBytes*height,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      context.configure({device,format,alphaMode:"opaque"});configured=true;
      const view=texture.createView();
      let modelInput=null;
      if(packetData){
        modelBuffer=device.createBuffer({size:packetData.byteLength,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
        device.queue.writeBuffer(modelBuffer,0,packetData);
        const entries=[{binding:0,resource:{buffer:modelBuffer}}];
        if(roundingData){
          roundingBuffer=device.createBuffer({size:roundingData.byteLength,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
          device.queue.writeBuffer(roundingBuffer,0,roundingData);
          entries.push({binding:4,resource:{buffer:roundingBuffer}});
        }
        if(reliefData){
          reliefBuffer=device.createBuffer({size:reliefData.byteLength,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
          device.queue.writeBuffer(reliefBuffer,0,reliefData);
          entries.push({binding:5,resource:{buffer:reliefBuffer}});
        }
        modelInput=device.createBindGroup({layout:compute.getBindGroupLayout(0),entries});
      }
      const cameraEntries=[{binding:0,resource:{buffer:uniform}},{binding:1,resource:view}];
      const previewModel=previewCompute?device.createBindGroup({layout:previewCompute.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:modelBuffer}}]}):null;
      const previewInput=previewCompute?device.createBindGroup({layout:previewCompute.getBindGroupLayout(1),entries:cameraEntries}):null;
      return {modelInput,previewModel,previewInput,input:device.createBindGroup({layout:compute.getBindGroupLayout(1),entries:cameraEntries}),
        display:device.createBindGroup({layout:present.getBindGroupLayout(0),entries:[{binding:displayBinding,resource:view}]})};
    });
    if(closed||lost)throw Error("E_MARS_GPU_LOST");
    ready=true;stage="idle";
    return {get lost(){return lost},adapter:{vendor:adapter.info?.vendor??"",architecture:adapter.info?.architecture??"",fallback:adapter.info?.isFallbackAdapter===true},
      dispose,async render(camera){
        if(closed||lost)throw Error(gpuError("E_MARS_GPU_LOST"));
        if(busy||canvas.width!==width||canvas.height!==height)throw Error("E_MARS_GPU_FRAME_DOMAIN");
        const params=cameraParameters({...camera,width,height}),start=performance.now();busy=true;let recovery=null,recoveryMs=null,gpuMs=null;
        const preview=Boolean(recover&&camera.preview),cancelled=()=>closed||lost||Boolean(camera.cancelled?.());
        const reportStage=name=>{stage=name;viewport?.onStage?.(name);};
        try{
          reportStage("encode");
          await marsGpuChecked(device,async()=>{
            let encoder;
            const encode=(stride,offset,rows)=>{
              const values=params.slice();if(recover){values[3]=stride;values[7]=offset;}
              device.queue.writeBuffer(uniform,0,values);
              const enc=device.createCommandEncoder(),pass=enc.beginComputePass();
              pass.setPipeline(compute);if(resources.modelInput)pass.setBindGroup(0,resources.modelInput);pass.setBindGroup(1,resources.input);
              pass.dispatchWorkgroups(Math.ceil(width/(8*stride)),Math.ceil(rows/(8*stride)));pass.end();
              return enc;
            };
            if(recover&&!preview){
              // A tile is at most 32 rows; cancellation does not wait for a full dispatch.
              for(let y=0;y<height;y+=32){
                if(cancelled())return;
                device.queue.submit([encode(1,y,Math.min(32,height-y)).finish()]);
                await device.queue.onSubmittedWorkDone();
              }
              if(cancelled())return;
              encoder=device.createCommandEncoder();
            }else if(preview&&previewCompute){
              // Full native raster of the analytic macrogeometry; relief is
              // deliberately omitted for the entire labelled preview.
              device.queue.writeBuffer(uniform,0,params);
              encoder=device.createCommandEncoder();
              const pass=encoder.beginComputePass();pass.setPipeline(previewCompute);
              pass.setBindGroup(0,resources.previewModel);pass.setBindGroup(1,resources.previewInput);
              pass.dispatchWorkgroups(Math.ceil(width/8),Math.ceil(height/8));pass.end();
            }else encoder=encode(preview?4:1,0,height);
            if(recover&&!preview){
              gpuMs=performance.now()-start;
              reportStage("relief-readback");
              encoder.copyTextureToBuffer({texture},{buffer:readback,bytesPerRow:rowBytes},{width,height});
              device.queue.submit([encoder.finish()]);
              await readback.mapAsync(GPUMapMode.READ);
              let pixels;
              try{pixels=new Uint8Array(readback.getMappedRange().slice(0));}finally{readback.unmap();}
              if(closed||lost)throw Error("E_MARS_GPU_LOST");
              reportStage("relief-cpu-recovery");const retryStart=performance.now();
              recovery=await recover(pixels,rowBytes,width,height,params,cancelled);recoveryMs=performance.now()-retryStart;
              if(!recovery||cancelled())return;
              if(recovery.resolved+recovery.sampled+recovery.edgeSampled>0)device.queue.writeTexture({texture},pixels,{bytesPerRow:rowBytes,rowsPerImage:height},{width,height});
              encoder=device.createCommandEncoder();
            }
            if(cancelled())return;
            reportStage("canvas-texture");
            const render=encoder.beginRenderPass({colorAttachments:[{view:context.getCurrentTexture().createView(),
              loadOp:"clear",storeOp:"store",clearValue:{r:0,g:0,b:0,a:1}}]});
            render.setPipeline(present);render.setBindGroup(0,resources.display);render.draw(3);render.end();
            reportStage("submit");device.queue.submit([encoder.finish()]);
            reportStage("queue-completion");await device.queue.onSubmittedWorkDone();
          });
          if(closed||lost)throw Error("E_MARS_GPU_LOST");
          if(cancelled())return {cancelled:true};
          return {levels:params[3],uniformBytes:params.byteLength,ms:performance.now()-start,width,height,recovery,recoveryMs,gpuMs,preview};
        }catch(error){throw Error("E_MARS_GPU_RENDER["+stage+"]: "+gpuError(error))}
        finally{busy=false;if(!lost)stage="idle"}
      }};
  }catch(error){const detail=gpuError(error);dispose();throw Error("E_MARS_GPU_INIT["+stage+"]: "+detail)}
}

// R2 A: bounded declarative prototype profile. It is not a class recognizer.
// A clipped sphere is represented by the existing FGM intersection operation.
const sourceKeys=["loft","selected_mcd","pck","tab","palette"];
const plainKeys=(o,keys)=>o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).sort().join()===keys.slice().sort().join();
const identifier=x=>typeof x==="string"&&/^[a-z][a-z0-9_]{0,31}$/.test(x);
const dyadic=x=>Number.isFinite(x)&&Math.abs(x)<=64&&Number.isInteger(x*16);
const vector=v=>Array.isArray(v)&&v.length===3&&v.every(dyadic);
export function prototypeMatches(prototype,report){
  const src=prototype?.source;
  return Boolean(src&&report?.source&&src.dataset_label===report.source.dataset_label&&src.local_index===report.source.local_index&&
    src.part===report.source.part&&src.frame_id===report.frame_id&&src.palette_index===report.palette_index&&
    src.p_level===report.p_level&&report.right_half===false&&sourceKeys.every(k=>/^[a-f0-9]{64}$/.test(src.input_sha256?.[k]??"")&&src.input_sha256[k]===report.input_sha256?.[k]));
}
export function agentShapes(prototype){
  const bad=()=>{throw Error("E_AGENT_PROTOTYPE")};
  if(!plainKeys(prototype,["schema","revision","source","shapes"])||prototype.schema!=="fgm-agent-prototype/1"||
    !identifier(prototype.revision)||
    !plainKeys(prototype.source,["dataset_label","local_index","part","frame_id","palette_index","p_level","input_sha256"])||
    !plainKeys(prototype.source.input_sha256,sourceKeys)||
    !sourceKeys.every(k=>/^[a-f0-9]{64}$/.test(prototype.source.input_sha256[k]))||
    !/^[A-Z0-9_-]{1,48}$/.test(prototype.source.dataset_label)||prototype.source.part!=="object"||
    !integer(prototype.source.local_index,0,255)||!integer(prototype.source.frame_id,0,255)||
    !integer(prototype.source.palette_index,0,8191)||!integer(prototype.source.p_level,0,64)||
    !Array.isArray(prototype.shapes)||prototype.shapes.length<1||prototype.shapes.length>4)bad();
  const ids=new Set(),shapes=prototype.shapes.map(s=>{
    const box=s.kind==="box",sphere=s.kind==="sphere";
    if(!plainKeys(s,box?["id","kind","center","half"]:s.clip===undefined?["id","kind","center","radius"]:["id","kind","center","radius","clip"])||
      (!box&&!sphere)||!identifier(s.id)||ids.has(s.id)||!vector(s.center)||
      (box?(!vector(s.half)||!s.half.every(x=>x>0&&x<=32)):
        !(dyadic(s.radius)&&s.radius>0&&s.radius<=32&&(s.clip===undefined||(dyadic(s.clip)&&s.clip>0&&s.clip<s.radius)))))bad();
    ids.add(s.id);return {...s,material:s.id};
  }).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  return shapes;
}
export function fitAgentPrototype(image,report,prototype){
  const bad=()=>{throw Error("E_AGENT_PROTOTYPE")};
  const shapes=agentShapes(prototype);
  if(!prototypeMatches(prototype,report)||image.sprite.right_half||image.sprite.p_level!==prototype.source.p_level||image.indices?.length!==1280)bad();
  const origin=[image.sprite.anchor[0],image.sprite.anchor[1]+image.sprite.p_level];
  const observed=new Set(image.pixels.filter(p=>p[2]&2).map(([x,y])=>opKey(x-origin[0],y-origin[1])));
  for(let i=0;i<1280;i++)if(Boolean(image.indices[i])!==observed.has(opKey(i%32,Math.floor(i/32)-image.sprite.p_level)))bad();
  const predicted=opSilhouette(shapes),score=opMeasure(predicted,observed);
  const baseline=opMeasure(image.pixels.filter(p=>p[2]&1).map(([x,y])=>[x-origin[0],y-origin[1]]),observed);
  const sums=shapes.map(()=>[0,0,0,0]);
  for(const [x,y] of predicted){const hit=sourceSample(image,shapes,x,y);if(hit.status==="OBSERVED"){
    const sum=sums[hit.owner];hit.rgb.forEach((v,i)=>sum[i]+=v);sum[3]++;
  }}
  const palette=Object.fromEntries(shapes.map((s,i)=>[s.material,sums[i][3]?sums[i].slice(0,3).map(v=>Math.round(v/sums[i][3])):[130,130,130]]));
  return {prototype,params:{prototype},shapes,origin,predicted,score,baseline,palette};
}
export async function agentPrototypePackage(fit,visualSha,loftSha){
  if(!fit.prototype||![visualSha,loftSha].every(s=>/^[a-f0-9]{64}$/.test(s)))throw Error("E_AGENT_PROTOTYPE");
  const parameters={},contributions=fit.shapes.map(s=>{
    parameters[s.id+"_center"]=s.center;
    const nodes=[{id:"size",op:"constant",type:s.kind==="box"?"vec3":"length",value:s.kind==="box"?s.half:s.radius},
      s.kind==="box"?{id:"shape",op:"box",halfSize:"size"}:{id:"shape",op:"sphere",radius:"size"}];
    parameters[s.id+"_size"]=s.kind==="box"?s.half:s.radius;
    let root="shape";
    if(s.clip!==undefined){
      parameters[s.id+"_clip"]=s.clip;
      nodes.push({id:"slab_size",op:"constant",type:"vec3",value:[s.radius,s.radius,s.clip]},
        {id:"slab",op:"box",halfSize:"slab_size"},{id:"clipped",op:"intersection",left:"shape",right:"slab"});root="clipped";
    }
    nodes.push({id:"offset",op:"constant",type:"vec3",value:s.center},{id:"translated",op:"translate",field:root,offset:"offset"});
    return {id:s.id,material:"stone",priority:0,field:{op:"program",parameters:{},program:{version:"fgm-0",root:"translated",nodes}}};
  });
  const generation={algorithm:"ai_individual_hypothesis",version:"0.1.0",parameters,resources:{observed_r05:visualSha,collision_model:loftSha}};
  const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==="object"?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
  const seed=await sha256(JSON.stringify(canonical(["fgm:seed:1",{generation,purpose:"model"}])));
  return JSON.stringify(canonical({format:"fgm-package/1",interpreter:"fgm-0/1",generation,model:{seed,volumes:{},contributions}}));
}

// Published review catalog: geometry only; never original pixel or palette data.
export const publishedPrototypes = [{"label":"U_WALL02 №27 — технологическая конструкция","revisionLabel":"R1 · на визуальной приёмке","map":"MARS07","tile":[6,4,0],"datasets":["BLANKS","MARS","U_WALL02"],"tabBits":16,"frameSlot":0,"prototype":{"schema":"fgm-agent-prototype/1","revision":"mars27_r1","source":{"dataset_label":"U_WALL02","local_index":27,"part":"object","frame_id":37,"palette_index":4,"p_level":0,"input_sha256":{"loft":"b9a9976e936b0a4a530a3cff2d5faa306d51d41e4039baf2a8a66e02318277c3","selected_mcd":"08c569a6cd4dd67c05575f8572c8160067f9d63bd760be6d7fe510c103906bfa","pck":"ea54f2951c0d85cfe127082bee013f46f80f6096b24c88b1bfcf53973102ca32","tab":"73bf377320676d5ac1d3428e3431b4c58567a476baf5d602359b5dab897e52de","palette":"0192fac0eea7276075693080497e04be2bb2396892001a3f3532d6651714fba8"}},"shapes":[{"kind":"sphere","center":[12.1875,12.0625,1],"radius":6.75,"clip":1,"id":"lower_plate"},{"kind":"sphere","center":[12.375,11.875,6.875],"radius":6.75,"clip":2.75,"id":"upper_plate"},{"kind":"box","center":[6.5,10.75,12.875],"half":[0.75,4.25,8.75],"id":"upright"},{"kind":"box","center":[12.3125,12,3.0625],"half":[1.25,1.25,1.3125],"id":"stem"}]}}];

/* A4c: автономная исследовательская ревизия A4b (Issue #54).
 * Derived geometry and 63 fitted RGB coefficients only, no source pixels.
 * Numerical preview, NOT certified FGM evaluator or a new package format.
 */
const seatResearchProfile={"format":"fgm-seat-research/1","revision":"mars27_curved_a4b","geometry":[{"id":"lower_plate","kind":"sphere","center":[12.1875,11.6875,0.875],"radius":6.75,"clip":1},{"id":"stem","kind":"box","center":[12.3125,12,3.0625],"half":[1.25,1.25,1.3125]},{"id":"upper_plate","kind":"sphere","center":[12.125,11.875,6.75],"radius":6.75,"clip":2.625},{"id":"upright","kind":"sector","center":[11,12,13.75],"half":[5.75,5.75,8.5],"ratio":0.65,"angle":52.5}],"appearance":{"algorithm":"affine_local_normal_rgb","version":1,"features":["1","qx","qy","qz","nx","ny","nz"],"coefficients":{"lower_plate":[[34.640068,65.643724,124.944549],[-3.731475,-4.529274,-4.321151],[-0.047269,-0.667765,-0.403983],[-20.183499,-34.864738,-30.029518],[-3.173653,-1.849982,-2.096515],[0.087312,0.410028,0.280825],[5.441252,-1.98617,0.318426]],"stem":null,"upper_plate":[[67.798061,103.720193,157.447579],[-2.237817,-2.402862,-1.818179],[1.59745,1.80621,1.164704],[160.612561,183.375523,162.083846],[-3.928332,-4.205838,-3.452718],[-2.654973,-3.038665,-2.304749],[-21.816412,-26.041661,-23.209234]],"upright":[[121.93383,161.025334,198.832476],[40.516916,44.503209,28.38731],[3.059591,3.588163,2.968797],[22.499037,27.457806,24.536826],[-6.336998,-7.745617,-5.889794],[-2.065882,-2.131057,-1.505675],[30.73618,30.639056,20.93235]]},"unobserved":["stem"],"unobserved_policy":"explicit_neutral_preview","rgb_range":[0,255]},"observations":{"records":[27,28,29,30],"quarter_turns":[0,1,3,2],"pivot":[11.75,11.8125]}};
export const seatResearchRevision=seatResearchProfile.revision;
export function seatResearchFit(){return {shapes:JSON.parse(JSON.stringify(seatResearchProfile.geometry))}}
const seatEps=1e-8,seatDot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
const seatAdd=(a,b,t)=>a.map((x,i)=>x+t*b[i]),seatSub=(a,b)=>a.map((x,i)=>x-b[i]);
const seatUnit=a=>{const h=Math.hypot(...a);return h?a.map(x=>x/h):[0,0,0]};
const seatGeometry=seatResearchProfile.geometry.map(s=>{
  const planes=[];
  const face=(n,h)=>planes.push([n,h+seatDot(n,s.center)]);
  if(s.kind==="box")for(let i=0;i<3;i++)for(const k of [-1,1]){
    const n=[0,0,0];n[i]=k;face(n,s.half[i]);
  }
  else{
    for(const k of [-1,1])face([0,0,k],s.kind==="sphere"?s.clip:s.half[2]);
    if(s.kind==="sector"){
      const a=s.angle*Math.PI/180;
      for(const k of [-1,1])face([Math.sin(a)/s.half[0],k*Math.cos(a)/s.half[1],0],0);
    }
  }
  return {...s,planes,scale:s.kind==="sphere"?[1,1,1]:s.half};
});
function seatQuad(o,d,s,r,dim){
  const q=seatSub(o,s.center),u=q.map((x,i)=>x/s.scale[i]).slice(0,dim),v=d.map((x,i)=>x/s.scale[i]).slice(0,dim);
  const A=seatDot(v,v),B=seatDot(u,v),C=seatDot(u,u)-r*r;
  if(A===0)return Math.abs(C)<=seatEps?{tangent:true}:C<0?{l:-Infinity,h:Infinity}:null;
  const disc=B*B-A*C;
  if(disc<=seatEps)return disc>=-seatEps?{tangent:true}:null;
  const root=Math.sqrt(disc),l=(-B-root)/A,h=(-B+root)/A;
  const n=t=>seatUnit(seatAdd(q,d,t).map((x,i)=>i<dim?x/(s.scale[i]**2):0));
  return {l,h,nl:n(l),nh:n(h)};
}
function seatClip(I,o,d,n,h){
  if(!I||I.tangent)return I;
  const den=seatDot(n,d),num=h-seatDot(n,o);
  if(Math.abs(den)<seatEps)return num>seatEps?I:num< -seatEps?null:{tangent:true};
  const t=num/den;
  if(den<0){
    if(t>I.l+seatEps){I.l=t;I.nl=seatUnit(n);I.tl=false}
    else if(Math.abs(t-I.l)<=seatEps)I.tl=true;
  }else{
    if(t<I.h-seatEps){I.h=t;I.nh=seatUnit(n);I.th=false}
    else if(Math.abs(t-I.h)<=seatEps)I.th=true;
  }
  return I.l<I.h-seatEps?I:Math.abs(I.l-I.h)<=seatEps?{tangent:true}:null;
}
// Fixed research profile; external rays only. Uncertainty is displayed,
// not converted into material or into a claim of certified intersection.
export function seatResearchRay(o,d){
  if(o?.length!==3||d?.length!==3||![...o,...d].every(x=>Number.isFinite(x)&&Math.abs(x)<=512)||Math.hypot(...d)<1e-6)return {status:"UNRESOLVED"};
  let best=null,tie=false;
  for(let j=0;j<seatGeometry.length;j++){
    const s=seatGeometry[j];
    let I=s.kind==="box"?{l:-Infinity,h:Infinity}:seatQuad(o,d,s,s.kind==="sphere"?s.radius:1,s.kind==="sphere"?3:2);
    // A ray wholly in the inner radial void cannot meet the sector, even
    // when it is on one of the angular clipping planes (vertical axis).
    const J=s.kind==="sector"?seatQuad(o,d,s,s.ratio,2):null;
    if(J?.l===-Infinity&&J.h===Infinity)continue;
    for(const [n,b] of s.planes)I=seatClip(I,o,d,n,b);
    if(I?.tangent)return {status:"UNRESOLVED"};
    if(!I)continue;
    if(s.kind==="sector"){
      if(J?.tangent)return {status:"UNRESOLVED"};
      if(J&&J.l<I.h&&J.h>I.l){
        if(I.l<J.l-seatEps)I.h=J.l;
        else if(J.h<I.h-seatEps){I.l=J.h;I.nl=J.nh.map(x=>-x);I.tl=J.th}
        else continue;
      }
    }
    if(I.h<=0)continue;
    if(!best||I.l<best.l-seatEps){best={...I,j};tie=false}
    else if(Math.abs(I.l-best.l)<=seatEps)tie=true;
  }
  if(!best)return {status:"MISS"};
  if(tie||best.tl||best.l<=0||!best.nl||!Number.isFinite(best.l))return {status:"UNRESOLVED"};
  const s=seatGeometry[best.j],p=seatAdd(o,d,best.l),n=best.nl;
  const q=seatSub(p,s.center).map((x,i)=>x/(s.kind==="sphere"?s.radius:s.half[i]));
  const c=seatResearchProfile.appearance.coefficients[s.id];
  const rgb=c?seatAffineColor(q,n,c):[125,130,138];
  return {status:"HIT",owner:s.id,t:best.l,n,rgb,inferred:c===null};
}
export function renderSeatResearch(yaw,pitch,zoom,w=280,h=210,pan=[0,0,0]){
  if(!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||w>840||h>630||
    ![yaw,pitch,zoom,...pan].every(Number.isFinite)||zoom<.3||zoom>100)throw Error("E_SEAT_RESEARCH_VIEW");
  const camera=surfaceCamera({shapes:seatGeometry},yaw,pitch,zoom,w,h,pan);
  const data=new Uint8ClampedArray(w*h*4),counts={HIT:0,MISS:0,UNRESOLVED:0,unobserved_stem:0};
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const {o,d}=camera(x,y),hit=seatResearchRay(o,d);
    counts[hit.status]++;if(hit.inferred)counts.unobserved_stem++;
    data.set([...(hit.rgb??(hit.status==="MISS"?[18,27,40]:[212,156,79])),255],4*(y*w+x));
  }
  return {data,counts,width:w,height:h};
}
export function paintSeatResearch(ctx,yaw,pitch,zoom,pan){
  const f=renderSeatResearch(yaw,pitch,zoom,280,210,pan);
  const raster=document.createElement("canvas");raster.width=f.width;raster.height=f.height;
  const rc=raster.getContext("2d"),im=rc.createImageData(f.width,f.height);im.data.set(f.data);rc.putImageData(im,0,0);
  ctx.imageSmoothingEnabled=false;ctx.drawImage(raster,0,0,ctx.canvas.width,ctx.canvas.height);
  return f.counts;
}

function seatAffineColor(q,n,c){const f=[1,...q,...n];return [0,1,2].map(k=>Math.max(0,Math.min(255,f.reduce((v,x,i)=>v+x*c[i][k],0))))}

/* A4d: candidate transport, not a normative package or general FGM loader.
 * The FGM package is unchanged; appearance and volume bytes are separate.
 * Canonical-byte admission here precedes the existing core package validator.
 */
const seatCanonical=x=>Array.isArray(x)?"["+x.map(seatCanonical).join(",")+"]":
  x!==null&&typeof x==="object"?"{"+Object.keys(x).sort().map(k=>JSON.stringify(k)+":"+seatCanonical(x[k])).join(",")+"}":
  JSON.stringify(x);
const seatNeed=(v,code="E_SEAT_BUNDLE")=>{if(!v)throw Error(code)};
const seatFields=(x,keys,code)=>seatNeed(x!==null&&typeof x==="object"&&!Array.isArray(x)&&
  Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k)),code);
const seatDigest=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
const seatVector=(x,predicate)=>Array.isArray(x)&&x.length===3&&x.every(predicate);
const seatFinite=x=>Number.isFinite(x)&&Math.abs(x)<=512;
function seatReadCanonical(text,code){
  seatNeed(typeof text==="string"&&text.length<=65536,code);
  let x;try{x=JSON.parse(text)}catch{throw Error(code)}
  // Bound nesting before recursive canonicalization of untrusted JSON.
  const stack=[[x,0]];let count=0;
  while(stack.length){const [v,d]=stack.pop();seatNeed(d<=32&&++count<=20000,code);
    if(v!==null&&typeof v==="object")for(const child of Object.values(v))stack.push([child,d+1]);}
  seatNeed(seatCanonical(x)===text,code);
  return x;
}
export async function prepareSeatSectorResource(descriptor,text){
  const code="E_SEAT_SECTOR";
  seatFields(descriptor,["format","sha256"],code);
  seatNeed(descriptor.format==="axis_sector_v1"&&seatDigest(descriptor.sha256),code);
  const x=seatReadCanonical(text,code);
  seatNeed(await sha256(text)===descriptor.sha256,code);
  seatFields(x,["center","half","ratio","angle"],code);
  seatNeed(seatVector(x.center,seatFinite)&&seatVector(x.half,v=>Number.isFinite(v)&&v>=1/1024&&v<=512)&&
    Number.isFinite(x.ratio)&&x.ratio>0&&x.ratio<1&&Number.isFinite(x.angle)&&x.angle>0&&x.angle<=90,code);
  const a=x.angle*Math.PI/180,s=Math.min(x.half[0],x.half[1]);
  return p=>{
    seatNeed(seatVector(p,Number.isFinite),code);
    const X=(p[0]-x.center[0])/x.half[0],Y=(p[1]-x.center[1])/x.half[1],rho=Math.hypot(X,Y);
    const value=Math.max(s*(rho-1),s*(x.ratio-rho),Math.abs(p[2]-x.center[2])-x.half[2],
      s*(x.angle===90?X:Math.sin(a)*X+Math.cos(a)*Math.abs(Y)));
    seatNeed(Number.isFinite(value),code);return value;
  };
}
export async function buildSeatResearchBundle(){
  const profile=seatResearchProfile,sector=profile.geometry.find(s=>s.kind==="sector");
  const resource=seatCanonical({center:sector.center,half:sector.half,ratio:sector.ratio,angle:sector.angle});
  const digest=await sha256(resource),descriptor={format:"axis_sector_v1",sha256:digest};
  const constant=(id,type,value)=>({id,op:"constant",type,value});
  const contributions=profile.geometry.map(s=>{
    let nodes,root;
    if(s.kind==="sector"){nodes=[{id:"sector",op:"volume",source:"sector"}];root="sector"}
    else{
      nodes=[constant("size",s.kind==="box"?"vec3":"length",s.kind==="box"?s.half:s.radius),
        s.kind==="box"?{id:"shape",op:"box",halfSize:"size"}:{id:"shape",op:"sphere",radius:"size"}];root="shape";
      if(s.kind==="sphere"){
        nodes.push(constant("slab_size","vec3",[s.radius,s.radius,s.clip]),{id:"slab",op:"box",halfSize:"slab_size"},
          {id:"clipped",op:"intersection",left:"shape",right:"slab"});root="clipped";
      }
      nodes.push(constant("offset","vec3",s.center),{id:"move",op:"translate",field:root,offset:"offset"});root="move";
    }
    return {id:s.id,material:"stone",priority:0,field:{op:"program",parameters:{},program:{version:"fgm-0",nodes,root}}};
  }).sort((a,b)=>a.id<b.id?-1:1);
  // Fixed reconstruction recipe; source observations remain external evidence.
  const parameters={};
  for(const s of profile.geometry){
    parameters[s.id+"_center"]=s.center;parameters[s.id+"_size"]=s.kind==="sphere"?s.radius:s.half;
    if(s.kind==="sphere")parameters[s.id+"_clip"]=s.clip;
    if(s.kind==="sector"){parameters[s.id+"_ratio"]=s.ratio;parameters[s.id+"_angle"]=s.angle}
  }
  const generation={algorithm:"seat_research",version:"0.1.0",parameters,resources:{sector:digest}};
  const seed=await sha256(seatCanonical(["fgm:seed:1",{generation,purpose:"model"}]));
  const pkg={format:"fgm-package/1",interpreter:"fgm-0/1",model:{contributions,seed,volumes:{sector:descriptor}},generation};
  const model=await sha256(seatCanonical(["fgm:model:1",{format:pkg.format,interpreter:pkg.interpreter,model:pkg.model}]));
  const parts=Object.fromEntries(profile.geometry.map(s=>[s.id,{center:s.center,
    scale:s.kind==="sphere"?[s.radius,s.radius,s.radius]:s.half,coefficients:profile.appearance.coefficients[s.id]}]));
  const appearance=seatCanonical({format:"fgm-seat-appearance/1",algorithm:"affine_local_normal_rgb",version:1,
    seed:await sha256(seatCanonical(["fgm:seed:1",{generation,purpose:"surface"}])),
    model,parts,unobserved_rgb:[125,130,138]});
  return seatCanonical({format:"fgm-seat-bundle/0",package:seatCanonical(pkg),resources:{[digest]:resource},
    appearance,appearance_sha256:await sha256(appearance)});
}
// A7b.1: bounded products of local basis factors, no image sampling.
// Angular terms taper to zero near the local axis, where azimuth is undefined.
function packMotifFactor(f){
  const code="E_ANALYTIC_MOTIF";
  seatNeed(f&&typeof f==="object"&&!Array.isArray(f)&&typeof f.kind==="string",code);
  if(f.kind==="normal_z"){seatFields(f,["kind"],code);return [5,0,0,0];}
  if(f.kind==="periodic"){
    seatFields(f,["kind","phase","count","sharpness"],code);
    seatNeed(Number.isFinite(f.phase)&&Math.abs(f.phase)<=Math.PI*2&&Number.isInteger(f.count)&&f.count>=1&&f.count<=16&&
      Number.isFinite(f.sharpness)&&f.sharpness>=.1&&f.sharpness<=40,code);
    return [4,f.phase,f.count,f.sharpness];
  }
  seatFields(f,["kind","center","width","power"],code);
  const k={radial:1,height:2,angle:3}[f.kind];
  seatNeed([1,2,3].includes(k)&&Number.isFinite(f.center)&&Math.abs(f.center)<=4&&
    Number.isFinite(f.width)&&f.width>=.01&&f.width<=4&&[2,4].includes(f.power),code);
  if(k===1)seatNeed(f.center>=0,code);
  if(k===3)seatNeed(f.center>=0&&f.center<=Math.PI,code);
  return [k,f.center,f.width,f.power];
}
function motifFactor(f,q,n){
  const k=f[0];
  if(k===0)return 1;
  if(k===5)return Math.max(n[2],0);
  const rho=Math.hypot(q[0],q[1]),gate=Math.min(1,rho/.01);
  if(k===4)return gate===0?0:gate*Math.exp(f[3]*(Math.cos(f[2]*(Math.atan2(q[1],q[0])-f[1]))-1));
  if(k===3&&gate===0)return 0;
  const x=k===1?rho:k===2?q[2]:Math.atan2(Math.abs(q[1]),-q[0]);
  const u=(x-f[1])/f[2],sq=u*u;
  return (k===3?gate:1)*Math.exp(-.5*(f[3]===4?sq*sq:sq));
}
function localMotifColor(q,n,coeff,motifs){
  const f=[1,...q,...n],rgb=[0,1,2].map(c=>f.reduce((v,x,i)=>v+x*coeff[i][c],0));
  for(const term of motifs){
    const w=term.factors.reduce((a,f)=>a*motifFactor(packMotifFactor(f),q,n),1);
    for(let c=0;c<3;c++)rgb[c]+=w*term.rgb[c];
  }
  return rgb.map(v=>Math.max(0,Math.min(255,v)));
}
// A8-B2: the B1 descriptor is the only geometry source. The rounding packet
// is a derived numerical representation, not a second model or appearance.
// A8-C1: same integer lattice hash as the native resolver, no random state.
function reliefHash(x,y,z,seed){
  let h=(seed^Math.imul(x,0x9e3779b9)^Math.imul(y,0x85ebca6b)^Math.imul(z,0xc2b2ae35))>>>0;
  h=Math.imul(h^(h>>>16),0x7feb352d)>>>0;h=Math.imul(h^(h>>>15),0x846ca68b)>>>0;
  return (h^(h>>>16))>>>0;
}
function reliefNoise(p,seed){
  seatNeed(p.every(v=>Number.isFinite(v)&&Math.abs(v)<=163840),"E_ANALYTIC_RELIEF");
  // Keep the original accumulation order, avoiding per-corner arrays.
  const x=Math.floor(p[0]),y=Math.floor(p[1]),z=Math.floor(p[2]);
  const tx=p[0]-x,ty=p[1]-y,tz=p[2]-z;
  const ux=tx*tx*(3-2*tx),uy=ty*ty*(3-2*ty),uz=tz*tz*(3-2*tz);
  const dx=6*tx*(1-tx),dy=6*ty*(1-ty),dz=6*tz*(1-tz);
  let value=0,gx=0,gy=0,gz=0;
  for(let k=0;k<8;k++){
    const bx=k&1,by=(k>>1)&1,bz=(k>>2)&1;
    const wx=bx?ux:1-ux,wy=by?uy:1-uy,wz=bz?uz:1-uz;
    const a=2*(reliefHash(x+bx,y+by,z+bz,seed)>>>8)/16777215-1;
    value+=a*wx*wy*wz;
    gx+=a*(bx?dx:-dx)*wy*wz;
    gy+=a*(by?dy:-dy)*wz*wx;
    gz+=a*(bz?dz:-dz)*wx*wy;
  }
  return {value,gradient:[gx,gy,gz]};
}
function reliefDisplacement(q,h,cull=null,metrics=null){
  let value=0,a=h.amplitude,f=h.frequency/h.unit;const gradient=[0,0,0];
  for(const seed of h.seeds){
    // For empty-interval exclusion only: a conservative upper bound on the
    // uncomputed positive tail. Never return this partial gradient for a HIT.
    if(cull){
      const upper=value+a/(1-h.decay)*(1+1e-12)+1e-12;
      if(cull.base-cull.mask*upper>cull.cutoff){
        if(metrics)metrics.prefixCulls=(metrics.prefixCulls??0)+1;
        return {value:upper,gradient};
      }
    }
    if(a!==0){
      if(metrics)metrics.octaves=(metrics.octaves??0)+1;
      const n=reliefNoise(q.map((v,i)=>(v-h.anchor[i])*f),seed);
      value+=a*n.value;for(let i=0;i<3;i++)gradient[i]+=a*f*n.gradient[i];
    }
    a*=h.decay;f*=2;
  }
  return {value,gradient};
}
export async function deriveReliefSeeds(seed,id,octaves){
  return deriveReliefSeedPrefix(seed,id,octaves,4);
}
async function deriveReliefSeedPrefix(seed,id,octaves,maxOctaves){
  seatNeed(seatDigest(seed)&&identifier(id)&&Number.isInteger(octaves)&&octaves>=0&&octaves<=maxOctaves,"E_ANALYTIC_RELIEF");
  return Promise.all(Array.from({length:octaves},async(_,k)=>parseInt((await sha256(seatCanonical(["fgm:relief:1",seed,id,"geometry",k]))).slice(0,8),16)));
}
function reliefFormat(format){return format==="analytic_relief_v1"||format==="analytic_relief_v2";}
function reliefGeometry(x,format="analytic_relief_v1"){
  const extended=format==="analytic_relief_v2";
  const code="E_ANALYTIC_RELIEF",need=v=>seatNeed(v,code),fields=(v,k)=>seatFields(v,k,code);
  const number=(v,lo,hi)=>Number.isFinite(v)&&v>=lo&&v<=hi;
  const vec=(v,lo,hi)=>seatVector(v,n=>number(n,lo,hi));
  fields(x,["primitive","rounding","mask","relief","feature_min"]);
  const p=x.primitive;need(p&&typeof p==="object");
  let kind,half,clip=0,ratio=0,sn=0,cs=0,feature;
  if(p.kind==="box"){
    fields(p,["kind","center","half"]);need(vec(p.half,.25,64));
    kind=1;half=p.half;feature=2*Math.min(...half);
  }else if(p.kind==="clipped_sphere"){
    fields(p,["kind","center","radius","clip"]);
    need(number(p.radius,.25,64)&&number(p.clip,.25,64)&&p.clip<p.radius);
    kind=2;half=[p.radius,p.radius,p.radius];clip=p.clip;feature=2*clip;
  }else if(p.kind==="axis_sector"){
    fields(p,["kind","center","half","ratio","angle"]);
    need(vec(p.half,.25,64)&&number(p.ratio,.1,.9)&&number(p.angle,5,90));
    kind=3;half=p.half;ratio=p.ratio;
    const a=p.angle*Math.PI/180,k=Math.min(half[0],half[1]);
    sn=p.angle===90?1:Math.sin(a);cs=p.angle===90?0:Math.cos(a);
    feature=Math.min(2*half[2],k*(1-ratio),2*k*ratio*sn);
  }else throw Error(code);
  need(vec(p.center,-64,64)&&number(x.feature_min,0,128)&&x.feature_min>0&&x.feature_min<=feature);
  fields(x.rounding,["width"]);const r=x.rounding.width;
  need(number(r,0,.5)&&r<=.1*x.feature_min);
  const m=x.mask;need(m&&typeof m==="object");
  let mask=0,offset=0,width=1,normal=[0,0,0];
  if(m.kind==="all")fields(m,["kind"]);
  else{
    fields(m,["kind","normal","offset","width"]);
    need(m.kind==="halfspace"&&vec(m.normal,-1,1)&&Math.abs(Math.hypot(...m.normal)-1)<=1e-12&&
      number(m.offset,-256,256)&&number(m.width,.25,64));
    mask=1;offset=m.offset;width=m.width;normal=m.normal;
  }
  const h=x.relief;
  need(!extended||h!==null);
  if(h!==null){
    fields(h,["anchor","unit","frequency","amplitude","decay","octaves","seeds"]);
    need(vec(h.anchor,-64,64)&&number(h.unit,.25,64)&&number(h.frequency,1,8)&&number(h.amplitude,0,.125)&&
      number(h.decay,0,.25)&&h.decay>0&&Number.isInteger(h.octaves)&&h.octaves>=(extended?5:0)&&h.octaves<=(extended?6:4)&&
      Array.isArray(h.seeds)&&h.seeds.length===h.octaves&&h.seeds.every(v=>Number.isInteger(v)&&number(v,0,4294967295)));
    need(!extended||h.frequency/h.unit<=8);
    let A=0,a=h.amplitude;for(const seed of h.seeds){A+=a;a*=h.decay;}
    need(A<=.05*x.feature_min);
  }
  return {geometry:[...p.center,kind,...half,clip,ratio,sn,cs,0],
    rounding:[r,mask,offset,width,...normal,1],relief:h};
}
// For a single active constraint the simplex projection has weight 1,
// hence tau=-w. Keep a strict margin from the floating-point boundary.
function reliefTau(shifted,w){
  if(shifted.filter(v=>v>=-w-1e-12).length===1)return -w;
  const sorted=shifted.slice().sort((a,b)=>b-a);let sum=0,tau=0;
  for(let i=0;i<sorted.length;i++){
    const next=sum+sorted[i],v=(next-w)/(i+1);
    if(sorted[i]<=v)break;
    sum=next;tau=v;
  }
  return tau;
}
function evaluateReliefGeometry(g,b,p,details=false,relief=null,cutoff=null,metrics=null){
  seatNeed(seatVector(p,x=>Number.isFinite(x)&&Math.abs(x)<=512),"E_ANALYTIC_RELIEF");
  const q=p.map((v,i)=>v-g[i]),h=[g[4],g[5],g[6]],kind=g[3];
  const fs=[],gs=[],add=(v,d)=>{fs.push(v);gs.push(d)};
  if(kind===1){
    for(let i=0;i<3;i++)for(const sign of [1,-1]){
      const n=[0,0,0];n[i]=sign;add(sign*q[i]-h[i],n);
    }
  }else if(kind===2){
    const len=Math.hypot(...q);add(len-h[0],len===0?null:q.map(v=>v/len));
    add(q[2]-g[7],[0,0,1]);add(-q[2]-g[7],[0,0,-1]);
  }else if(kind===3){
    const x=q[0]/h[0],y=q[1]/h[1],rho=Math.hypot(x,y),k=Math.min(h[0],h[1]);
    const d=rho===0?null:[k*x/(rho*h[0]),k*y/(rho*h[1]),0];
    add(k*(rho-1),d);add(k*(g[8]-rho),d&&d.map(v=>-v));
    add(q[2]-h[2],[0,0,1]);add(-q[2]-h[2],[0,0,-1]);
    add(k*(g[9]*x+g[10]*y),[k*g[9]/h[0],k*g[10]/h[1],0]);
    if(g[10]!==0)add(k*(g[9]*x-g[10]*y),[k*g[9]/h[0],-k*g[10]/h[1],0]);
  }else throw Error("E_ANALYTIC_RELIEF");
  const f0=Math.max(...fs),r=b[0],mn=Array.from(b.slice(4,7));
  const u=b[1]===0?1:Math.max(0,Math.min(1,(q.reduce((v,x,i)=>v+x*mn[i],0)-b[2])/b[3]));
  const m=u*u*(3-2*u),dm=mn.map(v=>v*(b[1]===0?0:6*u*(1-u)/b[3]));
  const indices=fs.map((v,i)=>v===f0?i:-1).filter(i=>i>=0);
  const first=gs[indices[0]],baseGradient=first&&indices.every(i=>gs[i]&&gs[i].every((v,j)=>v===first[j]))?first:null;
  let value=f0,gradient=baseGradient;
  if(r>0&&m>0){
    const shifted=fs.map(v=>v-f0),tau=reliefTau(shifted,r);
    const weights=shifted.map(v=>Math.max(0,(v-tau)/r));
    let delta=0,squares=0,good=true;
    const gr=[0,0,0];
    for(let i=0;i<fs.length;i++){
      const w=weights[i];if(w===0)continue;
      delta+=w*shifted[i];squares+=w*w;
      if(gs[i])for(let j=0;j<3;j++)gr[j]+=w*gs[i][j];else good=false;
    }
    delta+=r/2*(1-squares);value=f0+m*delta;
    gradient=good&&(m===1||baseGradient)?gr.map((v,i)=>m*v+(m===1?0:(1-m)*baseGradient[i])+delta*dm[i]):null;
  }
  const noise=relief!==null&&(m>0||details)?reliefDisplacement(q,relief,cutoff===null?null:{base:value,mask:m,cutoff},metrics):null;
  if(noise&&m>0){
    value-=m*noise.value;
    if(gradient)gradient=gradient.map((v,i)=>v-m*noise.gradient[i]-noise.value*dm[i]);
  }
  seatNeed(Number.isFinite(value),"E_ANALYTIC_RELIEF");
  const length=gradient?Math.hypot(...gradient):0;
  return {value,gradient,normal:length>1e-10&&Number.isFinite(length)?gradient.map(v=>v/length):null,
    ...(details?{fs,gs,m,local:q,noise}:{})};
}
export async function prepareAnalyticReliefResource(descriptor,text){
  const code="E_ANALYTIC_RELIEF";
  seatFields(descriptor,["format","sha256"],code);
  seatNeed(reliefFormat(descriptor.format)&&seatDigest(descriptor.sha256)&&typeof text==="string"&&encoder.encode(text).byteLength<=4096,code);
  const x=seatReadCanonical(text,code);
  seatNeed(await sha256(text)===descriptor.sha256,code);
  const {geometry,rounding,relief}=reliefGeometry(x,descriptor.format);
  // Snapshot closures use only private arrays, not returned mutable descriptors.
  return p=>evaluateReliefGeometry(geometry,rounding,p,false,relief);
}

export async function openSeatResearchBundle(text){
  const code="E_SEAT_BUNDLE",b=seatReadCanonical(text,code);
  seatFields(b,["format","package","resources","appearance","appearance_sha256"],code);
  const legacy=b.format==="fgm-seat-bundle/0";
  seatNeed((legacy||b.format==="fgm-analytic-bundle/1")&&seatDigest(b.appearance_sha256),code);
  const pkg=seatReadCanonical(b.package,code),a=seatReadCanonical(b.appearance,code);
  seatFields(pkg,["format","interpreter","model","generation"],code);
  seatFields(pkg.model,["contributions","seed","volumes"],code);
  seatNeed(pkg.format==="fgm-package/1"&&pkg.interpreter==="fgm-0/1",code);
  // Detached resource closure: all declared bytes and no extras.
  const record=v=>v!==null&&typeof v==="object"&&!Array.isArray(v);
  seatNeed(record(pkg.model.volumes)&&record(b.resources)&&seatDigest(pkg.model.seed),code);
  const volumeNames=Object.keys(pkg.model.volumes);
  seatNeed(volumeNames.length<=16&&(!legacy||(volumeNames.length===1&&volumeNames[0]==="sector")),code);
  const descriptors=new Map(),samples=new Map();
  for(const name of volumeNames){
    const d=pkg.model.volumes[name];seatNeed(identifier(name),code);
    seatFields(d,["format","sha256"],code);
    seatNeed((d.format==="axis_sector_v1"||!legacy&&reliefFormat(d.format))&&seatDigest(d.sha256),code);
    seatNeed(!descriptors.has(d.sha256)||descriptors.get(d.sha256).format===d.format,code);
    descriptors.set(d.sha256,d);
  }
  seatFields(b.resources,Array.from(descriptors.keys()),code);
  for(const [digest,d] of descriptors){
    if(d.format==="axis_sector_v1")samples.set(digest,await prepareSeatSectorResource(d,b.resources[digest]));
    else {const evaluate=await prepareAnalyticReliefResource(d,b.resources[digest]);samples.set(digest,p=>evaluate(p).value);}
  }
  const g=pkg.generation;
  seatFields(g,["algorithm","version","parameters","resources"],code);
  seatNeed(identifier(g.algorithm)&&typeof g.version==="string"&&/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(g.version)&&record(g.parameters)&&record(g.resources),code);
  for(const [key,value] of Object.entries(g.parameters))seatNeed(identifier(key)&&(Number.isFinite(value)||seatVector(value,Number.isFinite)),code);
  for(const [key,value] of Object.entries(g.resources))seatNeed(identifier(key)&&seatDigest(value),code);
  const model=await sha256(seatCanonical(["fgm:model:1",{format:pkg.format,interpreter:pkg.interpreter,model:pkg.model}]));
  seatFields(a,["format","algorithm","version","seed","model","parts","unobserved_rgb"],code);
  const motif=!legacy&&a.format==="fgm-analytic-appearance/2"&&a.algorithm==="local_motif_rgb"&&a.version===2;
  const affine=a.format===(legacy?"fgm-seat-appearance/1":"fgm-analytic-appearance/1")&&a.algorithm==="affine_local_normal_rgb"&&a.version===1;
  seatNeed((affine||motif)&&seatDigest(a.seed)&&a.model===model&&await sha256(b.appearance)===b.appearance_sha256,code);
  seatNeed(Array.isArray(pkg.model.contributions)&&pkg.model.contributions.length>=1&&pkg.model.contributions.length<=16&&(!legacy||pkg.model.contributions.length===4),code);
  const ids=pkg.model.contributions.map(c=>c?.id);
  seatNeed(ids.every((id,i)=>typeof id==="string"&&/^[a-z][a-z0-9_]*$/.test(id)&&(i===0||ids[i-1]<id)),code);
  // Non-null relief belongs to one stable contribution. Verify its derived
  // seeds before admitting the model, not just the resource bytes.
  for(const name of volumeNames){
    const d=pkg.model.volumes[name];if(!reliefFormat(d.format))continue;
    const h=JSON.parse(b.resources[d.sha256]).relief;if(h===null)continue;
    const owners=pkg.model.contributions.filter(c=>c?.field?.program?.nodes?.some?.(n=>n?.op==="volume"&&n.source===name));
    seatNeed(owners.length===1,code);
    const owner=owners[0],p=owner.field.program;
    seatNeed(p.nodes.length===1&&p.root===p.nodes[0].id&&p.nodes[0].op==="volume",code);
    seatNeed(seatCanonical(h.seeds)===seatCanonical(await deriveReliefSeedPrefix(pkg.model.seed,owner.id,h.octaves,d.format==="analytic_relief_v2"?6:4)),code);
  }
  seatFields(a.parts,ids,code);
  seatNeed(seatVector(a.unobserved_rgb,x=>Number.isFinite(x)&&x>=0&&x<=255),code);
  for(const p of Object.values(a.parts)){
    seatFields(p,motif?["center","scale","coefficients","motifs"]:["center","scale","coefficients"],code);
    seatNeed(seatVector(p.center,seatFinite)&&seatVector(p.scale,x=>Number.isFinite(x)&&x>=1/1024&&x<=512),code);
    seatNeed(p.coefficients===null||Array.isArray(p.coefficients)&&p.coefficients.length===7&&
      p.coefficients.every(v=>seatVector(v,seatFinite)),code);
    if(motif){
      seatNeed(Array.isArray(p.motifs)&&p.motifs.length<=4&&(p.coefficients!==null||p.motifs.length===0),code);
      for(const term of p.motifs){
        seatFields(term,["rgb","factors"],code);
        seatNeed(seatVector(term.rgb,seatFinite)&&Array.isArray(term.factors)&&term.factors.length>=1&&term.factors.length<=3,code);
        for(const f of term.factors)packMotifFactor(f);
      }
    }
  }
  // Snapshot closures must never reference returned mutable data.
  return {package:JSON.parse(b.package),appearance:JSON.parse(b.appearance),model,appearanceSha256:b.appearance_sha256,
    resolveVolume:descriptor=>{seatNeed(descriptor&&descriptors.get(descriptor.sha256)?.format===descriptor.format&&samples.has(descriptor.sha256),"E_SEAT_SECTOR");return samples.get(descriptor.sha256)},
    color:(owner,p,n)=>{
      seatNeed(Object.hasOwn(a.parts,owner)&&seatVector(p,seatFinite)&&seatVector(n,Number.isFinite)&&
        Math.abs(Math.hypot(...n)-1)<1e-6,code);
      const part=a.parts[owner],q=p.map((v,i)=>(v-part.center[i])/part.scale[i]);
      return part.coefficients===null?{rgb:a.unobserved_rgb.slice(),inferred:true}:
        {rgb:motif?localMotifColor(q,n,part.coefficients,part.motifs):seatAffineColor(q,n,part.coefficients),inferred:false};
    }};
}


/* A5a: bounded analytic subset lowering. Model nodes and admitted resource
 * bytes are authoritative; generation metadata is not geometry.
 * 12 vec4f per part: geometry 3, appearance frame 2, affine RGB 7.
 * This is a diagnostic device packet, not a normative FGM ABI.
 */
export const analyticPartFloats=48;
export const analyticMotifPartFloats=112; // base12 vec4 + 4*(RGB + 3 factors)
const packetStride=packet=>packet?.stride??analyticPartFloats;
const validStride=stride=>stride===analyticPartFloats||stride===analyticMotifPartFloats;
export async function compileSeatAnalyticPacket(text){return compileAnalyticFields(text,false);}
export async function compileRoundedAnalyticPacket(text){
  seatNeed(typeof text==="string"&&encoder.encode(text).byteLength<=65536,"E_ANALYTIC_BUNDLE_SIZE");
  return compileAnalyticFields(text,"required");
}
export async function compileReliefAnalyticPacket(text){
  seatNeed(typeof text==="string"&&encoder.encode(text).byteLength<=65536,"E_ANALYTIC_BUNDLE_SIZE");
  return compileAnalyticFields(text,"relief");
}
// 12 words: float32 anchor xyz, unit, frequency, amplitude, decay; uint32
// octave count and four uint32 seeds. Seed bits are never converted to f32.
const reliefWords=12,extendedReliefWords=16;
function reliefWordStride(words,n){
  return words instanceof Uint32Array&&n>0?(words.length===n*reliefWords?reliefWords:words.length===n*extendedReliefWords?extendedReliefWords:0):0;
}
function packRelief(h,stride=reliefWords){
  const words=new Uint32Array(stride),floats=new Float32Array(words.buffer);
  floats[3]=1;floats[4]=1;floats[6]=.25;
  if(h!==null){
    floats.set([...h.anchor,h.unit,h.frequency,h.amplitude,h.decay]);
    words[7]=h.octaves;words.set(h.seeds,8);
    seatNeed((h.amplitude===0||floats[5]>0)&&floats[6]>0,"E_ANALYTIC_SUBSET");
  }
  return words;
}
function unpackRelief(words,j,stride=reliefWords){
  seatNeed(words instanceof Uint32Array&&(stride===reliefWords||stride===extendedReliefWords)&&words.length%stride===0&&Number.isInteger(j)&&j>=0&&j<words.length/stride,"E_ANALYTIC_SUBSET");
  const w=words.subarray(j*stride,(j+1)*stride);
  const f=new Float32Array(w.buffer,w.byteOffset,7);
  const [x,y,z,unit,frequency,amplitude,decay]=f,n=w[7];
  seatNeed([x,y,z].every(v=>Number.isFinite(v)&&Math.abs(v)<=64)&&unit>=.25&&unit<=64&&frequency>=1&&frequency<=8&&
    amplitude>=0&&amplitude<=.125&&decay>0&&decay<=.25&&n<=(stride===extendedReliefWords?6:4)&&(n<=4||frequency/unit<=8)&&w.subarray(8+n).every(v=>v===0),"E_ANALYTIC_SUBSET");
  return {anchor:[x,y,z],unit,frequency,amplitude,decay,octaves:n,seeds:Array.from(w.subarray(8,8+n))};
}
function reliefBounds(h,dir){
  let A=0,D=0,H=0,a=h.amplitude,f=h.frequency/h.unit;
  const directional=3*dir.reduce((sum,v)=>sum+Math.abs(v),0);
  for(const seed of h.seeds){A+=a;D+=directional*a*f;H+=30*a*f*f;a*=h.decay;f*=2;}
  return {A,D,H};
}
async function compileAnalyticFields(text,roundedMode){
  const code="E_ANALYTIC_SUBSET",opened=await openSeatResearchBundle(text);
  const pkg=opened.package,appearance=opened.appearance,env=JSON.parse(text);
  const need=v=>seatNeed(v,code),fields=(v,k)=>seatFields(v,k,code);
  const bounded=v=>Number.isFinite(v)&&Math.abs(v)<=64;
  const positive=v=>Number.isFinite(v)&&v>=.25&&v<=64;
  const vec=(v,f)=>seatVector(v,f);
  const reliefStride=Object.values(pkg.model.volumes).some(v=>v.format==="analytic_relief_v2")?extendedReliefWords:reliefWords;
  const ids=[],data=[],rounding=[],reliefData=[],usedVolumes=new Set(),motif=appearance.version===2;let hasRounded=false,hasRelief=false;
  for(const c of pkg.model.contributions){
    fields(c,["id","material","priority","field"]);
    need(identifier(c.id)&&identifier(c.material)&&Number.isSafeInteger(c.priority));
    fields(c.field,["op","parameters","program"]);need(c.field.op==="program");
    fields(c.field.parameters,[]);
    const p=c.field.program;
    fields(p,["version","nodes","root"]);
    need(p.version==="fgm-0"&&Array.isArray(p.nodes)&&p.nodes.length>=1&&p.nodes.length<=8);
    const nodes=new Map(),index=new Map(),used=new Set();
    for(const n of p.nodes){need(n&&identifier(n.id)&&!nodes.has(n.id));index.set(n.id,nodes.size);nodes.set(n.id,n)}
    const read=(id,op,keys,parent)=>{
      const n=nodes.get(id);need(n&&n.op===op&&(!parent||index.get(id)<index.get(parent.id)));
      fields(n,["id","op",...keys]);used.add(id);return n;
    };
    const constant=(id,type,valid,parent)=>{
      const n=read(id,"constant",["type","value"],parent);need(n.type===type&&valid(n.value));return n.value;
    };
    let kind,center,half,clip=0,ratio=0,sn=0,cs=0,round=[0,0,0,1,0,0,0,0],relief=null;
    const root=nodes.get(p.root);need(root);
    if(root.op==="volume"){
      const v=read(p.root,"volume",["source"]);need(typeof v.source==="string"&&Object.hasOwn(pkg.model.volumes,v.source));
      usedVolumes.add(v.source);
      const d=pkg.model.volumes[v.source],s=JSON.parse(env.resources[d.sha256]);
      if(reliefFormat(d.format)){
        need(roundedMode&&(s.relief===null||roundedMode==="relief"||roundedMode==="viewer"));
        const packed=reliefGeometry(s,d.format),g=packed.geometry;
        center=g.slice(0,3);kind=g[3];half=g.slice(4,7);[clip,ratio,sn,cs]=g.slice(7,11);
        round=packed.rounding;hasRounded=true;relief=packed.relief;hasRelief||=relief!==null;
        // Narrower numerical renderer profile, not a new resource schema.
        need(round[0]===0||round[0]>=1/1024);
        need(kind!==2||Math.fround(clip)<Math.fround(half[0]));
        need(kind!==3||cs===0||Math.fround(cs)>0);
      }else{
        kind=3;center=s.center;half=s.half;ratio=s.ratio;
        need(ratio>=.01&&ratio<=.99&&s.angle>=1&&s.angle<=90);
        const a=s.angle*Math.PI/180;sn=s.angle===90?1:Math.sin(a);cs=s.angle===90?0:Math.cos(a);
      }
    }else{
      const move=read(p.root,"translate",["field","offset"]);
      center=constant(move.offset,"vec3",v=>vec(v,bounded),move);
      const shape=nodes.get(move.field);need(shape);
      if(shape.op==="box"){
        const b=read(move.field,"box",["halfSize"],move);
        kind=1;half=constant(b.halfSize,"vec3",v=>vec(v,positive),b);
      }else{
        const cut=read(move.field,"intersection",["left","right"],move);
        const sphere=read(cut.left,"sphere",["radius"],cut),slab=read(cut.right,"box",["halfSize"],cut);
        const radius=constant(sphere.radius,"length",positive,sphere);
        const h=constant(slab.halfSize,"vec3",v=>vec(v,positive),slab);
        need(h[0]===radius&&h[1]===radius&&h[2]<radius);
        kind=2;half=[radius,radius,radius];clip=h[2];
      }
    }
    need(used.size===nodes.size&&vec(center,bounded)&&vec(half,positive));
    const a=appearance.parts[c.id];
    need(vec(a.center,bounded)&&vec(a.scale,positive));
    ids.push(c.id);rounding.push(...round);if(roundedMode==="relief"||roundedMode==="viewer")reliefData.push(...packRelief(relief,reliefStride));data.push(...center,kind,...half,clip,ratio,sn,cs,a.coefficients===null?0:1,
      ...a.center,0,...a.scale,0);
    const coeff=a.coefficients??[appearance.unobserved_rgb,...Array.from({length:6},()=>[0,0,0])];
    for(const rgb of coeff)data.push(...rgb,0);
    if(motif)for(let j=0;j<4;j++){
      const term=a.motifs[j];data.push(...(term?.rgb??[0,0,0]),0);
      for(let k=0;k<3;k++)data.push(...(term?.factors[k]?packMotifFactor(term.factors[k]):[0,0,0,0]));
    }
  }
  need(usedVolumes.size===Object.keys(pkg.model.volumes).length);
  const geometry={ids,model:opened.model,appearance:opened.appearanceSha256,data:new Float32Array(data),...(motif?{stride:analyticMotifPartFloats}:{})};
  if(roundedMode==="relief"||roundedMode==="viewer"&&hasRelief){
    need(hasRelief);
    return {rounded:{geometry,rounding:new Float32Array(rounding)},reliefData:new Uint32Array(reliefData)};
  }
  if(!hasRounded){need(roundedMode!=="required");return geometry;}
  // Distinct packet shape prevents accidental use of the old trace kernel.
  return {geometry,rounding:new Float32Array(rounding)};
}
export function sampleRoundedAnalyticPacket(packet,part,p){
  const base=packet?.geometry,stride=packetStride(base),b=packet?.rounding;
  seatNeed(base?.data instanceof Float32Array&&validStride(stride)&&Array.isArray(base.ids)&&
    base.data.length===base.ids.length*stride&&b instanceof Float32Array&&b.length===base.ids.length*8&&
    Number.isInteger(part)&&part>=0&&part<base.ids.length,"E_ANALYTIC_SUBSET");
  return evaluateReliefGeometry(base.data.subarray(part*stride,part*stride+12),b.subarray(part*8,part*8+8),p);
}
export function sampleReliefAnalyticPacket(packet,part,p){
  const base=packet?.rounded?.geometry,stride=packetStride(base),b=packet?.rounded?.rounding,w=packet?.reliefData;
  seatNeed(base?.data instanceof Float32Array&&validStride(stride)&&Array.isArray(base.ids)&&
    base.data.length===base.ids.length*stride&&b instanceof Float32Array&&b.length===base.ids.length*8&&
    reliefWordStride(w,base.ids.length)>0&&
    Number.isInteger(part)&&part>=0&&part<base.ids.length,"E_ANALYTIC_SUBSET");
  return evaluateReliefGeometry(base.data.subarray(part*stride,part*stride+12),b.subarray(part*8,part*8+8),p,false,unpackRelief(w,part,reliefWordStride(w,base.ids.length)));
}
// CPU diagnostic over the same f32 data; Core remains the geometry oracle.
export function sampleAnalyticPacket(data,part,p,n,stride=analyticPartFloats){
  seatNeed(validStride(stride),"E_ANALYTIC_SUBSET");
  const k=part*stride,kind=data[k+3],q=p.map((v,i)=>v-data[k+i]),h=[data[k+4],data[k+5],data[k+6]];
  let value;
  if(kind===1)value=Math.max(...q.map((v,i)=>Math.abs(v)-h[i]));
  else if(kind===2)value=Math.max(Math.hypot(...q)-h[0],Math.abs(q[0])-h[0],Math.abs(q[1])-h[1],Math.abs(q[2])-data[k+7]);
  else if(kind===3){
    const x=q[0]/h[0],y=q[1]/h[1],rho=Math.hypot(x,y),s=Math.min(h[0],h[1]);
    value=Math.max(s*(rho-1),s*(data[k+8]-rho),Math.abs(q[2])-h[2],s*(data[k+9]*x+data[k+10]*Math.abs(y)));
  }else throw Error("E_ANALYTIC_SUBSET");
  const f=[1,...p.map((v,i)=>(v-data[k+12+i])/data[k+16+i]),...n];
  const rgb=[0,1,2].map(c=>f.reduce((v,x,i)=>v+x*data[k+20+i*4+c],0));
  if(stride===analyticMotifPartFloats){
    const local=f.slice(1,4);
    for(let j=k+48;j<k+stride;j+=16){
      if(data[j]===0&&data[j+1]===0&&data[j+2]===0)continue;
      let w=1;
      for(let i=4;i<16;i+=4)w*=motifFactor(data.subarray(j+i,j+i+4),local,n);
      for(let c=0;c<3;c++)rgb[c]+=w*data[j+c];
    }
  }
  return [value,...rgb.map(v=>Math.max(0,Math.min(255,v)))];
}
export const analyticPacketShader=`
struct Part { v: array<vec4f,12> }
struct Query { p: vec4f, n: vec4f }
@group(0) @binding(0) var<storage,read> parts: array<Part>;
@group(0) @binding(1) var<storage,read> queries: array<Query>;
@group(0) @binding(2) var<storage,read_write> results: array<vec4f>;
fn field(a:Part,p:vec3f)->f32{
  let q=p-a.v[0].xyz;let h=a.v[1].xyz;
  switch u32(a.v[0].w){
    case 1u:{let v=abs(q)-h;return max(v.x,max(v.y,v.z));}
    case 2u:{let v=abs(q)-vec3f(h.xy,a.v[1].w);return max(length(q)-h.x,max(v.x,max(v.y,v.z)));}
    case 3u:{
      let xy=q.xy/h.xy;let rho=length(xy);let s=min(h.x,h.y);
      return max(max(s*(rho-1.0),s*(a.v[2].x-rho)),max(abs(q.z)-h.z,s*(a.v[2].y*xy.x+a.v[2].z*abs(xy.y))));
    }
    default:{return 1e30;}
  }
}
fn rgb(a:Part,p:vec3f,n:vec3f)->vec3f{
  let q=(p-a.v[3].xyz)/a.v[4].xyz;
  return clamp(a.v[5].xyz+q.x*a.v[6].xyz+q.y*a.v[7].xyz+q.z*a.v[8].xyz+
    n.x*a.v[9].xyz+n.y*a.v[10].xyz+n.z*a.v[11].xyz,vec3f(0.0),vec3f(255.0));
}
@compute @workgroup_size(64)
fn samplePacket(@builtin(global_invocation_id) id:vec3u){
  if(id.x>=arrayLength(&queries)){return;}
  let q=queries[id.x];let i=u32(q.p.w);
  if(i>=arrayLength(&parts)){results[id.x]=vec4f(1e30,0,0,0);return;}
  let a=parts[i];results[id.x]=vec4f(field(a,q.p.xyz),rgb(a,q.p.xyz,q.n.xyz));
}
`;

// A5b.1: common analytic interval reference for the bounded A5a packet.
export function traceAnalyticPacket(packet,o,d){
  // Double precision reference for the admitted f32 packet, not a certificate.
  // t is in the caller's ray parameterization; the internal distance is normalized.
  const eps=1e-8, unknown=()=>({status:"UNRESOLVED"}), miss=()=>({status:"MISS"});
  const data=packet?.data,ids=packet?.ids,stride=packetStride(packet);
  const vec=v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite);
  if(!(data instanceof Float32Array)||!Array.isArray(ids)||ids.length===0||!validStride(stride)||
    data.length!==stride*ids.length||!vec(o)||!vec(d)||o.some(x=>Math.abs(x)>512))return unknown();
  const length=Math.hypot(...d);
  if(!Number.isFinite(length)||length<1e-6||length>512)return unknown();
  const v=d.map(x=>x/length),dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
  const at=(q,t)=>q.map((x,i)=>x+t*v[i]);
  const unit=n=>{const h=Math.hypot(...n);return h?n.map(x=>x/h):null};
  const flip=n=>n?.map(x=>-x)??null;
  const interval=()=>({l:-Infinity,h:Infinity,nl:null,nh:null,tl:false,th:false,amb:false});
  const empty=I=>I.l>I.h+eps;
  function bound(I,t,n,lower){
    const k=lower?"l":"h",nk=lower?"nl":"nh",tk=lower?"tl":"th";
    if(lower?t>I[k]+eps:t<I[k]-eps){I[k]=t;I[nk]=n;I[tk]=false}
    else if(Math.abs(t-I[k])<=eps)I[tk]=true;
  }
  function clip(I,q,n,h){
    const den=dot(n,v),num=h-dot(n,q);
    if(den===0){if(num< -eps)return false;if(Math.abs(num)<=eps)I.amb=true}
    else bound(I,num/den,unit(n),den<0);
    return !empty(I);
  }
  function quad(q,scale,r,dim){
    const u=q.slice(0,dim).map((x,i)=>x/scale[i]),w=v.slice(0,dim).map((x,i)=>x/scale[i]);
    const A=dot(w,w),I=interval();
    if(A===0){
      const delta=Math.hypot(...u)-r;
      if(delta>eps)return null;
      if(Math.abs(delta)<=eps)I.amb=true;
      return I;
    }
    const mid=-dot(u,w)/A,closest=u.map((x,i)=>x+mid*w[i]),dist=Math.hypot(...closest);
    if(dist>r+eps)return null;
    const span=Math.sqrt(Math.max(0,(r-dist)*(r+dist))/A);
    const normal=t=>unit(at(q,t).map((x,i)=>i<dim?x/(scale[i]*scale[i]):0));
    I.l=mid-span;I.h=mid+span;I.nl=normal(I.l);I.nh=normal(I.h);
    if(Math.abs(dist-r)<=eps)I.amb=true;
    return I;
  }
  let best=null,uncertain=false;
  for(let j=0;j<ids.length;j++){
    const k=j*stride,kind=data[k+3],q=o.map((x,i)=>x-data[k+i]),h=Array.from(data.slice(k+4,k+7));
    const planes=[],face=(n,b)=>planes.push([n,b]);
    if(kind===1){
      for(let i=0;i<3;i++)for(const sign of [-1,1]){
        const n=[0,0,0];n[i]=sign;face(n,h[i]);
      }
    }else if(kind===2||kind===3){
      for(const sign of [-1,1])face([0,0,sign],kind===2?data[k+7]:h[2]);
      if(kind===3)for(const sign of (data[k+10]===0?[1]:[-1,1]))face([data[k+9]/h[0],sign*data[k+10]/h[1],0],0);
    }else return unknown();
    let I=kind===1?interval():quad(q,kind===2?[1,1,1]:h,kind===2?h[0]:1,kind===2?3:2);
    if(!I)continue;
    if(!planes.every(([n,b])=>clip(I,q,n,b)))continue;
    if(I.h< -eps)continue;
    let spans=[I];
    if(kind===3){
      const J=quad(q,h,data[k+8],2);
      if(J&&J.h>=I.l-eps&&J.l<=I.h+eps){
        if(J.amb){uncertain=true;continue}
        spans=[];
        // Subtract the open inner radial interval. Keep both regular components.
        if(J.l>I.l+eps){
          spans.push({...I,h:Math.min(I.h,J.l),nh:J.l<I.h?flip(J.nl):I.nh});
        }else if(Number.isFinite(J.l)&&Math.abs(J.l-I.l)<=eps)uncertain=true;
        if(J.h<I.h-eps){
          spans.push({...I,l:Math.max(I.l,J.h),nl:J.h>I.l?flip(J.nh):I.nl,tl:J.h>I.l?false:I.tl});
        }else if(Number.isFinite(J.h)&&Math.abs(J.h-I.h)<=eps)uncertain=true;
      }
    }
    for(const S of spans){
      if(S.h< -eps)continue;
      if(S.amb||S.h-S.l<=eps||S.l<=eps||S.tl||!S.nl||!Number.isFinite(S.l)){
        uncertain=true;continue;
      }
      if(!best||S.l<best.l-eps)best={...S,j,tie:false};
      else if(Math.abs(S.l-best.l)<=eps)best.tie=true;
    }
  }
  if(uncertain||best?.tie)return unknown();
  if(!best)return miss();
  const p=at(o,best.l),n=best.nl;
  return {status:"HIT",owner:ids[best.j],part:best.j,t:best.l/length,n,
    rgb:sampleAnalyticPacket(data,best.j,p,n,stride).slice(1),inferred:data[best.j*stride+11]===0};
}

// A8-B3a — bounded double precision numerical reference, not a certificate.
// The packet contains the same constraints as B2. No display-side geometry.
export function traceRoundedAnalyticPacket(packet,o,d,options){
  return traceDisplacedFields(packet,o,d,options,null);
}
export function traceReliefAnalyticPacket(packet,o,d,options){
  const base=packet?.rounded?.geometry,w=packet?.reliefData;
  if(!Array.isArray(base?.ids)||!reliefWordStride(w,base.ids.length))return {status:"UNRESOLVED"};
  let profiles;
  try{profiles=base.ids.map((_,j)=>unpackRelief(w,j,reliefWordStride(w,base.ids.length)));}catch{return {status:"UNRESOLVED"};}
  return traceDisplacedFields(packet.rounded,o,d,options,profiles);
}
// A frame consists of parallel rays through a single immutable model snapshot.
// Prepare only ray-independent quantities, with the same arithmetic as the
// single-ray reference. No global cache or cached ray result.
export function prepareReliefParallelTracer(packet,d){
  const base=packet?.rounded?.geometry,w=packet?.reliefData,b=packet?.rounded?.rounding;
  const unknown=()=>({status:"UNRESOLVED"});
  if(!Array.isArray(base?.ids)||!reliefWordStride(w,base.ids.length)||
    !(base.data instanceof Float32Array)||!(b instanceof Float32Array)||!seatVector(d,Number.isFinite))return unknown;
  const mag=Math.hypot(...d);
  if(!Number.isFinite(mag)||mag<1e-6||mag>512)return unknown;
  const direction=d.slice(),dir=direction.map(x=>x/mag),ids=base.ids.slice();
  let profiles;
  try{profiles=ids.map((_,j)=>unpackRelief(w,j,reliefWordStride(w,ids.length)));}catch{return unknown;}
  const rounded={geometry:{...base,ids,data:base.data.slice()},rounding:b.slice()};
  const bounds=profiles.map(h=>reliefBounds(h,dir));
  return (o,options)=>traceDisplacedFields(rounded,o,direction,options,profiles,bounds);
}
function traceDisplacedFields(packet,o,d,{budget=256,adaptive=true,metrics=null}={},profiles,preparedBounds){
  const unknown=()=>({status:"UNRESOLVED"}),miss=()=>({status:"MISS"});
  const base=packet?.geometry,data=base?.data,ids=base?.ids,b=packet?.rounding,stride=packetStride(base);
  const vec=v=>seatVector(v,Number.isFinite),dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
  if(!(data instanceof Float32Array)||!(b instanceof Float32Array)||!validStride(stride)||
    !Array.isArray(ids)||ids.length<1||ids.length>16||data.length!==ids.length*stride||b.length!==ids.length*8||
    !vec(o)||!vec(d)||o.some(x=>Math.abs(x)>512)||!Number.isInteger(budget)||budget<1||budget>256)return unknown();
  const mag=Math.hypot(...d);
  if(!Number.isFinite(mag)||mag<1e-6||mag>512)return unknown();
  const dir=d.map(x=>x/mag),at=t=>o.map((x,i)=>x+t*dir[i]);
  const guard=1e-9,depthTol=1e-4,pad=2e-6;
  let evaluations=0;
  const finish=x=>({...x,evaluations});
  const candidates=[];
  for(let j=0;j<ids.length;j++){
    const g=data.subarray(j*stride,j*stride+12),r=b.subarray(j*8,j*8+8),kind=g[3];
    if(!Array.from(g).every(Number.isFinite)||!Array.from(r).every(Number.isFinite)||
      ![1,2,3].includes(kind)||g.slice(0,3).some(x=>Math.abs(x)>64)||
      g.slice(4,7).some(x=>x<.25||x>64)||r[0]<0||r[0]>.5||
      ![0,1].includes(r[1])||r[3]<=0||kind===2&&(g[7]<=0||g[7]>g[4]||g[4]!==g[5]||g[4]!==g[6])||
      kind===3&&(g[8]<=0||g[8]>=1))return finish(unknown());
    const relief=profiles?.[j]??null,{A,D,H}=preparedBounds?.[j]??(relief?reliefBounds(relief,dir):{A:0,D:0,H:0});
    const scale=kind===3?A/Math.min(g[4],g[5]):0;
    const half=[g[4]+(kind===3?g[4]*scale:A),g[5]+(kind===3?g[5]*scale:A),(kind===2?g[7]:g[6])+A],q=o.map((x,i)=>x-g[i]);
    let lo=0,hi=2048;
    for(let i=0;i<3;i++){
      const h=half[i]+pad;
      if(dir[i]===0){if(Math.abs(q[i])>h){lo=1;hi=0;break;}continue;}
      const a=(-h-q[i])/dir[i],z=(h-q[i])/dir[i];
      lo=Math.max(lo,Math.min(a,z));hi=Math.min(hi,Math.max(a,z));
    }
    if(lo>hi)continue;
    const k=Math.min(g[4],g[5]),L0=Math.max(1,kind===3?Math.hypot(k*g[9]/g[4],k*g[10]/g[5]):1)+1e-12;
    const maskNormal=Array.from(r.slice(4,7)),maskSlope=r[1]===0?0:dot(maskNormal,dir)/r[3];
    const delta=r[0]/2, L=L0+D+(delta+A)*1.5*Math.abs(maskSlope);
    candidates.push({j,g,r,kind,lo,hi,L0,L,maskSlope,relief,A,D,H});
  }
  if(b.every((x,i)=>i%8!==0||x===0)&&(!profiles||profiles.every(h=>h.amplitude===0||h.octaves===0)))return finish(traceAnalyticPacket(base,o,d));
  candidates.sort((a,b)=>a.lo-b.lo||a.j-b.j);
  let best=null;
  function search(c){
    const {g,r,kind,L,L0,maskSlope,relief,A:amplitude,D,H}=c;
    function evaluate(t,cutoff=null){
      if(evaluations>=budget)return null;
      evaluations++;
      try{return evaluateReliefGeometry(g,r,at(t),true,relief,adaptive?cutoff:null,metrics);}catch{return null;}
    }
    function threshold(f,w){
      const max=Math.max(...f);
      return max+reliefTau(f.map(x=>x-max),w);
    }
    function derivative(a,z,A,Z,M,direction=dir,signedMaskSlope=maskSlope){
      const h=(z-a)/2,rad=L0*h+guard;
      const lows=M.fs.map(x=>x-rad),highs=M.fs.map(x=>x+rad);
      const maximum=Math.max(...lows);
      const slope=M.fs.map((_,i)=>{
        // Convex radial norm: right endpoint; concave inner norm: left.
        const end=(kind===3&&i===1)?A:Z;
        const gradient=end.gs[i];
        return gradient?Math.min(L0,dot(gradient,direction)+guard):L0;
      });
      const hard=highs.map((v,i)=>v>=maximum?i:-1).filter(i=>i>=0);
      const mlo=Math.min(A.m,Z.m),mhi=Math.max(A.m,Z.m);
      const hardUpper=Math.max(...hard.map(i=>slope[i]));
      let softUpper=hardUpper,soft=hard;
      if(r[0]>0&&mhi>0){
        const w=r[0],tau=threshold(highs,w)+guard;
        soft=highs.map((v,i)=>v>=maximum-w?i:-1).filter(i=>i>=0);
        const largest=Math.max(...soft.map(i=>slope[i]));
        const lowWeights=lows.map(v=>Math.max(0,(v-tau)/w));
        softUpper=largest;
        for(const i of soft)softUpper+=lowWeights[i]*Math.min(0,slope[i]-largest);
      }
      const mix=m=>(1-m)*hardUpper+m*softUpper;
      let upper=Math.max(mix(mlo),mix(mhi));
      if(signedMaskSlope>0&&mhi>0&&mlo<1)upper+=r[0]/2*1.5*signedMaskSlope;
      if(amplitude>0&&mhi>0){
        // Noise is C1 across cell boundaries. Each cell has |H_ii|<=12,
        // |H_ij|<=9, hence ||H||_2<=30. Directional slope may use the
        // tighter of global bound and midpoint slope with Hessian margin.
        const lower=Math.max(-D,dot(M.noise.gradient,direction)-H*h-guard);
        upper+=Math.max(-mlo*lower,-mhi*lower);
        if(mlo<1)upper+=Math.min(amplitude,Math.abs(M.noise.value)+D*h+guard)*1.5*Math.abs(signedMaskSlope);
      }
      const hardUsed=r[0]===0||mlo<1,softUsed=r[0]>0&&mhi>0;
      const active=new Set([...(hardUsed?hard:[]),...(softUsed?soft:[])]);
      const radial=kind===2?active.has(0):kind===3&&(active.has(0)||active.has(1));
      let singular=false;
      if(radial){
        const q=M.local;
        singular=kind===2?Math.hypot(...q)<=h+guard:
          Math.hypot(q[0]/g[4],q[1]/g[5])<=h*Math.hypot(dir[0]/g[4],dir[1]/g[5])+guard;
      }
      return {upper,regular:!singular&&(!hardUsed||hard.length===1)};
    }
    function refine(a,z,A,Z,level){
      while(z-a>depthTol){
        if(level++>=24)return unknown();
        const mid=(a+z)/2,M=evaluate(mid);if(!M)return unknown();
        if(M.value>guard){a=mid;A=M;}
        else if(M.value< -guard){z=mid;Z=M;}
        else{
          const l=Math.max(a,mid-depthTol/4),h=Math.min(z,mid+depthTol/4);
          const L=l===a?A:evaluate(l),H=h===z?Z:evaluate(h);
          if(!L||!H||L.value<=guard||H.value>=-guard)return unknown();
          a=l;z=h;A=L;Z=H;
        }
      }
      const t=(a+z)/2,M=evaluate(t);
      if(!M||!M.normal||!derivative(a,z,A,Z,M).regular)return unknown();
      return {status:"HIT",lo:a,hi:z,distance:t,n:M.normal};
    }
    function walk(a,z,A,Z,level){
      if(level>24)return unknown();
      const cutoff=L*(z-a)/2+guard,mid=(a+z)/2,M=evaluate(mid,cutoff);if(!M)return unknown();
      if(M.value>cutoff)return miss();
      A=A??evaluate(a);Z=Z??evaluate(z);
      if(!A||!Z||A.value< -guard)return unknown();
      const bound=derivative(a,z,A,Z,M);
      if(relief&&A.value>guard&&Z.value>guard){
        const reverse=derivative(a,z,Z,A,M,dir.map(v=>-v),-maskSlope);
        if(M.value>Math.max(0,bound.upper,reverse.upper)*(z-a)/2+guard||
          A.value>Math.max(0,reverse.upper)*(z-a)/2+guard&&Z.value>Math.max(0,bound.upper)*(z-a)/2+guard)return miss();
      }
      if(bound.upper< -1e-7){
        if(Z.value>guard)return miss();
        if(A.value>guard&&Z.value< -guard)return refine(a,z,A,Z,level);
      }
      if(z-a<=depthTol||level===24)return unknown();
      const left=walk(a,mid,A,M,level+1);
      return left.status==="MISS"?walk(mid,z,M,Z,level+1):left;
    }
    return walk(c.lo,c.hi,null,null,0);
  }
  for(const c of candidates){
    if(best&&c.lo>best.hi+guard)break;
    const result=search(c);
    if(result.status==="UNRESOLVED")return finish(unknown());
    if(result.status!=="HIT")continue;
    if(!best||result.hi<best.lo-guard)best={...result,j:c.j};
    else if(result.lo<=best.hi+guard)return finish(unknown());
  }
  if(!best)return finish(miss());
  const p=at(best.distance),j=best.j,n=best.n;
  return finish({status:"HIT",owner:ids[j],part:j,t:best.distance/mag,n,
    bracket:[best.lo/mag,best.hi/mag],rgb:sampleAnalyticPacket(data,j,p,n,stride).slice(1),
    inferred:data[j*stride+11]===0});
}

// A5b.2: shared packet declarations/appearance, independent analytic ray entry.
export const analyticRayShader=analyticPacketShader.slice(0,analyticPacketShader.indexOf("@compute"))+`
const rayEps:f32=0.00015;
const rayInf:f32=1e20;
struct RaySpan { lo:f32, hi:f32, nlo:vec3f, nhi:vec3f, valid:u32, amb:u32, tie:u32 }
struct RayChoice { depth:f32, normal:vec3f, index:u32, hit:u32, amb:u32, tie:u32 }
struct RayHit { summary:vec4f, normal:vec4f, color:vec4f }
fn rayFull()->RaySpan{
  return RaySpan(-rayInf,rayInf,vec3f(0),vec3f(0),1u,0u,0u);
}
fn rayClip(s:RaySpan,q:vec3f,d:vec3f,n:vec3f,h:f32)->RaySpan{
  var v=s;
  if(v.valid==0u){return v;}
  let den=dot(n,d);let num=h-dot(n,q);
  let tol=rayEps*length(n);
  if(abs(den)<1e-10){
    // Within the admitted origin/geometry domain, no regular hit occurs beyond 2048.
    if(num < -tol){v.valid=0u;}
    else if(abs(num)<=tol){v.amb=1u;}
    return v;
  }
  let t=num/den;
  if(den<0.0){
    if(t>v.lo+rayEps){v.lo=t;v.nlo=normalize(n);v.tie=0u;}
    else if(abs(t-v.lo)<=rayEps){v.tie=1u;}
  }else{
    v.hi=min(v.hi,t);
  }
  if(v.lo>v.hi+rayEps){v.valid=0u;}
  return v;
}
fn rayQuad(q:vec3f,d:vec3f,scale:vec3f,r:f32,radial:bool)->RaySpan{
  var v=rayFull();var u=q/scale;var w=d/scale;
  if(radial){u.z=0.0;w.z=0.0;}
  let a=dot(w,w);
  let tol=rayEps/min(scale.x,min(scale.y,scale.z));
  if(a<1e-20){
    let delta=length(u)-r;
    if(delta>tol){v.valid=0u;}
    else if(abs(delta)<=tol){v.amb=1u;}
    return v;
  }
  let mid=-dot(u,w)/a;
  let dist=length(u+mid*w);
  if(dist>r+tol){v.valid=0u;return v;}
  let halfWidth=sqrt(max(0.0,(r-dist)*(r+dist))/a);
  v.lo=mid-halfWidth;v.hi=mid+halfWidth;
  var nl=(q+v.lo*d)/(scale*scale);
  var nh=(q+v.hi*d)/(scale*scale);
  if(radial){nl.z=0.0;nh.z=0.0;}
  if(length(nl)>0.0){v.nlo=normalize(nl);}
  if(length(nh)>0.0){v.nhi=normalize(nh);}
  if(abs(dist-r)<=tol){v.amb=1u;}
  return v;
}
fn rayConsider(c:RayChoice,s:RaySpan,j:u32)->RayChoice{
  var v=c;
  if(s.valid==0u||s.hi < -rayEps){return v;}
  if(s.amb!=0u||s.hi-s.lo<=rayEps||s.lo<=rayEps||
    s.tie!=0u||length(s.nlo)<0.5||s.lo>2048.0){
    v.amb=1u;return v;
  }
  if(v.hit==0u||s.lo<v.depth-rayEps){
    v.depth=s.lo;v.normal=s.nlo;v.index=j;v.hit=1u;v.tie=0u;
  }else if(abs(s.lo-v.depth)<=rayEps){v.tie=1u;}
  return v;
}
fn rayPart(c:RayChoice,a:Part,j:u32,o:vec3f,d:vec3f)->RayChoice{
  var v=c;
  let kind=u32(a.v[0].w);let q=o-a.v[0].xyz;let h=a.v[1].xyz;
  var s=rayFull();
  if(kind==1u){
    s=rayClip(s,q,d,vec3f(1,0,0),h.x);s=rayClip(s,q,d,vec3f(-1,0,0),h.x);
    s=rayClip(s,q,d,vec3f(0,1,0),h.y);s=rayClip(s,q,d,vec3f(0,-1,0),h.y);
    s=rayClip(s,q,d,vec3f(0,0,1),h.z);s=rayClip(s,q,d,vec3f(0,0,-1),h.z);
  }else if(kind==2u||kind==3u){
    if(kind==2u){s=rayQuad(q,d,vec3f(1),h.x,false);}
    else{s=rayQuad(q,d,vec3f(h.xy,1),1.0,true);}
    let z=select(h.z,a.v[1].w,kind==2u);
    s=rayClip(s,q,d,vec3f(0,0,1),z);s=rayClip(s,q,d,vec3f(0,0,-1),z);
    if(kind==3u){
      let sn=a.v[2].y/h.x;let cs=a.v[2].z/h.y;
      s=rayClip(s,q,d,vec3f(sn,cs,0),0.0);
      if(cs!=0.0){s=rayClip(s,q,d,vec3f(sn,-cs,0),0.0);}
    }
  }else{v.amb=1u;return v;}
  if(s.valid==0u||s.hi < -rayEps){return v;}
  if(kind==3u){
    let inner=rayQuad(q,d,vec3f(h.xy,1),a.v[2].x,true);
    if(inner.valid!=0u&&inner.hi>=s.lo-rayEps&&inner.lo<=s.hi+rayEps){
      if(inner.amb!=0u){v.amb=1u;return v;}
      if(inner.lo>s.lo+rayEps){
        var left=s;left.hi=min(s.hi,inner.lo);v=rayConsider(v,left,j);
      }else if(inner.lo > -rayInf && abs(inner.lo-s.lo)<=rayEps){v.amb=1u;}
      if(inner.hi<s.hi-rayEps){
        var right=s;
        if(inner.hi>s.lo){right.lo=inner.hi;right.nlo=-inner.nhi;right.tie=0u;}
        v=rayConsider(v,right,j);
      }else if(inner.hi < rayInf && abs(inner.hi-s.hi)<=rayEps){v.amb=1u;}
      return v;
    }
  }
  return rayConsider(v,s,j);
}
fn rayStatus(code:f32)->RayHit{
  return RayHit(vec4f(code,-1,-1,0),vec4f(0),vec4f(0));
}
fn tracePacketRay(o:vec3f,d:vec3f)->RayHit{
  let mag=length(d);
  if(!(mag>=1e-6&&mag<=512.0)||!all(abs(o)<=vec3f(512))||arrayLength(&parts)==0u){return rayStatus(2);}
  let dir=d/mag;
  var c=RayChoice(rayInf,vec3f(0),0u,0u,0u,0u);
  for(var j=0u;j<arrayLength(&parts);j++){
    c=rayPart(c,parts[j],j,o,dir);
  }
  if(c.amb!=0u||c.tie!=0u){return rayStatus(2);}
  if(c.hit==0u){return rayStatus(0);}
  let a=parts[c.index];let p=o+c.depth*dir;
  return RayHit(vec4f(1,c.depth/mag,f32(c.index),select(0.0,1.0,a.v[2].w==0.0)),
    vec4f(c.normal,0),vec4f(rgb(a,p,c.normal),0));
}
@compute @workgroup_size(64)
fn sampleRay(@builtin(global_invocation_id) id:vec3u){
  if(id.x>=arrayLength(&queries)||id.x>=arrayLength(&results)/3u){return;}
  let q=queries[id.x];let hit=tracePacketRay(q.p.xyz,q.n.xyz);
  results[3u*id.x]=hit.summary;results[3u*id.x+1u]=hit.normal;results[3u*id.x+2u]=hit.color;
}
`;

// A5c: direct analytic frame, same ray kernel as the diagnostic entry.
// A production frame has neither ray/result buffers nor texture COPY_SRC.
export const analyticFrameShader=analyticRayShader+`
struct FrameCamera { origin:vec4f, stepX:vec4f, stepY:vec4f, direction:vec4f }
@group(1) @binding(0) var<uniform> camera:FrameCamera;
@group(1) @binding(1) var frameImage:texture_storage_2d<rgba8unorm,write>;
@compute @workgroup_size(8,8)
fn frame(@builtin(global_invocation_id) id:vec3u){
  if(any(id.xy>=textureDimensions(frameImage))){return;}
  let o=camera.origin.xyz+f32(id.x)*camera.stepX.xyz+f32(id.y)*camera.stepY.xyz;
  let v=tracePacketRay(o,camera.direction.xyz);
  var color=vec3f(18,27,40);
  if(v.summary.x==1.0){color=v.color.xyz;}
  else if(v.summary.x==2.0){color=vec3f(212,156,79);}
  textureStore(frameImage,vec2i(id.xy),vec4f(color/255.0,1.0));
}
@group(0) @binding(3) var displayImage:texture_2d<f32>;
@vertex fn displayVertex(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{
  let p=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));
  return vec4f(p[i],0,1);
}
@fragment fn displayFragment(@builtin(position) p:vec4f)->@location(0) vec4f{
  return textureLoad(displayImage,vec2i(p.xy),0);
}
`;
// A generic shader specialization for the appearance schema, not for any object.
function withMotifShader(shader){
  return shader.replace("struct Part { v: array<vec4f,12> }","struct Part { v: array<vec4f,28> }")
    .replace(/fn rgb\(a:Part,p:vec3f,n:vec3f\)->vec3f\{[\s\S]*?\n\}/,`
fn motifFactor(f:vec4f,q:vec3f,n:vec3f)->f32{
  let k=u32(f.x);
  if(k==0u){return 1.0;}
  if(k==5u){return max(n.z,0.0);}
  let rho=length(q.xy);let gate=min(1.0,rho/0.01);
  if(k==4u){
    if(gate==0.0){return 0.0;}
    return gate*exp(f.w*(cos(f.z*(atan2(q.y,q.x)-f.y))-1.0));
  }
  if(k==3u&&gate==0.0){return 0.0;}
  var x=rho;
  if(k==2u){x=q.z;}
  if(k==3u){x=atan2(abs(q.y),-q.x);}
  let u=(x-f.y)/f.z;let sq=u*u;
  return select(1.0,gate,k==3u)*exp(-0.5*select(sq,sq*sq,f.w==4.0));
}
fn rgb(a:Part,p:vec3f,n:vec3f)->vec3f{
  let q=(p-a.v[3].xyz)/a.v[4].xyz;
  var c=a.v[5].xyz+q.x*a.v[6].xyz+q.y*a.v[7].xyz+q.z*a.v[8].xyz+
    n.x*a.v[9].xyz+n.y*a.v[10].xyz+n.z*a.v[11].xyz;
  for(var j=12u;j<28u;j+=4u){
    if(all(a.v[j].xyz==vec3f(0))){continue;}
    let w=motifFactor(a.v[j+1u],q,n)*motifFactor(a.v[j+2u],q,n)*motifFactor(a.v[j+3u],q,n);
    c+=w*a.v[j].xyz;
  }
  return clamp(c,vec3f(0),vec3f(255));
}`);
}
export const analyticMotifPacketShader=withMotifShader(analyticPacketShader);
export const analyticMotifRayShader=withMotifShader(analyticRayShader);
export const analyticMotifFrameShader=withMotifShader(analyticFrameShader);
export function analyticNavigationShader(code){
  const rules=[
    ["const rayEps:f32=0.00015;","const rayEps:f32=0.0;"],
    ["if(s.amb!=0u||s.hi-s.lo<=rayEps||s.lo<=rayEps||\n    s.tie!=0u||length(s.nlo)<0.5||s.lo>2048.0){\n    v.amb=1u;return v;\n  }","if(s.hi<=s.lo||s.lo<=0.0||length(s.nlo)<0.5||s.lo>2048.0){return v;}"],
    ["if(c.amb!=0u||c.tie!=0u){return rayStatus(2);}","// Macro preview chooses the first regular interval in stable packet order."],
    ["if(inner.amb!=0u){v.amb=1u;return v;}","// A zero-width tangency does not subtract a positive interval."]
  ];
  for(const [from,to] of rules){seatNeed(code.split(from).length===2,"E_ANALYTIC_NAVIGATION_SHADER");code=code.replace(from,to);}
  return code;
}
// A8-B3b.1 numerical WGSL diagnostic. No production gallery path yet.
export const roundedAnalyticRayShader=analyticPacketShader.slice(0,analyticPacketShader.indexOf("@compute"))+`
@group(0) @binding(4) var<storage,read> roundingParts:array<RrData>;
struct RrData { params:vec4f, maskNormal:vec4f }
struct RrValue {
  f:array<f32,6>, grad:array<vec4f,6>, count:u32,
  value:f32, m:f32, maskU:f32, q:vec3f, normal:vec4f
}
struct RrBound { upper:f32, regular:bool }
struct RrSpan { lo:f32, hi:f32, partIndex:u32 }
struct RrHit { code:u32, lo:f32, hi:f32, n:vec3f }
fn rrMax(f:array<f32,6>,n:u32)->f32{
  var v=f;var m=v[0];for(var i=1u;i<n;i++){m=max(m,v[i]);}return m;
}
fn rrTau(f:array<f32,6>,n:u32,w:f32)->f32{
  var v=f;let m=rrMax(f,n);
  var eligibleCount=0u;
  for(var i=0u;i<n;i++){v[i]-=m;if(v[i]>=-w-0.000001){eligibleCount++;}}
  if(eligibleCount==1u){return m-w;}
  for(var i=1u;i<n;i++){
    let x=v[i];var j=i;
    loop{if(j==0u){break;}if(v[j-1u]>=x){break;}v[j]=v[j-1u];j--;}
    v[j]=x;
  }
  var total=0.0;var tau=0.0;
  for(var i=0u;i<n;i++){
    let next=total+v[i];let z=(next-w)/f32(i+1u);
    if(v[i]<=z){break;}total=next;tau=z;
  }
  return m+tau;
}
fn rrEval(a:Part,r:RrData,q:vec3f)->RrValue{
  var v:RrValue;v.q=q;
  let kind=u32(a.v[0].w);let h=a.v[1].xyz;
  if(kind==1u){
    v.count=6u;
    for(var i=0u;i<3u;i++){
      var n=vec3f(0);n[i]=1;
      v.f[2u*i]=q[i]-h[i];v.f[2u*i+1u]=-q[i]-h[i];
      v.grad[2u*i]=vec4f(n,1);v.grad[2u*i+1u]=vec4f(-n,1);
    }
  }else if(kind==2u){
    v.count=3u;let rho=length(q);
    v.f[0]=rho-h.x;v.f[1]=q.z-a.v[1].w;v.f[2]=-q.z-a.v[1].w;
    if(rho>0.0){v.grad[0]=vec4f(q/rho,1);}
    v.grad[1]=vec4f(0,0,1,1);v.grad[2]=vec4f(0,0,-1,1);
  }else{
    let xy=q.xy/h.xy;let rho=length(xy);let k=min(h.x,h.y);
    let sn=a.v[2].y;let cs=a.v[2].z;v.count=select(6u,5u,cs==0.0);
    v.f[0]=k*(rho-1);v.f[1]=k*(a.v[2].x-rho);
    v.f[2]=q.z-h.z;v.f[3]=-q.z-h.z;
    v.f[4]=k*(sn*xy.x+cs*xy.y);v.f[5]=k*(sn*xy.x-cs*xy.y);
    if(rho>0.0){let n=vec3f(k*xy/(rho*h.xy),0);v.grad[0]=vec4f(n,1);v.grad[1]=vec4f(-n,1);}
    v.grad[2]=vec4f(0,0,1,1);v.grad[3]=vec4f(0,0,-1,1);
    v.grad[4]=vec4f(k*sn/h.x,k*cs/h.y,0,1);v.grad[5]=vec4f(k*sn/h.x,-k*cs/h.y,0,1);
  }
  let f0=rrMax(v.f,v.count);let w=r.params.x;
  var hardGrad=vec4f(0);var ties=0u;
  for(var i=0u;i<v.count;i++){if(v.f[i]==f0){hardGrad=v.grad[i];ties++;}}
  let raw=select((dot(q,r.maskNormal.xyz)-r.params.z)/r.params.w,2.0,r.params.y==0.0);
  let u=clamp(raw,0.0,1.0);let m=u*u*(3.0-2.0*u);v.m=m;v.maskU=raw;
  v.value=f0;var gr=hardGrad.xyz;var good=ties==1u&&hardGrad.w==1.0;
  if(w>0.0&&m>0.0){
    var shifted=v.f;
    for(var i=0u;i<v.count;i++){shifted[i]-=f0;}
    let tau=rrTau(shifted,v.count,w);
    var delta=0.0;var squares=0.0;var sg=vec3f(0);var sgGood=true;
    for(var i=0u;i<v.count;i++){
      let weight=max(0.0,(shifted[i]-tau)/w);
      delta+=weight*shifted[i];squares+=weight*weight;
      if(weight>0.0){sg+=weight*v.grad[i].xyz;if(v.grad[i].w==0.0){sgGood=false;}}
    }
    delta+=w*0.5*(1.0-squares);
    v.value=f0+m*delta;
    let dm=select(r.maskNormal.xyz*(6.0*u*(1.0-u)/r.params.w),vec3f(0),r.params.y==0.0);
    gr=(1.0-m)*gr+m*sg+delta*dm;good=sgGood&&(m==1.0||good);
  }
  if(good&&length(gr)>1e-8){v.normal=vec4f(normalize(gr),1);}
  return v;
}
fn rrDerivative(a:Part,r:RrData,dir:vec3f,span:f32,aa:RrValue,zz:RrValue,mm:RrValue,L0:f32,guard:f32)->RrBound{
  var A=aa;var Z=zz;var M=mm;
  let n=M.count;let kind=u32(a.v[0].w);let h=span*0.5;
  let rad=L0*h+guard;var lows:array<f32,6>;var highs:array<f32,6>;var slopes:array<f32,6>;
  for(var i=0u;i<n;i++){
    lows[i]=M.f[i]-rad;highs[i]=M.f[i]+rad;
    var g=Z.grad[i];if(kind==3u&&i==1u){g=A.grad[i];}
    slopes[i]=select(L0,min(L0,dot(g.xyz,dir)+guard),g.w==1.0);
  }
  let maximum=rrMax(lows,n);let w=r.params.x;
  let mu=1.5*guard/r.params.w;
  var mlo=1.0;var mhi=1.0;
  if(r.params.y!=0.0){mlo=max(0.0,min(A.m,Z.m)-mu);mhi=min(1.0,max(A.m,Z.m)+mu);}
  var hardUpper=-1e10;var hardCount=0u;var hardRad=false;
  var softUpper=-1e10;var softRad=false;
  for(var i=0u;i<n;i++){
    let radial=(kind==2u&&i==0u)||(kind==3u&&i<=1u);
    if(highs[i]>=maximum){hardUpper=max(hardUpper,slopes[i]);hardCount++;hardRad=hardRad||radial;}
    if(highs[i]>=maximum-w){softUpper=max(softUpper,slopes[i]);softRad=softRad||radial;}
  }
  if(w>0.0&&mhi>0.0){
    let largest=softUpper;let tau=rrTau(highs,n,w)+guard;
    for(var i=0u;i<n;i++){
      let weight=max(0.0,(lows[i]-tau)/w);
      softUpper+=weight*min(0.0,slopes[i]-largest);
    }
  }else{softUpper=hardUpper;}
  var upper=max((1.0-mlo)*hardUpper+mlo*softUpper,(1.0-mhi)*hardUpper+mhi*softUpper);
  let maskSlope=select(dot(r.maskNormal.xyz,dir)/r.params.w,0.0,r.params.y==0.0);
  if(maskSlope>0.0&&mhi>0.0&&mlo<1.0){upper+=w*0.75*maskSlope;}
  let hardUsed=w==0.0||(r.params.y!=0.0&&min(A.maskU,Z.maskU)<1.0+guard/r.params.w);
  let softUsed=w>0.0&&mhi>0.0;
  let radial=(hardUsed&&hardRad)||(softUsed&&softRad);
  var singular=false;
  if(radial){
    if(kind==2u){singular=length(M.q)<=h+guard;}
    else{singular=length(M.q.xy/a.v[1].xy)<=h*length(dir.xy/a.v[1].xy)+guard;}
  }
  return RrBound(upper+guard,!singular&&(!hardUsed||hardCount==1u));
}
fn rrUnknown()->RrHit{return RrHit(2u,0,0,vec3f(0));}
fn rrSearch(a:Part,r:RrData,o:vec3f,dir:vec3f,span:RrSpan,work:ptr<function,u32>,limit:u32)->RrHit{
  let q0=o-a.v[0].xyz;let kind=u32(a.v[0].w);
  let guard=2e-7*(1.0+max(abs(q0.x),max(abs(q0.y),abs(q0.z)))+span.hi);
  let tol=max(0.0001,8.0*guard);
  if(tol>0.002){return rrUnknown();}
  var L0=1.000002;
  if(kind==3u){L0=max(L0,length(min(a.v[1].x,a.v[1].y)*a.v[2].yz/a.v[1].xy)+0.000002);}
  let maskSlope=select(dot(r.maskNormal.xyz,dir)/r.params.w,0.0,r.params.y==0.0);
  let L=L0+r.params.x*0.75*abs(maskSlope);
  var stack:array<vec2f,25>;var levels:array<u32,25>;var top=1u;
  stack[0]=vec2f(span.lo,span.hi);
  loop{
    if(top==0u){break;}
    top--;var lo=stack[top].x;var hi=stack[top].y;var level=levels[top];
    if((*work)>=limit){return rrUnknown();}
    let mid=(lo+hi)*0.5;let M=rrEval(a,r,q0+mid*dir);(*work)++;
    if(M.value>L*(hi-lo)*0.5+guard){continue;}
    if((*work)+2u>limit){return rrUnknown();}
    var A=rrEval(a,r,q0+lo*dir);var Z=rrEval(a,r,q0+hi*dir);(*work)+=2u;
    if(A.value< -guard){return rrUnknown();}
    let bound=rrDerivative(a,r,dir,hi-lo,A,Z,M,L0,guard);
    if(bound.upper< -1e-6){
      if(Z.value>guard){continue;}
      if(A.value>guard&&Z.value< -guard){
        loop{
          if(hi-lo<=tol){break;}
          if(level>=24u||(*work)>=limit){return rrUnknown();}
          level++;
          let t=(lo+hi)*0.5;let V=rrEval(a,r,q0+t*dir);(*work)++;
          if(V.value>guard){lo=t;A=V;}
          else if(V.value< -guard){hi=t;Z=V;}
          else{
            if((*work)+2u>limit){return rrUnknown();}
            let l=max(lo,t-tol*0.49);let z=min(hi,t+tol*0.49);
            let B=rrEval(a,r,q0+l*dir);let C=rrEval(a,r,q0+z*dir);(*work)+=2u;
            if(B.value<=guard||C.value>= -guard){return rrUnknown();}
            lo=l;hi=z;A=B;Z=C;
          }
        }
        if((*work)>=limit){return rrUnknown();}
        let R=rrEval(a,r,q0+((lo+hi)*0.5)*dir);(*work)++;
        if(R.normal.w==0.0||!rrDerivative(a,r,dir,hi-lo,A,Z,R,L0,guard).regular){return rrUnknown();}
        return RrHit(1u,lo,hi,R.normal.xyz);
      }
    }
    if(level>=24u||hi-lo<=tol||top>23u){return rrUnknown();}
    stack[top]=vec2f(mid,hi);levels[top]=level+1u;top++;
    stack[top]=vec2f(lo,mid);levels[top]=level+1u;top++;
  }
  return RrHit(0u,0,0,vec3f(0));
}
struct RrResult { summary:vec4f, normal:vec4f, color:vec4f, bracket:vec4f }
fn rrStatus(code:u32,work:u32)->RrResult{
  return RrResult(vec4f(f32(code),-1,-1,f32(work)),vec4f(0),vec4f(0),vec4f(0));
}
fn traceRoundedRay(o:vec3f,d:vec3f,limit:u32)->RrResult{
  let n=arrayLength(&parts);let mag=length(d);
  if(!(mag>=1e-6&&mag<=512.0)||!all(abs(o)<=vec3f(512))||n==0u||n>16u||arrayLength(&roundingParts)!=n||limit==0u||limit>256u){return rrStatus(2u,0u);}
  let dir=d/mag;var spans:array<RrSpan,16>;var count=0u;
  for(var i=0u;i<n;i++){
    let a=parts[i];let r=roundingParts[i];let kind=u32(a.v[0].w);
    if(kind<1u||kind>3u||!all(abs(a.v[0].xyz)<=vec3f(64))||
      !all(a.v[1].xyz>=vec3f(.25))||!all(a.v[1].xyz<=vec3f(64))||
      !(r.params.x>=0.0&&r.params.x<=0.5&&r.params.w>0.0)){return rrStatus(2u,0u);}
    let h=vec3f(a.v[1].xy,select(a.v[1].z,a.v[1].w,kind==2u))+vec3f(0.0003);
    let q=o-a.v[0].xyz;var lo=0.0;var hi=2048.0;
    for(var k=0u;k<3u;k++){
      if(abs(dir[k])<1e-12){
        if(abs(q[k])>h[k]+2048.0*abs(dir[k])){lo=1.0;hi=0.0;break;}
      }else{
        let x=(-h[k]-q[k])/dir[k];let y=(h[k]-q[k])/dir[k];
        lo=max(lo,min(x,y));hi=min(hi,max(x,y));
      }
    }
    if(lo>hi){continue;}
    var j=count;
    loop{if(j==0u){break;}if(spans[j-1u].lo<=lo){break;}spans[j]=spans[j-1u];j--;}
    spans[j]=RrSpan(lo,hi,i);count++;
  }
  var work=0u;var best=RrHit(0u,0,0,vec3f(0));var owner=0u;
  for(var i=0u;i<count;i++){
    let span=spans[i];if(best.code==1u&&span.lo>best.hi+0.0003){break;}
    let hit=rrSearch(parts[span.partIndex],roundingParts[span.partIndex],o,dir,span,&work,limit);
    if(hit.code==2u){return rrStatus(2u,work);}
    if(hit.code==0u){continue;}
    if(best.code==0u||hit.hi<best.lo-0.0003){best=hit;owner=span.partIndex;}
    else if(hit.lo<=best.hi+0.0003){return rrStatus(2u,work);}
  }
  if(best.code==0u){return rrStatus(0u,work);}
  let t=(best.lo+best.hi)*0.5;let a=parts[owner];
  return RrResult(vec4f(1,t/mag,f32(owner),f32(work)),vec4f(best.n,select(0.0,1.0,a.v[2].w==0.0)),
    vec4f(rgb(a,o+t*dir,best.n),0),vec4f(best.lo/mag,best.hi/mag,0,0));
}
@compute @workgroup_size(64)
fn sampleRoundedRay(@builtin(global_invocation_id) id:vec3u){
  if(id.x>=arrayLength(&queries)||id.x>=arrayLength(&results)/4u){return;}
  let q=queries[id.x];let limit=select(256u,u32(q.n.w),q.n.w>0.0);let hit=traceRoundedRay(q.p.xyz,q.n.xyz,limit);
  results[4u*id.x]=hit.summary;results[4u*id.x+1u]=hit.normal;
  results[4u*id.x+2u]=hit.color;results[4u*id.x+3u]=hit.bracket;
}
@compute @workgroup_size(64)
fn sampleRoundedPoint(@builtin(global_invocation_id) id:vec3u){
  if(id.x>=arrayLength(&queries)||id.x>=arrayLength(&results)/2u){return;}
  let q=queries[id.x];let j=u32(q.p.w);
  if(j>=arrayLength(&parts)||j>=arrayLength(&roundingParts)){return;}
  let a=parts[j];let v=rrEval(a,roundingParts[j],q.p.xyz-a.v[0].xyz);
  results[2u*id.x]=vec4f(v.value,v.m,0,0);results[2u*id.x+1u]=v.normal;
}
`;
export const roundedMotifRayShader=withMotifShader(roundedAnalyticRayShader);
// A8-C2b.1: checked specialization of the established rounded ray kernel.
function withReliefShader(code){
  const replace=(from,to)=>{
    seatNeed(code.split(from).length===2,"E_RELIEF_SHADER_CONTRACT");
    code=code.replace(from,to);
  };
  replace("struct RrValue {",`
// Three vec4u are exactly the 12 mixed words of compileReliefAnalyticPacket.
struct RnProfile { a:vec4u, b:vec4u, seeds:vec4u }
@group(0) @binding(5) var<storage,read> reliefParts:array<RnProfile>;
fn rnValid(h:RnProfile)->bool{
  let a=bitcast<vec4f>(h.a);let b=bitcast<vec4f>(h.b);
  if(!all(abs(a.xyz)<=vec3f(64))||!(a.w>=.25&&a.w<=64.0)||
    !(b.x>=1.0&&b.x<=8.0&&b.y>=0.0&&b.y<=.125&&b.z>0.0&&b.z<=.25)||h.b.w>4u){return false;}
  var seeds=h.seeds;
  for(var i=h.b.w;i<4u;i++){if(seeds[i]!=0u){return false;}}
  return true;
}
fn rnHash(cell:vec3i,seed:u32)->u32{
  let c=bitcast<vec3u>(cell);
  var v=seed^(c.x*0x9e3779b9u)^(c.y*0x85ebca6bu)^(c.z*0xc2b2ae35u);
  v=(v^(v>>16u))*0x7feb352du;v=(v^(v>>15u))*0x846ca68bu;return v^(v>>16u);
}
fn rnNoise(p:vec3f,seed:u32)->vec4f{
  let cell=vec3i(floor(p));let t=p-vec3f(cell);
  let u=t*t*(3.0-2.0*t);let du=6.0*t*(1.0-t);
  var v=0.0;var g=vec3f(0);
  for(var k=0u;k<8u;k++){
    let bits=vec3u(k&1u,(k>>1u)&1u,(k>>2u)&1u);
    let positive=bits==vec3u(1);
    let w=select(vec3f(1)-u,u,positive);let dw=select(-du,du,positive);
    let x=2.0*f32(rnHash(cell+vec3i(bits),seed)>>8u)/16777215.0-1.0;
    v+=x*w.x*w.y*w.z;
    g+=x*vec3f(dw.x*w.y*w.z,w.x*dw.y*w.z,w.x*w.y*dw.z);
  }
  return vec4f(g,v);
}
fn rnEval(q:vec3f,h:RnProfile,base:f32,mask:f32,cutoff:f32)->vec4f{
  let a=bitcast<vec4f>(h.a);let b=bitcast<vec4f>(h.b);
  var amp=b.y;var f=b.x/a.w;var v=vec4f(0);var seeds=h.seeds;
  for(var k=0u;k<h.b.w;k++){
    // Same tail rule as CPU; extra positive margin covers float32 arithmetic.
    let upper=v.w+amp/(1.0-b.z)*1.00001+0.0000001;
    if(base-mask*upper>cutoff){return vec4f(v.xyz,upper);}
    if(amp!=0.0){let n=rnNoise((q-a.xyz)*f,seeds[k]);v+=amp*vec4f(f*n.xyz,n.w);}
    amp*=b.z;f*=2.0;
  }
  return v;
}
// A, directional D, Hessian H, isotropic Lipschitz bound.
fn rnBounds(h:RnProfile,dir:vec3f)->vec4f{
  let a=bitcast<vec4f>(h.a);let b=bitcast<vec4f>(h.b);
  var amp=b.y;var f=b.x/a.w;var v=vec4f(0);
  let d=3.0*dot(abs(dir),vec3f(1));
  for(var k=0u;k<h.b.w;k++){
    v+=vec4f(amp,d*amp*f,30.0*amp*f*f,5.196153*amp*f);
    amp*=b.z;f*=2.0;
  }
  return v*1.00001;
}
struct RrValue {`);
  replace("q:vec3f, normal:vec4f","q:vec3f, normal:vec4f, noise:vec4f");
  replace("fn rrEval(a:Part,r:RrData,q:vec3f)","fn rrEvalBounded(a:Part,r:RrData,q:vec3f,hp:RnProfile,cutoff:f32)");
  replace("  if(good&&length(gr)>1e-8)",`  v.noise=rnEval(q,hp,v.value,m,cutoff);
  if(m>0.0){
    let dm=select(r.maskNormal.xyz*(6.0*u*(1.0-u)/r.params.w),vec3f(0),r.params.y==0.0);
    v.value-=m*v.noise.w;gr-=m*v.noise.xyz+v.noise.w*dm;
  }
  if(good&&length(gr)>1e-8)`);
  replace("fn rrDerivative(",`fn rrEval(a:Part,r:RrData,q:vec3f,hp:RnProfile)->RrValue{
    return rrEvalBounded(a,r,q,hp,1e30);
  }
  fn rrDerivative(`);
  replace("mm:RrValue,L0:f32,guard:f32)","mm:RrValue,L0:f32,guard:f32,nb:vec4f,coordinateGuard:f32)");
  replace("  let hardUsed=w==0.0",`  if(nb.x>0.0&&mhi>0.0){
    let slopeError=nb.z*coordinateGuard+guard*(1.0+nb.y);
    let lower=max(-nb.y,dot(M.noise.xyz,dir)-nb.z*h-slopeError);
    upper+=max(-mlo*lower,-mhi*lower);
    if(mlo<1.0){upper+=min(nb.x,abs(M.noise.w)+nb.y*h+guard)*1.5*abs(maskSlope);}
  }
  let hardUsed=w==0.0`);
  replace("work:ptr<function,u32>,limit:u32)","work:ptr<function,u32>,limit:u32,hp:RnProfile)");
  replace("  let guard=2e-7*(1.0+max(abs(q0.x),max(abs(q0.y),abs(q0.z)))+span.hi);",`  let nb=rnBounds(hp,dir);
  let anchor=bitcast<vec4f>(hp.a).xyz;
  let coordinateGuard=4e-7*(1.0+length(q0)+span.hi+length(anchor));
  // Add independent numerical contributions rather than taking their maximum.
  let guard=2e-7*(1.0+max(abs(q0.x),max(abs(q0.y),abs(q0.z)))+span.hi)+coordinateGuard*nb.w+2e-7*nb.x;`);
  replace("  let L=L0+r.params.x*0.75*abs(maskSlope);","  let L=L0+nb.y+(r.params.x*0.5+nb.x)*1.5*abs(maskSlope);");
  replace("rrEval(a,r,q0+mid*dir)","rrEvalBounded(a,r,q0+mid*dir,hp,L*(hi-lo)*0.5+guard)");
  for(const arg of ["lo","hi","t","l","z","((lo+hi)*0.5)"]){
    replace("rrEval(a,r,q0+"+arg+"*dir)","rrEval(a,r,q0+"+arg+"*dir,hp)");
  }
  replace("rrDerivative(a,r,dir,hi-lo,A,Z,M,L0,guard)","rrDerivative(a,r,dir,hi-lo,A,Z,M,L0,guard,nb,coordinateGuard)");
  replace("    if(bound.upper< -1e-6){",`    // The reverse derivative bounds the negative forward derivative.
    // Endpoints and midpoint therefore provide certified positive half spans.
    if(A.value>guard&&Z.value>guard){
      let reverse=rrDerivative(a,r,-dir,hi-lo,Z,A,M,L0,guard,nb,coordinateGuard);
      let h=(hi-lo)*0.5;
      if(M.value>max(0.0,max(bound.upper,reverse.upper))*h+guard||
        (A.value>max(0.0,reverse.upper)*h+guard&&Z.value>max(0.0,bound.upper)*h+guard)){continue;}
    }
    if(bound.upper< -1e-6){`);
  replace("rrDerivative(a,r,dir,hi-lo,A,Z,R,L0,guard)","rrDerivative(a,r,dir,hi-lo,A,Z,R,L0,guard,nb,coordinateGuard)");
  replace("arrayLength(&roundingParts)!=n||limit","arrayLength(&roundingParts)!=n||arrayLength(&reliefParts)!=n||limit");
  replace("    let h=vec3f(a.v[1].xy,select(a.v[1].z,a.v[1].w,kind==2u))+vec3f(0.0003);",`    let hp=reliefParts[i];if(!rnValid(hp)){return rrStatus(2u,0u);}
    let amplitude=rnBounds(hp,dir).x;
    let xy=select(vec2f(amplitude),a.v[1].xy*(amplitude/min(a.v[1].x,a.v[1].y)),kind==3u);
    let h=vec3f(a.v[1].xy+xy,select(a.v[1].z,a.v[1].w,kind==2u)+amplitude)+vec3f(0.0003);`);
  replace("o,dir,span,&work,limit)","o,dir,span,&work,limit,reliefParts[span.partIndex])");
  replace("  let a=parts[j];let v=rrEval(a,roundingParts[j],q.p.xyz-a.v[0].xyz);",`  if(j>=arrayLength(&reliefParts)){return;}
  let hp=reliefParts[j];if(!rnValid(hp)||!all(abs(q.p.xyz)<=vec3f(512))){results[2u*id.x]=vec4f(1e30);return;}
  let a=parts[j];let v=rrEval(a,roundingParts[j],q.p.xyz-a.v[0].xyz,hp);`);
  return code;
}
// A8-D: two full endpoint values from the previous visited interval.
// Scoped to one rrSearch invocation (one primitive, ray and relief profile).
// A bounded midpoint may be only a prefix bound, so it is NEVER cached.
export function reliefEndpointReuseShader(code,enabled=true){
  const changes=[
    ["  stack[0]=vec2f(span.lo,span.hi);",
     "  stack[0]=vec2f(span.lo,span.hi);\n  var cachedLo=-1.0;var cachedHi=-1.0;\n  var cachedA:RrValue;var cachedZ:RrValue;"],
    ["    if((*work)+2u>limit){return rrUnknown();}\n    var A=rrEval(a,r,q0+lo*dir,hp);var Z=rrEval(a,r,q0+hi*dir,hp);(*work)+=2u;",
     `    var A:RrValue;var Z:RrValue;
    if(lo==cachedLo){A=cachedA;}
    else if(lo==cachedHi){A=cachedZ;}
    else{
      if((*work)>=limit){return rrUnknown();}
      A=rrEval(a,r,q0+lo*dir,hp);(*work)++;
    }
    if(hi==cachedLo){Z=cachedA;}
    else if(hi==cachedHi){Z=cachedZ;}
    else{
      if((*work)>=limit){return rrUnknown();}
      Z=rrEval(a,r,q0+hi*dir,hp);(*work)++;
    }
    cachedLo=lo;cachedHi=hi;cachedA=A;cachedZ=Z;`]
  ];
  for(const [old,next] of changes){
    const from=enabled?old:next,to=enabled?next:old;
    seatNeed(code.split(from).length===2,"E_ANALYTIC_ENDPOINT_SHADER");
    code=code.replace(from,to);
  }
  return code;
}
export const reliefAnalyticRayShader=reliefEndpointReuseShader(withReliefShader(roundedAnalyticRayShader));
export const reliefMotifRayShader=reliefEndpointReuseShader(withReliefShader(roundedMotifRayShader));

// Reuse the exact diagnostic ray kernel and the common frame/present entry.
export const roundedAnalyticFrameShader=roundedAnalyticRayShader+
  analyticFrameShader.slice(analyticFrameShader.indexOf("struct FrameCamera"))
    .replace("tracePacketRay(o,camera.direction.xyz)","traceRoundedRay(o,camera.direction.xyz,256u)");
export const roundedMotifFrameShader=withMotifShader(roundedAnalyticFrameShader);
// C2b.2a: frame/present uses exactly the same relief ray kernel as the diagnostic.
// No gallery admission or model change in this slice.
// Presentation-only neutral lighting; the raw ray RGB and provenance remain unchanged.
export function reliefPreviewRGB(rgb,n,inferred){
  if(!inferred)return rgb;
  const shade=.5+.5*Math.max(0,Math.min(1,(n[0]+n[1]+2*n[2])/Math.sqrt(6)));
  return Array.from(rgb,x=>x*shade);
}
const reliefFrameEntry=roundedAnalyticFrameShader.slice(roundedAnalyticFrameShader.indexOf("struct FrameCamera"))
  .replace("if(v.summary.x==1.0){color=v.color.xyz;}",`if(v.summary.x==1.0){
    color=v.color.xyz;
    if(v.normal.w==1.0){
      let shade=0.5+0.5*clamp(dot(v.normal.xyz,vec3f(1,1,2))/sqrt(6.0),0.0,1.0);
      color*=shade;
    }
  }`);
export const reliefAnalyticFrameShader=reliefAnalyticRayShader+reliefFrameEntry;
export const reliefMotifFrameShader=reliefMotifRayShader+reliefFrameEntry;
// The extended packet has four vec4u; the first 12 words remain identical.
// Keep the original kernel and 12-word shader for v1.
export function extendedReliefShader(code){
  const rules=[
    ["struct RnProfile { a:vec4u, b:vec4u, seeds:vec4u }",
     "struct RnProfile { a:vec4u, b:vec4u, seeds:vec4u, extra:vec4u }\nfn rnSeed(h:RnProfile,k:u32)->u32{if(k<4u){return h.seeds[k];}return h.extra[k-4u];}"],
    ["||h.b.w>4u){return false;}","||h.b.w>6u||(h.b.w>4u&&b.x/a.w>8.0)){return false;}"],
    ["  var seeds=h.seeds;\n  for(var i=h.b.w;i<4u;i++){if(seeds[i]!=0u){return false;}}",
     "  for(var i=h.b.w;i<8u;i++){if(rnSeed(h,i)!=0u){return false;}}"],
    ["var v=vec4f(0);var seeds=h.seeds;","var v=vec4f(0);"],
    ["rnNoise((q-a.xyz)*f,seeds[k])","rnNoise((q-a.xyz)*f,rnSeed(h,k))"]
  ];
  for(const [from,to] of rules){seatNeed(code.split(from).length===2,"E_ANALYTIC_EXTENDED_SHADER");code=code.replace(from,to);}
  return code;
}
// Preserve status separately from color in the internal render texture. The
// final canvas is opaque; unresolved amber remains visible after recovery.
export function reliefRecoveryShader(code){
  const from="vec4f(color/255.0,1.0)",display="return textureLoad(displayImage,vec2i(p.xy),0);";
  seatNeed(code.split(from).length===2&&code.split(display).length===2,"E_ANALYTIC_RECOVERY_SHADER");
  return code.replace(from,"vec4f(color/255.0,select(select(64.0/255.0,1.0,v.summary.x==1.0),0.0,v.summary.x==2.0))")
    .replace(display,"return vec4f(textureLoad(displayImage,vec2i(p.xy),0).rgb,1.0);");
}
export function reliefInteractiveShader(code){
  const before="if(any(id.xy>=textureDimensions(frameImage))){return;}\n  let o=camera.origin.xyz+f32(id.x)*camera.stepX.xyz+f32(id.y)*camera.stepY.xyz;";
  const after="textureStore(frameImage,vec2i(id.xy),vec4f(color/255.0,select(select(64.0/255.0,1.0,v.summary.x==1.0),0.0,v.summary.x==2.0)));";
  seatNeed(code.split(before).length===2&&code.split(after).length===2,"E_ANALYTIC_INTERACTIVE_SHADER");
  return code.replace(before,`let stride=max(1u,u32(camera.origin.w));
  let p=id.xy*stride+vec2u(0,u32(camera.stepX.w));
  let size=textureDimensions(frameImage);
  if(any(p>=size)){return;}
  let q=min(vec2f(p)+vec2f(f32(stride-1u)*0.5),vec2f(size-vec2u(1)));
  let o=camera.origin.xyz+q.x*camera.stepX.xyz+q.y*camera.stepY.xyz;`)
    .replace(after,`let status=select(select(64.0/255.0,1.0,v.summary.x==1.0),0.0,v.summary.x==2.0);
  for(var y=0u;y<stride;y++){for(var x=0u;x<stride;x++){
    let dst=p+vec2u(x,y);
    if(all(dst<size)){textureStore(frameImage,vec2i(dst),vec4f(color/255.0,status));}
  }}`);
}
export function recoverReliefPixels(packet,pixels,rowBytes,width,height,params,limit=8192,subpixelLimit=2048,edgeLimit=0){
  const it=reliefRecoverySteps(packet,pixels,rowBytes,width,height,params,limit,subpixelLimit,edgeLimit,false);
  let next;do{next=it.next();}while(!next.done);return next.value;
}
// Cooperative final refinement: center, unresolved footprints and explicit
// silhouettes are bounded by the actual frame, not a raster-order prefix.
export async function refineReliefPixels(packet,pixels,rowBytes,width,height,params,{cancelled=()=>false,yieldTask=()=>new Promise(resolve=>setTimeout(resolve,0)),clock=()=>performance.now(),sliceMs=8}={}){
  const it=reliefRecoverySteps(packet,pixels,rowBytes,width,height,params,width*height,width*height,width*height,true);
  let start=clock(),next;
  while(true){
    if(cancelled()){it.return();return null;}
    next=it.next();if(next.done)return next.value;
    if(clock()-start>=sliceMs){await yieldTask();start=clock();}
  }
}
function* reliefRecoverySteps(packet,pixels,rowBytes,width,height,params,limit,subpixelLimit,edgeLimit,complete){
  seatNeed(pixels instanceof Uint8Array&&Number.isInteger(width)&&width>0&&width<=840&&
    Number.isInteger(height)&&height>0&&height<=630&&Number.isInteger(rowBytes)&&rowBytes>=width*4&&
    pixels.length===rowBytes*height&&params instanceof Float32Array&&params.length===16&&
    params.every(Number.isFinite)&&Number.isInteger(limit)&&limit>=0&&limit<=(complete?width*height:8192)&&
    Number.isInteger(subpixelLimit)&&subpixelLimit>=0&&subpixelLimit<=(complete?width*height:2048)&&
    Number.isInteger(edgeLimit)&&edgeLimit>=0&&edgeLimit<=(complete?width*height:1024),"E_ANALYTIC_RECOVERY");
  const f=Math.fround,d=Array.from(params.subarray(12,15)),clamp=new Uint8ClampedArray(3);
  const trace=prepareReliefParallelTracer(packet,d);
  const counts={initial:0,retried:0,resolved:0,hit:0,miss:0,subpixelRetried:0,subpixelRays:0,sampled:0,mixed:0,remaining:0,edgeRetried:0,edgeRays:0,edgeSampled:0,edgeMixed:0};
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    if((x&63)===0)yield;
    const i=y*rowBytes+x*4;
    if(pixels[i+3]!==0)continue;
    counts.initial++;
    if(counts.retried>=limit)continue;
    counts.retried++;yield;
    const o=[0,1,2].map(j=>f(f(params[j]+f(x*params[4+j]))+f(y*params[8+j])));
    const v=trace(o);
    if(v.status==="UNRESOLVED")continue;
    clamp.set(v.status==="HIT"?reliefPreviewRGB(v.rgb,v.n,v.inferred):[18,27,40]);
    pixels.set(clamp,i);pixels[i+3]=v.status==="HIT"?255:64;counts.resolved++;counts[v.status==="HIT"?"hit":"miss"]++;
  }
  // A second pass integrates the pixel footprint. It does NOT certify the
  // central ray. All four subrays must resolve; mixed coverage is averaged
  // in linear light rather than voting for a surface or painting a neighbor.
  // Alpha 128 marks a sampled display estimate; alpha 255 is a resolved
  // HIT center; alpha 64 is a resolved MISS; alpha 0 is still unknown.
  // The final canvas remains opaque.
  const toLinear=v=>{const c=v/255;return c<=.04045?c/12.92:Math.pow((c+.055)/1.055,2.4)};
  const toRgb=v=>255*(v<=.0031308?12.92*v:1.055*Math.pow(v,1/2.4)-.055);
  function* sampleFootprint(x,y,n=2){
    const sum=[0,0,0];let hits=0,allResolved=true;
    for(let j=0;j<n;j++){
      if(complete)yield;
      const dy=(j+.5)/n-.5;
      for(let i=0;i<n;i++){
        const dx=(i+.5)/n-.5;
        const o=[0,1,2].map(k=>params[k]+(x+dx)*params[4+k]+(y+dy)*params[8+k]);
        const v=trace(o);
        if(v.status==="UNRESOLVED"){allResolved=false;continue;}
        const rgb=v.status==="HIT"?reliefPreviewRGB(v.rgb,v.n,v.inferred):[18,27,40];
        if(v.status==="HIT")hits++;
        for(let k=0;k<3;k++)sum[k]+=toLinear(rgb[k]);
      }
    }
    return allResolved?{rgb:sum.map(v=>toRgb(v/(n*n))),mixed:hits>0&&hits<n*n}:null;
  }
  let visited=0;
  outer:for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    if((x&63)===0)yield;
    const i=y*rowBytes+x*4;
    if(pixels[i+3]!==0)continue;
    if(visited++>=counts.retried-counts.resolved||counts.subpixelRetried>=subpixelLimit)break outer;
    counts.subpixelRetried++;counts.subpixelRays+=4;yield;
    const sampled=yield* sampleFootprint(x,y);if(!sampled)continue;
    clamp.set(sampled.rgb);pixels.set(clamp,i);pixels[i+3]=128;
    counts.sampled++;if(sampled.mixed)counts.mixed++;
  }
  // Snapshot resolved statuses before edge sampling, so the chosen pixels
  // are independent of changes made by earlier edge samples. No RGB heuristic.
  if(edgeLimit){
    const status=new Uint8Array(width*height);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++)status[y*width+x]=pixels[y*rowBytes+x*4+3];
    edge:for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      if((x&63)===0)yield;
      if(counts.edgeRetried>=edgeLimit)break edge;
      const a=status[y*width+x];if(a!==64&&a!==255)continue;
      const other=a===64?255:64;
      if(!(x>0&&status[y*width+x-1]===other||x+1<width&&status[y*width+x+1]===other||
        y>0&&status[(y-1)*width+x]===other||y+1<height&&status[(y+1)*width+x]===other))continue;
      // Settled silhouettes use 4×4; the bounded synchronous preview stays 2×2.
      const n=complete?4:2;
      counts.edgeRetried++;counts.edgeRays+=n*n;yield;
      const sampled=yield* sampleFootprint(x,y,n);if(!sampled)continue;
      const i=y*rowBytes+x*4;clamp.set(sampled.rgb);pixels.set(clamp,i);pixels[i+3]=128;
      counts.edgeSampled++;if(sampled.mixed)counts.edgeMixed++;
    }
  }
  counts.remaining=counts.initial-counts.resolved-counts.sampled;
  return counts;
}
function activeRounding(packet){
  return packet.rounding instanceof Float32Array&&packet.rounding.some((v,i)=>i%8===0&&v>0);
}
export function analyticGpuCamera(packet,{yaw,pitch,zoom,pan=[0,0,0],width,height}){
  const base=packet?.rounded?.geometry??packet?.geometry??packet,data=base?.data,stride=packetStride(base);
  if(!(data instanceof Float32Array)||!data.length||!validStride(stride)||data.length%stride||
    ![yaw,pitch,zoom,...pan].every(Number.isFinite)||Math.abs(yaw)>1e6||Math.abs(pitch)>1.5||
    zoom<.3||zoom>100||pan.length!==3||pan.some(v=>Math.abs(v)>64)||
    ![width,height].every(x=>Number.isInteger(x)&&x>=1&&x<=2048)||width/height>4||height/width>4)
    throw Error("E_ANALYTIC_GPU_CAMERA");
  const shapes=[];
  for(let k=0;k<data.length;k+=stride){
    const center=Array.from(data.subarray(k,k+3)),half=Array.from(data.subarray(k+4,k+7));
    if(!center.every(x=>Number.isFinite(x)&&Math.abs(x)<=64)||
      !half.every(x=>Number.isFinite(x)&&x>=.25&&x<=64)||![1,2,3].includes(data[k+3]))
      throw Error("E_ANALYTIC_GPU_CAMERA");
    shapes.push({kind:"box",center,half});
  }
  // The conservative sphere AABB uses its full radius, exactly as surfaceCamera.
  const camera=surfaceCamera(packet?.reliefData?analyticPacketFit(packet):{shapes},yaw,pitch,zoom,width,height,pan);
  const a=camera(0,0),x=camera(1,0),y=camera(0,1);
  const dx=x.o.map((v,i)=>v-a.o[i]),dy=y.o.map((v,i)=>v-a.o[i]);
  for(const px of [0,width-1])for(const py of [0,height-1])
    if(camera(px,py).o.some(v=>Math.abs(v)>511.99))throw Error("E_ANALYTIC_GPU_CAMERA_DOMAIN");
  return new Float32Array([...a.o,0,...dx,0,...dy,0,...a.d,0]);
}
export async function createAnalyticGalleryGpu(canvas,packet,onLoss,viewport=null){
  // Freeze the model snapshot for this GPU session.
  const rounded=packet.rounded??packet,base=rounded.geometry??rounded,stride=packetStride(base);
  const snapshot={data:base.data.slice(),stride,ids:base.ids.slice()};
  seatNeed(validStride(stride),"E_ANALYTIC_SUBSET");
  const hasRelief=packet.rounded!==undefined;
  if(rounded.geometry)seatNeed(rounded.rounding instanceof Float32Array&&rounded.rounding.length===base.data.length/stride*8,"E_ANALYTIC_SUBSET");
  const reliefStride=hasRelief?reliefWordStride(packet.reliefData,base.ids.length):0;
  if(hasRelief){
    seatNeed(reliefStride>0,"E_ANALYTIC_SUBSET");
    base.ids.forEach((_,i)=>unpackRelief(packet.reliefData,i,reliefStride));
  }
  const relief=hasRelief?packet.reliefData.slice():null;
  const rounding=hasRelief||activeRounding(rounded)?rounded.rounding.slice():null;
  const motif=stride===analyticMotifPartFloats;
  const shader=hasRelief?(reliefStride===extendedReliefWords?extendedReliefShader(motif?reliefMotifFrameShader:reliefAnalyticFrameShader):(motif?reliefMotifFrameShader:reliefAnalyticFrameShader)):
    rounding?(motif?roundedMotifFrameShader:roundedAnalyticFrameShader):(motif?analyticMotifFrameShader:analyticFrameShader);
  const cameraPacket=hasRelief?{rounded:{geometry:snapshot,rounding},reliefData:relief}:snapshot;
  return createGalleryGpu(canvas,hasRelief?reliefInteractiveShader(reliefRecoveryShader(shader)):shader,camera=>analyticGpuCamera(cameraPacket,camera),onLoss,snapshot.data,3,rounding,relief,viewport,hasRelief?(pixels,rowBytes,width,height,params,cancelled)=>refineReliefPixels(cameraPacket,pixels,rowBytes,width,height,params,{cancelled}):null,hasRelief?analyticNavigationShader(motif?analyticMotifFrameShader:analyticFrameShader):null);
}

// A6: admit exact bytes before publishing a model into the session registry.
// This is a bounded analytic subset, not admission of arbitrary FGM programs.
export const analyticBundleLimit=65536;
export function analyticPacketFit(packet){
  const base=packet.rounded?.geometry??packet.geometry??packet,data=base.data,shapes=[],stride=packetStride(base);
  seatNeed(validStride(stride)&&data.length%stride===0,"E_ANALYTIC_SUBSET");
  for(let k=0;k<data.length;k+=stride){
    const half=Array.from(data.subarray(k+4,k+7));
    if(packet.reliefData){
      const {A}=reliefBounds(unpackRelief(packet.reliefData,k/stride,reliefWordStride(packet.reliefData,base.ids.length)),[1,0,0]);
      const kind=data[k+3],m=Math.min(half[0],half[1]);
      for(let i=0;i<3;i++)half[i]+=kind===3&&i<2?half[i]*A/m:A;
    }
    shapes.push({kind:"box",center:Array.from(data.subarray(k,k+3)),half});
  }
  return {shapes};
}
export async function admitAnalyticBundle(text){
  seatNeed(typeof text==="string"&&encoder.encode(text).byteLength<=analyticBundleLimit,"E_ANALYTIC_BUNDLE_SIZE");
  const packet=await compileAnalyticFields(text,"viewer");
  // Admission includes camera feasibility at the default view, not all navigation.
  analyticGpuCamera(packet,{yaw:Math.PI/4,pitch:Math.asin(1/Math.sqrt(3)),zoom:1,width:280,height:210});
  return {text,digest:await sha256(text),packet,fit:analyticPacketFit(packet)};
}
export async function readAnalyticBundleBytes(bytes){
  seatNeed(bytes instanceof Uint8Array&&bytes.byteLength<=analyticBundleLimit,"E_ANALYTIC_BUNDLE_SIZE");
  let text;try{text=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes)}catch{throw Error("E_ANALYTIC_BUNDLE_UTF8")}
  return admitAnalyticBundle(text);
}
export function renderAnalyticPacket(packet,yaw,pitch,zoom,w=280,h=210,pan=[0,0,0]){
  seatNeed(Number.isInteger(w)&&Number.isInteger(h)&&w>=1&&h>=1&&w<=840&&h<=630&&zoom>=.3&&zoom<=100,"E_ANALYTIC_VIEW");
  const camera=surfaceCamera(analyticPacketFit(packet),yaw,pitch,zoom,w,h,pan);
  const relief=packet.rounded!==undefined,rounded=activeRounding(packet),base=packet.geometry??packet;
  const data=new Uint8ClampedArray(w*h*4),counts={HIT:0,MISS:0,UNRESOLVED:0,inferred:0};
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const {o,d}=camera(x,y),hit=relief?traceReliefAnalyticPacket(packet,o,d):rounded?traceRoundedAnalyticPacket(packet,o,d):traceAnalyticPacket(base,o,d);
    counts[hit.status]++;if(hit.inferred)counts.inferred++;
    const rgb=hit.status==="HIT"&&relief?reliefPreviewRGB(hit.rgb,hit.n,hit.inferred):hit.rgb;
    data.set([...(rgb??(hit.status==="MISS"?[18,27,40]:[212,156,79])),255],4*(y*w+x));
  }
  return {data,counts,width:w,height:h};
}
export function paintAnalyticPacket(ctx,packet,yaw,pitch,zoom,pan){
  const f=renderAnalyticPacket(packet,yaw,pitch,zoom,280,210,pan);
  const raster=document.createElement("canvas");raster.width=f.width;raster.height=f.height;
  const rc=raster.getContext("2d"),im=rc.createImageData(f.width,f.height);im.data.set(f.data);rc.putImageData(im,0,0);
  ctx.imageSmoothingEnabled=false;ctx.drawImage(raster,0,0,ctx.canvas.width,ctx.canvas.height);
  return f.counts;
}

// A7a: a bounded, camera-independent construction rule, expanded before import.
// The input recipe is data, never executable code. Every generated part is
// explicitly inferred; it does not acquire the observation claims of its template.
export async function expandAnalyticDetail(baseText,recipeText){
  const code="E_ANALYTIC_DETAIL",need=v=>seatNeed(v,code),fields=(v,k)=>seatFields(v,k,code);
  const base=await admitAnalyticBundle(baseText),rule=seatReadCanonical(recipeText,code);
  need(!base.packet.geometry&&!base.packet.rounded); // scaling of rounded/relief resources is a separate contract
  fields(rule,["format","parent","template","namespace","origin","scale","depth","children","region"]);
  need(rule.format==="fgm-analytic-detail/1"&&rule.parent===base.digest&&identifier(rule.template)&&
    typeof rule.namespace==="string"&&/^[a-z][a-z0-9_]{0,11}$/.test(rule.namespace));
  const coord=v=>Number.isFinite(v)&&Math.abs(v)<=64,vec=v=>seatVector(v,coord);
  need(vec(rule.origin)&&Number.isFinite(rule.scale)&&rule.scale>0&&rule.scale<=4&&
    Number.isInteger(rule.depth)&&rule.depth>=0&&rule.depth<=3&&Array.isArray(rule.children)&&
    rule.children.length<=4&&(rule.depth===0?rule.children.length===0:rule.children.length>=1));
  fields(rule.region,["lo","hi"]);
  need(vec(rule.region.lo)&&vec(rule.region.hi)&&rule.region.lo.every((x,i)=>x<rule.region.hi[i]));
  for(const child of rule.children){
    fields(child,["offset","ratio"]);
    need(vec(child.offset)&&Number.isFinite(child.ratio)&&child.ratio>0&&child.ratio<1);
  }
  const b=JSON.parse(baseText),pkg=JSON.parse(b.package),appearance=JSON.parse(b.appearance);
  const template=pkg.model.contributions.find(c=>c.id===rule.template);
  need(template);
  let count=0,n=1;
  for(let k=0;k<=rule.depth;k++){count+=n;n*=rule.children.length;}
  need(pkg.model.contributions.length+count<=16);
  const used=new Set(pkg.model.contributions.map(c=>c.id)),instances=[];
  const clone=v=>JSON.parse(JSON.stringify(v));
  function visit(path,center,scale,depth){
    const id=rule.namespace+"_"+path;
    need(identifier(id)&&!used.has(id)&&vec(center)&&Number.isFinite(scale)&&scale>0);
    used.add(id);
    instances.push({id,center,scale,depth});
    if(depth===rule.depth)return;
    for(let i=0;i<rule.children.length;i++){
      const child=rule.children[i];
      visit(path+"_"+i,center.map((x,j)=>x+scale*child.offset[j]),scale*child.ratio,depth+1);
    }
  }
  visit("r",rule.origin.slice(),rule.scale,0);
  need(instances.length===count);
  for(const instance of instances){
    const {id,center,scale}=instance,c=clone(template);
    c.id=id;
    const program=c.field.program,nodes=new Map(program.nodes.map(n=>[n.id,n]));
    const root=nodes.get(program.root);
    let half;
    if(root.op==="volume"){
      // A new local resource, with content-addressed deduplication of bytes.
      const desc=pkg.model.volumes[root.source],resource=JSON.parse(b.resources[desc.sha256]);
      half=resource.half.map(v=>v*scale);
      resource.center=center.slice();resource.half=half;
      const text=seatCanonical(resource),digest=await sha256(text),name=id+"_v";
      need(identifier(name)&&!Object.hasOwn(pkg.model.volumes,name));
      pkg.model.volumes[name]={format:desc.format,sha256:digest};
      b.resources[digest]=text;root.source=name;
    }else{
      // The exact source graph has already passed the bounded analytic compiler.
      // Similarity of the primitive, not a reconstruction from the f32 packet.
      nodes.get(root.offset).value=center.slice();
      const shape=nodes.get(root.field);
      if(shape.op==="box"){
        const size=nodes.get(shape.halfSize);
        half=size.value.map(v=>v*scale);size.value=half;
      }else{
        const sphere=nodes.get(shape.left),slab=nodes.get(shape.right);
        const radius=nodes.get(sphere.radius),size=nodes.get(slab.halfSize);
        radius.value*=scale;size.value=size.value.map(v=>v*scale);
        half=[radius.value,radius.value,radius.value];
      }
    }
    need(seatVector(half,v=>Number.isFinite(v)&&v>=.25&&v<=64));
    // The full sphere AABB is conservative for its clipped body.
    need(center.every((v,i)=>v-half[i]>=rule.region.lo[i]&&v+half[i]<=rule.region.hi[i]));
    pkg.model.contributions.push(c);
    appearance.parts[id]={center:center.slice(),scale:half.slice(),coefficients:null,...(appearance.version===2?{motifs:[]}:{})};
  }
  pkg.model.contributions.sort((a,b)=>a.id<b.id?-1:1);
  const recipe=await sha256(recipeText);
  pkg.generation={algorithm:"analytic_detail",version:"1.0.0",
    parameters:{root_origin:rule.origin,root_scale:rule.scale,depth:rule.depth,generated_count:count},
    resources:{parent:base.digest,recipe}};
  pkg.model.seed=await sha256(seatCanonical(["fgm:seed:1",{generation:pkg.generation,purpose:"model"}]));
  if(appearance.version===1)appearance.format="fgm-analytic-appearance/1";
  appearance.model=await sha256(seatCanonical(["fgm:model:1",{format:pkg.format,interpreter:pkg.interpreter,model:pkg.model}]));
  appearance.seed=await sha256(seatCanonical(["fgm:seed:1",{generation:pkg.generation,purpose:"surface"}]));
  b.format="fgm-analytic-bundle/1";b.package=seatCanonical(pkg);b.appearance=seatCanonical(appearance);
  b.appearance_sha256=await sha256(b.appearance);
  // Admission is atomic; the independent output is the only published result.
  const text=seatCanonical(b),admitted=await admitAnalyticBundle(text);
  return {text,digest:admitted.digest,parent:base.digest,recipe,instances};
}

// Current seat reconstruction: fitted mathematical parameters only, no source raster.
export const currentSeatRevision="mars27_motifs_a7b1";
export async function buildCurrentSeatBundle(){
  const b=JSON.parse(await buildSeatResearchBundle());
  b.format="fgm-analytic-bundle/1";
  b.appearance=seatCanonical({"algorithm":"local_motif_rgb","format":"fgm-analytic-appearance/2","model":"5fc489a681dbfc37f5909ed320a569023c39edd27f4f50a3b2f8fe15c0542ff2","parts":{"lower_plate":{"center":[12.1875,11.6875,0.875],"coefficients":[[33.4941432,65.0162113,124.55401847],[-2.80121002,-3.98847472,-3.61635487],[-1.4323788,-1.32190846,-1.3284077],[-23.93359663,-34.57583462,-31.29394377],[-3.76593935,-2.36028764,-2.67912141],[1.70383043,1.00678675,1.19420052],[-15.99848263,-26.54245786,-26.31973289]],"motifs":[{"factors":[{"center":0.85404856,"kind":"radial","power":2,"width":0.12048463},{"count":12,"kind":"periodic","phase":0.25790057,"sharpness":4.27277548},{"center":0.148,"kind":"height","power":2,"width":0.02741782}],"rgb":[95.59614829,31.24506798,52.25029391]},{"factors":[{"center":0.85404856,"kind":"radial","power":2,"width":0.24542585},{"kind":"normal_z"}],"rgb":[12.67468714,24.74901151,24.00489423]}],"scale":[6.75,6.75,6.75]},"stem":{"center":[12.3125,12,3.0625],"coefficients":null,"motifs":[],"scale":[1.25,1.25,1.3125]},"upper_plate":{"center":[12.125,11.875,6.75],"coefficients":[[70.20657288,106.65631139,160.2996202],[-2.55273086,-2.52730105,-1.62979472],[1.81118237,2.02136829,1.34976807],[126.76283998,144.53887989,129.12001807],[-4.49772232,-5.18623609,-4.72952258],[-2.76744089,-3.10558128,-2.33881729],[28.9399456,32.39394905,26.71220457]],"motifs":[{"factors":[{"center":0.4,"kind":"radial","power":2,"width":0.23},{"kind":"normal_z"}],"rgb":[-51.6636038,-59.27838366,-50.51219608]},{"factors":[{"center":0.83515249,"kind":"radial","power":2,"width":0.11869624},{"kind":"normal_z"}],"rgb":[-29.5817641,-34.97182325,-31.29075874]}],"scale":[6.75,6.75,6.75]},"upright":{"center":[11,12,13.75],"coefficients":[[58.97286135,100.85010001,161.96316588],[-41.58023121,-38.00315371,-25.84960111],[2.15670302,2.50785331,2.12057438],[17.7781774,21.1100296,19.02000188],[12.60545214,11.92615884,8.07279616],[-0.59068886,-0.51372123,-0.31871966],[22.36180332,22.71082427,16.33996025]],"motifs":[{"factors":[{"center":0.65,"kind":"radial","power":2,"width":0.085},{"center":0.18012308,"kind":"height","power":4,"width":0.37},{"center":0.54642042,"kind":"angle","power":4,"width":0.65}],"rgb":[-41.15543703,-50.205965,-44.76518522]},{"factors":[{"center":1,"kind":"radial","power":2,"width":0.085},{"center":-0.29821797,"kind":"height","power":4,"width":0.12157909},{"center":0.19551402,"kind":"angle","power":4,"width":0.4453645}],"rgb":[-19.16423564,-39.79234127,-44.23450269]},{"factors":[{"center":0.9163,"kind":"angle","power":2,"width":0.25}],"rgb":[33.4076152,34.32006742,25.81530597]},{"factors":[{"center":1,"kind":"height","power":2,"width":0.13}],"rgb":[5.84307045,3.60600771,-0.78673341]}],"scale":[5.75,5.75,8.5]}},"seed":"77c0ef49228a6708a9a902a3a1c351a6c283023c90ca6f1ef3ef079c20abcb65","unobserved_rgb":[125,130,138],"version":2});
  b.appearance_sha256=await sha256(b.appearance);
  const text=seatCanonical(b);
  if(await sha256(text)!=="23cc5c7f1e5d9e44982fa4556816d7c992bd9b7a38e280c4a37b73cc32d495b2")throw Error("E_CURRENT_SEAT_IDENTITY");
  return text;
}

/* Generic bounded relief derivation. No source pixels, class names or part IDs
 * select geometry; IDs only distinguish stable seed streams. Existing profile
 * with relief is rejected rather than silently overwritten. */
export async function deriveAnalyticReliefBundle(source){
  const base=await admitAnalyticBundle(source),code="E_ANALYTIC_RELIEF_DERIVE";
  seatNeed(!base.packet.rounded,code);
  const b=JSON.parse(source),pkg=JSON.parse(b.package),app=JSON.parse(b.appearance);
  const previousVolumes=pkg.model.volumes,previousResources=b.resources;
  const policy={rounding_fraction:.05,amplitude_fraction:.02,frequency:4,decay:.25,octaves:4};
  pkg.generation={algorithm:"analytic_relief",version:"1.0.0",parameters:policy,resources:{parent:base.digest}};
  pkg.model.seed=await sha256(seatCanonical(["fgm:seed:1",{generation:pkg.generation,purpose:"model"}]));
  pkg.model.volumes={};b.resources={};
  for(const [i,c] of pkg.model.contributions.entries()){
    const p=c.field.program,nodes=new Map(p.nodes.map(n=>[n.id,n])),root=nodes.get(p.root);
    let primitive,resource,feature;
    if(root.op==="volume"){
      const desc=previousVolumes[root.source],old=JSON.parse(previousResources[desc.sha256]);
      if(desc.format==="analytic_relief_v1"){seatNeed(old.relief===null,code);resource=old;primitive=old.primitive;feature=old.feature_min;}
      else primitive={kind:"axis_sector",center:old.center,half:old.half,ratio:old.ratio,angle:old.angle};
    }else{
      const center=nodes.get(root.offset).value,shape=nodes.get(root.field);
      if(shape.op==="box")primitive={kind:"box",center,half:nodes.get(shape.halfSize).value};
      else {const sphere=nodes.get(shape.left),slab=nodes.get(shape.right);
        primitive={kind:"clipped_sphere",center,radius:nodes.get(sphere.radius).value,clip:nodes.get(slab.halfSize).value[2]};}
    }
    if(!resource){
      const p=primitive;
      feature=p.kind==="box"?2*Math.min(...p.half):p.kind==="clipped_sphere"?2*p.clip:
        Math.min(2*p.half[2],Math.min(...p.half.slice(0,2))*(1-p.ratio),2*Math.min(...p.half.slice(0,2))*p.ratio*Math.sin(p.angle*Math.PI/180));
      const width=Math.min(.125,feature*policy.rounding_fraction);
      resource={primitive,feature_min:feature,rounding:{width:width>=1/1024?width:0},mask:{kind:"all"},relief:null};
    }
    resource.relief={anchor:[0,0,0],unit:Math.max(.25,Math.min(64,feature)),frequency:policy.frequency,
      amplitude:Math.min(.125,feature*policy.amplitude_fraction),decay:policy.decay,octaves:policy.octaves,
      seeds:await deriveReliefSeeds(pkg.model.seed,c.id,policy.octaves)};
    const raw=seatCanonical(resource),digest=await sha256(raw),name="relief_"+i;
    pkg.model.volumes[name]={format:"analytic_relief_v1",sha256:digest};b.resources[digest]=raw;
    c.field.program={version:"fgm-0",nodes:[{id:"body",op:"volume",source:name}],root:"body"};
  }
  b.format="fgm-analytic-bundle/1";
  if(app.version===1)app.format="fgm-analytic-appearance/1";
  app.model=await sha256(seatCanonical(["fgm:model:1",{format:pkg.format,interpreter:pkg.interpreter,model:pkg.model}]));
  app.seed=await sha256(seatCanonical(["fgm:seed:1",{generation:pkg.generation,purpose:"surface"}]));
  b.package=seatCanonical(pkg);b.appearance=seatCanonical(app);b.appearance_sha256=await sha256(b.appearance);
  const text=seatCanonical(b);await admitAnalyticBundle(text);return text;
}
// Extension is a distinct immutable candidate, not an automatic replacement.
// C04 permits preserving the chosen model seed across a new recipe.
export async function deriveExtendedReliefBundle(source){
  const base=await admitAnalyticBundle(source),code="E_ANALYTIC_RELIEF_EXTEND";
  seatNeed(base.packet.rounded&&reliefWordStride(base.packet.reliefData,base.packet.rounded.geometry.ids.length)===reliefWords,code);
  const b=JSON.parse(source),pkg=JSON.parse(b.package),app=JSON.parse(b.appearance),resources={};
  const volumes={};
  for(const c of pkg.model.contributions){
    const nodes=c.field.program.nodes;
    seatNeed(nodes.length===1&&nodes[0].op==="volume",code);
    const name=nodes[0].source,d=pkg.model.volumes[name];
    seatNeed(d?.format==="analytic_relief_v1"&&!Object.hasOwn(volumes,name),code);
    const x=JSON.parse(b.resources[d.sha256]);
    seatNeed(x.relief?.octaves===4&&x.relief.frequency/x.relief.unit<=8,code);
    const seeds=await deriveReliefSeedPrefix(pkg.model.seed,c.id,6,6);
    seatNeed(seatCanonical(seeds.slice(0,4))===seatCanonical(x.relief.seeds),code);
    x.relief.octaves=6;x.relief.seeds=seeds;
    const raw=seatCanonical(x),digest=await sha256(raw);
    volumes[name]={format:"analytic_relief_v2",sha256:digest};resources[digest]=raw;
  }
  seatNeed(Object.keys(volumes).length===Object.keys(pkg.model.volumes).length,code);
  pkg.model.volumes=volumes;pkg.generation={algorithm:"analytic_relief_extend",version:"1.0.0",parameters:{octaves:6},resources:{parent:base.digest}};
  app.model=await sha256(seatCanonical(["fgm:model:1",{format:pkg.format,interpreter:pkg.interpreter,model:pkg.model}]));
  b.package=seatCanonical(pkg);b.resources=resources;b.appearance=seatCanonical(app);b.appearance_sha256=await sha256(b.appearance);
  const text=seatCanonical(b);await admitAnalyticBundle(text);return text;
}
export const reliefSeatRevision="mars27_relief_a8";
export async function buildReliefSeatBundle(){return deriveAnalyticReliefBundle(await buildCurrentSeatBundle());}
