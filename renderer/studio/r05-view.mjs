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
