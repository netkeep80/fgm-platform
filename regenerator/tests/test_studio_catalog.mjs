import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";

const [native, workerPath] = process.argv.slice(2);
const request = (action, args = {}) => ({v: 1, action, ...args});
const paths = [
  "ROOT/GEOGRAPH/INTICON.MAP", "ROOT/UNITS/BARN.PCK", "ROOT/README.TXT",
  "ROOT/Maps/Culta00.map", "ROOT/MAPS/MAP3.MAP", "ROOT/MAPS/FOREST00.MAP",
  "ROOT/GeoData/Loftemps.dat", "ROOT/GEODATA/PALETTES.DAT",
  ...["BARN", "BLANKS", "CULTIVAT"].flatMap(id => ["MCD", "PCK", "TAB"].map(ext => "ROOT/TERRAIN/" + id + "." + ext)),
];
const record = () => {const b = Buffer.alloc(62); b[42] = 1; return b;};
const door = record();
door[35] = 1;
const map = Buffer.from([1, 2, 2, 0, 0, 3, 0, 0, 3, 3, 0, 2, 0, 0, 0, 2, 3, 0, 0]);
const data = [["map", map], ["ds0", Buffer.concat([record(), record()])],
  ["ds1", record()], ["ds2", door]];
const append = ([file,bytes]) => request("append",{file,offset:0,hex:bytes.toString("hex")});
const loft = Buffer.alloc(32);
loft.writeUInt16LE(1);
const requests = [
  request("catalog-directory", {paths: [...paths, ...Array.from({length:1383},(_,i)=>`ROOT/SOUND/${i}.DAT`)]}),
  request("catalog-directory", {paths: [...paths, "other/MAPS/CULTA00.MAP"]}),
  request("catalog-directory", {paths: [...paths, "ROOT/TERRAIN/barn.pck"]}),
  request("catalog-directory", {paths: ["ROOT/GEOGRAPH/INTICON.MAP"]}),
  request("catalog-directory", {paths: ["ROOT/MAPS/../CULTA00.MAP"]}),
  ...data.map(append),
  request("catalog-map",{map:"CULTA00"}),
  request("catalog-map",{map:"MAP3"}),
  request("status"),
  ...[["loft",loft],["pck",Buffer.from([0,1,255])],["tab",Buffer.alloc(2)],["palette",Buffer.alloc(3864)]].map(append),
  request("start",{spec:{
    algorithm:"r06-cell/1", coreRevision:"ba91a5e96d9f4f9580c9b2e9a9460b97acb7f01b", budget:6144,
    sourceBindings:{map:"map",loft:"loft",datasets:[
      {id:"BLANKS",file:"ds0"}, {id:"CULTIVAT",file:"ds1"}, {id:"BARN",file:"ds2"}
    ],sprite:{dataset:"BARN",pck:"pck",tab:"tab",palette:"palette"}},
    parameters:{tile:[1,0,1],part:"north_wall",material:"stone",frameSlot:0,tabBits:16,paletteIndex:4}
  }}),
  request("step",{runId:1}),
  request("finalize",{runId:1}),
];
const inputs = requests.map(x=>JSON.stringify(x));
const run = spawnSync(native,{input:inputs.join("\n")+"\n",encoding:"utf8",maxBuffer:1024*1024});
assert.equal(run.status,0,run.stderr);
const replies = run.stdout.trimEnd().split("\n");
assert.equal(replies.length,requests.length);
const responses = replies.map(x=>JSON.parse(x));
assert.equal(responses[0].error,undefined,"directory catalog is available");
const catalog = responses[0].catalog;
assert.equal(catalog.schema,"fgmr-ufo-library/1");
assert.deepEqual(catalog.maps.map(m=>m.id),["CULTA00","FOREST00","MAP3"]);
assert.equal(catalog.loft,"ROOT/GeoData/Loftemps.dat");
assert.equal(catalog.palette,"ROOT/GEODATA/PALETTES.DAT");
assert.equal(catalog.paletteIndex,4);
assert.equal(catalog.maps[0].path,"ROOT/Maps/Culta00.map");
assert.deepEqual(catalog.maps[0].datasets,["BLANKS","CULTIVAT","BARN"]);
assert.deepEqual(catalog.maps[0].missing,[]);
assert.deepEqual(catalog.maps[1].missing,["TERRAIN/FOREST.MCD","TERRAIN/FOREST.PCK","TERRAIN/FOREST.TAB"]);
assert.equal(catalog.maps[2].datasets,null);
assert.equal(catalog.terrain.BARN.pck,"ROOT/TERRAIN/BARN.PCK");
assert.equal(responses[1].error,"E_STUDIO_CATALOG_ROOT");
assert.equal(responses[2].error,"E_STUDIO_CATALOG_DUPLICATE");
assert.equal(responses[3].error,"E_STUDIO_CATALOG_ROOT");
assert.equal(responses[4].error,"E_STUDIO_CATALOG_PATH");
const inspected = responses[9].catalog;
assert.equal(inspected.schema,"fgmr-ufo-map-elements/1");
assert.deepEqual(inspected.dimensions,[2,1,2]);
assert.equal(inspected.elements.length,4);
assert.deepEqual(inspected.elements.filter(e=>e.dataset==="CULTIVAT"),[
  {dataset:"CULTIVAT",record:0,part:"floor",tile:[0,0,0],kind:"floor",name:"Пол",instances:2,rightHalf:false}
]);
assert.deepEqual(inspected.elements.filter(e=>e.part==="north_wall").map(e=>[e.tile,e.kind,e.rightHalf]),
  [[[0,0,1],"door",false],[[1,0,1],"door",true]]);
