import { serializePackage, identifyPackage, deriveSeed, preparePackage } from "../../core/tests/fgm-serialization-witness.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { verifyR05Observation, fitTreeOptical, opticalTreePackage, observedRay, observedColor, surfaceComparison, surfaceRecipe, surfaceCamera, intervalTracer, galleryPan, agentShapes, fitAgentPrototype, agentPrototypePackage, renderObservedBuffer, publishedPrototypes, marsMicroPoint, marsMicroRay, marsMicroLevels, renderMarsMicro, seatResearchRay, seatResearchFit, renderSeatResearch, buildSeatResearchBundle, openSeatResearchBundle, prepareSeatSectorResource, compileSeatAnalyticPacket, sampleAnalyticPacket, traceAnalyticPacket, analyticGpuCamera, admitAnalyticBundle, readAnalyticBundleBytes, renderAnalyticPacket, expandAnalyticDetail, analyticPacketFit, analyticMotifPartFloats, buildCurrentSeatBundle, prepareAnalyticReliefResource, compileRoundedAnalyticPacket, sampleRoundedAnalyticPacket, traceRoundedAnalyticPacket, deriveReliefSeeds, compileReliefAnalyticPacket, sampleReliefAnalyticPacket, traceReliefAnalyticPacket, deriveAnalyticReliefBundle, buildReliefSeatBundle, reliefPreviewRGB, analyticRasterSize, recoverReliefPixels, refineReliefPixels, prepareReliefParallelTracer, sha256, deriveExtendedReliefBundle } from "../studio/r05-view.mjs";

const tile = [2, 3, 1];
const counts = {common: 1, predicted_only: 1, observed_only: 1};
const makeObservation = () => ({
  schema: "fgmr-studio-r05-observation/1",
  coordinate_frame: "r05-ufo-dimetric/1",
  tile, tile_anchor: [-16, 8],
  sprite: {width: 32, height: 40, anchor: [-16, 3], p_level: 5,
    right_half: true, transparent_index: 0, indices_hex: "2a" + "00".repeat(79) + "2b2c" + "00".repeat(1198),
    palette_rgb8: Array.from({length: 256}, () => [0, 0, 0])},
  predicted: [[-1, 5], [0, 5]], observed: [[0, 5], [1, 5]],
  silhouette: counts
});
const digest = raw => createHash("sha256").update(raw).digest("hex");
const verify = (value, expected = counts) => {
  const raw = JSON.stringify(value);
  return verifyR05Observation(raw, digest(raw), tile, expected);
};

test("сохраняет абсолютные координаты R05 и классификацию пикселей", async () => {
  const image = await verify(makeObservation());
  assert.deepEqual(image.pixels, [[-1, 5, 1], [0, 5, 3], [1, 5, 2]]);
  assert.equal(image.indices[0], 42);
  assert.equal(image.sprite.right_half, true);
  const empty = makeObservation();
  empty.predicted = [];
  empty.observed = [];
  empty.silhouette = {common: 0, predicted_only: 0, observed_only: 0};
  assert.deepEqual((await verify(empty, empty.silhouette)).pixels, []);
});

test("отклоняет отсутствие наблюдения, неверный хеш и превышение бюджета", async () => {
  const raw = JSON.stringify(makeObservation());
  await assert.rejects(verifyR05Observation(undefined, digest(raw), tile, counts), /E_STUDIO_VISUAL/);
  await assert.rejects(verifyR05Observation(raw + " ", digest(raw), tile, counts), /E_STUDIO_VISUAL_DIGEST/);
  const oversized = " ".repeat(131073);
  await assert.rejects(verifyR05Observation(oversized, digest(oversized), tile, counts), /E_STUDIO_VISUAL/);
});

test("отклоняет формат, координаты и статистику даже при правильном хеше", async () => {
  for (const corrupt of [
    image => {image.schema = "unknown";},
    image => {image.tile = [0, 0, 0];},
    image => {image.predicted.reverse();},
    image => {image.predicted.push([0, 5]);},
    image => {image.predicted.push([500, 5]);},
    image => {image.observed[0][0] = -1;},
    image => {image.sprite.indices_hex = "xx".repeat(1280);},
    image => {image.sprite.palette_rgb8[255][0] = 256;},
    image => {image.silhouette = {...counts, common: 0};},
  ]) {
    const image = makeObservation();
    corrupt(image);
    await assert.rejects(verify(image), /E_STUDIO_VISUAL/);
  }
});

test("OP2 deterministic optical proposal and exact independent dimetric ray check",async()=>{
  // Independently defined tree-like observation, not original UFO bytes.
  const image={sprite:{right_half:false,p_level:0,anchor:[0,0],
    palette_rgb8:Array.from({length:256},(_,i)=>i===1?[100,70,30]:[45,135,55])},
    indices:new Uint8Array(1280),pixels:[]};
  for(let y=0;y<40;y++)for(let x=0;x<32;x++){
    const inTrunk=x>=15&&x<=16&&y>=16&&y<=30;
    const inCrown=[[12,16,6],[20,16,6],[16,10,5]].some(([u,v,r])=>(x+.5-u)**2+(y+.5-v)**2<r*r);
    if(inTrunk||inCrown){image.indices[y*32+x]=inCrown?2:1;image.pixels.push([x,y,2])}
  }
  image.pixels.push([15,31,1]);
  const fit=fitTreeOptical(image);
  assert.deepEqual(fitTreeOptical(image),fit);
  assert.equal(fit.shapes.length,4);assert.ok(fit.attempts<=67);
  assert.ok(fit.score.common/fit.score.union>.6);
  // Intersect an infinite line directly with actual 3D primitives, rather
  // than reusing the projected ellipse/box calculation.
  const points=[];
  for(let x=-80;x<112;x++)for(let y=-128;y<100;y++){
    const d=x+.5-16,h=y+.5-20,o=[0,-d,-d/2-h];
    const hit=fit.shapes.some(s=>{
      if(s.kind==="sphere"){
        const q=o.map((v,i)=>v-s.center[i]),b=q.reduce((a,v)=>a+v,0);
        return b*b-3*(q.reduce((a,v)=>a+v*v,0)-s.radius*s.radius)>0;
      }
      return Math.max(...o.map((v,i)=>s.center[i]-s.half[i]-v))<
        Math.min(...o.map((v,i)=>s.center[i]+s.half[i]-v));
    });
    if(hit)points.push([x,y]);
  }
  assert.deepEqual(fit.predicted,points);
  const text=await opticalTreePackage(fit,"1".repeat(64),"2".repeat(64));
  const pkg=JSON.parse(text);
  assert.equal(pkg.format,"fgm-package/1");assert.equal(pkg.model.contributions.length,4);
  assert.equal(pkg.generation.resources.observed_r05,"1".repeat(64));
  assert.equal(await opticalTreePackage(fit,"1".repeat(64),"2".repeat(64)),text);
  assert.throws(()=>fitTreeOptical({...image,sprite:{...image.sprite,right_half:true}}),/E_OP2_FULL_SPRITE_REQUIRED/);
  const corrupt={...image,indices:image.indices.slice()};corrupt.indices[0]=1;
  assert.throws(()=>fitTreeOptical(corrupt),/E_OP2_MASK_BINDING/);
  assert.throws(()=>fitTreeOptical({...image,pixels:[],indices:new Uint8Array(1280)}),/E_OP2_SMALL_MASK/);
});


test("G1 source side, ordered convex events, rear rejection and ambiguous ties",()=>{
  const image={sprite:{p_level:0,anchor:[0,0],palette_rgb8:Array.from({length:256},(_,i)=>[i,0,255-i])},indices:new Uint8Array(1280).fill(17)};
  const front={kind:"sphere",center:[10,10,10],radius:1},back={kind:"sphere",center:[6,6,6],radius:1};
  for(const shapes of [[front,back],[back,front]]){
    const hit=observedRay(shapes,[128,128,128],[-1,-1,-1]);
    assert.equal(hit.status,"HIT");assert.equal(shapes[hit.owner],front);
    const expected=128-10-1/Math.sqrt(3);
    assert.ok(hit.t[0]<=expected&&hit.t[1]>=expected);
    const rear=observedRay(shapes,[-128,-128,-128],[1,1,1]);
    assert.equal(shapes[rear.owner],back);
    assert.equal(observedColor(image,shapes,rear).status,"HIDDEN");
  }
  assert.equal(observedRay([front,{...front}],[128,128,128],[-1,-1,-1]).status,"UNRESOLVED");
  const box={kind:"box",center:[8,8,8],half:[2,2,2]};
  const a=observedRay([box],[128,127,127],[-1,-1,-1]);
  assert.equal(a.status,"HIT");assert.equal(a.axis,0);assert.equal(a.sign,1);
  assert.ok(a.p[0][0]<=10&&a.p[0][1]>=10);
  const rear=observedRay([box],[-128,-127,-127],[1,1,1]);
  assert.equal(observedColor(image,[box],rear).status,"HIDDEN");
  assert.equal(observedRay([box],[128,128,128],[-1,-1,-1]).status,"UNRESOLVED");
  assert.equal(observedRay([box],[128,112,101],[-1,-1,-1]).status,"MISS");
});
test("G1 striped panels preserve color arrangement and full OP2a denominator",async()=>{
  const make=swap=>{
    const sprite={right_half:false,p_level:0,anchor:[0,0],palette_rgb8:Array.from({length:256},(_,i)=>i===1?[200,30,10]:[20,90,210])};
    const image={sprite,indices:new Uint8Array(1280),pixels:[]};
    for(let y=8;y<32;y++)for(let x=6;x<26;x++){
      if(x>=12&&x<20&&y>=14&&y<26)continue;
      image.indices[y*32+x]=1+((x%2)^swap);image.pixels.push([x,y,2]);
    }
    return image;
  };
  const a=make(0),b=make(1),fa=fitTreeOptical(a),fb=fitTreeOptical(b);
  assert.deepEqual(fa,fb);
  const ca=surfaceComparison(a,fa),cb=surfaceComparison(b,fb);
  assert.deepEqual(ca.counts,cb.counts);
  assert.equal(ca.counts.observed,384);assert.equal(ca.counts.union,fa.score.union);
  assert.equal(ca.counts.predicted,fa.score.predicted);assert.equal(ca.counts.common,fa.score.common);
  assert.equal(ca.counts.mismatch,0);assert.ok(ca.counts.bound>0);
  assert.ok(ca.newError<ca.oldError);
  for(let i=0;i<ca.rows.length;i++)if(ca.rows[i].color){
    assert.notDeepEqual(ca.rows[i].color,cb.rows[i].color);
    assert.deepEqual(ca.rows[i].color,ca.rows[i].original);
  }
  const proof={r05_visual_sha256:"1".repeat(64),model_sha256:"2".repeat(64),report_sha256:"3".repeat(64)};
  const recipe=await surfaceRecipe(fa,a,"model",proof,{tile:[1,1,0]});
  assert.equal(await surfaceRecipe(fa,a,"model",proof,{tile:[1,1,0]}),recipe);
  assert.notEqual(await surfaceRecipe(fa,a,"model",{...proof,report_sha256:"4".repeat(64)},{tile:[1,1,0]}),recipe);
  await assert.rejects(surfaceRecipe(fa,a,"model",{...proof,report_sha256:null},{tile:[1,1,0]}),/E_OP2_SOURCE_SHA/);
  assert.notEqual(await surfaceRecipe(fa,a,"model",proof,{tile:[1,2,0]}),recipe);
  const changed={...a,sprite:{...a.sprite,palette_rgb8:a.sprite.palette_rgb8.map(x=>[...x].reverse())}};
  assert.notEqual(await surfaceRecipe(fa,changed,"model",proof,{tile:[1,1,0]}),recipe);
});
test("G1 fixed projected color and occlusion during orthographic orbit",()=>{
  const image={sprite:{p_level:0,anchor:[0,0],palette_rgb8:Array.from({length:256},(_,i)=>[i,0,255-i])},
    indices:Uint8Array.from({length:1280},(_,i)=>1+i%254)};
  const sphere={kind:"sphere",center:[8,8,8],radius:3},fit={shapes:[sphere]};
  let colored=0,hidden=0;
  for(const angle of [0,-15,15,-45,45,90,180])for(const zoom of [1,2,4]){
    const ray=surfaceCamera(fit,Math.PI/4+angle*Math.PI/180,Math.asin(1/Math.sqrt(3)),zoom,40,30);
    for(let y=0;y<30;y+=3)for(let x=0;x<40;x+=3){
      const {o,d}=ray(x,y),q=o.map((v,i)=>v-sphere.center[i]);
      const A=d.reduce((n,v)=>n+v*v,0),B=q.reduce((n,v,i)=>n+v*d[i],0),C=q.reduce((n,v)=>n+v*v,0)-9;
      const K=B*B-A*C,hit=observedRay(fit.shapes,o,d);
      if(K< -1e-8){assert.equal(hit.status,"MISS");continue}
      if(K<=1e-8)continue;
      const t=(-B-Math.sqrt(K))/A;
      assert.equal(hit.status,"HIT");assert.ok(hit.t[0]<=t&&t<=hit.t[1]);
      const p=o.map((v,i)=>v+t*d[i]),facing=p.reduce((n,v,i)=>n+v-sphere.center[i],0);
      const u=16+p[0]-p[1],v=20+(p[0]+p[1])/2-p[2];
      const result=observedColor(image,fit.shapes,hit);
      if(facing< -1e-8){assert.equal(result.status,"HIDDEN");hidden++;continue}
      if(facing<1e-8||Math.abs(u-Math.round(u))<1e-8||Math.abs(v-Math.round(v))<1e-8)continue;
      const i=image.indices[Math.floor(v)*32+Math.floor(u)];
      assert.equal(result.status,"OBSERVED");assert.equal(result.index,i);
      assert.deepEqual(result.rgb,image.sprite.palette_rgb8[i]);colored++;
    }
  }
  assert.ok(colored>100&&hidden>100);
});

test("G1 conservative projection rejection preserves full tracing",()=>{
  const fit={shapes:[{kind:"box",center:[8,8,7],half:[1,1,6]},
    {kind:"sphere",center:[7,9,13],radius:5},{kind:"sphere",center:[10,7,14],radius:4}]};
  for(const angle of [0,-15,15,-45,45,90,180])for(const zoom of [1,2,4]){
    const ray=surfaceCamera(fit,Math.PI/4+angle*Math.PI/180,Math.asin(1/Math.sqrt(3)),zoom,40,30);
    const trace=intervalTracer(fit.shapes,ray(0,0).d);
    for(let y=0;y<30;y++)for(let x=0;x<40;x++){
      const {o,d}=ray(x,y),expected=observedRay(fit.shapes,o,d),actual=trace(o);
      // A conservative cull may prove a miss in a primitive that the interval
      // narrow phase could not resolve. It must not change any definite event.
      if(expected.status!=="UNRESOLVED")assert.deepEqual(actual,expected);
    }
  }
  assert.equal(observedRay(fit.shapes,[0,0,0],[1,1e-200,1]).status,"UNSUPPORTED_DOMAIN");
});


test("R2 A clipped sphere is the intersection, not a rescaled full sphere",()=>{
  const shape={kind:"sphere",center:[8,8,8],radius:3,clip:1};
  const hit=observedRay([shape],[8,8,16],[0,0,-1]);
  assert.equal(hit.status,"HIT");assert.equal(hit.axis,2);assert.equal(hit.sign,1);
  assert.ok(hit.t[0]<=7&&hit.t[1]>=7);
  const side=observedRay([shape],[0,8,8],[1,0,0]);
  assert.equal(side.status,"HIT");assert.equal(side.axis,undefined);
  assert.ok(side.t[0]<=5&&side.t[1]>=5);
  assert.equal(observedRay([shape],[0,8,10],[1,0,0]).status,"MISS");
  assert.equal(observedRay([shape],[0,8,9],[1,0,0]).status,"UNRESOLVED");
  const rear=observedRay([shape],[8,8,0],[0,0,1]);
  assert.equal(rear.status,"HIT");assert.equal(rear.sign,-1);
  const image={sprite:{p_level:0,anchor:[0,0],palette_rgb8:Array.from({length:256},()=>[200,30,40])},indices:new Uint8Array(1280).fill(1)};
  assert.equal(observedColor(image,[shape],rear).status,"HIDDEN");
});
test("R2 A published profile has no source pixels; exact source and FGM composition required",async()=>{
  for(const entry of publishedPrototypes){
    const p=entry.prototype,shapes=agentShapes(p);
    const raw=JSON.stringify(p);
    assert.ok(!/indices_hex|palette_rgb8|\.PCK.*base64/.test(raw));
    assert.ok(shapes.length>0);
    const report={source:{dataset_label:p.source.dataset_label,local_index:p.source.local_index,part:p.source.part},
      frame_id:p.source.frame_id,palette_index:p.source.palette_index,p_level:p.source.p_level,
      right_half:false,input_sha256:p.source.input_sha256};
    const image={sprite:{p_level:p.source.p_level,anchor:[0,-p.source.p_level],right_half:false,
      palette_rgb8:Array.from({length:256},()=>[0,0,0])},indices:new Uint8Array(1280),pixels:[]};
    const fit=fitAgentPrototype(image,report,p);
    const model=JSON.parse(await agentPrototypePackage(fit,"1".repeat(64),"2".repeat(64)));
    assert.equal(model.model.contributions.length,shapes.length);
    for(const s of shapes.filter(s=>s.clip!==undefined)){
      const c=model.model.contributions.find(c=>c.id===s.id);
      assert.ok(c.field.program.nodes.some(n=>n.op==="intersection"&&n.left==="shape"&&n.right==="slab"));
    }
    assert.throws(()=>fitAgentPrototype(image,{...report,frame_id:report.frame_id+1},p),/E_AGENT_PROTOTYPE/);
    assert.throws(()=>fitAgentPrototype(image,{...report,input_sha256:{...report.input_sha256,pck:"0".repeat(64)}},p),/E_AGENT_PROTOTYPE/);
    const malformed=structuredClone(p);malformed.shapes[0].center[0]=NaN;
    assert.throws(()=>agentShapes(malformed),/E_AGENT_PROTOTYPE/);
  }
});
test("R2 A orthographic camera supports cursor-fixed 10x/100x zoom and pan",()=>{
  const fit={shapes:agentShapes(publishedPrototypes[0].prototype)},yaw=Math.PI/4,pitch=Math.asin(1/Math.sqrt(3));
  const pivot=[.52,.46];let oldZoom=1,pan=[0,0,0];
  const origin=(zoom,pan,at)=>surfaceCamera(fit,yaw,pitch,zoom,840,630,pan)(at[0]*840-.5,at[1]*630-.5).o;
  for(const z of [10,100]){
    const next=galleryPan(fit,yaw,pitch,oldZoom,z,pan,pivot,pivot);
    const a=origin(oldZoom,pan,pivot),b=origin(z,next,pivot);
    assert.ok(a.every((v,i)=>Math.abs(v-b[i])<1e-10));
    pan=next;oldZoom=z;
  }
  const target=[.7,.3],next=galleryPan(fit,yaw,pitch,100,100,pan,pivot,target);
  assert.ok(origin(100,pan,pivot).every((v,i)=>Math.abs(v-origin(100,next,target)[i])<1e-10));
  const frame=(yaw,zoom,pan)=>renderObservedBuffer(null,fit,yaw,pitch,zoom,false,80,60,pan).data;
  const initial=frame(yaw,1,[0,0,0]);
  assert.notDeepEqual(initial,frame(yaw+.8,1,[0,0,0]));
  assert.notDeepEqual(initial,frame(yaw,100,pan));
  assert.deepEqual(initial,frame(yaw,1,[0,0,0]));
});

