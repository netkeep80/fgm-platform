import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";

// Только исследовательский эталон A8-A. Не используется производственным рендерером.
const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
const norm=p=>Math.hypot(...p);
const sub=(a,b)=>a.map((x,i)=>x-b[i]);
const sum=a=>a.reduce((s,x)=>s+x,0);
const near=(a,b,t=1e-10)=>assert.ok(Math.abs(a-b)<=t,JSON.stringify({a,b,t}));
function rounded(f,r){
  const max=Math.max(...f);
  if(r===0)return {value:max,weights:null};
  // Центрирование до деления уменьшает потерю точности.
  const sorted=f.map((x,i)=>({x:x-max,i})).sort((a,b)=>b.x-a.x);
  let total=0,tau=0,count=0;
  for(let k=0;k<sorted.length;k++){
    const next=total+sorted[k].x;
    const t=(next-r)/(k+1);
    if(sorted[k].x<=t)break;
    total=next;tau=t;count=k+1;
  }
  const weights=f.map(x=>Math.max(0,(x-max-tau)/r));
  return {value:max+dot(weights,f.map(x=>x-max))+r/2*(1-dot(weights,weights)),weights,count};
}
// Независимый перебор всех непустых носителей симплекса, без сортировки.
function exhaustive(f,r){
  let best=-Infinity;
  for(let bits=1;bits<(1<<f.length);bits++){
    const ids=f.map((_,i)=>i).filter(i=>bits&(1<<i));
    const tau=(sum(ids.map(i=>f[i]))-r)/ids.length;
    const w=ids.map(i=>(f[i]-tau)/r);
    if(w.some(x=>x<0))continue;
    best=Math.max(best,dot(w,ids.map(i=>f[i]))+r/2*(1-dot(w,w)));
  }
  return best;
}
const pair=(a,b,r)=>Math.max(a,b)+Math.max(0,r-Math.abs(a-b))**2/(4*r);
const seedFor=(seed,id,purpose,k)=>createHash("sha256").update(JSON.stringify(["fgm:relief:1",seed,id,purpose,k]),"utf8").digest().readUInt32BE(0);
function hash(x,y,z,seed){
  let h=(seed^Math.imul(x,0x9e3779b9)^Math.imul(y,0x85ebca6b)^Math.imul(z,0xc2b2ae35))>>>0;
  h=Math.imul(h^(h>>>16),0x7feb352d)>>>0;
  h=Math.imul(h^(h>>>15),0x846ca68b)>>>0;
  return (h^(h>>>16))>>>0;
}
function hashBig(x,y,z,seed){
  const mask=0xffffffffn;
  let h=(BigInt(seed)^(BigInt(x)*0x9e3779b9n)^(BigInt(y)*0x85ebca6bn)^(BigInt(z)*0xc2b2ae35n))&mask;
  h=((h^(h>>16n))*0x7feb352dn)&mask;
  h=((h^(h>>15n))*0x846ca68bn)&mask;
  return Number((h^(h>>16n))&mask);
}
const unit=h=>2*(h>>>8)/16777215-1;
function noise(p,seed){
  const b=p.map(Math.floor),t=sub(p,b),u=t.map(x=>x*x*(3-2*x)),du=t.map(x=>6*x*(1-x));
  let value=0;const grad=[0,0,0];
  for(let k=0;k<8;k++){
    const bits=[k&1,(k>>1)&1,(k>>2)&1],w=bits.map((v,i)=>v?u[i]:1-u[i]);
    const v=unit(hash(...b.map((x,i)=>x+bits[i]),seed));
    value+=v*w[0]*w[1]*w[2];
    for(let i=0;i<3;i++)grad[i]+=v*(bits[i]?du[i]:-du[i])*w[(i+1)%3]*w[(i+2)%3];
  }
  return {value,grad};
}
function relief(p,seeds,a,freq,alpha,K=seeds.length){
  let value=0;const grad=[0,0,0];
  for(let k=0;k<K;k++){
    const v=noise(p.map(x=>x*freq),seeds[k]);
    value+=a*v.value;
    for(let j=0;j<3;j++)grad[j]+=a*freq*v.grad[j];
    a*=alpha;freq*=2;
  }
  return {value,grad};
}
const box=(p,h)=>p.flatMap((x,i)=>[x-h[i],-x-h[i]]);
const sphere=(p,R,c)=>[norm(p)-R,p[2]-c,-p[2]-c];
function sector(p,h,ratio,angle){
  const s=Math.min(h[0],h[1]),X=p[0]/h[0],Y=p[1]/h[1],rho=Math.hypot(X,Y);
  const a=angle*Math.PI/180;
  const f=[s*(rho-1),s*(ratio-rho),p[2]-h[2],-p[2]-h[2]];
  if(angle===90)f.push(s*X);
  else f.push(s*(Math.sin(a)*X+Math.cos(a)*Y),s*(Math.sin(a)*X-Math.cos(a)*Y));
  return f;
}
let state=0x5fa851;
const random=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296};
const point=(scale=3)=>Array.from({length:3},()=>scale*(2*random()-1));
test("A8-A: симметричный максимум, симплекс, производные и границы",()=>{
  state=0x5fa851;let count=0,maxOracle=0,maxDerivative=0;
  for(let n=1;n<=6;n++)for(let j=0;j<240;j++){
    const f=Array.from({length:n},()=>2*random()-1),r=.015+random()*.8;
    const v=rounded(f,r),m=Math.max(...f),oracle=exhaustive(f,r);
    maxOracle=Math.max(maxOracle,Math.abs(v.value-oracle));near(v.value,oracle);
    near(sum(v.weights),1);assert.ok(v.weights.every(x=>x>=0));
    assert.ok(v.value>=m-1e-12&&v.value<=m+r/2*(1-1/n)+1e-12);
    near(v.value,rounded([...f].reverse(),r).value);
    const shift=.37;near(rounded(f.map(x=>x+shift),r).value,v.value+shift);
    near(rounded(f.map(x=>x*3),r*3).value,v.value*3);
    near(rounded(f,0).value,m);
    if(n===2)near(v.value,pair(...f,r));
    const g=f.map(x=>x+(random()-.5)*.1);
    assert.ok(Math.abs(v.value-rounded(g,r).value)<=Math.max(...sub(f,g).map(Math.abs))+1e-12);
    for(let i=0;i<n;i++){
      const a=[...f],b=[...f],e=1e-6;a[i]+=e;b[i]-=e;
      const d=(rounded(a,r).value-rounded(b,r).value)/(2*e);
      maxDerivative=Math.max(maxDerivative,Math.abs(d-v.weights[i]));near(d,v.weights[i],2e-6);
    }
    count++;
  }
  const r=.2;
  near(rounded([-r/4,-r/4],r).value,0);
  near(rounded([-r/3,-r/3,-r/3],r).value,0);
  near(rounded([0,-1,-2],r).value,0);
  const f=[0,0,0];assert.notEqual(pair(pair(f[0],f[1],r),f[2],r),rounded(f,r).value);
  // Повтор ограничения меняет результат, поэтому набор граней фиксируется семантически.
  assert.notEqual(rounded([0,0],r).value,rounded([0,0,0],r).value);
  console.log("A8A_ROUNDING_PASS",JSON.stringify({count,maxOracle,maxDerivative}));
});
test("A8-A: целочисленное семя, непрерывный шум, префикс и хвост",()=>{
  state=0x5fa852;
  const seeds=Array.from({length:4},(_,k)=>seedFor("00".repeat(32),"upper_plate","geometry",k));
  assert.deepEqual(seeds,[320735348,2632329458,764881088,3320803997]);
  const other=Array.from({length:4},(_,k)=>seedFor("01".repeat(32),"upper_plate","geometry",k));
  const A=.02,alpha=.25,freq=3,N=4;let changed=0,maxGradError=0,maxTail=0;
  for(let j=0;j<2048;j++){
    const p=point(12),cell=p.map(x=>Math.floor(x*8192)),seed=(random()*2**32)>>>0;
    assert.equal(hash(...cell,seed),hashBig(...cell,seed));
    const a=noise(p,seed);assert.ok(Math.abs(a.value)<=1+1e-12&&a.grad.every(x=>Math.abs(x)<=3+1e-12));
    for(let i=0;i<3;i++){
      const l=[...p],r=[...p],e=1e-6;l[i]-=e;r[i]+=e;
      const d=(noise(r,seed).value-noise(l,seed).value)/(2*e);
      maxGradError=Math.max(maxGradError,Math.abs(d-a.grad[i]));near(d,a.grad[i],3e-6);
    }
    const h=relief(p,seeds,A,freq,alpha),b=relief(p,other,A,freq,alpha);
    assert.deepEqual(h,relief(p,seeds,A,freq,alpha));
    if(Math.abs(h.value-b.value)>1e-5)changed++;
    for(let K=0;K<=N;K++){
      const k=relief(p,seeds,A,freq,alpha,K);
      const tail=A*alpha**K*(1-alpha**(N-K))/(1-alpha);
      const gradTail=3*Math.sqrt(3)*A*freq*sum(Array.from({length:N-K},(_,i)=>(2*alpha)**(K+i)));
      assert.ok(Math.abs(h.value-k.value)<=tail+1e-12);
      assert.ok(norm(sub(h.grad,k.grad))<=gradTail+1e-12);
      if(tail>0)maxTail=Math.max(maxTail,Math.abs(h.value-k.value)/tail);
    }
  }
  assert.ok(changed>2000);
  for(let i=-5;i<=5;i++){
    const p=[i,.37,-.81],a=noise(p,seeds[0]);near(a.grad[0],0);
    for(const sign of [-1,1]){
      const b=noise([i+sign*1e-7,p[1],p[2]],seeds[0]);
      near(a.value,b.value,1e-10);assert.ok(norm(sub(a.grad,b.grad))<2e-6);
    }
  }
  console.log("A8A_NOISE_PASS",JSON.stringify({checked:2048,seeds,changed,maxGradError,maxTail}));
});
test("A8-A: пространственные границы, защищённая зона и топологические контрпримеры",()=>{
  state=0x5fa853;
  const h=[2,3,4],R=3,c=1.2,ratio=.6,A=.025,r=.2,seeds=[1,2,3,4],freq=2,alpha=.25;
  const shapes=[
    {f:p=>box(p,h),bound:h.map(x=>x+A)},
    {f:p=>sphere(p,R,c),bound:[R+A,R+A,c+A]},
    ...[45,90].map(angle=>({f:p=>sector(p,h,ratio,angle),bound:[h[0]*(1+A/2),h[1]*(1+A/2),h[2]+A]}))
  ];
  let count=0,inside=0;
  const mask=p=>{const t=Math.max(0,Math.min(1,p[0]+1));return t*t*(3-2*t)};
  const amp=A/(1+alpha+alpha**2+alpha**3);
  const Lh=3*Math.sqrt(3)*amp*freq*(1+.5+.25+.125);
  for(const shape of shapes)for(let j=0;j<4096;j++){
    const p=point(5),q=p.map(x=>x+(random()-.5)*.04),a=shape.f(p),b=shape.f(q);
    assert.ok(Math.max(...sub(a,b).map(Math.abs))<=norm(sub(p,q))+1e-12);
    const max=Math.max(...a),d=r/2*(1-1/a.length);
    const F=(x,fs)=>{const f0=Math.max(...fs),m=mask(x);return f0+m*(rounded(fs,r).value-f0-relief(x,seeds,amp,freq,alpha).value)};
    const value=F(p,a);
    assert.ok(Math.abs(value-max)<=d+A+1e-12);
    if(p[0]<=-1)assert.equal(value,max);
    const L=1+Lh+1.5*(d+A);
    assert.ok(Math.abs(value-F(q,b))<=L*norm(sub(p,q))+1e-12);
    if(value<=0){inside++;assert.ok(p.every((x,i)=>Math.abs(x)<=shape.bound[i]+1e-12));}
    count++;
  }
  // Две противоположные грани тонкой пластины: при r>4h внутренность исчезает.
  const thin=.01;assert.ok(rounded([-thin,-thin],.05).value>0);
  // Даже произвольно малая добавка может закрыть произвольно узкий просвет.
  const gap=1e-6;const two=x=>Math.min(Math.abs(x+1+gap)-1,Math.abs(x-1-gap)-1);
  assert.ok(two(0)>0);assert.ok(two(0)-2*gap<0);
  // Бинарное сглаживание зависит от порядка: два разных ограничения одинаковой важности.
  assert.notEqual(pair(pair(0,0,.2),-.08,.2),pair(0,pair(0,-.08,.2),.2));
  console.log("A8A_BOUNDS_PASS",JSON.stringify({count,inside,topologyCounterexamples:2}));
});