assert.equal(responses[10].error,"E_STUDIO_CATALOG_PROFILE");
assert.equal(responses[11].state,"READY");
assert.equal(responses.at(-1).state,"COMPLETED");
const report = JSON.parse(responses.at(-1).result.report);
assert.equal(report.source.dataset_label, "BARN");
assert.equal(report.source.local_index, 0);
assert.equal(report.right_half, true);



// D4-U1: native R02 source occurrences, not grouped MCD record types.
const placements=(floor=0,offset=0,limit=128,sourceDigest="",mapId="CULTA00") =>
  request("catalog-placements",{map:mapId,floor,offset,limit,sourceDigest});
const placementRequests=[
  ...data.map(append),
  placements(0),placements(1),placements(2),placements(0,0,0),
  placements(0,0,129),placements(0,65000),placements(0,0,128,"0".repeat(64)),
  placements(0,1),placements(0,0,128,"","MAP3")
];
const placementRun=spawnSync(native,{input:placementRequests.map(JSON.stringify).join("\n")+"\n",
  encoding:"utf8",maxBuffer:2*1024*1024});
assert.equal(placementRun.status,0,placementRun.stderr);
const placementReplies=placementRun.stdout.trimEnd().split("\n").map(JSON.parse);
const floor0=placementReplies[4].catalog,floor1=placementReplies[5].catalog;
assert.equal(floor0.schema,"fgmr-ufo-map-placements/1");
assert.deepEqual(floor0.dimensions,[2,1,2]);
assert.equal(floor0.floor,0);assert.equal(floor0.total,3);
assert.equal(floor1.floor,1);assert.equal(floor1.total,3);
assert.equal(floor0.nextOffset,null);
assert.match(floor0.sourceDigest,/^[0-9a-f]{64}$/);
assert.equal(floor1.sourceDigest,floor0.sourceDigest);
assert.deepEqual(floor0.placements.filter(x=>x.part==="floor").map(x=>x.tile),
  [[0,0,0],[1,0,0]]);
assert.deepEqual(floor1.placements.filter(x=>x.part==="north_wall").map(x=>x.rightHalf),
  [false,true]);
assert.equal(new Set([...floor0.placements,...floor1.placements].map(x=>x.sourcePartRef)).size,6);
assert.ok([...floor0.placements,...floor1.placements].every(x=>
  x.sourcePartRef.startsWith(floor0.sourceDigest+"/")&&x.tileIndex>=0));
assert.equal(placementReplies[6].error,"E_STUDIO_PLACEMENTS_FLOOR");
assert.equal(placementReplies[7].error,"E_STUDIO_PLACEMENTS_PAGE");
assert.equal(placementReplies[8].error,"E_STUDIO_PLACEMENTS_PAGE");
assert.equal(placementReplies[9].error,"E_STUDIO_PLACEMENTS_PAGE");
assert.equal(placementReplies[10].error,"E_STUDIO_PLACEMENTS_DIGEST");
assert.equal(placementReplies[11].error,"E_STUDIO_PLACEMENTS_DIGEST");
assert.equal(placementReplies[12].error,"E_STUDIO_CATALOG_PROFILE");

// >128 parts: prove deterministic boundary, no missing/duplicated occurrence.
const largeMap=Buffer.alloc(3+11*3*4,1);
largeMap[0]=3;largeMap[1]=11;largeMap[2]=1;
const pagedInputs=[
  append(["map",largeMap]),...data.filter(([k])=>k!=="map").map(append),
  placements(0,0,128),placements(0,128,128)
]; // The second request must fail: offset>0 without the first page's digest.
const paged=spawnSync(native,{input:pagedInputs.map(JSON.stringify).join("\n")+"\n",
  encoding:"utf8",maxBuffer:2*1024*1024});