test("R4a MARS27 micro preview changes true ray depth, preserves macro and source centres",()=>{
  const shapes=agentShapes(publishedPrototypes[0].prototype),fit={shapes};
  assert.deepEqual([1,10,100].map(marsMicroLevels),[0,2,3]);
  let raised=0,lowered=0;
  for(let i=0;i<8;i++)for(let j=0;j<8;j++){
    const x=11.375+(i+.5)/4,y=10.875+(j+.5)/4;
    // Independent centered-coordinate polynomial for all three levels.
    let h=0;
    for(let k=0;k<3;k++){
      const a=(x-11.375)*2**k,b=(y-10.875)*2**k,u=2*(a-Math.floor(a))-1,v=2*(b-Math.floor(b))-1;
      h+=((Math.floor(a)+Math.floor(b)+k)%2?-1:1)*2**(-4-2*k)*u*(1-u*u)**2*(1-v*v)**2;
    }
    const t=30-9.625-h,hit=marsMicroRay(shapes,[x,y,30],[0,0,-1],3);
    assert.equal(hit.status,"HIT");assert.equal(shapes[hit.owner].id,"upper_plate");assert.ok(hit.t[0]<=t&&t<=hit.t[1]);
    assert.ok(Math.abs(marsMicroPoint(x,y,3).h-h)<1e-14);
    raised+=h>0;lowered+=h<0;
  }
  assert.equal(raised,32);assert.equal(lowered,32);
  for(let i=0;i<1280;i++){
    const u=i%32+.5-16,v=Math.floor(i/32)+.5-20,o=[128,128-u,128-u/2-v],d=[-1,-1,-1];
    const a=observedRay(shapes,o,d),b=marsMicroRay(shapes,o,d,3);
    if(a.status==="UNRESOLVED")continue;
    assert.equal(b.status,a.status,"source pixel "+i);
    if(a.status==="HIT"){assert.equal(b.owner,a.owner);assert.ok(b.t[0]<=a.t[1]&&a.t[0]<=b.t[1]);}
  }
  // A reverse horizontal ray may cross several isolated regions of relief;
  // the first hit must enter the graph, not the original flat plate.
  for(let i=0;i<12;i++){
    const y=10.875+(i+.5)/6,origin=[30,y,9.626],d=[-1,0,0];
    const hit=marsMicroRay(shapes,origin,d,3);
    assert.equal(hit.status,"HIT");assert.equal(shapes[hit.owner].id,"upper_plate");
    const occupied=t=>marsMicroPoint(30-t,y,3).h>.001;
    assert.equal(occupied(hit.t[0]-1e-8),false);assert.equal(occupied(hit.t[1]+1e-8),true);
    for(let t=16;t<hit.t[0]-1e-4;t+=1e-4)assert.equal(occupied(t),false);
  }
  for(let i=0;i<10;i++){
    const hit=marsMicroRay(shapes,[6.5,8+i*.5,30],[0,0,-1],3);
    assert.equal(hit.status,"HIT");assert.equal(shapes[hit.owner].id,"upright");
  }
  assert.equal(marsMicroRay(shapes,[18.9375,0,1],[0,1,0],3).status,"UNRESOLVED");
  assert.equal(marsMicroRay(shapes,[12,12,30],[0,0,0],3).status,"UNSUPPORTED_DOMAIN");
  assert.equal(marsMicroRay(shapes.slice(0,3),[12,12,30],[0,0,-1],3).status,"UNSUPPORTED_DOMAIN");
  const p=[.09375,-.09375,1.6875],yaw=Math.PI/4,pitch=1.2;
  const frame=z=>renderMarsMicro(null,fit,yaw,pitch,z,40,30,p);
  assert.deepEqual(frame(1).data,renderObservedBuffer(null,fit,yaw,pitch,1,false,40,30,p).data);
  const a=frame(10),b=frame(100);assert.ok(a.counts.micro>0&&b.counts.micro>0);
  assert.notDeepEqual(a.data,b.data);assert.deepEqual(frame(100).data,b.data);
  assert.equal(b.counts.OBSERVED??0,0);
  const image={sprite:{p_level:0,anchor:[0,0],palette_rgb8:Array.from({length:256},()=>[200,30,40])},indices:new Uint8Array(1280).fill(1)};
  const colored=renderMarsMicro(image,fit,yaw,pitch,100,40,30,p);
  assert.ok(colored.counts.sourceBase>0);assert.equal(colored.counts.OBSERVED??0,0);
  assert.notDeepEqual(colored.data,b.data);
});


test("A4c autonomous color matches independent A4b source-grid render without observations",()=>{
  const rotate=(v,k,point)=>{let [x,y,z]=v;const [px,py]=point?[11.75,11.8125]:[0,0];for(let i=0;i<k;i++)[x,y]=[px-(y-py),py+(x-px)];return [x,y,z]};
  const rows=[];
  for(const k of [0,1,3,2]){
    let counts={HIT:0,MISS:0,UNRESOLVED:0},hash=2166136261;
    for(let y=0;y<40;y++)for(let x=0;x<32;x++){
      const u=x+.5-16,v=y+.5-20,h=seatResearchRay(rotate([128,128-u,128-u/2-v],(4-k)%4,true),rotate([-1,-1,-1],(4-k)%4,false));
      counts[h.status]++;
      const rgb=new Uint8ClampedArray(h.rgb??(h.status==="MISS"?[18,27,40]:[212,156,79]));
      for(const b of rgb)hash=Math.imul(hash^b,16777619)>>>0;
    }
    rows.push([counts.HIT,counts.MISS,counts.UNRESOLVED,hash]);
  }
  assert.deepEqual(rows,[[431,849,0,719193603],[446,832,2,2680705673],[374,905,1,3891664549],[379,901,0,3575719039]]);
  const a=seatResearchRay([11-5.75*.8,12,40],[0,0,-1]);
  assert.equal(a.status,"HIT");assert.equal(a.owner,"upright");assert.ok(Math.abs(a.t-17.75)<1e-9);
  const inner=seatResearchRay([11,12,18],[-1,0,0]);
  assert.equal(inner.status,"HIT");assert.equal(inner.owner,"upright");assert.ok(Math.abs(inner.t-5.75*.65)<1e-9);
  assert.equal(seatResearchRay([11,12,40],[0,0,-1]).owner,"upper_plate");
  assert.equal(seatResearchRay([11,12,40],[0,0,0]).status,"UNRESOLVED");
  for(const yaw of [0,Math.PI/4,Math.PI/2,Math.PI,3*Math.PI/2])for(const zoom of [1,10,100]){
    const f=renderSeatResearch(yaw,.6,zoom,64,48);
    assert.equal(Object.values(f.counts).slice(0,3).reduce((a,b)=>a+b),64*48);
    assert.equal(f.data.length,64*48*4);
    assert.deepEqual(f.data,renderSeatResearch(yaw,.6,zoom,64,48).data);
  }
  const fit=seatResearchFit();fit.shapes[3].half[0]=1;
  assert.equal(seatResearchFit().shapes[3].half[0],5.75);
});


test("A4d detached canonical FGM geometry and separate appearance",async()=>{
  const text=await buildSeatResearchBundle(),b=JSON.parse(text),opened=await openSeatResearchBundle(text);
  assert.equal(await buildSeatResearchBundle(),text);
  assert.equal(serializePackage(opened.package).toString("utf8"),b.package);
  assert.equal(identifyPackage(opened.package).model,opened.model);
  assert.equal(deriveSeed(opened.package,"model"),opened.package.model.seed);
  assert.equal(deriveSeed(opened.package,"surface"),opened.appearance.seed);
  assert.throws(()=>preparePackage(opened.package),{message:"E_VOLUME"});
  const sample=preparePackage(opened.package,opened.resolveVolume);
  const oracle=p=>{
    const ball=(c,h)=>p.reduce((r,x,i)=>r+(x-c[i])**2,0)<6.75**2&&Math.abs(p[2]-c[2])<h;
    const x=(p[0]-11)/5.75,y=(p[1]-12)/5.75,r=x*x+y*y;
    return ball([12.1875,11.6875,.875],1)||ball([12.125,11.875,6.75],2.625)||
      (r>.65**2&&r<1&&Math.abs(p[2]-13.75)<8.5&&Math.atan2(Math.abs(y),-x)<52.5*Math.PI/180)||
      (Math.abs(p[0]-12.3125)<1.25&&Math.abs(p[1]-12)<1.25&&Math.abs(p[2]-3.0625)<1.3125);
  };
  let checked=0;
  for(let i=0;i<40;i++)for(let j=0;j<40;j++)for(let k=0;k<48;k++){
    const p=[2+(i+.37)/2,2+(j+.41)/2,-1+(k+.43)/2];
    assert.equal(sample(p).value<0,oracle(p));checked++;
  }
  assert.equal(checked,76800);
  const rotate=(v,k,point)=>{let [x,y,z]=v;const [px,py]=point?[11.75,11.8125]:[0,0];for(let i=0;i<k;i++)[x,y]=[px-(y-py),py+(x-px)];return [x,y,z]};
  let colored=0;
  for(const k of [0,1,3,2])for(let y=0;y<40;y++)for(let x=0;x<32;x++){
    const u=x+.5-16,v=y+.5-20,o=rotate([128,128-u,128-u/2-v],(4-k)%4,true),d=rotate([-1,-1,-1],(4-k)%4,false),h=seatResearchRay(o,d);
    if(h.status!=="HIT")continue;
    assert.deepEqual(opened.color(h.owner,o.map((v,i)=>v+h.t*d[i]),h.n),{rgb:h.rgb,inferred:h.inferred});
    colored++;
  }
  assert.equal(colored,1630);
  assert.deepEqual(opened.color("stem",[12.3125,12,3.0625],[1,0,0]),{rgb:[125,130,138],inferred:true});
  // Alter appearance alone: different identity, same geometric field.
  const canonical=x=>Array.isArray(x)?"["+x.map(canonical).join(",")+"]":x!==null&&typeof x==="object"?
    "{"+Object.keys(x).sort().map(k=>JSON.stringify(k)+":"+canonical(x[k])).join(",")+"}":JSON.stringify(x);
  const hash=s=>createHash("sha256").update(s,"utf8").digest("hex");
  const next=JSON.parse(text),a=JSON.parse(next.appearance);
  a.parts.upper_plate.coefficients[0][0]+=1;
  next.appearance=canonical(a);next.appearance_sha256=hash(next.appearance);
  const changed=await openSeatResearchBundle(canonical(next));
  assert.equal(changed.model,opened.model);assert.notEqual(changed.appearanceSha256,opened.appearanceSha256);
  assert.equal(identifyPackage(changed.package).package,identifyPackage(opened.package).package);
  assert.notDeepEqual(changed.color("upper_plate",[12.125,11.875,9.375],[0,0,1]),opened.color("upper_plate",[12.125,11.875,9.375],[0,0,1]));
  const p=[5.9,12,18],before=sample(p),rgb=opened.color("upright",p,[-1,0,0]);
  opened.package.model.volumes.sector.sha256="0".repeat(64);
  opened.appearance.parts.upright.coefficients[0][0]=0;
  assert.deepEqual(sample(p),before);assert.deepEqual(opened.color("upright",p,[-1,0,0]),rgb);
  const digest=Object.keys(b.resources)[0],descriptor={format:"axis_sector_v1",sha256:digest};
  for(const change of [
    q=>{q.resources={}},q=>{q.resources[digest]+=" "},q=>{q.resources["0".repeat(64)]="{}"},
    q=>{q.appearance_sha256="0".repeat(64)},q=>{const a=JSON.parse(q.appearance);a.model="0".repeat(64);q.appearance=canonical(a);q.appearance_sha256=hash(q.appearance)}
  ]){const q=JSON.parse(text);change(q);await assert.rejects(()=>openSeatResearchBundle(canonical(q)))}
  await assert.rejects(()=>openSeatResearchBundle(text.replace('{"appearance":','{"format":"duplicate","appearance":')));
  await assert.rejects(()=>openSeatResearchBundle(text+" "));
  for(const patch of [{half:[0,5,8]},{ratio:1},{angle:91},{extra:1}]){
    const value=canonical({...JSON.parse(b.resources[digest]),...patch});
    await assert.rejects(()=>prepareSeatSectorResource({format:"axis_sector_v1",sha256:hash(value)},value),{message:"E_SEAT_SECTOR"});
  }
  await assert.rejects(()=>prepareSeatSectorResource({...descriptor,format:"unknown"},b.resources[digest]),{message:"E_SEAT_SECTOR"});
  console.log("STUDIO_A4D_PORTABLE_SEAT_PASS",JSON.stringify({bytes:Buffer.byteLength(text),model:opened.model,appearance:opened.appearanceSha256,checked,colored}));
});


test("A5a lowers model graph and resources to common analytic device packet",async()=>{
  const text=await buildSeatResearchBundle(),opened=await openSeatResearchBundle(text);
  const packet=await compileSeatAnalyticPacket(text);
  assert.deepEqual(packet.ids,opened.package.model.contributions.map(c=>c.id));
  assert.equal(packet.model,opened.model);assert.equal(packet.appearance,opened.appearanceSha256);
  assert.equal(packet.data.byteLength,768);
  const canonical=x=>Array.isArray(x)?"["+x.map(canonical).join(",")+"]":x!==null&&typeof x==="object"?
    "{"+Object.keys(x).sort().map(k=>JSON.stringify(k)+":"+canonical(x[k])).join(",")+"}":JSON.stringify(x);
  const hash=s=>createHash("sha256").update(s,"utf8").digest("hex");
  const mutate=(change)=>{
    const b=JSON.parse(text),p=JSON.parse(b.package),a=JSON.parse(b.appearance);
    change(p,a,b);
    a.model=identifyPackage(p).model;
    b.package=serializePackage(p).toString("utf8");b.appearance=canonical(a);b.appearance_sha256=hash(b.appearance);
    return canonical(b);
  };
  const altered=mutate((p,a,b)=>{
    const resource=canonical({angle:90,center:[10,11,14],half:[4.5,6.25,8],ratio:.5}),digest=hash(resource);
    p.model.volumes.sector.sha256=digest;b.resources={[digest]:resource};
    // Intentionally keep generation and color frame unchanged. They are
    // separate inputs, not authority to replace the semantic geometry.
    a.parts.upright.coefficients[0][0]+=3;
  });
  let maxField=0,maxRGB=0,checks=0;
  for(const envelope of [text,altered]){
    const o=await openSeatResearchBundle(envelope),gpu=await compileSeatAnalyticPacket(envelope);
    for(let j=0;j<gpu.ids.length;j++){
      const sub=structuredClone(o.package);sub.model.contributions=[sub.model.contributions[j]];
      const ref=preparePackage(sub,o.resolveVolume);
      for(let z=0;z<16;z++)for(let y=0;y<16;y++)for(let x=0;x<16;x++){
        const p=[Math.fround(2+(x+.37)*1.25),Math.fround(2+(y+.41)*1.25),Math.fround(-1+(z+.43)*1.5)];
        const n=[0,0,0];n[(x+y+z)%3]=(x%2)?1:-1;
        const want=ref(p).value,actual=sampleAnalyticPacket(gpu.data,j,p,n),rgb=o.color(gpu.ids[j],p,n).rgb;
        maxField=Math.max(maxField,Math.abs(want-actual[0]));
        assert.ok(Math.abs(want-actual[0])<1e-4);
        for(let c=0;c<3;c++){maxRGB=Math.max(maxRGB,Math.abs(rgb[c]-actual[c+1]));assert.ok(Math.abs(rgb[c]-actual[c+1])<.02)}
        checks++;
      }
    }
  }
  const geometryOnly=await compileSeatAnalyticPacket(mutate(p=>{p.generation.parameters.upright_center=[0,0,0]}));
  assert.deepEqual(geometryOnly.data,packet.data);
  const colorOnly=await compileSeatAnalyticPacket(mutate((p,a)=>{a.parts.upright.coefficients[0][0]+=3}));
  assert.equal(colorOnly.model,packet.model);assert.notEqual(colorOnly.appearance,packet.appearance);
  assert.notDeepEqual(colorOnly.data,packet.data);
  for(let i=0;i<packet.ids.length;i++)assert.deepEqual(colorOnly.data.slice(i*48,i*48+12),packet.data.slice(i*48,i*48+12));
  const unsupported=mutate(p=>{
    const f=p.model.contributions.find(c=>c.id==="stem").field.program;
    f.nodes.push({id:"extra",op:"constant",type:"length",value:1});
  });
  await assert.rejects(()=>compileSeatAnalyticPacket(unsupported),/E_ANALYTIC_SUBSET/);
  console.log("STUDIO_A5A_ANALYTIC_PACKET_PASS",JSON.stringify({checks,maxField,maxRGB,bytes:packet.data.byteLength}));
});

