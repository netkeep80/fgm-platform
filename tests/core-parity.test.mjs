// Independent native public-API consumer against the existing JS semantic witness.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {buildSeatResearchBundle,openSeatResearchBundle,prepareAnalyticReliefResource} from '../renderer/studio/r05-view.mjs';
import {execFileSync,spawnSync} from 'node:child_process';
import {readFileSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {preparePackage,parsePackage,serializePackage,identifyPackage,deriveSeed} from '../core/tests/fgm-serialization-witness.mjs';

const binary=process.argv[2];
assert.ok(binary,'native binary argument required');
const fixture=fileURLToPath(new URL('../core/tests/fixtures/c04-panel.fgm.json',import.meta.url));
const bytes=readFileSync(fixture),pkg=parsePackage(bytes),reference=preparePackage(pkg);
assert.deepEqual(serializePackage(pkg),bytes);
const expected=JSON.parse(readFileSync(new URL('../core/tests/fixtures/c04-panel-expected.json',import.meta.url)));
assert.deepEqual(identifyPackage(pkg),{model:expected.model,package:expected.package});
assert.equal(deriveSeed(pkg,'detail'),expected.detailSeed);
const points=[];
for(let z=0;z<24;z++)for(let y=0;y<16;y++)for(let x=0;x<16;x++)points.push([x+0.5,y+0.5,z+0.5]);
points.push([0,0,0],[1,0,0],[1,1,0],[2,1,0],[3,0,0]);
const run=(...args)=>execFileSync(binary,[fixture,...args],{encoding:'utf8',maxBuffer:8*1024*1024});
const forward=run();assert.equal(run(),forward,'repeat must preserve output bytes');
const parse=raw=>{
  const records=new Map();
  for(const line of raw.trim().split(/\r?\n/)){
    const [id,value,material,contributor,...rest]=line.split('\t');
    const index=Number(id),field=Number(value);
    assert.ok(!rest.length && Number.isInteger(index)&&index>=0&&index<points.length&&!records.has(index));
    assert.ok(Number.isFinite(field));
    records.set(index,{value:field,material:material==='-'?null:material,contributor:contributor==='-'?null:contributor});
  }
  assert.equal(records.size,points.length);return records;
};
const samples=parse(forward),reverse=parse(run('--reverse'));
let occupied=0;
for(let i=0;i<points.length;i++){
  const actual=samples.get(i),want=reference(points[i]);
  assert.ok(Math.abs(actual.value-want.value)<=1e-12*Math.max(1,Math.abs(want.value)),`field ${i}`);
  assert.equal(actual.value<0,want.value<0,`occupancy ${i}`);
  assert.equal(actual.material,want.material,`material ${i}`);
  assert.equal(actual.contributor,want.contributor,`contributor ${i}`);
  assert.deepEqual(actual,reverse.get(i),`query order ${i}`);
  if(i<6144&&actual.value<0)occupied++;
}
assert.ok(occupied>0&&occupied<6144,'grid must include occupied and empty samples');
assert.equal(samples.get(6145).material,'metal');
assert.equal(samples.get(6147).value,0);
const temp=mkdtempSync(join(tmpdir(),'fgmp-core-invalid-'));
try {
  const bad=structuredClone(pkg);bad.interpreter='fgm-0/unsupported';
  const path=join(temp,'invalid.json');writeFileSync(path,JSON.stringify(bad));
  const result=spawnSync(binary,[path],{encoding:'utf8'});
  assert.equal(result.status,1);assert.match(result.stderr,/E_PACKAGE_VERSION/);
} finally {rmSync(temp,{recursive:true,force:true});}
console.log(JSON.stringify({result:'PASS',centers:6144,anchors:5,occupied,
  fields_materials_contributors:'MATCH',canonical_bytes_hashes_seeds:'MATCH',repeat_bytes:'MATCH',
  reverse_queries:'MATCH',invalid_version:'REJECTED'}));

 // A4e: exact JS-generated FGM package and resource, not a hardcoded native
 // geometry fixture. Compare numeric fields, ownership and query ordering.
const seatText=await buildSeatResearchBundle(),seat=JSON.parse(seatText);
const dir=mkdtempSync(join(tmpdir(),'fgmp-sector-parity-'));
try{
  const path=join(dir,'seat.fgm.json'),resource=join(dir,'sector.json');
  const digest=Object.keys(seat.resources)[0],source=seat.resources[digest];
  const hash=s=>createHash('sha256').update(s,'utf8').digest('hex');
  assert.equal(hash(source),digest);
  const seatPoints=points.slice();
  for(let i=0;i<40;i++)for(let j=0;j<40;j++)for(let k=0;k<48;k++)
    seatPoints.push([2+(i+.37)/2,2+(j+.41)/2,-1+(k+.43)/2]);
  const check=async envelope=>{
    const opened=await openSeatResearchBundle(envelope),b=JSON.parse(envelope);
    const d=Object.keys(b.resources)[0];
    writeFileSync(path,b.package);writeFileSync(resource,b.resources[d]);
    const want=preparePackage(opened.package,opened.resolveVolume);
    const run=(...args)=>execFileSync(binary,[path,'--sector',resource,...args],{encoding:'utf8',maxBuffer:12*1024*1024});
    const rows=run().trim().split(/\r?\n/),reversed=run('--reverse').trim().split(/\r?\n/).reverse();
    assert.deepEqual(rows,reversed);assert.equal(rows.length,seatPoints.length);
    let maxError=0,inside=0;
    for(let i=0;i<rows.length;i++){
      const [id,v,material,contributor,...rest]=rows[i].split('\t'),actual=Number(v),ref=want(seatPoints[i]);
      assert.equal(Number(id),i);assert.equal(rest.length,0);assert.ok(Number.isFinite(actual));
      maxError=Math.max(maxError,Math.abs(actual-ref.value));
      assert.ok(Math.abs(actual-ref.value)<=1e-12*Math.max(1,Math.abs(ref.value)), 'sector field '+i);
      assert.equal(actual<0,ref.value<0);assert.equal(material,ref.material??'-');assert.equal(contributor,ref.contributor??'-');
      inside+=+(actual<0);
    }
    return {points:rows.length,inside,maxError};
  };
  const initial=await check(seatText);
  // A distinct elliptical half-ring verifies actual parameter loading.
  const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':x!==null&&typeof x==='object'?
    '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x);
  const next=JSON.parse(seatText),pkg2=JSON.parse(next.package),a=JSON.parse(next.appearance);
  const ellipse=canonical({angle:90,center:[10,11,14],half:[4.5,6.25,8],ratio:.5}),ed=hash(ellipse);
  pkg2.model.volumes.sector.sha256=ed;
  pkg2.generation.resources.sector=ed;
  pkg2.generation.parameters.upright_center=[10,11,14];pkg2.generation.parameters.upright_size=[4.5,6.25,8];
  pkg2.generation.parameters.upright_ratio=.5;pkg2.generation.parameters.upright_angle=90;
  pkg2.model.seed=deriveSeed(pkg2,'model');
  a.model=identifyPackage(pkg2).model;a.seed=deriveSeed(pkg2,'surface');
  a.parts.upright.center=[10,11,14];a.parts.upright.scale=[4.5,6.25,8];
  next.package=serializePackage(pkg2).toString('utf8');next.resources={[ed]:ellipse};
  next.appearance=canonical(a);next.appearance_sha256=hash(next.appearance);
  const second=await check(canonical(next));
  assert.notEqual(initial.inside,second.inside);
  // Core intentionally normalizes resolver exceptions to E_VOLUME.
  const reject=(p,s,code='E_VOLUME')=>{
    writeFileSync(path,JSON.stringify(p));writeFileSync(resource,s);
    const result=spawnSync(binary,[path,'--sector',resource],{encoding:'utf8'});
    assert.equal(result.status,1);assert.match(result.stderr,new RegExp(code));
  };
  const original=JSON.parse(seat.package);
  reject(original,source+' ');
  const wrong=structuredClone(original);wrong.model.volumes.sector.format='wrong';reject(wrong,source);
  const invalid=[
    '{"angle":52.5,"center":[11,12,13.75],"half":[0,5.75,8.5],"ratio":0.65}',
    '{"angle":91,"center":[11,12,13.75],"half":[5.75,5.75,8.5],"ratio":0.65}',
    '{"angle":52.5,"center":[11,12,13.75],"half":[5.75,5.75,8.5],"ratio":1}',
    '{"angle":52.5,"angle":52.5,"center":[11,12,13.75],"half":[5.75,5.75,8.5],"ratio":0.65}',
    '{"angle":52.5,"center":[11,12,13.75],"half":[5.75,5.75,8.5],"ratio":0.65,"extra":1}',
    '{"angle":52.5,"center":[11,12,13.75],"half":[5.75,5.75,8.5],"ratio":1e999}',
    '\uFEFF'+source,source+'\u0000'
  ];
  for(const s of invalid){
    const p=structuredClone(original);p.model.volumes.sector.sha256=hash(s);reject(p,s);
  }
  writeFileSync(path,seat.package);rmSync(resource);
  const missing=spawnSync(binary,[path,'--sector',resource],{encoding:'utf8'});
  assert.equal(missing.status,1);assert.match(missing.stderr,/E_SEAT_SECTOR/);
  const noResolver=spawnSync(binary,[path],{encoding:'utf8'});
  assert.equal(noResolver.status,1);assert.match(noResolver.stderr,/E_VOLUME/);
  console.log('FGM_A4E_NATIVE_SECTOR_PARITY_PASS',JSON.stringify({initial,ellipse:second,negative:12}));
}finally{rmSync(dir,{recursive:true,force:true})}


// A8-B1: native resolver, independent threshold-bisection oracle, Core public API.
const reliefDir=mkdtempSync(join(tmpdir(),"fgmp-relief-parity-"));
try{
  const path=join(reliefDir,"rounded.fgm.json"),sourcePath=join(reliefDir,"resource.json");
  const canonical=x=>Array.isArray(x)?"["+x.map(canonical).join(",")+"]":x!==null&&typeof x==="object"?
    "{"+Object.keys(x).sort().map(k=>JSON.stringify(k)+":"+canonical(x[k])).join(",")+"}":JSON.stringify(x);
  const hash=s=>createHash("sha256").update(s,"utf8").digest("hex");
  const box={kind:"box",center:[10,10,10],half:[2,3,4]},
    sphere={kind:"clipped_sphere",center:[10,10,10],radius:3,clip:1.2},
    sector={kind:"axis_sector",center:[10,10,10],half:[3,5,4],ratio:.5,angle:45};
  const all={kind:"all"},protectedMask={kind:"halfspace",normal:[1,0,0],offset:0,width:1};
  const description=(primitive,width,feature_min,mask=all)=>({primitive,rounding:{width},mask,relief:null,feature_min});
  const variants=[description(box,.2,4,protectedMask),description(box,0,4),
    description(sphere,.2,2.4),description(sphere,0,2.4),
    description(sector,.12,1.5),description({...sector,angle:90},.12,1.5),description({...sector,angle:90},0,1.5)];
  function constraints(s,p){
    const q=p.map((v,i)=>v-s.center[i]);
    if(s.kind==="box")return q.flatMap((v,i)=>[v-s.half[i],-v-s.half[i]]);
    if(s.kind==="clipped_sphere")return [Math.hypot(...q)-s.radius,q[2]-s.clip,-q[2]-s.clip];
    const [hx,hy,hz]=s.half,x=q[0]/hx,y=q[1]/hy,a=s.angle*Math.PI/180,k=Math.min(hx,hy),rad=Math.hypot(x,y);
    const f=[k*(rad-1),k*(s.ratio-rad),q[2]-hz,-q[2]-hz];
    if(s.angle===90)f.push(k*x);
    else f.push(k*(Math.sin(a)*x+Math.cos(a)*y),k*(Math.sin(a)*x-Math.cos(a)*y));
    return f;
  }
  function oracle(s,p){
    const f=constraints(s.primitive,p),max=Math.max(...f),r=s.rounding.width;
    if(r===0)return max;
    const g=f.map(x=>x-max);
    // Независимое монотонное решение суммы весов: не сортировка и не активный префикс.
    let lo=-r,hi=0;
    for(let i=0;i<54;i++){
      const mid=(lo+hi)/2,w=g.reduce((a,x)=>a+Math.max(0,(x-mid)/r),0);
      if(w>1)lo=mid;else hi=mid;
    }
    const w=g.map(x=>Math.max(0,(x-(lo+hi)/2)/r));
    const correction=g.reduce((a,x,i)=>a+x*w[i],0)+r/2*(1-w.reduce((a,x)=>a+x*x,0));
    const mask=s.mask,q=p.map((x,i)=>x-s.primitive.center[i]);
    const v=mask.kind==="all"?1:Math.max(0,Math.min(1,(q.reduce((a,x,i)=>a+x*mask.normal[i],0)-mask.offset)/mask.width));
    return max+v*v*(3-2*v)*correction;
  }
  function packageFor(digest,cut=false){
    const program={version:"fgm-0",nodes:[{id:"body",op:"volume",source:"surface"}],root:"body"};
    if(cut){
      program.nodes.push({id:"size",op:"constant",type:"vec3",value:[.5,.5,5]},
        {id:"hole",op:"box",halfSize:"size"},{id:"center",op:"constant",type:"vec3",value:[10,10,10]},
        {id:"moved",op:"translate",field:"hole",offset:"center"},{id:"cut",op:"subtract",left:"body",right:"moved"});
      program.root="cut";
    }
    const p={format:"fgm-package/1",interpreter:"fgm-0/1",model:{seed:"0".repeat(64),volumes:{surface:{format:"analytic_relief_v1",sha256:digest}},
      contributions:[{id:"solid",material:"stone",priority:0,field:{op:"program",parameters:{},program}}]},
      generation:{algorithm:"rounded_fixture",version:"1.0.0",parameters:{},resources:{surface:digest}}};
    p.model.seed=deriveSeed(p,"model");return p;
  }
  const anchors=[[12,13,10],[11.95,12.95,10],[8,13,10],[12,10,10],[10,10,10],
    [7,10,10],[8.5,10,10],[10,12.5,10],[10,10,11.2],[10,13,14],
    [11.98,12.98,10],[11.94,12.94,10],[8.02,12.98,10],[10,12.51,13.98],[12.745,10,11.19]];
  const grid=points.slice();
  for(let i=0;i<20;i++)for(let j=0;j<20;j++)for(let k=0;k<16;k++)grid.push([6+(i+.37)*.4,6+(j+.41)*.4,6+(k+.43)*.5]);
  grid.push(...anchors);
  const run=(...args)=>execFileSync(binary,[path,"--relief",sourcePath,...args],{encoding:"utf8",maxBuffer:4*1024*1024});
  let maxError=0,checked=0,changed=0,protectedCount=0,occupied=0,ambiguous=0,maxBrowserField=0;
  const results=[];
  for(const [index,s] of [...variants,variants[0]].entries()){
    const cut=index===variants.length,source=canonical(s),digest=hash(source),p=packageFor(digest,cut);
    writeFileSync(path,serializePackage(p));writeFileSync(sourcePath,source);
    const reference=preparePackage(p,d=>{assert.equal(d.format,"analytic_relief_v1");assert.equal(d.sha256,digest);return p=>oracle(s,p)});
    const evaluate=await prepareAnalyticReliefResource(p.model.volumes.surface,source);
    const browserModel=preparePackage(p,()=>point=>evaluate(point).value);
    const rows=run().trim().split(/\r?\n/),reverse=run("--reverse").trim().split(/\r?\n/).reverse();
    assert.deepEqual(rows,reverse);assert.equal(rows.length,grid.length);
    let localChanged=0,inside=0;const values=[];
    for(let i=0;i<grid.length;i++){
      const [id,v,m,c,...rest]=rows[i].split("\t"),actual=Number(v),ref=reference(grid[i]),f0=Math.max(...constraints(s.primitive,grid[i]));
      assert.equal(Number(id),i);assert.equal(rest.length,0);assert.ok(Number.isFinite(actual));
      maxError=Math.max(maxError,Math.abs(actual-ref.value));
      const browser=browserModel(grid[i]);
      maxBrowserField=Math.max(maxBrowserField,Math.abs(actual-browser.value));
      assert.ok(Math.abs(actual-browser.value)<=1e-12*Math.max(1,Math.abs(actual)),JSON.stringify({index,i,actual,browser:browser.value}));
      assert.ok(Math.abs(actual-ref.value)<=1e-12*Math.max(1,Math.abs(ref.value)),JSON.stringify({index,i,actual,want:ref.value}));
      // Floating-point equality near the mathematical zero is not a robust sign witness.
      if(Math.abs(ref.value)>1e-12){assert.equal(actual<0,ref.value<0);assert.equal(m,ref.material??"-");assert.equal(c,ref.contributor??"-");}
      else ambiguous++;
      if(!cut){
        assert.ok(actual>=f0-1e-12&&actual<=f0+s.rounding.width/2+1e-12);
        if(s.rounding.width===0||s.mask.kind==="halfspace"&&grid[i][0]<=10){assert.ok(Math.abs(actual-f0)<=1e-12);protectedCount++;}
        if(actual-f0>1e-8){changed++;localChanged++;}
      }
      values.push(actual);checked++;inside+=+(actual<0);
    }
    assert.ok(inside>0);occupied+=inside;
    if(s.rounding.width>0&&!cut)assert.ok(localChanged>0,"rounding must change field");
    if(index===0){
      const offset=grid.length-anchors.length;
      assert.ok(Math.abs(values[offset]-.05)<1e-12); // exterior at original right edge
      assert.ok(Math.abs(values[offset+1])<1e-12); // r/4 inset
      assert.equal(values[offset+2],0); // protected left edge
      assert.equal(values[offset+3],0); // isolated planar face
      // Наблюдаем изменение заполненности, не просто скалярной величины.
      assert.ok(Math.max(...constraints(box,anchors[10]))<0&&values[offset+10]>0);
      assert.ok(values[offset+11]<0); // interior after rounding
      assert.ok(values[offset+12]<0); // protected left corner
    }
    if(index===2){
      const offset=grid.length-anchors.length;
      assert.ok(Math.max(...constraints(sphere,anchors[14]))<0&&values[offset+14]>0);
    }
    if(index===5){
      const offset=grid.length-anchors.length;
      // Полуплоскость x=0 вместе с внутренней стенкой: прежняя граничная точка срезана.
      assert.ok(values[offset+7]>0);
      assert.equal(values[offset+5],0); // isolated outer radial wall
      assert.equal(values[offset+6],0); // isolated inner radial wall
    }
    if(cut)assert.ok(values[grid.length-anchors.length+4]>0,"protected through-hole remains empty");
    results.push({index,inside,changed:localChanged,cut});
  }
  const valid=variants[0],good=canonical(valid),bad=[
    canonical({...valid,relief:{seed:0}}),canonical({...valid,feature_min:0}),
    canonical({...valid,feature_min:5}),canonical({...valid,rounding:{width:.41}}),
    canonical({...valid,rounding:{width:-.01}}),canonical({...valid,mask:{kind:"halfspace",normal:[.5,0,0],offset:0,width:1}}),
    canonical({...valid,mask:{...protectedMask,width:0}}),canonical({...valid,primitive:{...box,half:[0,3,4]}}),
    canonical({...valid,primitive:{...sphere,clip:3}}),canonical({...valid,primitive:{...sector,angle:91}}),
    canonical({...valid,primitive:{...sector,ratio:1}}),
    good.replace('"width":0.2','"width":0.2,"width":0.2'),canonical({...valid,extra:1}),
    "\uFEFF"+good,good+"\u0000"
  ];
  function reject(source,p=packageFor(hash(source))){
    writeFileSync(path,serializePackage(p));writeFileSync(sourcePath,source);
    const x=spawnSync(binary,[path,"--relief",sourcePath],{encoding:"utf8"});
    assert.equal(x.status,1);assert.match(x.stderr,/E_VOLUME/);
  }
  for(const s of bad)reject(s);
  reject(good+" ",packageFor(hash(good)));
  const wrong=packageFor(hash(good));wrong.model.volumes.surface.format="wrong";reject(good,wrong);
  console.log("A8B1_NATIVE_ROUNDED_PASS",JSON.stringify({checked,changed,protectedCount,occupied,nearZero:ambiguous,maxError,negative:bad.length+2,results}));
  console.log("A8B2_NATIVE_BROWSER_FIELD_PASS",JSON.stringify({checked,maxBrowserField}));
}finally{rmSync(reliefDir,{recursive:true,force:true})}