assert.equal(paged.status,0,paged.stderr);
const pagedReplies=paged.stdout.trimEnd().split("\n").map(JSON.parse);
const first=pagedReplies[4].catalog;
assert.equal(pagedReplies[5].error,"E_STUDIO_PLACEMENTS_DIGEST");
const pagedKnown=spawnSync(native,{input:[
  append(["map",largeMap]),...data.filter(([k])=>k!=="map").map(append),
  placements(0,128,128,first.sourceDigest)
].map(JSON.stringify).join("\n")+"\n",encoding:"utf8",maxBuffer:2*1024*1024});
assert.equal(pagedKnown.status,0,pagedKnown.stderr);
const second=JSON.parse(pagedKnown.stdout.trimEnd().split("\n").at(-1)).catalog;
assert.equal(first.total,132);
assert.equal(first.placements.length,128);assert.equal(first.nextOffset,128);
assert.equal(second.placements.length,4);assert.equal(second.nextOffset,null);
assert.equal(first.sourceDigest,second.sourceDigest);
assert.equal(new Set([...first.placements,...second.placements].map(x=>x.sourcePartRef)).size,132);
assert.deepEqual(first.placements[0].tile,[0,0,0]);
assert.deepEqual(second.placements[0].tile,[10,2,0]);
const known=spawnSync(native,{input:[...data.map(append),
  placements(0,0,128,floor0.sourceDigest)].map(JSON.stringify).join("\n")+"\n",
  encoding:"utf8",maxBuffer:1024*1024});
assert.equal(known.status,0,known.stderr);
assert.deepEqual(JSON.parse(known.stdout.trimEnd().split("\n").at(-1)).catalog,floor0);
console.log("STUDIO_D4_U1_NATIVE_PLACEMENTS_PASS");

const thumbMcd=Buffer.alloc(62*4);
thumbMcd[0]=0;thumbMcd[62]=1;thumbMcd[124]=2;thumbMcd[186]=9;
const thumbPck=Buffer.from([0,254,5,10,254,14,10,255,0,254,10,20,255,0,254,5,30,255]);
const thumbTab=Buffer.from([0,0,8,0,13,0]);
const thumbPalette=Buffer.alloc(3864);
for(const [index,color] of [[10,[63,0,0]],[20,[0,63,0]],[30,[0,0,63]]])
  thumbPalette.set(color,4*774+index*3);
const thumbFiles=(tab=thumbTab,palette=thumbPalette,pck=thumbPck)=>[
  ["mcd",thumbMcd],["pck",pck],["tab",tab],["palette",palette]
].map(append);
const getThumb=(records,extra={})=>request("catalog-thumbnails",{
  dataset:"FOREST",records,frameSlot:0,tabBits:16,paletteIndex:4,...extra
});
const badTab=Buffer.from(thumbTab);badTab[0]=1;
const badPalette=Buffer.from(thumbPalette);badPalette[4*774+30*3]=64;
const badPck=Buffer.from(thumbPck);badPck[7]=0;
const thumbRequests=[
  request("clear"),...thumbFiles(),
  getThumb([0,1,2]),getThumb([3]),getThumb([0,0]),
  getThumb(Array.from({length:9},(_,i)=>i)),getThumb([0],{frameSlot:8}),
  request("clear"),...thumbFiles(badTab),getThumb([0]),
  request("clear"),...thumbFiles(thumbTab,badPalette),getThumb([2]),
  request("clear"),...thumbFiles(thumbTab,thumbPalette,badPck),getThumb([0])
];
const nativeThumbnails=spawnSync(native,{
  input:thumbRequests.map(JSON.stringify).join("\n")+"\n",encoding:"utf8",maxBuffer:1024*1024});