function analyticRaySynthetic(trace,check){
  const part=(kind,center,half,clip=0,ratio=0,sn=1,cs=0)=>{
    const a=new Float32Array(48);
    a.set([...center,kind,...half,clip,ratio,sn,cs,1,...center,0,...half,0,100,120,140,0]);return a;
  };
  const packet=(...parts)=>({data:new Float32Array(parts.flatMap(p=>Array.from(p))),ids:parts.map((_,i)=>"p"+i)});
  const box=part(1,[0,0,0],[2,3,1]),sphere=part(2,[0,0,0],[4,4,4],1),
    sector=part(3,[0,0,0],[4,2,1],0,.5);
  const hit=(p,o,d,t,n,owner="p0")=>{
    const a=trace(p,o,d);
    check(a.status==="HIT"&&a.owner===owner,"hit "+JSON.stringify({o,d,a,owner}));
    check(Math.abs(a.t-t)<1e-7,"depth "+JSON.stringify({a,t}));
    if(n)check(a.n.every((v,i)=>Math.abs(v-n[i])<1e-7),"normal");
    check(a.rgb.every((v,i)=>v===[100,120,140][i]),"rgb");
  };
  const status=(p,o,d,s)=>check(trace(p,o,d).status===s,"status "+JSON.stringify({o,d,s,a:trace(p,o,d)}));
  hit(packet(box),[0,0,5],[0,0,-1],4,[0,0,1]);
  hit(packet(box),[0,0,-5],[0,0,2],2,[0,0,-1]);
  status(packet(box),[2,0,5],[0,0,-1],"UNRESOLVED");
  status(packet(box),[3,0,5],[0,0,-1],"MISS");
  status(packet(box),[0,0,0],[0,0,-1],"UNRESOLVED");
  hit(packet(sphere),[0,0,5],[0,0,-1],4,[0,0,1]);
  hit(packet(sphere),[6,0,0],[-1,0,0],2,[1,0,0]);
  status(packet(sphere),[6,4,0],[-1,0,0],"UNRESOLVED");
  hit(packet(sector),[-6,0,0],[1,0,0],2,[-1,0,0]);
  hit(packet(sector),[0,0,0],[-1,0,0],2,[1,0,0]);
  hit(packet(sector),[2,1.5,0],[-1,0,0],2,[1,0,0]);
  hit(packet(sector),[-1.5,0,0],[0,1,0],Math.sqrt(1-(1.5/2)**2),null);
  hit(packet(sector),[-1.5,-5,0],[0,1,0],5-2*Math.sqrt(1-(1.5/4)**2),null);
  hit(packet(sector),[-1.5,5,0],[0,-1,0],5-2*Math.sqrt(1-(1.5/4)**2),null);
  status(packet(sector),[0,0,5],[0,0,-1],"MISS");
  status(packet(sector),[1,0,5],[0,0,-1],"MISS");
  const back=part(1,[0,0,-5],[2,3,1]);
  hit(packet(back,box),[0,0,5],[0,0,-1],4,[0,0,1],"p1");
  hit(packet(box,back),[0,0,5],[0,0,-1],4,[0,0,1]);
  status(packet(box,box),[0,0,5],[0,0,-1],"UNRESOLVED");
  const mutated=part(3,[2,0,0],[6,2,1],0,.25);
  hit(packet(mutated),[-10,0,0],[1,0,0],6,[-1,0,0]);
  hit(packet(mutated),[2,0,0],[-1,0,0],1.5,[1,0,0]);
}
test("A5b.1 synthetic analytic ray intervals",()=>{
  analyticRaySynthetic(traceAnalyticPacket,(ok,msg)=>assert.ok(ok,msg));
});
test("A5b.1 parameterized first-hit reference against original regular rays and Core",async()=>{
  const text=await buildSeatResearchBundle(),packet=await compileSeatAnalyticPacket(text);
  const opened=await openSeatResearchBundle(text);
  const field=preparePackage(opened.package,opened.resolveVolume);
  let regular=0,misses=0,uncertain=0,certified=0,maxDepth=0,maxColor=0;
  for(const zoom of [1,4,100])for(let k=0;k<8;k++){
    const cam=surfaceCamera(seatResearchFit(),k*Math.PI/4,.43,zoom,48,36);
    for(let y=0;y<36;y++)for(let x=0;x<48;x++){
      const {o,d}=cam(x,y),a=traceAnalyticPacket(packet,o,d),b=seatResearchRay(o,d);
      if(a.status==="UNRESOLVED"){uncertain++;continue;}
      if(b.status==="UNRESOLVED")continue;
      assert.equal(a.status,b.status);
      if(a.status==="MISS"){misses++;continue;}
      assert.equal(a.owner,b.owner);
      maxDepth=Math.max(maxDepth,Math.abs(a.t-b.t));
      assert.ok(Math.abs(a.t-b.t)<2e-5);
      assert.ok(a.n.every((v,i)=>Math.abs(v-b.n[i])<2e-5));
      for(let c=0;c<3;c++){maxColor=Math.max(maxColor,Math.abs(a.rgb[c]-b.rgb[c]));assert.ok(Math.abs(a.rgb[c]-b.rgb[c])<.02)}
      const p=t=>o.map((v,i)=>v+t*d[i]);
      // The independent semantic Core must be outside just before and inside just after regular entry.
      assert.ok(Math.abs(field(p(a.t)).value)<1e-4);
      // Probe at two scales; near a seam, a finite probe may cross another boundary.
      const outside=field(p(a.t-.001)).value,inside=field(p(a.t+.001)).value;
      if(outside>1e-4&&inside< -1e-4)certified++;
      regular++;
    }
  }
  assert.ok(regular>1000&&misses>1000&&certified>1000);
  console.log("STUDIO_A5B1_ANALYTIC_RAY_PASS",JSON.stringify({regular,misses,uncertain,certified,maxDepth,maxColor}));
});
test("A5c packet camera preserves orthographic rays and navigation",async()=>{
  const packet=await compileSeatAnalyticPacket(await buildSeatResearchBundle());
  let checked=0,maxOrigin=0,maxDirection=0;
  for(const zoom of [.3,1,4,100])for(const yaw of [0,.5,1.7,3.8])for(const pitch of [-1.4,0,.43,1.4]){
    const width=280,height=210,pan=[7,-3,2],params=analyticGpuCamera(packet,{yaw,pitch,zoom,pan,width,height});
    assert.equal(params.byteLength,64);
    const cam=surfaceCamera(seatResearchFit(),yaw,pitch,zoom,width,height,pan);
    for(const [x,y] of [[0,0],[279,209],[139,104],[17,93]]){
      const a=cam(x,y),f=Math.fround,o=[0,1,2].map(i=>f(f(params[i]+f(x*params[4+i]))+f(y*params[8+i])));
      for(let i=0;i<3;i++){maxOrigin=Math.max(maxOrigin,Math.abs(a.o[i]-o[i]));maxDirection=Math.max(maxDirection,Math.abs(a.d[i]-params[12+i]));assert.ok(Math.abs(a.o[i]-o[i])<.0001);assert.ok(Math.abs(a.d[i]-params[12+i])<1e-7);}
      checked++;
    }
  }
  assert.throws(()=>analyticGpuCamera(packet,{yaw:0,pitch:0,zoom:0,width:280,height:210}),/E_ANALYTIC_GPU_CAMERA/);
  const altered={data:packet.data.slice()};for(let k=0;k<altered.data.length;k+=48)altered.data[k]+=5;
  const p={yaw:.4,pitch:.6,zoom:1,width:280,height:210},before=analyticGpuCamera(packet,p),after=analyticGpuCamera(altered,p);
  assert.ok(Math.abs(after[0]-before[0]-5)<1e-5);assert.deepEqual(after.slice(4),before.slice(4));
  console.log("STUDIO_A5C_PACKET_CAMERA_PASS",JSON.stringify({checked,maxOrigin,maxDirection}));
});

test("A6 bounded analytic bundles: independent IDs, exact bytes and resource closure",async()=>{
  const text=await buildSeatResearchBundle(),original=await admitAnalyticBundle(text);
  const canonical=x=>Array.isArray(x)?"["+x.map(canonical).join(",")+"]":x!==null&&typeof x==="object"?
    "{"+Object.keys(x).sort().map(k=>JSON.stringify(k)+":"+canonical(x[k])).join(",")+"}":JSON.stringify(x);
  const hash=s=>createHash("sha256").update(s,"utf8").digest("hex");
  function variant(change){
    const b=JSON.parse(text),p=JSON.parse(b.package),a=JSON.parse(b.appearance);
    b.format="fgm-analytic-bundle/1";a.format="fgm-analytic-appearance/1";
    change(p,a,b);a.model=identifyPackage(p).model;b.package=serializePackage(p).toString("utf8");
    b.appearance=canonical(a);b.appearance_sha256=hash(b.appearance);return canonical(b);
  }
  function box(p,a,b){
    const c=p.model.contributions.find(c=>c.id==="stem");c.id="custom_box";
    p.model.contributions=[c];p.model.volumes={};b.resources={};a.parts={custom_box:a.parts.stem};
  }
  const one=variant(box),first=await readAnalyticBundleBytes(new TextEncoder().encode(one));
  assert.equal(first.text,one);assert.equal(first.digest,hash(one));assert.deepEqual(first.packet.ids,["custom_box"]);
  assert.equal(first.packet.data.byteLength,192);assert.notEqual(first.packet.model,original.packet.model);
  const two=variant((p,a,b)=>{
    const source=p.model.contributions.find(c=>c.id==="upright"),copy=structuredClone(source);
    copy.id="other_curve";copy.field.program.nodes[0].source="other";
    const old=p.model.volumes.sector,d=JSON.parse(b.resources[old.sha256]);d.center[0]+=3;
    const resource=canonical(d),digest=hash(resource);p.model.volumes.other={format:"axis_sector_v1",sha256:digest};
    b.resources[digest]=resource;p.model.contributions.push(copy);a.parts.other_curve=structuredClone(a.parts.upright);
  });
  const second=await admitAnalyticBundle(two);assert.equal(second.packet.ids.length,5);assert.equal(second.packet.data.byteLength,960);
  const recolored=await admitAnalyticBundle(variant((p,a,b)=>{box(p,a,b);a.unobserved_rgb=[230,20,50]}));
  assert.equal(recolored.packet.model,first.packet.model);assert.notEqual(recolored.packet.appearance,first.packet.appearance);assert.notEqual(recolored.digest,first.digest);
  const frame=renderAnalyticPacket(first.packet,.7,.5,1,32,24),changed=renderAnalyticPacket(recolored.packet,.7,.5,1,32,24);
  assert.ok(frame.counts.HIT>0&&frame.counts.MISS>0);assert.notDeepEqual(frame.data,changed.data);
  assert.deepEqual(frame.data,renderAnalyticPacket((await admitAnalyticBundle(first.text)).packet,.7,.5,1,32,24).data);
  await assert.rejects(()=>admitAnalyticBundle(one+" "));
  await assert.rejects(()=>readAnalyticBundleBytes(new Uint8Array([0xff])));
  await assert.rejects(()=>readAnalyticBundleBytes(new Uint8Array(65537)));
  await assert.rejects(()=>readAnalyticBundleBytes(new Uint8Array([239,187,191,...new TextEncoder().encode(one)])));
  const extra=JSON.parse(one);extra.resources["0".repeat(64)]="{}";await assert.rejects(()=>admitAnalyticBundle(canonical(extra)));
  const broken=JSON.parse(two);delete broken.resources[Object.keys(broken.resources)[0]];await assert.rejects(()=>admitAnalyticBundle(canonical(broken)));
  const unsupported=variant((p,a,b)=>{box(p,a,b);p.model.contributions[0].field.program.nodes.push({id:"extra",op:"constant",type:"length",value:1})});
  await assert.rejects(()=>admitAnalyticBundle(unsupported));
  const unknown=JSON.parse(one);unknown.format="future";await assert.rejects(()=>admitAnalyticBundle(canonical(unknown)));
  const unused=variant((p,a,b)=>{const c=p.model.contributions.find(c=>c.id==="stem");p.model.contributions=[c];a.parts={stem:a.parts.stem}});
  await assert.rejects(()=>admitAnalyticBundle(unused));
  console.log("STUDIO_A6_BUNDLE_PASS",JSON.stringify({originalBytes:original.text.length,oneBytes:one.length,oneParts:1,twoResourcesParts:5,exactBytes:true,independentColor:true,negative:9}));
});

test("A7a finite constructive detail: exact similarity, lineage, bounded recursion",async()=>{
  const base=await buildSeatResearchBundle(),before=await admitAnalyticBundle(base);
  const canonical=x=>Array.isArray(x)?"["+x.map(canonical).join(",")+"]":x!==null&&typeof x==="object"?
    "{"+Object.keys(x).sort().map(k=>JSON.stringify(k)+":"+canonical(x[k])).join(",")+"}":JSON.stringify(x);
  const hash=s=>createHash("sha256").update(s,"utf8").digest("hex");
  const rule={format:"fgm-analytic-detail/1",parent:before.digest,template:"stem",namespace:"detail",
    origin:[-10,0,0],scale:1,depth:2,children:[{offset:[-4,0,4],ratio:.5},{offset:[4,0,4],ratio:.5}],
    region:{lo:[-18,-3,-3],hi:[-2,3,8]}};
  const recipe=canonical(rule),out=await expandAnalyticDetail(base,recipe),again=await expandAnalyticDetail(base,recipe);
  assert.deepEqual(out,again);assert.equal(out.parent,hash(base));assert.equal(out.recipe,hash(recipe));assert.equal(out.digest,hash(out.text));
  assert.equal(out.instances.length,7);
  const expected=[
    ["detail_r",[-10,0,0],1,0],
    ["detail_r_0",[-14,0,4],.5,1],
    ["detail_r_0_0",[-16,0,6],.25,2],
    ["detail_r_0_1",[-12,0,6],.25,2],
    ["detail_r_1",[-6,0,4],.5,1],
    ["detail_r_1_0",[-8,0,6],.25,2],
    ["detail_r_1_1",[-4,0,6],.25,2]];
  assert.deepEqual(out.instances,expected.map(([id,center,scale,depth])=>({id,center,scale,depth})));
  const after=await admitAnalyticBundle(out.text),a=await openSeatResearchBundle(base),b=await openSeatResearchBundle(out.text);
  assert.equal(after.packet.ids.length,11);assert.equal(after.packet.data.byteLength,2112);
  assert.equal(serializePackage(b.package).toString("utf8"),JSON.parse(out.text).package);
  assert.equal(deriveSeed(b.package,"model"),b.package.model.seed);
  assert.equal(deriveSeed(b.package,"surface"),b.appearance.seed);
  assert.equal(identifyPackage(b.package).model,after.packet.model);
  for(const c of a.package.model.contributions){
    assert.deepEqual(b.package.model.contributions.find(x=>x.id===c.id),c);
    assert.deepEqual(b.appearance.parts[c.id],a.appearance.parts[c.id]);
    const old=before.packet.ids.indexOf(c.id)*48,next=after.packet.ids.indexOf(c.id)*48;
    assert.deepEqual(after.packet.data.slice(next,next+48),before.packet.data.slice(old,old+48));
  }
  const old=preparePackage(a.package,a.resolveVolume),next=preparePackage(b.package,b.resolveVolume);
  let checked=0;
  for(let x=-20;x<22;x++)for(let y=-4;y<18;y++)for(let z=-3;z<24;z++){
    const p=[x+.21,y+.17,z+.13],orig=old(p),result=next(p);
    const generated=expected.find(([,c,s])=>p.every((v,i)=>Math.abs(v-c[i])<[1.25,1.25,1.3125][i]*s));
    assert.equal(result.value<0,orig.value<0||Boolean(generated));
    if(generated)assert.equal(result.contributor,generated[0]);
    else if(orig.value<0)assert.equal(result.contributor,orig.contributor);
    checked++;
  }
  for(const [id,center,s] of expected){
    const hit=traceAnalyticPacket(after.packet,[center[0],center[1],20],[0,0,-1]);
    assert.equal(hit.status,"HIT");assert.equal(hit.owner,id);assert.equal(hit.inferred,true);
    assert.ok(Math.abs(hit.t-(20-center[2]-1.3125*s))<1e-8);
    assert.deepEqual(hit.rgb,[125,130,138]);
  }
  assert.equal(traceAnalyticPacket(after.packet,[-10,2.5,20],[0,0,-1]).status,"MISS");
  const image=renderAnalyticPacket(after.packet,.7,.43,1,80,60);
  assert.deepEqual(image.data,renderAnalyticPacket((await admitAnalyticBundle(out.text)).packet,.7,.43,1,80,60).data);
  // Resource-based and clipped-sphere templates use the same similarity.
  for(const template of ["upright","lower_plate"]){
    const q={...rule,template,namespace:"clone",origin:[-8,0,0],scale:.5,depth:0,children:[],
      region:{lo:[-12,-4,-5],hi:[-4,4,5]}};
    const out=await expandAnalyticDetail(base,canonical(q)),bundle=await openSeatResearchBundle(out.text),compiled=await admitAnalyticBundle(out.text);
    const k=compiled.packet.ids.indexOf("clone_r")*48;
    assert.deepEqual(Array.from(compiled.packet.data.slice(k,k+3)),[-8,0,0]);
    assert.equal(compiled.packet.data[k+11],0);
    assert.equal(Object.keys(bundle.package.model.volumes).length,template==="upright"?2:1);
    if(template==="upright"){
      const field=preparePackage(bundle.package,bundle.resolveVolume);
      assert.equal(field([-10.5,0,0]).contributor,"clone_r");assert.equal(field([-8,0,0]).value<0,false);
      assert.deepEqual(Array.from(compiled.packet.data.slice(k+4,k+7)),[2.875,2.875,4.25]);
    }else assert.equal(compiled.packet.data[k+7],.5);
  }
  const negatives=[
    {...rule,parent:"0".repeat(64)},{...rule,template:"absent"},{...rule,depth:3},
    {...rule,region:{lo:[-11,-1,-1],hi:[-9,1,1]}},{...rule,scale:.1},
    {...rule,children:[{offset:[0,0,0],ratio:1}]},{...rule,format:"future"},{...rule,extra:1},
    {...rule,parent:out.digest}];
  for(const bad of negatives)await assert.rejects(()=>expandAnalyticDetail(base,canonical(bad)));
  const collide={...rule,parent:out.digest,depth:0,children:[]};
  await assert.rejects(()=>expandAnalyticDetail(out.text,canonical(collide)));
  await assert.rejects(()=>expandAnalyticDetail(base,recipe+" "));
  assert.equal(await buildSeatResearchBundle(),base);
  console.log("STUDIO_A7A_CONSTRUCTIVE_DETAIL_PASS",JSON.stringify({checked,generated:7,parts:11,bytes:out.text.length,negative:11,deterministic:true,inferred:true,resourceSimilarity:true}));
});

