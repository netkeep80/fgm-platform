// Independent native public-API consumer against the existing JS semantic witness.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {buildSeatResearchBundle,openSeatResearchBundle} from '../renderer/studio/r05-view.mjs';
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
