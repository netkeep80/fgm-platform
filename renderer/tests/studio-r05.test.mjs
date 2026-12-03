import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { verifyR05Observation, fitTreeOptical, opticalTreePackage } from "../studio/r05-view.mjs";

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