test("A7b.1 local motif profile: exact geometry, bounded basis, independent point oracle",async()=>{
  const text=await buildSeatResearchBundle(),old=await admitAnalyticBundle(text);
  const canonical=x=>Array.isArray(x)?"["+x.map(canonical).join(",")+"]":x!==null&&typeof x==="object"?
    "{"+Object.keys(x).sort().map(k=>JSON.stringify(k)+":"+canonical(x[k])).join(",")+"}":JSON.stringify(x);
  const hash=s=>createHash("sha256").update(s,"utf8").digest("hex");
  function variant(change=()=>{}){
    const b=JSON.parse(text),a=JSON.parse(b.appearance);
    b.format="fgm-analytic-bundle/1";a.format="fgm-analytic-appearance/2";a.algorithm="local_motif_rgb";a.version=2;
    for(const p of Object.values(a.parts))p.motifs=[];
    const p=a.parts.upper_plate;p.coefficients=[[30,40,50],...Array.from({length:6},()=>[0,0,0])];
    p.motifs=[
      {rgb:[80,20,10],factors:[{kind:"radial",center:.7,width:.12,power:2},{kind:"normal_z"}]},
      {rgb:[10,90,20],factors:[{kind:"periodic",phase:.25,count:8,sharpness:5},{kind:"height",center:.2,width:.15,power:4}]},
      {rgb:[20,10,70],factors:[{kind:"angle",center:.5,width:.2,power:2},{kind:"radial",center:.8,width:.3,power:4}]}
    ];
    change(a);b.appearance=canonical(a);b.appearance_sha256=hash(b.appearance);return canonical(b);
  }
  const input=variant(),admitted=await admitAnalyticBundle(input),p=admitted.packet,opened=await openSeatResearchBundle(input);
  assert.equal(p.model,old.packet.model);assert.notEqual(p.appearance,old.packet.appearance);
  assert.equal(p.stride,112);assert.equal(p.data.byteLength,1792);
  assert.deepEqual(analyticPacketFit(p),analyticPacketFit(old.packet));
  for(let i=0;i<p.ids.length;i++)assert.deepEqual(p.data.slice(i*112,i*112+12),old.packet.data.slice(i*48,i*48+12));
  const index=p.ids.indexOf("upper_plate"),part=opened.appearance.parts.upper_plate;
  const G=(x,c,w,power)=>Math.exp(-.5*((x-c)/w)**power),oracle=(q,n)=>{
    const rho=Math.hypot(q[0],q[1]),gate=Math.min(1,rho/.01);
    const a=G(rho,.7,.12,2)*Math.max(n[2],0);
    const b=gate*Math.exp(5*(Math.cos(8*(Math.atan2(q[1],q[0])-.25))-1))*G(q[2],.2,.15,4);
    const c=gate*G(Math.atan2(Math.abs(q[1]),-q[0]),.5,.2,2)*G(rho,.8,.3,4);
    return [30+80*a+10*b+20*c,40+20*a+90*b+10*c,50+10*a+20*b+70*c];
  };
  let max=0,checked=0;
  for(let r=0;r<=10;r++)for(let angle=0;angle<32;angle++)for(const z of [-.2,.2,.4]){
    const q=[r/10*Math.cos(angle*Math.PI/16),r/10*Math.sin(angle*Math.PI/16),z],
      point=q.map((v,i)=>part.center[i]+v*part.scale[i]),n=[0,0,angle%2?1:-1],want=oracle(q,n);
    const exact=opened.color("upper_plate",point,n).rgb,actual=sampleAnalyticPacket(p.data,index,point,n,p.stride);
    assert.equal(actual[0],sampleAnalyticPacket(old.packet.data,index,point,n)[0]);
    for(let c=0;c<3;c++){assert.ok(Math.abs(exact[c]-want[c])<1e-8);const error=Math.abs(actual[c+1]-want[c]);max=Math.max(max,error);assert.ok(error<.001);}
    checked++;
  }
  const oldFrame=renderAnalyticPacket(old.packet,.71,.43,1,64,48),frame=renderAnalyticPacket(p,.71,.43,1,64,48);
  assert.deepEqual(frame.counts,oldFrame.counts);assert.notDeepEqual(frame.data,oldFrame.data);
  const rule=canonical({format:"fgm-analytic-detail/1",parent:admitted.digest,template:"stem",namespace:"extra",
    origin:[-10,0,0],scale:1,depth:0,children:[],region:{lo:[-12,-2,-2],hi:[-8,2,2]}});
  const expanded=await expandAnalyticDetail(input,rule),e=await openSeatResearchBundle(expanded.text);
  assert.equal(e.appearance.version,2);assert.deepEqual(e.appearance.parts.upper_plate,part);
  assert.deepEqual(e.appearance.parts.extra_r.motifs,[]);assert.equal(e.appearance.parts.extra_r.coefficients,null);
  for(const change of [
    a=>a.parts.upper_plate.motifs[0].factors[0].width=0,
    a=>a.parts.upper_plate.motifs[0].factors[0].power=3,
    a=>a.parts.upper_plate.motifs[1].factors[0].count=17,
    a=>a.parts.upper_plate.motifs[1].factors[0].sharpness=100,
    a=>a.parts.upper_plate.motifs[2].factors[0].center=-1,
    a=>a.parts.upper_plate.motifs[0].factors[0].kind="unknown",
    a=>a.parts.upper_plate.motifs[0].factors[0].kind=["radial"],
    a=>a.parts.stem.motifs=[a.parts.upper_plate.motifs[0]],
    a=>a.parts.upper_plate.motifs=Array.from({length:5},()=>a.parts.upper_plate.motifs[0]),
    a=>a.parts.upper_plate.motifs[0].factors=[],
    a=>a.parts.upper_plate.motifs[0].factors[0].extra=1
  ])await assert.rejects(()=>admitAnalyticBundle(variant(change)));
  assert.equal(analyticMotifPartFloats,112);
  console.log("STUDIO_A7B1_MOTIF_PASS",JSON.stringify({checked,max,bytes:p.data.byteLength,geometryInvariant:true,negative:11,expansion:true}));
});

test("current gallery model is the exact fitted A7b.1 candidate",async()=>{
  const text=await buildCurrentSeatBundle(),a=await admitAnalyticBundle(text),old=await admitAnalyticBundle(await buildSeatResearchBundle());
  assert.equal(a.digest,"23cc5c7f1e5d9e44982fa4556816d7c992bd9b7a38e280c4a37b73cc32d495b2");
  assert.equal(a.packet.model,old.packet.model);assert.equal(text.length,6406);assert.equal(a.packet.stride,112);
  const b=await openSeatResearchBundle(text);assert.equal(Object.values(b.appearance.parts).reduce((n,p)=>n+p.motifs.length,0),8);
  assert.notDeepEqual(renderAnalyticPacket(a.packet,.71,.43,1,64,48).data,renderAnalyticPacket(old.packet,.71,.43,1,64,48).data);
  console.log("STUDIO_CURRENT_SEAT_PASS",a.digest);
});


test("A8-B2 portable rounded resources, field and analytic gradient",async()=>{
  const text=await buildCurrentSeatBundle(),old=await admitAnalyticBundle(text),b=JSON.parse(text),pkg=JSON.parse(b.package),a=JSON.parse(b.appearance);
  const canonical=x=>Array.isArray(x)?"["+x.map(canonical).join(",")+"]":x!==null&&typeof x==="object"?
    "{"+Object.keys(x).sort().map(k=>JSON.stringify(k)+":"+canonical(x[k])).join(",")+"}":JSON.stringify(x);
  const hash=s=>createHash("sha256").update(s,"utf8").digest("hex");
  const box={kind:"box",center:[12.3125,12,3.0625],half:[1.25,1.25,1.3125]},
    sphere={kind:"clipped_sphere",center:[12.125,11.875,6.75],radius:6.75,clip:2.625},
    sector={kind:"axis_sector",center:[11,12,13.75],half:[5.75,5.75,8.5],ratio:.65,angle:52.5};
  const all={kind:"all"},mask={kind:"halfspace",normal:[1,0,0],offset:0,width:1};
  const resource=(primitive,width,feature_min,mask=all)=>({primitive,rounding:{width},feature_min,mask,relief:null});
  const shapes={stem:resource(box,.125,2.5,mask),upper_plate:resource(sphere,.25,5.25),upright:resource(sector,.125,2)};
  const bundle=async(shapes,change=()=>{})=>{
    const env=structuredClone(b),p=structuredClone(pkg),app=structuredClone(a);
    for(const c of p.model.contributions){
      const shape=shapes[c.id];if(!shape)continue;
      const name="rounded_"+c.id,raw=canonical(shape),sha=hash(raw);
      p.model.volumes[name]={format:"analytic_relief_v1",sha256:sha};env.resources[sha]=raw;
      c.field.program={version:"fgm-0",nodes:[{id:"body",op:"volume",source:name}],root:"body"};
    }
    if(shapes.upright){delete env.resources[p.model.volumes.sector.sha256];delete p.model.volumes.sector;}
    change(p,env);
    p.generation.resources={parent:old.digest};
    p.model.seed=deriveSeed(p,"model");
    app.model=identifyPackage(p).model;
    env.package=serializePackage(p).toString("utf8");env.appearance=canonical(app);env.appearance_sha256=hash(env.appearance);
    return canonical(env);
  };
  const rounded=await bundle(shapes),packet=await compileRoundedAnalyticPacket(rounded),opened=await openSeatResearchBundle(rounded);
  assert.notEqual(opened.model,old.packet.model);
  assert.equal(packet.geometry.model,opened.model);assert.deepEqual(packet.geometry.ids,old.packet.ids);
  assert.equal(packet.geometry.data.byteLength,old.packet.data.byteLength);assert.equal(packet.rounding.byteLength,128);
  assert.equal(packet.data,undefined); // cannot be sent to the old ray path
  assert.deepEqual(traceAnalyticPacket(packet,[10,10,20],[0,0,-1]),{status:"UNRESOLVED"});
  await assert.rejects(()=>compileSeatAnalyticPacket(rounded),/E_ANALYTIC_SUBSET/);
  const admitted=await admitAnalyticBundle(rounded);
  assert.deepEqual(admitted.packet,packet);assert.equal(admitted.text,rounded);
  assert.equal(admitted.digest,hash(rounded));
  await assert.rejects(()=>compileRoundedAnalyticPacket(text),/E_ANALYTIC_SUBSET/);
  for(let i=0;i<packet.geometry.ids.length;i++){
    assert.deepEqual(packet.geometry.data.slice(i*112,i*112+12),old.packet.data.slice(i*112,i*112+12));
    assert.deepEqual(packet.geometry.data.slice(i*112+12,(i+1)*112),old.packet.data.slice(i*112+12,(i+1)*112));
  }
  const exact=preparePackage(opened.package,opened.resolveVolume);
  let maxField=0,maxGradient=0,checked=0,regular=0,near=0,changed=0;
  // This grid has a minimum hard-face switching margin >2*step.
  const step=1e-6;
  for(const [id,shape] of Object.entries(shapes)){
    const index=packet.geometry.ids.indexOf(id),raw=canonical(shape);
    const evaluate=await prepareAnalyticReliefResource({format:"analytic_relief_v1",sha256:hash(raw)},raw);
    const p0=shape.primitive.center,h=shape.primitive.half??[shape.primitive.radius,shape.primitive.radius,shape.primitive.clip];
    for(let x=0;x<18;x++)for(let y=0;y<16;y++)for(let z=0;z<12;z++){
      const point=[x/17,y/15,z/11].map((v,i)=>p0[i]+h[i]*(2*v-1.00013));
      const ref=evaluate(point),v=sampleRoundedAnalyticPacket(packet,index,point);
      maxField=Math.max(maxField,Math.abs(ref.value-v.value));assert.ok(Math.abs(ref.value-v.value)<.00001);
      if(Math.abs(ref.value)>1e-5)assert.equal(ref.value<0,v.value<0);else near++;
      const whole=exact(point);
      const expected=Math.min(...packet.geometry.ids.map((_,j)=>sampleRoundedAnalyticPacket(packet,j,point).value));
      assert.ok(Math.abs(whole.value-expected)<.00001);
      const oldValue=sampleAnalyticPacket(old.packet.data,index,point,[0,0,1],112)[0];
      if(v.value-oldValue>1e-7)changed++;
      if(v.gradient&&ref.gradient){
        const numeric=[0,1,2].map(i=>{
          const l=point.slice(),r=point.slice();l[i]-=step;r[i]+=step;
          return (sampleRoundedAnalyticPacket(packet,index,r).value-sampleRoundedAnalyticPacket(packet,index,l).value)/(2*step);
        });
        const discrepancy=Math.hypot(...numeric.map((x,i)=>x-v.gradient[i]));
        // Every reported regular gradient is tested; no discrepancy-based exclusion.
        assert.ok(discrepancy<1e-5,JSON.stringify({id,point,discrepancy}));
        maxGradient=Math.max(maxGradient,discrepancy);regular++;
        if(v.normal)assert.ok(Math.abs(Math.hypot(...v.normal)-1)<1e-12);
      }
      checked++;
    }
  }
  assert.ok(regular>9500&&changed>100);
  // Analytic box with equal active planes, protected sharp edge, zero gradient at centre.
  const bi=packet.geometry.ids.indexOf("stem"),p=box.center;
  const v=sampleRoundedAnalyticPacket(packet,bi,[p[0]+1.25-.03125,p[1]+1.25-.03125,p[2]]);
  assert.ok(Math.abs(v.value)<1e-12);assert.ok(v.normal&&Math.abs(v.normal[0]-Math.SQRT1_2)<1e-12&&Math.abs(v.normal[1]-Math.SQRT1_2)<1e-12);
  const protectedEdge=sampleRoundedAnalyticPacket(packet,bi,[p[0]-1.25,p[1]+1.25,p[2]]);
  assert.equal(protectedEdge.value,0);assert.equal(protectedEdge.gradient,null);
  assert.equal(sampleRoundedAnalyticPacket(packet,bi,p).normal,null);
  const zero=await compileRoundedAnalyticPacket(await bundle({stem:resource(box,0,2.5)}));
  for(let i=0;i<100;i++){
    const p=[10+i*.03,11+i*.02,3];
    assert.equal(sampleRoundedAnalyticPacket(zero,bi,p).value,sampleAnalyticPacket(old.packet.data,bi,p,[0,0,1],112)[0]);
  }
  const valid=shapes.stem,raw=canonical(valid);
  for(const invalid of [
    {...valid,relief:{}},{...valid,feature_min:0},{...valid,feature_min:3},
    {...valid,rounding:{width:.3}},{...valid,mask:{...mask,normal:[0,0,0]}},
    {...valid,mask:{...mask,width:0}},{...valid,primitive:{...box,half:[0,1,1]}},
    {...valid,primitive:{...sphere,clip:sphere.radius}},{...valid,primitive:{...sector,angle:91}},
    {...valid,primitive:{...sector,ratio:1}},{...valid,extra:1}
  ]){
    const s=canonical(invalid);await assert.rejects(()=>prepareAnalyticReliefResource({format:"analytic_relief_v1",sha256:hash(s)},s));
  }
  for(const s of [raw+" ","\uFEFF"+raw,raw.replace('"width":0.125','"width":0.125,"width":0.125'),raw+"\u0000"])
    await assert.rejects(()=>prepareAnalyticReliefResource({format:"analytic_relief_v1",sha256:hash(s)},s));
  await assert.rejects(()=>prepareAnalyticReliefResource({format:"analytic_relief_v1",sha256:"0".repeat(64)},raw));
  await assert.rejects(async()=>compileRoundedAnalyticPacket(await bundle({stem:resource(box,1e-8,2.5)})),/E_ANALYTIC_SUBSET/);
  await assert.rejects(async()=>compileRoundedAnalyticPacket(await bundle({upper_plate:resource({...sphere,clip:sphere.radius-1e-12},.125,2)})),/E_ANALYTIC_SUBSET/);
  await assert.rejects(async()=>compileRoundedAnalyticPacket(await bundle({stem:valid},(p,e)=>{
    const d=p.model.volumes.rounded_stem;p.model.volumes.conflict={...d,format:"axis_sector_v1"};
  })));
  console.log("STUDIO_A8B2_ROUNDED_PACKET_PASS",JSON.stringify({checked,regular,near,changed,maxField,maxGradient,bytes:packet.rounding.byteLength,negative:19,oldViewerReject:true}));
  const plainFrame=renderAnalyticPacket(old.packet,.71,.43,1,80,60);
  const roundedFrame=renderAnalyticPacket(admitted.packet,.71,.43,1,80,60);
  assert.notDeepEqual(plainFrame.data,roundedFrame.data);
  assert.deepEqual(roundedFrame,renderAnalyticPacket(admitted.packet,.71,.43,1,80,60));
  const zeroFrame=renderAnalyticPacket(zero,.71,.43,1,80,60);
  assert.deepEqual(zeroFrame,plainFrame);
  await assert.rejects(()=>expandAnalyticDetail(rounded,"{}"),/E_ANALYTIC_DETAIL/);
  console.log("STUDIO_A8B3B2_CPU_FRAME_PASS",JSON.stringify({pixels:4800,rounded:roundedFrame.counts,zeroExact:true,deterministic:true}));
});