assert.equal(nativeThumbnails.status,0,nativeThumbnails.stderr);
const thumbnailReplies=nativeThumbnails.stdout.trimEnd().split("\n").map(JSON.parse);
assert.equal(thumbnailReplies.length,thumbRequests.length);
const valid=thumbnailReplies[5].thumbnails;
assert.equal(valid.schema,"fgmr-ufo-catalog-thumbnails/1");
assert.equal(valid.dataset,"FOREST");assert.equal(valid.frameSlot,0);
assert.equal(valid.palette_rgb8[10][0],252);
assert.equal(valid.palette_rgb8[20][1],252);
assert.equal(valid.palette_rgb8[30][2],252);
for(const [index,x,color] of [[0,20,10],[1,10,20],[2,5,30]]){
  const item=valid.items[index];
  assert.equal(item.record,index);
  assert.equal(item.frameId,index);
  assert.equal(item.indices_hex.length,2560);
  assert.equal(parseInt(item.indices_hex.slice(x*2,x*2+2),16),color);
}
assert.equal(thumbnailReplies[6].thumbnails.items[0].error,"E_R04_FRAME_INDEX");
assert.equal(thumbnailReplies[7].error,"E_STUDIO_THUMB_RECORD");
assert.equal(thumbnailReplies[8].error,"E_STUDIO_THUMB_LIMIT");
assert.equal(thumbnailReplies[9].error,"E_R04_ARGUMENTS");
assert.equal(thumbnailReplies[15].thumbnails.items[0].error,"E_R04_TAB_OFFSET");
assert.equal(thumbnailReplies[21].thumbnails.items[0].error,"E_R04_PALETTE_RGB6");
assert.equal(thumbnailReplies[27].thumbnails.items[0].error,"E_R04_FRAME_TERMINATOR");
console.log("STUDIO_R04_CATALOG_THUMB_NATIVE_PASS");

// VL1: two floors, repeated records, 32-boundaries, exact native anchors and digest.
const sha=b=>createHash("sha256").update(b).digest("hex");
const vmap=Buffer.alloc(3+2*100*4);vmap.set([10,10,2]);
vmap[4]=1;vmap[5]=3;vmap[9]=3;
for(let i=0;i<100;i++)vmap[403+4*i]=2;
vmap[406]=3;
const vds=data.filter(([k])=>k!=="map").map(([k,b])=>[k,Buffer.from(b)]);
vds[1][1][0]=1;vds[1][1][49]=7;vds[2][1][49]=11;
const vfiles=[["map",vmap],...vds,["palette",thumbPalette],
  ...vds.flatMap((_,i)=>[["pck"+i,thumbPck],["tab"+i,thumbTab]])];
const feed=b=>{b=Buffer.from(b);const n=Buffer.alloc(8);n.writeBigUInt64BE(BigInt(b.length));return [n,b]};
const vsource=sha(Buffer.concat([Buffer.from("fgmr-ufo-map-placements/1"),...feed("CULTA00"),
  ...feed(vmap),...vds.flatMap(([,b],i)=>[...feed(["BLANKS","CULTIVAT","BARN"][i]),...feed(b)])]));
const vdigest=(floor,files=vfiles,source=vsource)=>sha(
  ["fgmr-map-visual/1","CULTA00",floor,source,0,16,4,
   ...[...files].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,b])=>k+":"+sha(b))].join("\n")+"\n");
const vp=(floor,offset,extra={})=>request("catalog-visual-page",{
  map:"CULTA00",floor,offset,limit:32,sourceDigest:vsource,visualDigest:vdigest(floor),
  frameSlot:0,tabBits:16,paletteIndex:4,...extra});
const vbad=vfiles.map(([k,b])=>[k,k==="pck1"?badPck:b]);
const vrequests=[request("clear"),...vfiles.map(append),
  ...[0,32,64,96,101].map(offset=>vp(0,offset)),vp(1,0),
  vp(0,0,{visualDigest:"0".repeat(64)}),vp(0,0,{limit:33}),
  vp(0,0,{sourceDigest:"0".repeat(64),visualDigest:vdigest(0,vfiles,"0".repeat(64))}),
  request("clear"),...vbad.map(append),vp(0,0),vp(0,0,{visualDigest:vdigest(0,vbad)})];