test("A8-B3a bounded rounded rays: real depth, conservative order and regular normals",()=>{
  const part=(kind,center,half,extra=[0,0,0,0],width=.125,mask=[0,0,1,0,0,0])=>{
    const data=new Float32Array(48);
    data.set([...center,kind,...half,extra[0],...extra.slice(1),1,...center,0,1,1,1,0,80,120,160,0]);
    return {data,rounding:new Float32Array([width,...mask,1])};
  };
  const make=(...parts)=>({geometry:{ids:parts.map((_,i)=>"part"+i),data:new Float32Array(parts.flatMap(p=>Array.from(p.data)))},
    rounding:new Float32Array(parts.flatMap(p=>Array.from(p.rounding)))});
  const box=part(1,[0,0,0],[1,1,1]),sphere=part(2,[0,0,0],[2,2,2],[1,0,0,0]),
    sector=part(3,[0,0,0],[2,3,1],[0,.5,1,0]);
  const b=make(box),trace=(p,o,d,options)=>traceRoundedAnalyticPacket(p,o,d,options);
  const corner=trace(b,[3,.98,0],[-1,0,0]);
  assert.equal(corner.status,"HIT");
  assert.ok(corner.bracket[0]<=2.045&&corner.bracket[1]>=2.045);
  assert.ok(Math.abs(corner.t-2.045)<=1e-4);
  assert.ok(Math.hypot(corner.n[0]-2/Math.sqrt(13),corner.n[1]-3/Math.sqrt(13),corner.n[2])<.001);
  assert.ok(corner.evaluations<=256);
  const face=trace(b,[3,0,0],[-2,0,0]);assert.equal(face.status,"HIT");
  assert.ok(face.bracket[0]<=1&&face.bracket[1]>=1);
  assert.deepEqual(face.n,[1,0,0]);
  const protectedBox=make(part(1,[0,0,0],[1,1,1],[0,0,0,0],.125,[1,0,1,1,0,0]));
  const protectedFace=trace(protectedBox,[-3,.98,0],[1,0,0]);
  assert.equal(protectedFace.status,"HIT");assert.ok(Math.abs(protectedFace.t-2)<1e-4);
  assert.equal(trace(make(sector),[-.5,0,3],[0,0,-1]).status,"MISS");
  assert.equal(trace(b,[0,0,0],[1,0,0]).status,"UNRESOLVED");
  assert.equal(trace(b,[3,1,0],[-1,0,0]).status,"UNRESOLVED");
  assert.equal(trace(b,[3,1.01,0],[-1,0,0]).status,"MISS");
  assert.equal(trace(b,[3,.98,0],[-1,0,0],{budget:1}).status,"UNRESOLVED");
  assert.equal(trace(make(box,box),[3,0,0],[-1,0,0]).status,"UNRESOLVED");
  const zero=make(part(1,[0,0,0],[1,1,1],[0,0,0,0],0));
  assert.deepEqual(trace(zero,[3,.98,0],[-1,0,0]),{...traceAnalyticPacket(zero.geometry,[3,.98,0],[-1,0,0]),evaluations:0});
  const front=trace(make(part(1,[-3,0,0],[1,1,1]),box),[4,0,0],[-1,0,0]);
  assert.equal(front.status,"HIT");assert.equal(front.owner,"part1");
  let hits=0,misses=0,unresolved=0,changed=0,maxError=0,maxNormal=0,maxWork=0,checked=0;
  // Independent dense sign sampling and bisection; zero sample must not
  // hide a subsequent negative sample. This is not an interval certificate.
  for(const shape of [box,sphere,sector]){
    const p=make(shape);
    for(const direction of [[0,0,-1],[-1,0,0],[0,-1,0]]){
      const axis=direction.findIndex(x=>x!==0),other=[0,1,2].filter(i=>i!==axis);
      for(let i=0;i<21;i++)for(let j=0;j<21;j++){
        const o=[0,0,0];o[axis]=5;o[other[0]]=(i-10+.17)*.27;o[other[1]]=(j-10+.31)*.27;
        const at=t=>o.map((x,k)=>x+t*direction[k]),field=t=>sampleRoundedAnalyticPacket(p,0,at(t)).value;
        const result=trace(p,o,direction);maxWork=Math.max(maxWork,result.evaluations);
        let bracket=null,last=field(0);
        for(let k=1;k<=500;k++){
          const next=k*.02,v=field(next);
          if(last>=0&&v<0){bracket=[next-.02,next];break;}
          last=v;
        }
        let want=null;
        if(bracket){for(let k=0;k<40;k++){
          const m=(bracket[0]+bracket[1])/2;
          if(field(m)>=0)bracket[0]=m;else bracket[1]=m;
        }want=(bracket[0]+bracket[1])/2;}
        if(result.status==="HIT"){
          assert.ok(want!==null,JSON.stringify({o,direction,result}));
          assert.ok(want>=result.bracket[0]-1e-9&&want<=result.bracket[1]+1e-9,JSON.stringify({o,direction,result,want}));
          maxError=Math.max(maxError,Math.abs(want-result.t));
          const point=at(want),h=1e-6;
          const g=[0,1,2].map(axis=>{
            const l=point.slice(),r=point.slice();l[axis]-=h;r[axis]+=h;
            return (sampleRoundedAnalyticPacket(p,0,r).value-sampleRoundedAnalyticPacket(p,0,l).value)/(2*h);
          }),len=Math.hypot(...g);
          const err=Math.hypot(...result.n.map((v,i)=>v-g[i]/len));
          assert.ok(err<.01);maxNormal=Math.max(maxNormal,err);hits++;
          const old=traceAnalyticPacket(p.geometry,o,direction);
          if(old.status==="HIT"&&result.t-old.t>1e-4)changed++;
        }else if(result.status==="MISS"){assert.equal(want,null);misses++;}
        else unresolved++;
        checked++;
      }
    }
  }
  assert.ok(hits>400&&misses>1000&&changed>10&&maxWork<=256&&unresolved<checked*.15,
    JSON.stringify({checked,hits,misses,unresolved,changed,maxWork}));
  console.log("STUDIO_A8B3A_ROUNDED_RAYS_PASS",JSON.stringify({checked,hits,misses,unresolved,changed,maxError,maxNormal,maxWork,corner:corner.t}));

  // Off-axis rays and mixed ownership: deterministic independent scan.
  const shapes=[
    make(part(1,[0,0,0],[1,1,1],[0,0,0,0],.125,[1,-.4,1,1,0,0])),
    make(sphere),
    make(part(3,[0,0,0],[2,3,1],[0,.5,Math.SQRT1_2,Math.SQRT1_2])),
    make(sector,part(1,[0,0,-1.7],[.8,.8,.5],[0,0,0,0],0))
  ];
  let state=0x5fa854;
  const rng=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296};
  const vec=()=>Array.from({length:3},()=>rng()*2-1);
  const unit=v=>{const l=Math.hypot(...v);return v.map(x=>x/l)};
  let obliqueHits=0,obliqueMisses=0,obliqueUnresolved=0,maxOblique=0;
  const work=[],shapeResults=[];
  for(const [si,p] of shapes.entries()){
    let h=0,m=0,u=0;
    for(let i=0;i<160;i++){
      const o=unit(vec()).map(x=>x*5),target=vec().map(x=>x*2.7),d=unit(target.map((x,j)=>x-o[j]));
      const at=t=>o.map((x,j)=>x+t*d[j]),field=t=>Math.min(...p.geometry.ids.map((_,j)=>sampleRoundedAnalyticPacket(p,j,at(t)).value));
      const result=trace(p,o,d);work.push(result.evaluations);
      let bracket=null,last=field(0);
      for(let k=1;k<=1400;k++){
        const x=k*.008,v=field(x);if(last>=0&&v<0){bracket=[x-.008,x];break}last=v;
      }
      let want=null;
      if(bracket){for(let k=0;k<40;k++){
        const x=(bracket[0]+bracket[1])/2;
        if(field(x)>=0)bracket[0]=x;else bracket[1]=x;
      }want=(bracket[0]+bracket[1])/2}
      if(result.status==="HIT"){
        assert.ok(want!==null&&want>=result.bracket[0]-1e-8&&want<=result.bracket[1]+1e-8,
          JSON.stringify({si,i,o,d,result,want}));
        const point=at(want),values=p.geometry.ids.map((_,j)=>sampleRoundedAnalyticPacket(p,j,point).value);
        assert.ok(Math.abs(values[result.part])<1e-8&&values.every(v=>v>=-1e-8));
        maxOblique=Math.max(maxOblique,Math.abs(want-result.t));obliqueHits++;h++;
      }else if(result.status==="MISS"){assert.equal(want,null);obliqueMisses++;m++;}
      else {obliqueUnresolved++;u++;}
    }
    assert.ok(h>20&&m>50&&u<=8);
    shapeResults.push({si,h,m,u});
  }
  work.sort((a,b)=>a-b);
  assert.ok(obliqueHits>180&&obliqueMisses>350&&obliqueUnresolved<=20&&work.at(-1)<=256);
  console.log("STUDIO_A8B3A_OBLIQUE_PASS",JSON.stringify({checked:640,hits:obliqueHits,misses:obliqueMisses,
    unresolved:obliqueUnresolved,maxDepth:maxOblique,p50:work[Math.floor(work.length*.5)],
    p95:work[Math.floor(work.length*.95)],maxWork:work.at(-1),shapeResults}));
});


test("A8-C1 deterministic geometric displacement, gradients and seed binding",async()=>{
  const canonical=x=>Array.isArray(x)?"["+x.map(canonical).join(",")+"]":x!==null&&typeof x==="object"?
    "{"+Object.keys(x).sort().map(k=>JSON.stringify(k)+":"+canonical(x[k])).join(",")+"}":JSON.stringify(x);
  const hash=s=>createHash("sha256").update(s,"utf8").digest("hex");
  const seeds=await deriveReliefSeeds("0".repeat(64),"upper_plate",4);
  assert.deepEqual(seeds,[320735348,2632329458,764881088,3320803997]);
  const h={anchor:[.125,-.375,.5],unit:1,frequency:3,amplitude:.04,decay:.25,octaves:4,seeds};
  const shape={primitive:{kind:"box",center:[0,0,0],half:[1,1,1]},rounding:{width:.125},mask:{kind:"halfspace",normal:[1,0,0],offset:-.4,width:1},feature_min:2,relief:h};
  const prepare=async x=>{const text=canonical(x);return prepareAnalyticReliefResource({format:"analytic_relief_v1",sha256:hash(text)},text);};
  const full=await prepare(shape),repeat=await prepare(shape),base=await prepare({...shape,relief:null});
  const other=await prepare({...shape,relief:{...h,seeds:await deriveReliefSeeds("1".repeat(64),"upper_plate",4)}});
  const prefix=await Promise.all(Array.from({length:5},(_,k)=>prepare({...shape,relief:{...h,octaves:k,seeds:seeds.slice(0,k)}})));
  const moved=await prepare({...shape,primitive:{...shape.primitive,center:[10,0,0]}});
  let changed=0,protectedCount=0,maxGrad=0,regular=0,maxTail=0,signChanges=0;
  for(let i=0;i<16;i++)for(let j=0;j<16;j++)for(let k=0;k<8;k++){
    const p=[(i-7.31)*.17,(j-7.17)*.16,(k-3.23)*.3],v=full(p),b=base(p);
    assert.deepEqual(v,repeat(p));
    assert.ok(Math.abs(v.value-moved([p[0]+10,p[1],p[2]]).value)<1e-12);
    if(p[0]<=-.4){assert.deepEqual(v,b);protectedCount++;}
    else if(Math.abs(v.value-other(p).value)>1e-7)changed++;
    if((v.value<0)!==(b.value<0))signChanges++;
    for(let n=0;n<=4;n++){
      const q=prefix[n](p),tail=.04*.25**n*(1-.25**(4-n))/.75;
      const gradTail=3*Math.sqrt(3)*.04*3*Array.from({length:4-n},(_,i)=>.5**(i+n)).reduce((a,b)=>a+b,0)+1.5*tail;
      assert.ok(Math.abs(v.value-q.value)<=tail+1e-12);
      if(v.gradient&&q.gradient)assert.ok(Math.hypot(...v.gradient.map((x,i)=>x-q.gradient[i]))<=gradTail+1e-12);
      if(tail>0)maxTail=Math.max(maxTail,Math.abs(v.value-q.value)/tail);
    }
    if(v.gradient){
      const eps=1e-6,d=[0,1,2].map(axis=>{const l=p.slice(),r=p.slice();l[axis]-=eps;r[axis]+=eps;return (full(r).value-full(l).value)/(2*eps);});
      const e=Math.hypot(...v.gradient.map((x,i)=>x-d[i]));assert.ok(e<1e-5,JSON.stringify({p,e}));maxGrad=Math.max(maxGrad,e);regular++;
    }
  }
  assert.ok(changed>1000&&protectedCount>500&&regular>1900&&signChanges>0);
  // On a planar face the sign of the field at the old surface changes with h.
  let inward=0,outward=0;
  for(let i=0;i<25;i++)for(let j=0;j<25;j++){
    const p=[1,(i-12)*.06,(j-12)*.06];assert.equal(base(p).value,0);
    const v=full(p).value;if(v>1e-6)inward++;if(v< -1e-6)outward++;
  }
  assert.ok(inward>50&&outward>50);
  // On this central patch the face is isolated by >r throughout [.94,1.06],
  // mask=1, and |dh/dx|<=3*.04*3*(1+.5+.25+.125)=.675<1.
  // Hence a unique actual surface root lies in the bracket.
  let minShift=Infinity,maxShift=-Infinity,minSlope=Infinity,roots=0;
  for(let i=0;i<25;i++)for(let j=0;j<25;j++){
    const y=(i-12)*.06,z=(j-12)*.06;
    let lo=.94,hi=1.06;
    assert.ok(full([lo,y,z]).value<0&&full([hi,y,z]).value>0);
    for(let k=0;k<40;k++){const mid=(lo+hi)/2;if(full([mid,y,z]).value<0)lo=mid;else hi=mid;}
    const x=(lo+hi)/2,v=full([x,y,z]);assert.ok(Math.abs(v.value)<1e-12&&v.gradient&&v.gradient[0]>=.325-1e-12);
    minSlope=Math.min(minSlope,v.gradient[0]);minShift=Math.min(minShift,x-1);maxShift=Math.max(maxShift,x-1);roots++;
  }
  assert.ok(minShift<-.01&&maxShift>.01);
  const zero=await prepare({...shape,relief:{...h,amplitude:0}});
  for(const p of [[1,.2,.3],[-1,.1,.2],[0,0,0],[.4,.5,.6]])assert.deepEqual(zero(p),base(p));
  const invalid=[{...h,octaves:5},{...h,octaves:3},{...h,seeds:[0,1,-1,2]},
    {...h,seeds:[0,1,.5,2]},{...h,seeds:[0,1,4294967296,2]},{...h,unit:0},
    {...h,decay:0},{...h,frequency:9},{...h,anchor:[65,0,0]},{...h,amplitude:.125}];
  for(const relief of invalid)await assert.rejects(()=>prepare({...shape,relief}),/E_ANALYTIC_RELIEF/);
  console.log("STUDIO_A8C1_SURFACE_ROOT_PASS",JSON.stringify({roots,minShift,maxShift,minSlope,negative:invalid.length,zeroExact:true}));
  // Bind the resource to the actual model seed and stable part, without
  // requiring its own digest in generation.resources.
  const text=await buildCurrentSeatBundle(),env=JSON.parse(text),p=JSON.parse(env.package),app=JSON.parse(env.appearance);
  p.generation.resources={parent:hash(text)};p.model.seed=deriveSeed(p,"model");
  const stem=p.model.contributions.find(c=>c.id==="stem"),good={...shape,relief:{...h,seeds:await deriveReliefSeeds(p.model.seed,"stem",4)}};
  function bundle(resource){
    const b=structuredClone(env),pkg=structuredClone(p),appearance=structuredClone(app);
    const c=pkg.model.contributions.find(c=>c.id==="stem"),raw=canonical(resource),digest=hash(raw);
    pkg.model.volumes.relief={format:"analytic_relief_v1",sha256:digest};b.resources[digest]=raw;
    c.field.program={version:"fgm-0",nodes:[{id:"body",op:"volume",source:"relief"}],root:"body"};
    appearance.model=identifyPackage(pkg).model;b.package=serializePackage(pkg).toString("utf8");
    b.appearance=canonical(appearance);b.appearance_sha256=hash(b.appearance);return canonical(b);
  }
  const valid=bundle(good),opened=await openSeatResearchBundle(valid);
  assert.notEqual(opened.model,(await openSeatResearchBundle(text)).model);
  assert.ok((await admitAnalyticBundle(valid)).packet.reliefData instanceof Uint32Array);
  await assert.rejects(()=>openSeatResearchBundle(bundle({...good,relief:{...good.relief,seeds}})),/E_SEAT_BUNDLE/);
  console.log("STUDIO_A8C1_RELIEF_PASS",JSON.stringify({checked:2048,changed,protectedCount,regular,maxGrad,maxTail,signChanges,inward,outward,seedBinding:true,viewerAdmitted:true}));
});


test("A8-C2a bounded first hit with actual geometric displacement",async()=>{
  // Mixed-word packet, independent of the resource compiler. Exact uint32
  // seeds intentionally exercise values that cannot be represented in f32.
  const part=(kind,center,half,extra=[0,0,0,0],width=.125,mask=[0,0,1,0,0,0])=>{
    const data=new Float32Array(48);
    data.set([...center,kind,...half,extra[0],...extra.slice(1),1,...center,0,1,1,1,0,80,120,160,0]);
    return {data,rounding:new Float32Array([width,...mask,1])};
  };
  const make=(parts,seeds=[320735348,2632329458,764881088,3320803997],amplitude=.04)=>{
    const words=new Uint32Array(parts.length*12),f=new Float32Array(words.buffer);
    for(let i=0;i<parts.length;i++){
      f.set([.125,-.375,.5,1,3,i===0?amplitude:0,.25],i*12);
      words[i*12+7]=seeds.length;words.set(seeds,i*12+8);
    }
    return {rounded:{geometry:{ids:parts.map((_,i)=>"part"+i),data:new Float32Array(parts.flatMap(p=>Array.from(p.data)))},
      rounding:new Float32Array(parts.flatMap(p=>Array.from(p.rounding)))},reliefData:words};
  };
  const box=part(1,[0,0,0],[1,1,1]),sphere=part(2,[0,0,0],[2,2,2],[1,0,0,0]),
    ring=part(3,[0,0,0],[2,3,1],[0,.5,1,0]),mask=part(1,[0,0,0],[1,1,1],[0,0,0,0],.125,[1,-.4,1,1,0,0]);
  const p=make([box]),other=make([box],[0,1,4294967295,2147483648]),zero=make([box],undefined,0);
  const trace=(p,o,d,options)=>traceReliefAnalyticPacket(p,o,d,options);
  assert.deepEqual(trace(zero,[3,.2,.3],[-1,0,0]),traceRoundedAnalyticPacket(p.rounded,[3,.2,.3],[-1,0,0]));
  assert.equal(traceRoundedAnalyticPacket(p,[3,.2,.3],[-1,0,0]).status,"UNRESOLVED");
  assert.equal(trace(p,[3,.2,.3],[-1,0,0],{budget:1}).status,"UNRESOLVED");
  assert.equal(trace(p,[0,0,0],[1,0,0]).status,"UNRESOLVED");
  assert.equal(trace(p,[3,1.08,0],[-1,0,0]).status,"MISS");
  assert.equal(trace(make([ring]),[-.5,0,3],[0,0,-1]).status,"MISS");
  let displaced=0,seedChanged=0,expanded=0,protectedCount=0,maxError=0,maxNormal=0,hits=0,misses=0,unresolved=0,checked=0;
  const work=[];
  function check(p,o,d){
    const mag=Math.hypot(...d),dir=d.map(v=>v/mag),at=t=>o.map((v,i)=>v+t*dir[i]);
    const field=t=>Math.min(...p.rounded.geometry.ids.map((_,j)=>sampleReliefAnalyticPacket(p,j,at(t)).value));
    const result=trace(p,o,d);assert.deepEqual(result,trace(p,o,d));work.push(result.evaluations);checked++;
    let last=field(0),bracket=null;
    for(let i=1;i<=2000;i++){
      const t=i*.005,v=field(t);
      if(last>=0&&v<0){bracket=[t-.005,t];break;}last=v;
    }
    let want=null;
    if(bracket){for(let i=0;i<40;i++){const t=(bracket[0]+bracket[1])/2;if(field(t)>=0)bracket[0]=t;else bracket[1]=t;}want=(bracket[0]+bracket[1])/2;}
    if(result.status==="HIT"){
      assert.ok(want!==null&&want>=result.bracket[0]*mag-1e-8&&want<=result.bracket[1]*mag+1e-8,JSON.stringify({o,d,result,want}));
      const q=at(want),v=sampleReliefAnalyticPacket(p,result.part,q);
      assert.ok(Math.abs(v.value)<1e-8&&v.normal);
      const e=Math.hypot(...result.n.map((x,i)=>x-v.normal[i]));assert.ok(e<.02);maxNormal=Math.max(maxNormal,e);
      maxError=Math.max(maxError,Math.abs(result.t*mag-want));hits++;
      const old=traceRoundedAnalyticPacket(p.rounded,o,d);
      if(old.status==="HIT"&&Math.abs(old.t-result.t)*mag>1e-4)displaced++;
      if(old.status==="MISS")expanded++;
    }else if(result.status==="MISS"){assert.equal(want,null);misses++;}
    else unresolved++;
    return result;
  }
  for(let i=0;i<15;i++)for(let j=0;j<15;j++){
    const o=[3,(i-7)*.09,(j-7)*.09],d=[-1,0,0],a=check(p,o,d),b=trace(other,o,d);
    assert.equal(a.status,"HIT");
    if(b.status==="HIT"&&Math.abs(a.t-b.t)>1e-4)seedChanged++;
    const protectedRay=[-3,o[1],o[2]],protectedPacket=make([mask]);
    const x=trace(protectedPacket,protectedRay,[1,0,0]),y=traceRoundedAnalyticPacket(protectedPacket.rounded,protectedRay,[1,0,0]);
    assert.equal(x.status,"HIT");assert.equal(y.status,"HIT");
    assert.ok(x.bracket[0]<=2&&x.bracket[1]>=2&&y.bracket[0]<=2&&y.bracket[1]>=2);
    assert.deepEqual(x.n,y.n);assert.deepEqual(x.rgb,y.rgb);protectedCount++;
  }
  // Grazing vertical rays outside the old x extent can meet protrusions.
  for(let i=0;i<12;i++)for(let j=0;j<12;j++)check(p,[1.002+i*.002,(j-5.5)*.11,3],[0,0,-1]);
  for(const model of [make([sphere]),make([ring]),make([mask]),make([ring,part(1,[0,0,-1.7],[.8,.8,.5])])]){
    for(const d of [[0,0,-1],[-1,0,0],[0,-1,0]]){
      const axis=d.findIndex(v=>v!==0),other=[0,1,2].filter(i=>i!==axis);
      for(let i=0;i<9;i++)for(let j=0;j<9;j++){
        const o=[0,0,0];o[axis]=5;o[other[0]]=(i-4+.17)*.57;o[other[1]]=(j-4+.31)*.57;
        check(model,o,d);
      }
    }
  }
  assert.ok(displaced>150&&seedChanged>180&&expanded>0&&protectedCount===225&&unresolved<checked*.35,
    JSON.stringify({checked,hits,misses,unresolved,displaced,seedChanged,expanded,protectedCount}));
  work.sort((a,b)=>a-b);assert.ok(work.at(-1)<=256);
  console.log("STUDIO_A8C2A_RELIEF_RAYS_PASS",JSON.stringify({checked,hits,misses,unresolved,displaced,seedChanged,expanded,protectedCount,maxError,maxNormal,
    p50:work[Math.floor(work.length*.5)],p95:work[Math.floor(work.length*.95)],maxWork:work.at(-1)}));
  // Oblique, deterministic ray corpus, including elliptic sector and mask.
  let state=0x5fa854;
  const rand=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296};
  const vector=()=>Array.from({length:3},()=>rand()*2-1);
  const unit=v=>{const l=Math.hypot(...v);return v.map(x=>x/l)};
  const before={checked,hits,misses,unresolved};
  for(const p of [make([mask]),make([sphere]),make([part(3,[0,0,0],[2,3,1],[0,.5,Math.SQRT1_2,Math.SQRT1_2])]),
    make([ring,part(1,[0,0,-1.7],[.8,.8,.5])])]){
    for(let i=0;i<80;i++){
      const o=unit(vector()).map(x=>x*5),target=vector().map(x=>x*2.7),d=unit(target.map((x,j)=>x-o[j]));
      check(p,o,d);
    }
  }
  assert.ok(hits-before.hits>60&&misses-before.misses>150&&unresolved-before.unresolved<40);
  console.log("STUDIO_A8C2A_OBLIQUE_PASS",JSON.stringify({checked:checked-before.checked,hits:hits-before.hits,
    misses:misses-before.misses,unresolved:unresolved-before.unresolved,maxError,maxNormal}));
  // Invalid mixed-word packets cannot reach the noise kernel.
  for(const mutate of [
    q=>q.reliefData=q.reliefData.slice(1),
    q=>q.reliefData=new Float32Array(q.reliefData),
    q=>q.reliefData[7]=5,
    q=>q.reliefData[7]=3,
    q=>new Float32Array(q.reliefData.buffer)[3]=0
  ]){
    const q={rounded:p.rounded,reliefData:p.reliefData.slice()};mutate(q);
    assert.equal(trace(q,[3,0,0],[-1,0,0]).status,"UNRESOLVED");
  }
});

test("A8-C2a compiler preserves the exact seed words and resource field",async()=>{
  const canonical=x=>Array.isArray(x)?"["+x.map(canonical).join(",")+"]":x!==null&&typeof x==="object"?
    "{"+Object.keys(x).sort().map(k=>JSON.stringify(k)+":"+canonical(x[k])).join(",")+"}":JSON.stringify(x);
  const hash=s=>createHash("sha256").update(s,"utf8").digest("hex");
  const source=await buildCurrentSeatBundle(),env=JSON.parse(source),pkg=JSON.parse(env.package),app=JSON.parse(env.appearance);
  pkg.generation.resources={parent:hash(source)};pkg.model.seed=deriveSeed(pkg,"model");
  const seeds=await deriveReliefSeeds(pkg.model.seed,"stem",4);
  const resource={primitive:{kind:"box",center:[12.3125,12,3.0625],half:[1.25,1.25,1.3125]},
    rounding:{width:.125},mask:{kind:"all"},feature_min:2.5,
    relief:{anchor:[.125,-.375,.5],unit:1,frequency:3,amplitude:.04,decay:.25,octaves:4,seeds}};
  const raw=canonical(resource),digest=hash(raw);pkg.model.volumes.relief={format:"analytic_relief_v1",sha256:digest};
  env.resources[digest]=raw;
  const stem=pkg.model.contributions.find(c=>c.id==="stem");
  stem.field.program={version:"fgm-0",nodes:[{id:"body",op:"volume",source:"relief"}],root:"body"};
  app.model=identifyPackage(pkg).model;env.package=serializePackage(pkg).toString("utf8");
  env.appearance=canonical(app);env.appearance_sha256=hash(env.appearance);
  const bundle=canonical(env),packet=await compileReliefAnalyticPacket(bundle),opened=await openSeatResearchBundle(bundle);
  assert.equal(packet.rounded.geometry.model,opened.model);assert.equal(packet.rounded.geometry.appearance,opened.appearanceSha256);
  const ids=packet.rounded.geometry.ids,index=ids.indexOf("stem");
  assert.equal(packet.reliefData.byteLength,ids.length*48);
  assert.equal(packet.reliefData[index*12+7],4);
  assert.deepEqual(Array.from(packet.reliefData.subarray(index*12+8,index*12+12)),seeds);
  assert.ok(seeds.some(x=>Math.fround(x)!==x));
  assert.equal(packet.geometry,undefined);
  await assert.rejects(()=>compileRoundedAnalyticPacket(bundle),/E_ANALYTIC_SUBSET/);
  assert.deepEqual((await admitAnalyticBundle(bundle)).packet.reliefData,packet.reliefData);
  await assert.rejects(()=>compileReliefAnalyticPacket(source),/E_ANALYTIC_SUBSET/);
  const exact=await prepareAnalyticReliefResource(pkg.model.volumes.relief,raw);
  let maxField=0,maxGradient=0,checked=0;
  for(let i=0;i<12;i++)for(let j=0;j<12;j++)for(let k=0;k<8;k++){
    const p=[12.3125+(i-5.31)*.27,12+(j-5.17)*.24,3.0625+(k-3.23)*.3],
      a=exact(p),b=sampleReliefAnalyticPacket(packet,index,p);
    const e=Math.abs(a.value-b.value);assert.ok(e<1e-7);maxField=Math.max(maxField,e);
    if(a.gradient&&b.gradient){const e=Math.hypot(...a.gradient.map((v,i)=>v-b.gradient[i]));assert.ok(e<1e-6);maxGradient=Math.max(maxGradient,e);}
    checked++;
  }
  console.log("STUDIO_A8C2A_PACKET_PASS",JSON.stringify({checked,maxField,maxGradient,bytes:packet.reliefData.byteLength,seeds,modelBound:true,legacyReject:true}));
});

test("A8 shared gallery: deterministic derivation, exact portable field and camera",async()=>{
  for(const source of [await buildSeatResearchBundle(),await buildCurrentSeatBundle()]){
    const first=await deriveAnalyticReliefBundle(source),second=await deriveAnalyticReliefBundle(source);
    assert.equal(first,second);
    const opened=await openSeatResearchBundle(first),old=await openSeatResearchBundle(source);
    assert.notEqual(opened.model,old.model);
    assert.deepEqual(opened.package.model.contributions.map(c=>c.id),old.package.model.contributions.map(c=>c.id));
    const {packet,fit}=await admitAnalyticBundle(first),restored=await readAnalyticBundleBytes(new TextEncoder().encode(first));
    assert.deepEqual(restored.packet.reliefData,packet.reliefData);
    assert.equal(packet.rounded.geometry.ids.length,4);
    for(const [i,c] of opened.package.model.contributions.entries()){
      const seed=await deriveReliefSeeds(opened.package.model.seed,c.id,4);
      assert.deepEqual(Array.from(packet.reliefData.subarray(i*12+8,i*12+12)),seed);
      assert.ok(fit.shapes[i].half.every((v,k)=>v>0&&v>=packet.rounded.geometry.data[i*(packet.rounded.geometry.stride??48)+4+k]));
    }
    const options={yaw:.71,pitch:.43,zoom:1,width:24,height:18};
    const params=analyticGpuCamera(packet,options),ray=surfaceCamera(fit,.71,.43,1,24,18)(0,0);
    assert.ok(ray.o.every((v,i)=>Math.abs(v-params[i])<1e-5));
    const frame=renderAnalyticPacket(packet,.71,.43,1,24,18),repeat=renderAnalyticPacket(restored.packet,.71,.43,1,24,18);
    assert.deepEqual(frame.data,repeat.data);
    assert.equal(frame.counts.HIT+frame.counts.MISS+frame.counts.UNRESOLVED,432);
    assert.ok(frame.counts.HIT>0&&frame.counts.MISS>0);
    await assert.rejects(()=>deriveAnalyticReliefBundle(first),/E_ANALYTIC_RELIEF_DERIVE/);
  }
  assert.equal(await buildReliefSeatBundle(),await deriveAnalyticReliefBundle(await buildCurrentSeatBundle()));
});

test("A8 neutral material reveals geometric relief in the frame but not in model RGB",()=>{
  const geometry={ids:["neutral"],data:new Float32Array(48)};
  geometry.data.set([0,0,0,1,1,1,1,0,0,1,0,0,0,0,0,0,1,1,1,0,140,140,140,0]);
  const rounding=new Float32Array([.125,0,0,1,0,0,0,1]),words=new Uint32Array(12),f=new Float32Array(words.buffer);
  f.set([.125,-.375,.5,1,3,.04,.25]);words[7]=4;words.set([320735348,2632329458,764881088,3320803997],8);
  const relief={rounded:{geometry,rounding},reliefData:words};
  const zero={...relief,reliefData:words.slice()};new Float32Array(zero.reliefData.buffer)[5]=0;
  const raw=traceReliefAnalyticPacket(relief,[3,.2,.3],[-1,0,0]);
  assert.equal(raw.status,"HIT");assert.deepEqual(raw.rgb,[140,140,140]);assert.equal(raw.inferred,true);
  assert.deepEqual(reliefPreviewRGB(raw.rgb,raw.n,false),raw.rgb);
  const frames=[relief,zero].map(p=>renderAnalyticPacket(p,0,0,100,32,24));
  const colors=f=>new Set(Array.from({length:768},(_,i)=>f.data.subarray(4*i,4*i+3).join(",")));
  assert.ok(frames[0].counts.HIT>=700);assert.ok(colors(frames[0]).size>=2);
  assert.equal(frames[1].counts.HIT,768);assert.equal(colors(frames[1]).size,1);
});