const vr=spawnSync(native,{input:vrequests.map(JSON.stringify).join("\n")+"\n",encoding:"utf8",maxBuffer:4*1024*1024});
assert.equal(vr.status,0,vr.stderr);
const vreplies=vr.stdout.trimEnd().split("\n").map(JSON.parse);
assert.equal(vreplies.length,vrequests.length);
const vi=1+vfiles.length;
const pagesV=vreplies.slice(vi,vi+6).map(x=>x.visual);
assert.ok(pagesV.every(Boolean));
assert.deepEqual(pagesV.slice(0,5).map(x=>x.catalog.placements.length),[32,32,32,5,0]);
assert.deepEqual(pagesV.slice(0,5).map(x=>x.catalog.nextOffset),[32,64,96,null,null]);
assert.equal(pagesV[5].catalog.placements.length,3);
const vrefs=[];
for(const page of pagesV){
  assert.equal(page.schema,"fgmr-map-visual-page/1");
  assert.equal(page.visualDigest,vdigest(page.catalog.floor));
  assert.equal(page.catalog.sourceDigest,vsource);
  assert.equal(page.visuals.length,page.catalog.placements.length);
  assert.equal(page.sprites.length,new Set(page.catalog.placements.map(p=>p.dataset+":"+p.record)).size);
  for(const [i,p] of page.catalog.placements.entries()){
    const v=page.visuals[i],sprite=page.sprites[v.spriteIndex];
    const [x,y,z]=p.tile,level=p.dataset==="CULTIVAT"?7:p.dataset==="BARN"?11:0;
    assert.equal(v.sourcePartRef,p.sourcePartRef);
    assert.deepEqual(v.anchor,[16*(x-y),8*(x+y)-24*z-level]);
    assert.equal(sprite.dataset,p.dataset);assert.equal(sprite.record,p.record);
    assert.equal(sprite.pLevel,level);
    assert.equal(sprite.frameId,p.dataset==="CULTIVAT"?1:0);
    assert.equal(sprite.indices_hex.length,2560);
    assert.equal(page.palette_rgb8[20][1],252);
    vrefs.push(v.sourcePartRef);
  }
}
assert.equal(vrefs.length,104);assert.equal(new Set(vrefs).size,104);
assert.deepEqual(pagesV[5].catalog.placements.map(p=>p.rightHalf),[false,true,false]);
assert.equal(vreplies[vi+6].error,"E_STUDIO_VISUAL_DIGEST");
assert.equal(vreplies[vi+7].error,"E_STUDIO_VISUAL_PAGE");
assert.equal(vreplies[vi+8].error,"E_STUDIO_PLACEMENTS_DIGEST");
assert.equal(vreplies.at(-2).error,"E_STUDIO_VISUAL_DIGEST");
assert.ok(vreplies.at(-1).visual.sprites.some(s=>s.dataset==="CULTIVAT"&&s.error==="E_R04_FRAME_TERMINATOR"));
console.log("STUDIO_VL1_NATIVE_VISUAL_PAGE_PASS");

if (workerPath) {
  const {Worker} = await import("node:worker_threads");
  const {once} = await import("node:events");
  const {resolve} = await import("node:path");
  const {pathToFileURL} = await import("node:url");
  const module = pathToFileURL(resolve(workerPath)).href;
  const bootstrap = 'import {parentPort} from "node:worker_threads"; globalThis.self={postMessage:x=>parentPort.postMessage(x)}; await import('+JSON.stringify(module)+'); parentPort.on("message",data=>self.onmessage({data})); parentPort.postMessage("ready");';
  const worker = new Worker(new URL("data:text/javascript,"+encodeURIComponent(bootstrap)));
  try {
    assert.deepEqual(await once(worker,"message"),["ready"]);
    for(const [i,input] of inputs.entries()){
      const reply = once(worker,"message");
      worker.postMessage(input);
      assert.deepEqual(await reply,[replies[i]],"native/WASM reply "+i);
    }
    for(const [i,item] of thumbRequests.entries()){
      const reply=once(worker,"message");
      worker.postMessage(JSON.stringify(item));
      const [raw]=await reply;
      const was=JSON.parse(raw),expected=thumbnailReplies[i];
      assert.deepEqual(was.thumbnails,expected.thumbnails,"R04 native/WASM thumbnail "+i);
      assert.equal(was.error,expected.error,"R04 native/WASM error "+i);
    }
    console.log("STUDIO_R04_CATALOG_THUMB_WASM_PASS");
    for(const [i,item] of placementRequests.entries()){
      const reply=once(worker,"message");
      if(i===0)worker.postMessage(JSON.stringify(request("clear")));
      // The clear response must be consumed before the source append sequence.
      if(i===0)await reply;
      const received=once(worker,"message");
      worker.postMessage(JSON.stringify(item));
      const [raw]=await received;
      const was=JSON.parse(raw),expected=placementReplies[i];
      assert.deepEqual(was.catalog,expected.catalog,"U1 native/WASM placement "+i);
      assert.equal(was.error,expected.error,"U1 native/WASM placement error "+i);
    }
    console.log("STUDIO_D4_U1_WASM_PLACEMENTS_PASS");
    for(const [i,item] of vrequests.entries()){
      const reply=once(worker,"message");worker.postMessage(JSON.stringify(item));
      const [raw]=await reply,was=JSON.parse(raw),expected=vreplies[i];
      assert.deepEqual(was.visual,expected.visual,"VL1 native/WASM visual "+i);
      assert.equal(was.error,expected.error,"VL1 native/WASM error "+i);
    }
    console.log("STUDIO_VL1_WASM_VISUAL_PAGE_PASS");

  } finally {
    await worker.terminate();
  }
}
console.log("STUDIO_UFO_CATALOG_PASS");