test("A8-D adaptive prefix excludes empty intervals without changing full field hits",()=>{
  const geometry={ids:["neutral"],data:new Float32Array(48)};
  geometry.data.set([0,0,0,1,1,1,1,0,0,1,0,0,0,0,0,0,1,1,1,0,140,140,140,0]);
  const words=new Uint32Array(12),f=new Float32Array(words.buffer);
  f.set([.125,-.375,.5,1,3,.04,.25]);words[7]=4;words.set([320735348,2632329458,764881088,3320803997],8);
  let rays=0;const full={},adaptive={};
  for(const mask of [[0,0,1,0,0,0],[1,-.4,1,1,0,0]]){
    const packet={rounded:{geometry,rounding:new Float32Array([.125,...mask,1])},reliefData:words};
    for(const d of [[0,0,-1],[-1,0,0],[-1,-.7,-.3]]){
      for(let i=0;i<13;i++)for(let j=0;j<13;j++){
        const o=d.map(v=>-v*3);o[1]+=(i-6+.17)*.21;o[2]+=(j-6+.31)*.21;
        if(d[0]===0){o[0]=o[1];o[1]=(j-6+.31)*.21;o[2]=3;}
        const a=traceReliefAnalyticPacket(packet,o,d,{adaptive:false,metrics:full});
        const b=traceReliefAnalyticPacket(packet,o,d,{metrics:adaptive});
        assert.deepEqual(b,a);rays++;
      }
    }
  }
  assert.ok(adaptive.prefixCulls>0);assert.ok(adaptive.octaves<full.octaves);
  console.log("STUDIO_A8D_PREFIX_PASS",JSON.stringify({rays,full,adaptive}));
});

test("A8-D: the actual relief seat default view resolves near-tangent rays",async()=>{
  const {packet}=await admitAnalyticBundle(await buildReliefSeatBundle());
  const frame=renderAnalyticPacket(packet,Math.PI/4,Math.asin(1/Math.sqrt(3)),1,140,105);
  assert.equal(frame.counts.HIT,1577);assert.equal(frame.counts.MISS,13123);assert.equal(frame.counts.UNRESOLVED,0);
});

test("A8-D relief viewport raster is bounded and retains 4:3 geometry",()=>{
  assert.deepEqual(analyticRasterSize(720,1),{width:720,height:540});
  assert.deepEqual(analyticRasterSize(720,2),{width:840,height:630});
  assert.deepEqual(analyticRasterSize(720,2,true),{width:420,height:315});
  assert.deepEqual(analyticRasterSize(123,1),{width:280,height:210});
  assert.throws(()=>analyticRasterSize(NaN),/E_ANALYTIC_RASTER/);
});

test("A8-D retry uses explicit status, original ray and bounded work; no color guessing",()=>{
  const geometry={ids:["neutral"],data:new Float32Array(48)};
  geometry.data.set([0,0,0,1,1,1,1,0,0,1,0,0,0,0,0,0,1,1,1,0,140,140,140,0]);
  const words=new Uint32Array(12),f=new Float32Array(words.buffer);f.set([0,0,0,1,3,.04,.25]);words[7]=4;words.set([1,2,3,4],8);
  const packet={rounded:{geometry,rounding:new Float32Array([.125,0,0,1,0,0,0,1])},reliefData:words};
  const params=new Float32Array([3,0,0,0,0,3,0,0,0,0,0,0,-1,0,0,0]);
  const pixels=new Uint8Array(256);pixels.set([212,156,79,0,212,156,79,0,212,156,79,255,212,156,79,0]);
  const c=recoverReliefPixels(packet,pixels,256,4,1,params,2);
  assert.deepEqual(c,{initial:3,retried:2,resolved:2,hit:1,miss:1,subpixelRetried:0,subpixelRays:0,sampled:0,mixed:0,remaining:1,edgeRetried:0,edgeRays:0,edgeSampled:0,edgeMixed:0});
  assert.deepEqual(Array.from(pixels.subarray(4,16)),[18,27,40,64,212,156,79,255,212,156,79,0]);
  const invalid={...packet,reliefData:words.slice()};invalid.reliefData[7]=5;
  assert.equal(recoverReliefPixels(invalid,pixels,256,4,1,params).remaining,1);
  assert.deepEqual(Array.from(pixels.subarray(12,16)),[212,156,79,0]);
});

test("A8-D subpixel footprint estimates a tangent pixel without certifying its center",()=>{
  const geometry={ids:["neutral"],data:new Float32Array(48)};
  geometry.data.set([0,0,0,1,1,1,1,0,0,1,0,0,0,0,0,0,1,1,1,0,140,140,140,0]);
  const words=new Uint32Array(12),f=new Float32Array(words.buffer);f.set([0,0,0,1,3,0,.25]);words[7]=4;words.set([1,2,3,4],8);
  const packet={rounded:{geometry,rounding:new Float32Array([0,0,0,1,0,0,0,1])},reliefData:words};
  const params=new Float32Array([3,1,0,0,0,1,0,0,0,0,1,0,-1,0,0,0]);
  const pixels=new Uint8Array([212,156,79,0]),orig=pixels.slice();
  assert.equal(traceReliefAnalyticPacket(packet,[3,1,0],[-1,0,0]).status,"UNRESOLVED");
  const c=recoverReliefPixels(packet,pixels,4,1,1,params,1,1);
  assert.deepEqual(c,{initial:1,retried:1,resolved:0,hit:0,miss:0,subpixelRetried:1,subpixelRays:4,sampled:1,mixed:1,remaining:0,edgeRetried:0,edgeRays:0,edgeSampled:0,edgeMixed:0});
  assert.equal(pixels[3],128);assert.ok(pixels[0]>18&&pixels[0]<100);assert.ok(pixels[1]>27&&pixels[1]<100);
  const again=orig.slice();assert.deepEqual(recoverReliefPixels(packet,again,4,1,1,params,1,1),c);assert.deepEqual(again,pixels);
  const disabled=orig.slice();assert.equal(recoverReliefPixels(packet,disabled,4,1,1,params,1,0).remaining,1);assert.deepEqual(disabled,orig);
  const ambiguous=params.slice();ambiguous[5]=0;const still=orig.slice();
  assert.equal(recoverReliefPixels(packet,still,4,1,1,ambiguous,1,1).remaining,1);assert.deepEqual(still,orig);
});

test("A8-D silhouette footprint samples explicit HIT/MISS boundaries, never matching RGB",()=>{
  const geometry={ids:["neutral"],data:new Float32Array(48)};
  geometry.data.set([0,0,0,1,1,1,1,0,0,1,0,0,0,0,0,0,1,1,1,0,140,140,140,0]);
  const words=new Uint32Array(12),f=new Float32Array(words.buffer);f.set([0,0,0,1,3,0,.25]);words[7]=4;words.set([1,2,3,4],8);
  const packet={rounded:{geometry,rounding:new Float32Array([0,0,0,1,0,0,0,1])},reliefData:words};
  const params=new Float32Array([3,.9,0,0,0,.5,0,0,0,0,1,0,-1,0,0,0]);
  const original=new Uint8Array([99,99,99,255,18,27,40,64,18,27,40,64]);
  const pixels=original.slice(),c=recoverReliefPixels(packet,pixels,12,3,1,params,0,0,1024);
  assert.equal(c.initial,0);assert.equal(c.edgeRetried,2);assert.equal(c.edgeRays,8);assert.equal(c.edgeSampled,2);assert.equal(c.edgeMixed,1);
  assert.equal(pixels[3],128);assert.equal(pixels[7],128);assert.deepEqual(pixels.subarray(8),original.subarray(8));
  assert.ok(pixels[0]>18&&pixels[0]<99);
  const repeat=original.slice();assert.deepEqual(recoverReliefPixels(packet,repeat,12,3,1,params,0,0,1024),c);assert.deepEqual(repeat,pixels);
  const disabled=original.slice();recoverReliefPixels(packet,disabled,12,3,1,params,0,0,0);assert.deepEqual(disabled,original);
  const same=original.slice();same[7]=255;same[11]=255;const before=same.slice();assert.equal(recoverReliefPixels(packet,same,12,3,1,params,0,0,1024).edgeRetried,0);assert.deepEqual(same,before);
});

test("A8-D settled silhouette refinement has no raster-order 1024 edge cutoff",async()=>{
  const geometry={ids:["neutral"],data:new Float32Array(48)};
  geometry.data.set([0,0,0,1,1,1,1,0,0,1,0,0,0,0,0,0,1,1,1,0,140,140,140,0]);
  const words=new Uint32Array(12),f=new Float32Array(words.buffer);f.set([0,0,0,1,3,0,.25]);words[7]=4;words.set([1,2,3,4],8);
  const packet={rounded:{geometry,rounding:new Float32Array([0,0,0,1,0,0,0,1])},reliefData:words};
  const width=3,height=630,rowBytes=12,params=new Float32Array([3,.9,0,0,0,.5,0,0,0,0,0,0,-1,0,0,0]);
  const original=new Uint8Array(rowBytes*height);
  for(let y=0;y<height;y++)original.set([99,99,99,255,18,27,40,64,18,27,40,64],y*rowBytes);
  const bounded=original.slice(),c=recoverReliefPixels(packet,bounded,rowBytes,width,height,params,0,0,1024);
  assert.equal(c.edgeRetried,1024);assert.equal(c.edgeRays,4096);assert.equal(bounded[(height-1)*rowBytes+3],255);
  const run=async pixels=>{let tick=0,yields=0;const counts=await refineReliefPixels(packet,pixels,rowBytes,width,height,params,{clock:()=>tick++,sliceMs:64,yieldTask:async()=>{yields++;}});assert.ok(yields>0);return counts;};
  const pixels=original.slice(),full=await run(pixels);
  assert.equal(full.edgeRetried,1260);assert.equal(full.edgeRays,20160);assert.equal(full.edgeSampled,1260);assert.equal(full.edgeMixed,630);assert.equal(full.remaining,0);
  for(let y=0;y<height;y++){assert.equal(pixels[y*rowBytes+3],128);assert.equal(pixels[y*rowBytes+7],128);assert.deepEqual(pixels.subarray(y*rowBytes+8,y*rowBytes+12),original.subarray(y*rowBytes+8,y*rowBytes+12));}
  const repeat=original.slice();assert.deepEqual(await run(repeat),full);assert.deepEqual(repeat,pixels);
  let ticks=0,yields=0;const cancelled=original.slice(),stop=await refineReliefPixels(packet,cancelled,rowBytes,width,height,params,{clock:()=>ticks++,sliceMs:64,yieldTask:async()=>{yields++;},cancelled:()=>yields>=40});
  assert.equal(stop,null);assert.ok(cancelled.some((v,i)=>i%4===3&&v===128));assert.equal(cancelled[(height-1)*rowBytes+3],255);
});

test("A8-D actual relief bundle: 48 views of the same field on float32 camera rays",async()=>{
  const model=await admitAnalyticBundle(await buildReliefSeatBundle()),w=64,h=48;let checked=0;
  for(const pitch of [Math.asin(1/Math.sqrt(3)),0,-.43])for(const zoom of [1,1.73,10,100])
    for(const yaw of [0,Math.PI/2,Math.PI,3*Math.PI/2]){
      const p=analyticGpuCamera(model.packet,{yaw,pitch,zoom,width:w,height:h}),f=Math.fround,d=Array.from(p.subarray(12,15));
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const o=[0,1,2].map(j=>f(f(p[j]+f(x*p[4+j]))+f(y*p[8+j])));
        assert.notEqual(traceReliefAnalyticPacket(model.packet,o,d).status,"UNRESOLVED",JSON.stringify({yaw,pitch,zoom,x,y}));checked++;
      }
    }
  assert.equal(checked,147456);
  console.log("STUDIO_A8D_CPU_MULTIVIEW_PASS",JSON.stringify({checked,views:48,unknown:0}));
});

test("A8-D cooperative refinement exhausts the actual unresolved set, cancels and matches bounded recovery",async()=>{
  const geometry={ids:["neutral"],data:new Float32Array(48)};
  geometry.data.set([0,0,0,1,1,1,1,0,0,1,0,0,0,0,0,0,1,1,1,0,140,140,140,0]);
  const words=new Uint32Array(12),f=new Float32Array(words.buffer);f.set([0,0,0,1,3,0,.25]);words[7]=4;words.set([1,2,3,4],8);
  const packet={rounded:{geometry,rounding:new Float32Array([0,0,0,1,0,0,0,1])},reliefData:words};
  const width=100,height=100,rowBytes=400,params=new Float32Array([3,3,0,0,0,0,0,0,0,0,0,0,-1,0,0,0]);
  const pixels=new Uint8Array(rowBytes*height),original=pixels.slice(),limited=pixels.slice();
  assert.equal(recoverReliefPixels(packet,limited,rowBytes,width,height,params).remaining,1808);
  let yields=0,tick=0;
  const counts=await refineReliefPixels(packet,pixels,rowBytes,width,height,params,{clock:()=>tick++,sliceMs:64,yieldTask:async()=>{yields++;}});
  assert.equal(counts.retried,10000);assert.equal(counts.resolved,10000);assert.equal(counts.remaining,0);assert.ok(yields>0);
  assert.ok(pixels.every((v,i)=>v===[18,27,40,64][i%4]));
  tick=0;yields=0;const cancelled=await refineReliefPixels(packet,original,rowBytes,width,height,params,{clock:()=>tick++,sliceMs:64,yieldTask:async()=>{yields++;},cancelled:()=>yields>=2});
  assert.equal(cancelled,null);assert.ok(original.some((v,i)=>i%4===3&&v===0));assert.equal(yields,2);
});


test("A8-D parallel CPU tracer preserves complete ray records and snapshots inputs",()=>{
  const geometry={ids:["neutral"],data:new Float32Array(48)};
  geometry.data.set([0,0,0,1,1,1,1,0,0,1,0,0,0,0,0,0,1,1,1,0,140,140,140,0]);
  const words=new Uint32Array(12),f=new Float32Array(words.buffer);
  f.set([.125,-.375,.5,1,3,.04,.25]);words[7]=4;words.set([320735348,2632329458,764881088,3320803997],8);
  const packet={rounded:{geometry,rounding:new Float32Array([.125,0,0,1,0,0,0,1])},reliefData:words};
  let checked=0;
  for(const d of [[-1,0,0],[-1,-.7,-.3],[0,0,-2]]){
    const trace=prepareReliefParallelTracer(packet,d);
    for(let i=0;i<15;i++)for(let j=0;j<15;j++){
      const o=d.map(v=>-v*3);o[1]+=(i-7+.17)*.21;o[2]+=(j-7+.31)*.21;
      if(d[0]===0){o[0]=(i-7+.17)*.21;o[1]=(j-7+.31)*.21;o[2]=3;}
      for(const budget of [32,256]){
        const a={},b={};
        assert.deepEqual(trace(o,{budget,metrics:a}),traceReliefAnalyticPacket(packet,o,d,{budget,metrics:b}));
        assert.deepEqual(a,b);checked++;
      }
    }
  }
  const d=[-1,0,0],o=[3,.2,.3],trace=prepareReliefParallelTracer(packet,d),before=trace(o);
  assert.equal(before.status,"HIT");
  d[0]=1;geometry.data[0]=40;words[7]=5;packet.rounded.rounding[0]=.5;
  assert.deepEqual(trace(o),before);
  assert.deepEqual(prepareReliefParallelTracer(packet,d)(o),{status:"UNRESOLVED"});
  console.log("STUDIO_A8D_CPU_PARALLEL_PASS",JSON.stringify({checked,snapshot:true}));
});


test("A8-D исследование: полная и усечённая геометрия на одинаковой ортографической сетке",async()=>{
  const admitted=await admitAnalyticBundle(await buildReliefSeatBundle()),packet=admitted.packet;
  const {shapes}=analyticPacketFit(packet),lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
  for(const g of shapes)for(let i=0;i<3;i++){lo[i]=Math.min(lo[i],g.center[i]-g.half[i]);hi[i]=Math.max(hi[i],g.center[i]+g.half[i]);}
  const extent=Math.hypot(...lo.map((x,i)=>hi[i]-x)),focus=lo.map((x,i)=>(x+hi[i])/2);
  const pkg=JSON.parse(JSON.parse(admitted.text).package),resources=JSON.parse(admitted.text).resources;
  const scales=pkg.model.contributions.map(c=>{
    const v=JSON.parse(resources[pkg.model.volumes[c.field.program.nodes[0].source].sha256]).relief;
    const tail=k=>v.amplitude*v.decay**k/(1-v.decay);
    const slope=k=>3*Math.sqrt(3)*v.amplitude*v.frequency/v.unit*(2*v.decay)**k/(1-2*v.decay);
    return {id:c.id,unit:v.unit,amplitude:v.amplitude,frequency:v.frequency,decay:v.decay,
      tail4:tail(4),tail6:tail(6),slope4:slope(4),slope6:slope(6),
      fieldTailPixels100:tail(4)/(extent/(630*.82*100))};
  });
  const prefixes=Array.from({length:5},(_,k)=>{
    const words=packet.reliefData.slice();
    for(let i=0;i<words.length;i+=12){words[i+7]=k;words.fill(0,i+8+k,i+12);}
    return {...packet,reliefData:words};
  });
  const linear=v=>{const x=v/255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4};
  const W=840,H=630,views=[];
  // All prefixes use the SAME full-field camera and model-coordinate rays.
  // Temporary packets are research controls, never admitted/exported models.
  for(const yaw of [Math.PI/4,-Math.PI/2])for(const zoom of [1,4,10,100]){
    const pitch=Math.asin(1/Math.sqrt(3)),pan=[12.125,11.875,9.25].map((x,i)=>x-focus[i]);
    const cam=surfaceCamera({shapes},yaw,pitch,zoom,W,H,pan),d=cam(0,0).d;
    const traces=prefixes.map(p=>prepareReliefParallelTracer(p,d)),full=traces[4];
    const sample=(trace,x,y)=>trace(cam(x,y).o);
    const scout=[];
    for(let j=0;j<7;j++)for(let i=0;i<9;i++){
      const x=Math.round((i+.5)*W/9),y=Math.round((j+.5)*H/7);
      scout.push({x,y,status:sample(full,x,y).status});
    }
    const hits=scout.filter(v=>v.status==="HIT").sort((a,b)=>(a.x-W/2)**2+(a.y-H/2)**2-((b.x-W/2)**2+(b.y-H/2)**2));
    const pixels=new Map(),add=(x,y)=>pixels.set(x+","+y,{x,y});
    if(hits.length){add(hits[0].x,hits[0].y);const last=hits[hits.length-1];add(last.x,last.y);}
    // Find a genuine projected hit/miss boundary when the view contains one.
    let boundary=null;
    for(let j=0;j<7&&!boundary;j++)for(let i=0;i<9&&!boundary;i++){
      const a=scout[j*9+i];
      for(const b of [i<8?scout[j*9+i+1]:null,j<6?scout[(j+1)*9+i]:null]){
        if(b&&[a.status,b.status].includes("HIT")&&[a.status,b.status].includes("MISS")){boundary=[a,b];break;}
      }
    }
    if(boundary){
      let [a,b]=boundary;
      for(let k=0;k<12;k++){
        const x=(a.x+b.x)/2,y=(a.y+b.y)/2,status=sample(full,x,y).status;
        if(status==="UNRESOLVED"){a={...a,x,y};break;}
        if(status===a.status)a={x,y,status};else b={x,y,status};
      }
      add(Math.round((a.x+b.x)/2),Math.round((a.y+b.y)/2));
    }
    if(!pixels.size)add(Math.floor(W/2),Math.floor(H/2));
    function integrate(trace,x,y,n){
      const v=[0,0,0,0];let unknown=0;
      for(let j=0;j<n;j++)for(let i=0;i<n;i++){
        const ray=sample(trace,x+(i+.5)/n-.5,y+(j+.5)/n-.5);
        if(ray.status==="UNRESOLVED"){unknown++;continue;}
        if(ray.status==="HIT"){
          v[0]++;const rgb=reliefPreviewRGB(ray.rgb,ray.n,ray.inferred);
          for(let c=0;c<3;c++)v[c+1]+=linear(rgb[c]);
        }
      }
      return {v:v.map(x=>x/(n*n)),unknown:unknown/(n*n)};
    }
    const summaries=Array.from({length:5},(_,k)=>({k,alpha:0,rgb:0,unknown:0,alphaWorst:0,rgbWorst:0}));
    let convergenceAlpha=0,convergenceRGB=0,convergenceUnknown=0;
    for(const {x,y} of pixels.values()){
      const fine=integrate(full,x,y,8),coarse=integrate(full,x,y,4);
      const error=(a,b)=>({alpha:Math.abs(a.v[0]-b.v[0]),rgb:Math.max(...a.v.slice(1).map((v,i)=>Math.abs(v-b.v[i+1]))),unknown:a.unknown+b.unknown});
      const c=error(coarse,fine);
      convergenceAlpha=Math.max(convergenceAlpha,c.alpha);convergenceRGB=Math.max(convergenceRGB,c.rgb);convergenceUnknown=Math.max(convergenceUnknown,c.unknown);
      for(let k=0;k<=4;k++){
        const v=k===4?coarse:integrate(traces[k],x,y,4),e=error(v,coarse),s=summaries[k];
        s.alpha+=e.alpha;s.rgb+=e.rgb;s.unknown=Math.max(s.unknown,e.unknown);
        s.alphaWorst=Math.max(s.alphaWorst,Math.min(1,e.alpha+e.unknown));
        s.rgbWorst=Math.max(s.rgbWorst,Math.min(1,e.rgb+e.unknown));
      }
    }
    for(const s of summaries){s.alpha/=pixels.size;s.rgb/=pixels.size;}
    assert.equal(summaries[4].alpha,0);assert.equal(summaries[4].rgb,0);
    views.push({yaw,zoom,pixelSize:extent/(H*.82*zoom),pixels:[...pixels.values()],boundary:Boolean(boundary),
      convergenceAlpha,convergenceRGB,convergenceUnknown,prefixes:summaries});
  }
  assert.equal(views.length,8);assert.ok(views.some(v=>v.boundary));assert.ok(views.some(v=>v.zoom===100&&v.pixels.length>=2));
  assert.equal(admitted.digest,await sha256(admitted.text));
  console.log("STUDIO_A8D_SCALE_RESEARCH",JSON.stringify({digest:admitted.digest,extent,scales,views}));
});


test("A8-D исследование: 6/8 октав, сохранение семян, локальные корни частей",async()=>{
  const admitted=await admitAnalyticBundle(await buildReliefSeatBundle()),packet=admitted.packet;
  const pkg=JSON.parse(JSON.parse(admitted.text).package),base=packet.rounded.geometry,stride=base.data.length/base.ids.length;
  const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0),norm=x=>Math.hypot(...x),sub=(a,b)=>a.map((v,i)=>v-b[i]);
  const hash=(x,y,z,seed)=>{
    const mask=0xffffffffn;
    let h=(BigInt(seed)^(BigInt(x)*0x9e3779b9n)^(BigInt(y)*0x85ebca6bn)^(BigInt(z)*0xc2b2ae35n))&mask;
    h=((h^(h>>16n))*0x7feb352dn)&mask;h=((h^(h>>15n))*0x846ca68bn)&mask;
    return Number((h^(h>>16n))&mask);
  };
  function noise(p,seed){
    const c=p.map(Math.floor),t=p.map((v,i)=>v-c[i]),u=t.map(v=>v*v*(3-2*v)),du=t.map(v=>6*v*(1-v));
    let value=0;const g=[0,0,0];
    for(let k=0;k<8;k++){
      const b=[k&1,(k>>1)&1,(k>>2)&1],w=b.map((x,i)=>x?u[i]:1-u[i]);
      const a=2*(hash(...c.map((x,i)=>x+b[i]),seed)>>>8)/16777215-1;
      value+=a*w[0]*w[1]*w[2];
      for(let i=0;i<3;i++)g[i]+=a*(b[i]?du[i]:-du[i])*w[(i+1)%3]*w[(i+2)%3];
    }
    return {value,g};
  }
  const {shapes}=analyticPacketFit(packet),lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
  for(const g of shapes)for(let i=0;i<3;i++){lo[i]=Math.min(lo[i],g.center[i]-g.half[i]);hi[i]=Math.max(hi[i],g.center[i]+g.half[i]);}
  const extent=norm(sub(hi,lo)),pixel100=extent/(630*.82*100),parts=[];
  let checked=0,maxLattice32=0;
  for(let j=0;j<base.ids.length;j++){
    const g=base.data.subarray(j*stride,j*stride+12),center=Array.from(g.subarray(0,3)),kind=g[3];
    const words=packet.reliefData.subarray(j*12,j*12+12),f=new Float32Array(words.buffer,words.byteOffset,7);
    const anchor=Array.from(f.subarray(0,3)),unit=f[3],frequency=f[4],amp=f[5],decay=f[6];
    const seeds=await Promise.all(Array.from({length:8},async(_,k)=>parseInt((await sha256(JSON.stringify(["fgm:relief:1",pkg.model.seed,base.ids[j],"geometry",k]))).slice(0,8),16)));
    assert.deepEqual(seeds.slice(0,4),Array.from(words.subarray(8,12)));
    const b=packet.rounded.rounding.subarray(j*8,j*8+8),mn=Array.from(b.subarray(4,7));
    const tailBound=n=>amp*decay**4*(1-decay**(n-4))/(1-decay);
    const gradBound=n=>3*Math.sqrt(3)*amp*frequency/unit*(2*decay)**4*(1-(2*decay)**(n-4))/(1-2*decay);
    function extended(p,n){
      const old=sampleReliefAnalyticPacket(packet,j,p),q=sub(p,center);
      if(n===4)return old;
      let v=0;const grad=[0,0,0],f32=Math.fround;
      for(let k=4;k<n;k++){
        const a=amp*decay**k,f=frequency/unit*2**k,coords=q.map((v,i)=>(v-anchor[i])*f);
        const approx=p.map((v,i)=>f32(f32(f32(f32(v)-center[i])-anchor[i])*f32(f32(frequency/unit)*2**k)));
        maxLattice32=Math.max(maxLattice32,...coords.map((v,i)=>Math.abs(v-approx[i])));
        const z=noise(coords,seeds[k]);v+=a*z.value;for(let i=0;i<3;i++)grad[i]+=a*f*z.g[i];
      }
      assert.ok(Math.abs(v)<=tailBound(n)+1e-12,"field tail");assert.ok(norm(grad)<=gradBound(n)+1e-12,"gradient tail");checked++;
      const u=b[1]===0?1:Math.max(0,Math.min(1,(dot(q,mn)-b[2])/b[3])),m=u*u*(3-2*u);
      const dm=mn.map(x=>x*(b[1]===0?0:6*u*(1-u)/b[3]));
      const gradient=old.gradient&&old.gradient.map((x,i)=>x-m*grad[i]-v*dm[i]);
      return {value:old.value-m*v,gradient,normal:gradient&&gradient.map(x=>x/norm(gradient))};
    }
    // Isolated regular patch of each actual part; not scene visibility.
    const d=kind===2?[0,0,-1]:kind===3?[1,0,0]:[-1,0,0];
    const face=kind===2?[0,0,g[7]]:kind===3?[-g[4],0,0]:[g[4],0,0];
    const stats={6:{maxDepth:0,maxDepthPixels100:0,maxNormal:0,maxTail:0},8:{maxDepth:0,maxDepthPixels100:0,maxNormal:0,maxTail:0}};
    let accepted=0,skipped=0;
    for(let u=-2;u<=2;u++)for(let v=-2;v<=2;v++){
      const offset=kind===2?[u*.13,v*.13,0]:[0,u*.13,v*.13],p=t=>center.map((x,i)=>x+face[i]+offset[i]+t*d[i]);
      const fields=[4,6,8].map(n=>t=>extended(p(t),n));
      function root(F){
        let l=-.25,r=.25;
        if(!(F(l).value>0&&F(r).value<0))return null;
        for(let k=0;k<=8;k++){const a=F(l+(r-l)*k/8);if(!a.gradient||dot(a.gradient,d)>=-.1)return null;}
        for(let k=0;k<32;k++){const mid=(l+r)/2;if(F(mid).value>0)l=mid;else r=mid;}
        const t=(l+r)/2,a=F(t);return a.normal?{t,...a}:null;
      }
      const roots=fields.map(root);if(roots.some(v=>!v)){skipped++;continue;}
      accepted++;const r4=roots[0];
      for(let i=1;i<3;i++){
        const n=i===1?6:8,v=roots[i],s=stats[n],depth=Math.abs(v.t-r4.t);
        s.maxDepth=Math.max(s.maxDepth,depth);s.maxDepthPixels100=Math.max(s.maxDepthPixels100,depth/pixel100);
        s.maxNormal=Math.max(s.maxNormal,norm(sub(v.normal,r4.normal)));
        s.maxTail=Math.max(s.maxTail,Math.abs(fields[i](r4.t).value-r4.value));
      }
    }
    assert.ok(accepted>=20,base.ids[j]+" coverage "+accepted);
    assert.ok(stats[6].maxDepth>1e-7&&stats[8].maxDepth>1e-7,base.ids[j]+" nonzero extension");
    parts.push({id:base.ids[j],accepted,skipped,stats,tail6:tailBound(6),tail8:tailBound(8)});
  }
  assert.equal(parts.length,4);assert.equal(await sha256(admitted.text),admitted.digest);
  console.log("STUDIO_A8D_EXTENDED_OCTAVE_RESEARCH",JSON.stringify({digest:admitted.digest,parts,checked,maxLattice32,pixel100,
    domain:{n4:640*32*2**3,n6:640*32*2**5,n8:640*32*2**7},seedPrefix:true}));
});


test("A8-D six-octave candidate is deterministic and preserves the original model seed",async()=>{
  const canonical=x=>Array.isArray(x)?"["+x.map(canonical).join(",")+"]":x!==null&&typeof x==="object"?
    "{"+Object.keys(x).sort().map(k=>JSON.stringify(k)+":"+canonical(x[k])).join(",")+"}":JSON.stringify(x);
  const hash=s=>createHash("sha256").update(s,"utf8").digest("hex");
  const source=await buildReliefSeatBundle(),old=await admitAnalyticBundle(source),raw=await deriveExtendedReliefBundle(source),next=await admitAnalyticBundle(raw);
  assert.equal(raw,await deriveExtendedReliefBundle(source));assert.notEqual(next.digest,old.digest);
  const a=JSON.parse(source),b=JSON.parse(raw),p=JSON.parse(a.package),q=JSON.parse(b.package);
  assert.equal(q.model.seed,p.model.seed);assert.equal(q.generation.resources.parent,old.digest);
  const aa=JSON.parse(a.appearance),bb=JSON.parse(b.appearance);
  assert.equal(aa.seed,bb.seed);assert.deepEqual(aa.parts,bb.parts);assert.notEqual(aa.model,bb.model);
  assert.deepEqual(old.packet.rounded.rounding,next.packet.rounded.rounding);
  assert.deepEqual(old.packet.rounded.geometry.data,next.packet.rounded.geometry.data);
  const w=next.packet.reliefData;assert.equal(w.length,64);
  for(let j=0;j<4;j++){
    assert.equal(w[j*16+7],6);assert.deepEqual(w.slice(j*16+8,j*16+12),old.packet.reliefData.slice(j*12+8,j*12+12));
    assert.deepEqual(Array.from(w.slice(j*16+14,j*16+16)),[0,0]);
    const d=q.model.volumes[q.model.contributions[j].field.program.nodes[0].source],x=JSON.parse(b.resources[d.sha256]);
    assert.equal(d.format,"analytic_relief_v2");
    const oracle=await prepareAnalyticReliefResource(d,b.resources[d.sha256]);
    const center=x.primitive.center;
    for(let i=0;i<24;i++){
      const p=center.map((v,k)=>v+Math.sin(i+k*1.3));
      const u=oracle(p),v=sampleReliefAnalyticPacket(next.packet,j,p);
      assert.ok(Math.abs(u.value-v.value)<1e-5);
      if(u.normal&&v.normal)assert.ok(Math.hypot(...u.normal.map((x,k)=>x-v.normal[k]))<1e-4);
    }
    await assert.rejects(()=>prepareAnalyticReliefResource({...d,format:"analytic_relief_v1"},b.resources[d.sha256]));
    x.relief.unit=.25;x.relief.frequency=8;
    const bad=canonical(x);await assert.rejects(()=>prepareAnalyticReliefResource({format:d.format,sha256:hash(bad)},bad));
  }
  // Tamper with an added seed and recompute every content digest: admission
  // must still reject the invalid seed derivation, not merely a stale hash.
  const first=q.model.contributions[0].field.program.nodes[0].source,descriptor=q.model.volumes[first];
  const resource=JSON.parse(b.resources[descriptor.sha256]);resource.relief.seeds[5]^=1;resource.relief.seeds[5]>>>=0;
  delete b.resources[descriptor.sha256];const changed=canonical(resource);descriptor.sha256=hash(changed);b.resources[descriptor.sha256]=changed;
  bb.model=hash(canonical(["fgm:model:1",{format:q.format,interpreter:q.interpreter,model:q.model}]));
  b.package=canonical(q);b.appearance=canonical(bb);b.appearance_sha256=hash(b.appearance);
  await assert.rejects(()=>admitAnalyticBundle(canonical(b)),/E_SEAT_BUNDLE/);
  await assert.rejects(()=>deriveExtendedReliefBundle(raw));
  const trace=prepareReliefParallelTracer(next.packet,[0,0,-1]);
  assert.deepEqual(trace([12,12,30]),traceReliefAnalyticPacket(next.packet,[12,12,30],[0,0,-1]));
  // Whole-scene comparison, not isolated per-part roots. Use one fixed
  // full-field camera for both packets, including occlusion/owner changes.
  let checked=0,oldUnknown=0,newUnknown=0,changedOwner=0,changedStatus=0,changedDepth=0;
  const fit=analyticPacketFit(next.packet),views=[];
  for(const yaw of [0,Math.PI/2,Math.PI,3*Math.PI/2])for(const zoom of [1,4,10,100]){
    const cam=surfaceCamera(fit,yaw,Math.asin(1/Math.sqrt(3)),zoom,32,24),d=cam(0,0).d;
    const before=prepareReliefParallelTracer(old.packet,d),after=prepareReliefParallelTracer(next.packet,d);
    let unknown=0,hits=0;
    for(let y=0;y<24;y++)for(let x=0;x<32;x++){
      const o=cam(x,y).o,a=before(o),b=after(o);checked++;
      oldUnknown+=+(a.status==="UNRESOLVED");newUnknown+=+(b.status==="UNRESOLVED");unknown+=+(b.status==="UNRESOLVED");hits+=+(b.status==="HIT");
      if(a.status==="UNRESOLVED"||b.status==="UNRESOLVED")continue;
      changedStatus+=+(a.status!==b.status);
      if(a.status==="HIT"&&b.status==="HIT"){changedOwner+=+(a.owner!==b.owner);changedDepth+=+(Math.abs(a.t-b.t)>1e-5);}
    }
    views.push({yaw,zoom,unknown,hits});
  }
  assert.equal(checked,12288);assert.ok(changedDepth>0);
  console.log("STUDIO_A8D_EXTENDED_BUNDLE_PASS",JSON.stringify({old:old.digest,next:next.digest,words:w.length,seedPrefix:true,checked,oldUnknown,newUnknown,changedOwner,changedStatus,changedDepth,views}));
});
