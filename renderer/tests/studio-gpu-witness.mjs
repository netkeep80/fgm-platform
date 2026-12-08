// Real browser mathematical witnesses; fixtures shared with the gallery tests.
// Each lane is mandatory in CI. The callbacks execute inside Chromium.
export const mathLanes=Object.freeze(["base","relief-rays","relief-frames"]);
export const buildDetailFixture=async()=>{
        const {buildSeatResearchBundle,admitAnalyticBundle,expandAnalyticDetail}=await import("/r05-view.mjs");
        const base=await buildSeatResearchBundle(),p=await admitAnalyticBundle(base);
        const canonical=x=>Array.isArray(x)?"["+x.map(canonical).join(",")+"]":x!==null&&typeof x==="object"?
          "{"+Object.keys(x).sort().map(k=>JSON.stringify(k)+":"+canonical(x[k])).join(",")+"}":JSON.stringify(x);
        const recipe=canonical({format:"fgm-analytic-detail/1",parent:p.digest,template:"stem",namespace:"detail",
          origin:[-10,0,0],scale:1,depth:2,children:[{offset:[-4,0,4],ratio:.5},{offset:[4,0,4],ratio:.5}],
          region:{lo:[-18,-3,-3],hi:[-2,3,8]}});
        const a=await expandAnalyticDetail(base,recipe),b=await expandAnalyticDetail(base,recipe);
        if(a.text!==b.text||a.digest!==b.digest)throw Error("A7A_NONDETERMINISTIC");
        return a;
      };
export const buildMotifFixture=async()=>{
        const {buildSeatResearchBundle,sha256}=await import("/r05-view.mjs");
        const b=JSON.parse(await buildSeatResearchBundle()),a=JSON.parse(b.appearance);
        const canonical=x=>Array.isArray(x)?"["+x.map(canonical).join(",")+"]":x!==null&&typeof x==="object"?
          "{"+Object.keys(x).sort().map(k=>JSON.stringify(k)+":"+canonical(x[k])).join(",")+"}":JSON.stringify(x);
        b.format="fgm-analytic-bundle/1";a.format="fgm-analytic-appearance/2";a.algorithm="local_motif_rgb";a.version=2;
        for(const p of Object.values(a.parts))p.motifs=[];
        a.parts.lower_plate.motifs=[{rgb:[90,80,40],factors:[{kind:"periodic",phase:.25,count:12,sharpness:5},{kind:"radial",center:.85,width:.15,power:2}]}];
        a.parts.upper_plate.motifs=[{rgb:[-30,20,70],factors:[{kind:"radial",center:.7,width:.1,power:2},{kind:"normal_z"}]}];
        a.parts.upright.motifs=[{rgb:[-60,-40,-20],factors:[{kind:"angle",center:.4,width:.3,power:4},{kind:"height",center:0,width:.3,power:4},{kind:"radial",center:.65,width:.1,power:2}]}];
        b.appearance=canonical(a);b.appearance_sha256=await sha256(b.appearance);return canonical(b);
      };
export const witnessAnalyticPacket=async()=>{
        const {buildSeatResearchBundle,compileSeatAnalyticPacket,sampleAnalyticPacket,analyticPacketShader}=await import("/r05-view.mjs");
        const packet=await compileSeatAnalyticPacket(await buildSeatResearchBundle());
        const alternate=packet.data.slice(),part=packet.ids.indexOf("upright"),k=part*48;
        alternate.set([10,11,14,3,4.5,6.25,8,0,.5,1,0,1],k);
        alternate[k+20]+=3;
        const adapter=await navigator.gpu?.requestAdapter();if(!adapter)throw Error("A5A_NO_ADAPTER");
        const device=await adapter.requestDevice(),buffers=[];
        try{
          const module=device.createShaderModule({code:analyticPacketShader});
          const errors=(await module.getCompilationInfo()).messages.filter(m=>m.type==="error");
          if(errors.length)throw Error(errors.map(e=>e.message).join("\n"));
          const pipeline=await device.createComputePipelineAsync({layout:"auto",compute:{module,entryPoint:"samplePacket"}});
          const raw=[];
          for(let j=0;j<packet.ids.length;j++)for(let z=0;z<8;z++)for(let y=0;y<8;y++)for(let x=0;x<8;x++){
            const n=[0,0,0];n[(x+y+z)%3]=x%2?1:-1;
            raw.push(2+(x+.37)*2.5,2+(y+.41)*2.5,-1+(z+.43)*3,j,...n,0);
          }
          const queries=new Float32Array(raw),count=queries.length/8;
          const buffer=(size,usage)=>{const b=device.createBuffer({size,usage});buffers.push(b);return b};
          const input=buffer(packet.data.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),
            query=buffer(queries.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),
            output=buffer(count*16,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC),
            read=buffer(count*16,GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ);
          device.queue.writeBuffer(query,0,queries);
          const bind=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
            {binding:0,resource:{buffer:input}},{binding:1,resource:{buffer:query}},{binding:2,resource:{buffer:output}}]});
          let maxField=0,maxRGB=0,changed=0,previous;
          for(const data of [packet.data,alternate]){
            device.queue.writeBuffer(input,0,data);
            const encoder=device.createCommandEncoder(),pass=encoder.beginComputePass();
            pass.setPipeline(pipeline);pass.setBindGroup(0,bind);pass.dispatchWorkgroups(Math.ceil(count/64));pass.end();
            encoder.copyBufferToBuffer(output,0,read,0,count*16);device.queue.submit([encoder.finish()]);
            await read.mapAsync(GPUMapMode.READ);const result=new Float32Array(read.getMappedRange().slice(0));read.unmap();
            for(let i=0;i<count;i++){
              const q=queries.subarray(i*8,i*8+8),expected=sampleAnalyticPacket(data,q[3],Array.from(q.subarray(0,3)),Array.from(q.subarray(4,7)));
              for(let c=0;c<4;c++){
                const v=result[4*i+c],error=Math.abs(v-expected[c]);
                if(!Number.isFinite(v)||error>(c===0?1e-4:.02))throw Error("A5A_PARITY "+i+" "+c+" "+error);
                if(c===0)maxField=Math.max(maxField,error);else maxRGB=Math.max(maxRGB,error);
                if(previous&&v!==previous[4*i+c])changed++;
              }
            }
            previous=result;
          }
          if(!changed)throw Error("A5A_PARAMETER_CHANGE");
          return {queries:count*2,bytes:packet.data.byteLength,maxField,maxRGB,changed};
        }finally{for(const b of buffers)b.destroy();device.destroy()}
      };
export const witnessAnalyticRays=({detailText,motifText,lane})=>{
  return (async()=>{
    if(!['base','relief-rays','relief-frames'].includes(lane))throw Error('E_STUDIO_MATH_LANE');
    const {buildSeatResearchBundle,compileSeatAnalyticPacket,traceAnalyticPacket,
      analyticRayShader,analyticFrameShader,analyticGpuCamera,surfaceCamera,seatResearchFit,analyticPacketFit,analyticMotifRayShader,traceRoundedAnalyticPacket,sampleRoundedAnalyticPacket,roundedAnalyticRayShader,roundedMotifRayShader,roundedAnalyticFrameShader,roundedMotifFrameShader,traceReliefAnalyticPacket,sampleReliefAnalyticPacket,reliefEndpointReuseShader,extendedReliefShader,deriveExtendedReliefBundle,reliefAnalyticRayShader,reliefMotifRayShader,reliefAnalyticFrameShader,reliefMotifFrameShader,reliefPreviewRGB,reliefRecoveryShader,recoverReliefPixels,refineReliefPixels,buildReliefSeatBundle,admitAnalyticBundle}=await import("/r05-view.mjs");
    const base=await compileSeatAnalyticPacket(await buildSeatResearchBundle());
    const alternate={ids:base.ids,data:base.data.slice()},k=base.ids.indexOf("upright")*48;
    alternate.data.set([10,11,14,3,4.5,6.25,8,0,.5,1,0,1],k);alternate.data[k+20]+=3;
    const adapter=await navigator.gpu?.requestAdapter();if(!adapter)throw Error("A5B2_NO_ADAPTER");
    const device=await adapter.requestDevice();
    let maxDepth=0,maxNormal=0,maxRGB=0,grid=0,hitCount=0,missCount=0,unresolved=0,synthetic=0,changed=0;
    try{
      const part=(kind,center,half,clip=0,ratio=0,sn=1,cs=0)=>{
        const a=new Float32Array(48);
        a.set([...center,kind,...half,clip,ratio,sn,cs,1,...center,0,...half,0,100,120,140,0]);return a;
      };
      const packet=(...p)=>({data:new Float32Array(p.flatMap(a=>Array.from(a))),ids:p.map((_,i)=>"p"+i)});
      const motif=await compileSeatAnalyticPacket(motifText);
      let baseGrid,roundedGrid;
      if(lane==='base'){
      const module=device.createShaderModule({code:analyticRayShader});
      const errors=(await module.getCompilationInfo()).messages.filter(m=>m.type==="error");
      if(errors.length)throw Error(errors.map(e=>`${e.lineNum}:${e.linePos} ${e.message}`).join("\n"));
      const pipeline=await device.createComputePipelineAsync({layout:"auto",compute:{module,entryPoint:"sampleRay"}});
      async function run(packet,rays,strict,activePipeline=pipeline){
        const buffers=[];
        try{
          const raw=new Float32Array(rays.flatMap(([o,d])=>[...o,0,...d,0])),count=rays.length;
          const buffer=(size,usage)=>{const b=device.createBuffer({size,usage});buffers.push(b);return b};
          const input=buffer(packet.data.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),
            query=buffer(raw.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),
            output=buffer(count*48,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC),
            read=buffer(count*48,GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ);
          device.queue.writeBuffer(input,0,packet.data);device.queue.writeBuffer(query,0,raw);
          const bind=device.createBindGroup({layout:activePipeline.getBindGroupLayout(0),entries:[
            {binding:0,resource:{buffer:input}},{binding:1,resource:{buffer:query}},{binding:2,resource:{buffer:output}}]});
          const enc=device.createCommandEncoder(),pass=enc.beginComputePass();
          pass.setPipeline(activePipeline);pass.setBindGroup(0,bind);pass.dispatchWorkgroups(Math.ceil(count/64));pass.end();
          enc.copyBufferToBuffer(output,0,read,0,count*48);device.queue.submit([enc.finish()]);
          await read.mapAsync(GPUMapMode.READ);const result=new Float32Array(read.getMappedRange().slice(0));read.unmap();
          for(let i=0;i<count;i++){
            const q=raw.subarray(i*8,i*8+8),o=Array.from(q.subarray(0,3)),d=Array.from(q.subarray(4,7));
            const want=traceAnalyticPacket(packet,o,d),a=result.subarray(i*12,i*12+12),
              expected={MISS:0,HIT:1,UNRESOLVED:2}[want.status];
            const fail=reason=>{throw Error("A5B2 "+reason+" "+JSON.stringify({i,o,d,expected,want,actual:Array.from(a)}))};
            if(!Array.from(a).every(Number.isFinite)||![0,1,2].includes(a[0]))fail("nonfinite/status");
            if(strict)synthetic++;else grid++;
            if(a[0]===2&&!strict){unresolved++;continue;}
            if(a[0]!==expected)fail("status");
            if(a[0]===0){if(!strict)missCount++;continue;}
            if(a[0]===2)continue;
            if(!strict)hitCount++;
            if(a[2]!==want.part||a[3]!==Number(want.inferred))fail("owner/provenance");
            const depth=Math.abs(a[1]-want.t)*Math.hypot(...d);
            maxDepth=Math.max(maxDepth,depth);if(depth>.003)fail("depth");
            for(let c=0;c<3;c++){
              const n=Math.abs(a[4+c]-want.n[c]),rgb=Math.abs(a[8+c]-want.rgb[c]);
              maxNormal=Math.max(maxNormal,n);maxRGB=Math.max(maxRGB,rgb);
              if(n>.003||rgb>.2)fail("normal/color");
            }
          }
          return result;
        }finally{for(const b of buffers)b.destroy()}
      }
      const rays=[];
      for(const zoom of [1,4,100])for(let k=0;k<8;k++){
        const cam=surfaceCamera(seatResearchFit(),k*Math.PI/4,.43,zoom,32,24);
        for(let y=0;y<24;y++)for(let x=0;x<32;x++){
          const {o,d}=cam(x,y);rays.push([o,d]);
        }
      }
      const first=await run(base,rays,false),second=await run(alternate,rays,false);
      for(let i=0;i<first.length;i+=12)if(first[i]!==second[i]||
        (first[i]===1&&second[i]===1&&(Math.abs(first[i+1]-second[i+1])>.01||
        first[i+2]!==second[i+2]||Math.abs(first[i+8]-second[i+8])>.5)))changed++;
      const b=part(1,[0,0,0],[2,3,1]),s=part(2,[0,0,0],[4,4,4],1),
        a=part(3,[0,0,0],[4,2,1],0,.5),back=part(1,[0,0,-5],[2,3,1]);
      await run(packet(b),[[[0,0,5],[0,0,-1]],[[0,0,-5],[0,0,2]],[[2,0,5],[0,0,-1]],
        [[3,0,5],[0,0,-1]],[[0,0,0],[0,0,-1]],[[0,0,5],[0,0,0]]],true);
      await run(packet(s),[[[0,0,5],[0,0,-1]],[[6,0,0],[-1,0,0]],[[6,4,0],[-1,0,0]]],true);
      await run(packet(a),[[[-6,0,0],[1,0,0]],[[0,0,0],[-1,0,0]],[[2,1.5,0],[-1,0,0]],
        [[-1.5,0,0],[0,1,0]],[[-1.5,-5,0],[0,1,0]],[[-1.5,5,0],[0,-1,0]],
        [[0,0,5],[0,0,-1]],[[1,0,5],[0,0,-1]]],true);
      await run(packet(b,b),[[[0,0,5],[0,0,-1]]],true);
      await run(packet(back,b),[[[0,0,5],[0,0,-1]]],true);
      await run(packet(b,back),[[[0,0,5],[0,0,-1]]],true);
      const mutated=part(3,[2,0,0],[6,2,1],0,.25);
      await run(packet(mutated),[[[-10,0,0],[1,0,0]],[[2,0,0],[-1,0,0]]],true);
      if(unresolved>grid*.02||hitCount<1000||missCount<1000||changed<100)throw Error("A5B2_COVERAGE "+JSON.stringify({grid,hitCount,missCount,unresolved,changed}));
      const rayGrid={grid,synthetic,hitCount,missCount,unresolved,changed,maxDepth,maxNormal,maxRGB};
      const frameModule=device.createShaderModule({code:analyticFrameShader});
      const frameErrors=(await frameModule.getCompilationInfo()).messages.filter(m=>m.type==="error");
      if(frameErrors.length)throw Error(frameErrors.map(e=>e.message).join("\n"));
      const framePipeline=await device.createComputePipelineAsync({layout:"auto",compute:{module:frameModule,entryPoint:"frame"}});
      let directPixels=0,directBad=0,directMax=0;
      for(const packet of [base,alternate])for(const zoom of [1,4,100]){
        const w=40,h=30,stride=Math.ceil(w*4/256)*256;
        const params=analyticGpuCamera(packet,{yaw:.71,pitch:.43,zoom,pan:[.2,-.3,.1],width:w,height:h});
        const rays=[],f=Math.fround;
        for(let y=0;y<h;y++)for(let x=0;x<w;x++){
          rays.push([[0,1,2].map(i=>f(f(params[i]+f(x*params[4+i]))+f(y*params[8+i]))),Array.from(params.subarray(12,15))]);
        }
        const expected=await run(packet,rays,false);
        const model=device.createBuffer({size:packet.data.byteLength,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
        const uniform=device.createBuffer({size:64,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
        const tex=device.createTexture({size:[w,h],format:"rgba8unorm",usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.COPY_SRC});
        const read=device.createBuffer({size:stride*h,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
        try{
          device.queue.writeBuffer(model,0,packet.data);device.queue.writeBuffer(uniform,0,params);
          const input=device.createBindGroup({layout:framePipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:model}}]});
          const camera=device.createBindGroup({layout:framePipeline.getBindGroupLayout(1),entries:[{binding:0,resource:{buffer:uniform}},{binding:1,resource:tex.createView()}]});
          const enc=device.createCommandEncoder(),pass=enc.beginComputePass();pass.setPipeline(framePipeline);pass.setBindGroup(0,input);pass.setBindGroup(1,camera);
          pass.dispatchWorkgroups(Math.ceil(w/8),Math.ceil(h/8));pass.end();
          enc.copyTextureToBuffer({texture:tex},{buffer:read,bytesPerRow:stride},{width:w,height:h});device.queue.submit([enc.finish()]);
          await read.mapAsync(GPUMapMode.READ);const raw=new Uint8Array(read.getMappedRange());
          for(let y=0;y<h;y++)for(let x=0;x<w;x++){
            const i=y*w+x,a=expected.subarray(i*12,i*12+12),rgba=a[0]===0?[18,27,40,255]:a[0]===2?[212,156,79,255]:[...Array.from(a.subarray(8,11),Math.round),255];
            let bad=false;for(let c=0;c<4;c++){const e=Math.abs(raw[y*stride+x*4+c]-rgba[c]);directMax=Math.max(directMax,e);if(e>1)bad=true;}
            if(bad)directBad++;directPixels++;
          }
          read.unmap();
        }finally{read.destroy();tex.destroy();uniform.destroy();model.destroy();}
      }
      if(directBad>0)throw Error("A5C_DIRECT_PARITY "+JSON.stringify({directPixels,directBad,directMax}));
      // Independent numerical witness over the materialized 11-part model.
      grid=hitCount=missCount=unresolved=synthetic=maxDepth=maxNormal=maxRGB=0;
      const constructive=await compileSeatAnalyticPacket(detailText),detailRays=[];
      const detailFit=analyticPacketFit(constructive);
      for(const zoom of [1,4,100])for(const yaw of [.37,1.19,2.7,4.2]){
        const cam=surfaceCamera(detailFit,yaw,.43,zoom,32,24);
        for(let y=0;y<24;y++)for(let x=0;x<32;x++){const {o,d}=cam(x,y);detailRays.push([o,d]);}
      }
      await run(constructive,detailRays,false);
      const generated=constructive.ids.map((id,i)=>({id,i})).filter(x=>x.id.startsWith("detail_"));
      if(generated.length!==7)throw Error("A7A_GENERATED_COUNT");
      const targets=generated.map(({i})=>[[constructive.data[i*48],constructive.data[i*48+1],20],[0,0,-1]]);
      const targetHits=await run(constructive,targets,true);
      for(let i=0;i<generated.length;i++){
        const a=targetHits.subarray(i*12,i*12+12);
        if(a[0]!==1||a[2]!==generated[i].i||a[3]!==1)throw Error("A7A_GENERATED_PROVENANCE "+generated[i].id);
      }
      if(unresolved>grid*.02||hitCount<100||missCount<100)throw Error("A7A_GPU_COVERAGE "+JSON.stringify({grid,hitCount,missCount,unresolved}));
      const detailGrid={grid,synthetic,hitCount,missCount,unresolved,maxDepth,maxNormal,maxRGB,generated:generated.length};
      grid=hitCount=missCount=unresolved=synthetic=maxDepth=maxNormal=maxRGB=0;
      const motifModule=device.createShaderModule({code:analyticMotifRayShader});
      const motifErrors=(await motifModule.getCompilationInfo()).messages.filter(m=>m.type==="error");
      if(motifErrors.length)throw Error(motifErrors.map(m=>m.message).join("\n"));
      const motifPipeline=await device.createComputePipelineAsync({layout:"auto",compute:{module:motifModule,entryPoint:"sampleRay"}});
      const motifResult=await run(motif,rays,false,motifPipeline);
      let changedColors=0;
      for(let i=0;i<first.length;i+=12){
        for(let c=0;c<8;c++)if(first[i+c]!==motifResult[i+c])throw Error("A7B1_GEOMETRY_CHANGED");
        if(first[i]===1&&[8,9,10].some(c=>Math.abs(first[i+c]-motifResult[i+c])>1))changedColors++;
      }
      if(changedColors<100||unresolved>grid*.02)throw Error("A7B1_COVERAGE");
      const motifGrid={grid,hitCount,missCount,unresolved,maxDepth,maxNormal,maxRGB,changedColors,bytes:motif.data.byteLength};
      baseGrid={...rayGrid,directPixels,directBad,directMax,detailGrid,motifGrid};
      }
      // A8-B3b.1 — real device diagnostic; compare with numerical CPU reference.
      const roundData=(width=.125,mask=[0,0,1,0,0,0])=>new Float32Array([width,...mask,1]);
      const rounded=(geometry,...rounds)=>({geometry,rounding:new Float32Array(rounds.flatMap(x=>Array.from(x)))});
      const box=part(1,[0,0,0],[1,1,1]),ball=part(2,[0,0,0],[2,2,2],1),
        ring=part(3,[0,0,0],[2,3,1],0,.5,1,0);
      const cases=[rounded(packet(box),roundData()),rounded(packet(ball),roundData()),rounded(packet(ring),roundData()),
        rounded(packet(box),roundData(.125,[1,-.4,1,1,0,0])),
        rounded(packet(ring,part(1,[0,0,-1.7],[.8,.8,.5])),roundData(),roundData(0))];
      let checked=0,gpuHits=0,gpuMisses=0,gpuUnknown=0,cpuUnknown=0,ambiguous=0,roundMaxDepth=0,roundMaxNormal=0,roundMaxRGB=0,roundMaxWork=0;
      const makePipe=async (code,entry="sampleRoundedRay")=>{
        const m=device.createShaderModule({code});const errors=(await m.getCompilationInfo()).messages.filter(m=>m.type==="error");
        if(errors.length)throw Error("A8B3B_WGSL "+errors.map(e=>e.lineNum+":"+e.linePos+" "+e.message).join("\n"));
        return device.createComputePipelineAsync({layout:"auto",compute:{module:m,entryPoint:entry}});
      };
      const roundPipe=lane==='relief-frames'?null:await makePipe(roundedAnalyticRayShader),motifRoundPipe=lane==='base'?await makePipe(roundedMotifRayShader):null;
      async function runRounded(p,rays,pipe=roundPipe,strict=false){
        const buffers=[];try{
          const raw=new Float32Array(rays.flatMap(([o,d,limit=0])=>[...o,0,...d,limit])),count=rays.length;
          const buffer=(size,usage)=>{const b=device.createBuffer({size,usage});buffers.push(b);return b};
          const input=buffer(p.geometry.data.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),
            round=buffer(p.rounding.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),
            query=buffer(raw.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),
            output=buffer(count*64,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC),
            read=buffer(count*64,GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ);
          device.queue.writeBuffer(input,0,p.geometry.data);device.queue.writeBuffer(round,0,p.rounding);device.queue.writeBuffer(query,0,raw);
          const entries=[{binding:0,resource:{buffer:input}},{binding:1,resource:{buffer:query}},{binding:2,resource:{buffer:output}},{binding:4,resource:{buffer:round}}];
          if(p.reliefData){
            const relief=buffer(p.reliefData.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST);
            device.queue.writeBuffer(relief,0,p.reliefData);entries.push({binding:5,resource:{buffer:relief}});
          }
          const bind=device.createBindGroup({layout:pipe.getBindGroupLayout(0),entries});
          const enc=device.createCommandEncoder(),pass=enc.beginComputePass();pass.setPipeline(pipe);pass.setBindGroup(0,bind);
          pass.dispatchWorkgroups(Math.ceil(count/64));pass.end();enc.copyBufferToBuffer(output,0,read,0,count*64);device.queue.submit([enc.finish()]);
          await read.mapAsync(GPUMapMode.READ);const result=new Float32Array(read.getMappedRange().slice(0));read.unmap();
          for(let i=0;i<count;i++){
            const q=raw.subarray(i*8,i*8+8),o=Array.from(q.subarray(0,3)),d=Array.from(q.subarray(4,7)),mag=Math.hypot(...d);
            const want=p.reliefData?traceReliefAnalyticPacket({rounded:{geometry:p.geometry,rounding:p.rounding},reliefData:p.reliefData},o,d,{budget:q[7]||256}):
              traceRoundedAnalyticPacket(p,o,d,{budget:q[7]||256}),v=result.subarray(i*16,i*16+16),expected={MISS:0,HIT:1,UNRESOLVED:2}[want.status];
            const fail=reason=>{throw Error("A8B3B "+reason+" "+JSON.stringify({i,o,d,want,actual:Array.from(v)}))};
            if(!Array.from(v).every(Number.isFinite)||![0,1,2].includes(v[0])||v[3]<0||v[3]>256)fail("status/work");
            if(strict&&v[0]!==expected)fail("strict status");
            if(!strict){checked++;roundMaxWork=Math.max(roundMaxWork,v[3]);if(expected===2)cpuUnknown++;
              if(v[0]===2)gpuUnknown++;else if(v[0]===0)gpuMisses++;else gpuHits++;}
            if(v[0]===2)continue;
            if(expected===2){ambiguous++;continue;} // separately counted; not claimed parity
            if(v[0]!==expected)fail("contradictory status");
            if(v[0]===0)continue;
            if(v[2]!==want.part||v[7]!==Number(want.inferred))fail("owner/provenance");
            if(!(v[12]<=v[1]&&v[1]<=v[13]&&(v[13]-v[12])*mag<=.00201))fail("bracket");
            const depth=Math.abs(v[1]-want.t)*mag;roundMaxDepth=Math.max(roundMaxDepth,depth);
            if(depth>.002||v[13]<want.bracket[0]-.0002/mag||v[12]>want.bracket[1]+.0002/mag)fail("depth");
            const normal=Math.hypot(...want.n.map((x,j)=>x-v[4+j]));roundMaxNormal=Math.max(roundMaxNormal,normal);
            if(normal>.02)fail("normal");
            for(let c=0;c<3;c++){const e=Math.abs(v[8+c]-want.rgb[c]);roundMaxRGB=Math.max(roundMaxRGB,e);if(e>1)fail("color");}
          }
          return result;
        }finally{for(const buffer of buffers)buffer.destroy();}
      }
      const gridRays=[];
      for(const d of [[0,0,-1],[-1,0,0],[0,-1,0]]){
        const axis=d.findIndex(x=>x!==0),other=[0,1,2].filter(i=>i!==axis);
        for(let i=0;i<15;i++)for(let j=0;j<15;j++){
          const o=[0,0,0];o[axis]=5;o[other[0]]=(i-7+.17)*.37;o[other[1]]=(j-7+.31)*.37;gridRays.push([o,d]);
        }
      }
      if(lane==='base')for(const p of cases)await runRounded(p,gridRays);
      // Fixed oblique corpus with mask transition and mixed ownership.
      let randomState=0x5fa854;
      const rand=()=>{randomState=(Math.imul(randomState,1664525)+1013904223)>>>0;return randomState/4294967296};
      const vector=()=>Array.from({length:3},()=>rand()*2-1);
      const unit=v=>{const l=Math.hypot(...v);return v.map(x=>x/l)};
      const oblique=[];
      for(let i=0;i<160;i++){
        const o=unit(vector()).map(x=>x*5),target=vector().map(x=>x*2.7),d=unit(target.map((x,j)=>x-o[j]));
        oblique.push([o,d]);
      }
      if(lane==='base'){
      for(const p of cases)await runRounded(p,oblique);
      const corners=await runRounded(cases[0],[[[3,.98,0],[-1,0,0]],[[3,0,0],[-2,0,0]],[[0,0,0],[1,0,0]],[[3,1,0],[-1,0,0]],[[3,1.01,0],[-1,0,0]]],roundPipe,true);
      if(Math.abs(corners[1]-2.045)>.0001||Math.abs(corners[4]-2/Math.sqrt(13))>.003||Math.abs(corners[5]-3/Math.sqrt(13))>.003)throw Error("A8B3B_CORNER");
      const limited=await runRounded(cases[0],[[[3,.98,0],[-1,0,0],1]],roundPipe,true);
      if(limited[0]!==2||limited[3]!==1)throw Error("A8B3B_BUDGET");
      await runRounded(cases[2],[[[-.5,0,3],[0,0,-1]]],roundPipe,true);
      await runRounded(rounded(packet(box,box),roundData(),roundData()),[[[3,0,0],[-1,0,0]]],roundPipe,true);
      }
      const mr=rounded(motif,...motif.ids.map(()=>roundData()));
      const motifRays=[];
      for(const zoom of [1,4,100]){
        const cam=surfaceCamera(analyticPacketFit(motif),.71,.43,zoom,16,12);
        for(let y=0;y<12;y++)for(let x=0;x<16;x++){const {o,d}=cam(x,y);motifRays.push([o,d]);}
      }
      if(lane==='base'){
      await runRounded(mr,motifRays,motifRoundPipe);
      // Direct field and normal parity, independent of the ray search.
      const pointPipe=await makePipe(roundedAnalyticRayShader,"sampleRoundedPoint");
      let pointCount=0,pointRegular=0,pointUnknown=0,maxPointField=0,maxPointNormal=0;
      for(const p of cases){
        const buffers=[];try{
          const values=[];
          for(let j=0;j<p.geometry.ids.length;j++)for(let x=0;x<8;x++)for(let y=0;y<8;y++)for(let z=0;z<8;z++)
            values.push((x-3.57)*.61,(y-3.31)*.63,(z-3.19)*.59,j,0,0,0,0);
          const raw=new Float32Array(values),count=raw.length/8;
          const buffer=(size,usage)=>{const b=device.createBuffer({size,usage});buffers.push(b);return b};
          const model=buffer(p.geometry.data.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),
            round=buffer(p.rounding.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),
            query=buffer(raw.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),
            result=buffer(count*32,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC),
            read=buffer(count*32,GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ);
          device.queue.writeBuffer(model,0,p.geometry.data);device.queue.writeBuffer(round,0,p.rounding);device.queue.writeBuffer(query,0,raw);
          const bind=device.createBindGroup({layout:pointPipe.getBindGroupLayout(0),entries:[
            {binding:0,resource:{buffer:model}},{binding:1,resource:{buffer:query}},{binding:2,resource:{buffer:result}},{binding:4,resource:{buffer:round}}]});
          const enc=device.createCommandEncoder(),pass=enc.beginComputePass();pass.setPipeline(pointPipe);pass.setBindGroup(0,bind);
          pass.dispatchWorkgroups(Math.ceil(count/64));pass.end();enc.copyBufferToBuffer(result,0,read,0,count*32);device.queue.submit([enc.finish()]);
          await read.mapAsync(GPUMapMode.READ);const resultValues=new Float32Array(read.getMappedRange());
          for(let i=0;i<count;i++){
            const q=raw.subarray(i*8,i*8+8),v=resultValues.subarray(i*8,i*8+8),ref=sampleRoundedAnalyticPacket(p,q[3],Array.from(q.subarray(0,3)));
            if(!Array.from(v).every(Number.isFinite)||Math.abs(v[0]-ref.value)>1e-5)throw Error("A8B3B_POINT_FIELD "+JSON.stringify({q:Array.from(q),v:Array.from(v),ref}));
            maxPointField=Math.max(maxPointField,Math.abs(v[0]-ref.value));pointCount++;
            if(ref.normal&&v[7]===1){
              const e=Math.hypot(...ref.normal.map((x,j)=>x-v[4+j]));
              if(e>.001)throw Error("A8B3B_POINT_NORMAL "+JSON.stringify({q:Array.from(q),v:Array.from(v),ref}));
              pointRegular++;maxPointNormal=Math.max(maxPointNormal,e);
            }else pointUnknown++;
          }
          read.unmap();
        }finally{for(const buffer of buffers)buffer.destroy();}
      }
      if(pointRegular<pointCount*.9)throw Error("A8B3B_POINT_COVERAGE");
      roundedGrid={checked,gpuHits,gpuMisses,gpuUnknown,cpuUnknown,ambiguous,roundMaxDepth,roundMaxNormal,roundMaxRGB,roundMaxWork,
        pointCount,pointRegular,pointUnknown,maxPointField,maxPointNormal,budgetReject:true};
      }
      // Compare the actual frame entry against its diagnostic ray kernel.
      const framePipelines=new Map();
      async function compareRoundedFrames(frameCases){
      let roundedPixels=0,roundedPixelMax=0;
      const statuses=[0,0,0],closeups=[];
      for(const [p,code,pipe,view={yaw:.71,pitch:.43}] of frameCases){
        let fp=framePipelines.get(code);
        if(!fp){
          const m=device.createShaderModule({code});
          const errors=(await m.getCompilationInfo()).messages.filter(x=>x.type==="error");
          if(errors.length)throw Error("A8B3B2_FRAME "+errors.map(x=>x.message).join("\n"));
          fp=await device.createComputePipelineAsync({layout:"auto",compute:{module:m,entryPoint:"frame"}});
          framePipelines.set(code,fp);
        }
        for(const zoom of [1,100]){
          const w=32,h=24,rowBytes=256,params=analyticGpuCamera(p.geometry,{...view,zoom,width:w,height:h});
          const rays=[],f=Math.fround;
          for(let y=0;y<h;y++)for(let x=0;x<w;x++){
            rays.push([[0,1,2].map(i=>f(f(params[i]+f(x*params[4+i]))+f(y*params[8+i]))),Array.from(params.subarray(12,15))]);
          }
          const expected=await runRounded(p,rays,pipe),buffers=[];
          let tex;
          try{
            const buffer=(size,usage)=>{const b=device.createBuffer({size,usage});buffers.push(b);return b};
            const model=buffer(p.geometry.data.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),
              round=buffer(p.rounding.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),
              uniform=buffer(64,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST),
              read=buffer(rowBytes*h,GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ);
            tex=device.createTexture({size:[w,h],format:"rgba8unorm",usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.COPY_SRC});
            device.queue.writeBuffer(model,0,p.geometry.data);device.queue.writeBuffer(round,0,p.rounding);device.queue.writeBuffer(uniform,0,params);
            const entries=[{binding:0,resource:{buffer:model}},{binding:4,resource:{buffer:round}}];
            if(p.reliefData){
              const relief=buffer(p.reliefData.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST);
              device.queue.writeBuffer(relief,0,p.reliefData);
              entries.push({binding:5,resource:{buffer:relief}});
            }
            const input=device.createBindGroup({layout:fp.getBindGroupLayout(0),entries});
            const camera=device.createBindGroup({layout:fp.getBindGroupLayout(1),entries:[{binding:0,resource:{buffer:uniform}},{binding:1,resource:tex.createView()}]});
            const enc=device.createCommandEncoder(),pass=enc.beginComputePass();pass.setPipeline(fp);pass.setBindGroup(0,input);pass.setBindGroup(1,camera);
            pass.dispatchWorkgroups(Math.ceil(w/8),Math.ceil(h/8));pass.end();
            enc.copyTextureToBuffer({texture:tex},{buffer:read,bytesPerRow:rowBytes},{width:w,height:h});device.queue.submit([enc.finish()]);
            await read.mapAsync(GPUMapMode.READ);const raw=new Uint8Array(read.getMappedRange()),closeup=new Set();let closeupHits=0;
            for(let y=0;y<h;y++)for(let x=0;x<w;x++){
              const i=y*w+x,a=expected.subarray(i*16,i*16+16);
              statuses[a[0]]++;
              const rgb=p.reliefData?reliefPreviewRGB(a.subarray(8,11),a.subarray(4,7),a[7]===1):a.subarray(8,11);
              const rgba=a[0]===0?[18,27,40,255]:a[0]===2?[212,156,79,255]:[...Array.from(rgb,Math.round),255];
              if(zoom===100&&a[0]===1&&a[7]===1){closeupHits++;closeup.add(Array.from(raw.subarray(y*rowBytes+x*4,y*rowBytes+x*4+3)).join(","));}
              for(let c=0;c<4;c++){
                const e=Math.abs(raw[y*rowBytes+x*4+c]-rgba[c]);roundedPixelMax=Math.max(roundedPixelMax,e);
                if(e>1)throw Error("A8B3B2_FRAME_PIXEL "+JSON.stringify({x,y,c,e,zoom}));
              }
              roundedPixels++;
            }
            if(zoom===100)closeups.push({hits:closeupHits,colors:closeup.size});
            read.unmap();
          }finally{tex?.destroy();for(const buffer of buffers)buffer.destroy();}
        }
      }
      return {pixels:roundedPixels,maxChannel:roundedPixelMax,statuses,closeups};
      }
      if(lane==='base'){
      const roundedFrame=await compareRoundedFrames([[cases[0],roundedAnalyticFrameShader,roundPipe],[mr,roundedMotifFrameShader,motifRoundPipe]]);
      roundedGrid.framePixels=roundedFrame.pixels;roundedGrid.frameMaxChannel=roundedFrame.maxChannel;
      if(gpuHits<300||gpuMisses<1000||gpuUnknown>checked*.25||ambiguous>checked*.03)throw Error("A8B3B_COVERAGE "+JSON.stringify(roundedGrid));
      return {...baseGrid,roundedGrid,adapter:adapter.info?.architecture};
      }
      // C2b.1. Same rounded ray harness; relief is a separate binding.
      {
        checked=0;gpuHits=0;gpuMisses=0;gpuUnknown=0;cpuUnknown=0;ambiguous=0;
        roundMaxDepth=0;roundMaxNormal=0;roundMaxRGB=0;roundMaxWork=0;
        const reliefPipe=await makePipe(reliefAnalyticRayShader),reliefMotifPipe=await makePipe(reliefMotifRayShader);
        const withNoise=(p,seeds=[320735348,2632329458,764881088,3320803997],amp=.04)=>{
          const words=new Uint32Array(p.geometry.ids.length*12),f=new Float32Array(words.buffer);
          for(let i=0;i<p.geometry.ids.length;i++){
            f.set([.125,-.375,.5,1,3,i===0?amp:0,.25],12*i);
            words[12*i+7]=seeds.length;words.set(seeds,12*i+8);
          }
          return {...p,reliefData:words};
        };
        const reliefCases=cases.map(p=>withNoise(p));
        const invalid=withNoise(cases[0]);invalid.reliefData[7]=5;
        if(lane==='relief-rays'){
        for(const p of reliefCases){await runRounded(p,gridRays,reliefPipe);await runRounded(p,oblique,reliefPipe);}
        const faceRays=[],edgeRays=[],protectedRays=[];
        for(let i=0;i<15;i++)for(let j=0;j<15;j++){
          faceRays.push([[3,(i-7)*.09,(j-7)*.09],[-1,0,0]]);
          protectedRays.push([[-3,(i-7)*.09,(j-7)*.09],[1,0,0]]);
        }
        for(let i=0;i<12;i++)for(let j=0;j<12;j++)edgeRays.push([[1.002+i*.002,(j-5.5)*.11,3],[0,0,-1]]);
        const first=await runRounded(reliefCases[0],faceRays,reliefPipe,true);
        const repeated=await runRounded(reliefCases[0],faceRays,reliefPipe,true);
        const second=await runRounded(withNoise(cases[0],[0,1,4294967295,2147483648]),faceRays,reliefPipe,true);
        const sharp=await runRounded(cases[0],faceRays,roundPipe,true);
        const edge=await runRounded(reliefCases[0],edgeRays,reliefPipe);
        const guarded=await runRounded(reliefCases[3],protectedRays,reliefPipe,true);
        let seedChanged=0,expanded=0,displaced=0;
        for(let i=0;i<first.length;i+=16){
          if(first[i]!==1||second[i]!==1||sharp[i]!==1)throw Error("A8C2B_FACE");
          for(let j=0;j<16;j++)if(first[i+j]!==repeated[i+j])throw Error("A8C2B_REPEAT");
          if(Math.abs(first[i+1]-second[i+1])>1e-4)seedChanged++;
          if(Math.abs(first[i+1]-sharp[i+1])>1e-4)displaced++;
          if(guarded[i]!==1||Math.abs(guarded[i+1]-2)>.001||Math.hypot(guarded[i+4]+1,guarded[i+5],guarded[i+6])>.001)throw Error("A8C2B_MASK");
        }
        for(let i=0;i<edge.length;i+=16)if(edge[i]===1)expanded++;
        const zero=await runRounded(withNoise(cases[0],undefined,0),faceRays,reliefPipe,true);
        for(let i=0;i<zero.length;i+=16)if(Math.abs(zero[i+1]-sharp[i+1])>.001)throw Error("A8C2B_ZERO");
        const limitedRelief=await runRounded(reliefCases[0],[[[3,.2,.3],[-1,0,0],1]],reliefPipe,true);
        if(limitedRelief[0]!==2||limitedRelief[3]!==1)throw Error("A8C2B_BUDGET");
        await runRounded(invalid,[[[3,.2,.3],[-1,0,0]]],reliefPipe,true);
        await runRounded(withNoise(mr),motifRays,reliefMotifPipe);
        const reliefPointPipe=await makePipe(reliefAnalyticRayShader,"sampleRoundedPoint");
        let reliefPointCount=0,reliefRegular=0,reliefFieldMax=0,reliefNormalMax=0;
        for(const p of reliefCases){
          const buffers=[];try{
            const coords=[];
            for(let j=0;j<p.geometry.ids.length;j++)for(let x=0;x<8;x++)for(let y=0;y<8;y++)for(let z=0;z<8;z++)
              coords.push((x-3.57)*.61,(y-3.31)*.63,(z-3.19)*.59,j,0,0,0,0);
            const raw=new Float32Array(coords),count=raw.length/8;
            const buffer=(size,usage)=>{const b=device.createBuffer({size,usage});buffers.push(b);return b};
            const input=buffer(p.geometry.data.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),
              round=buffer(p.rounding.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),
              relief=buffer(p.reliefData.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),
              query=buffer(raw.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),
              output=buffer(count*32,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC),
              read=buffer(count*32,GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ);
            for(const [b,data] of [[input,p.geometry.data],[round,p.rounding],[relief,p.reliefData],[query,raw]])device.queue.writeBuffer(b,0,data);
            const bind=device.createBindGroup({layout:reliefPointPipe.getBindGroupLayout(0),entries:[
              {binding:0,resource:{buffer:input}},{binding:1,resource:{buffer:query}},{binding:2,resource:{buffer:output}},
              {binding:4,resource:{buffer:round}},{binding:5,resource:{buffer:relief}}]});
            const enc=device.createCommandEncoder(),pass=enc.beginComputePass();pass.setPipeline(reliefPointPipe);pass.setBindGroup(0,bind);
            pass.dispatchWorkgroups(Math.ceil(count/64));pass.end();enc.copyBufferToBuffer(output,0,read,0,count*32);device.queue.submit([enc.finish()]);
            await read.mapAsync(GPUMapMode.READ);const result=new Float32Array(read.getMappedRange());
            const cpu={rounded:{geometry:p.geometry,rounding:p.rounding},reliefData:p.reliefData};
            for(let i=0;i<count;i++){
              const q=raw.subarray(i*8,i*8+8),v=result.subarray(i*8,i*8+8),ref=sampleReliefAnalyticPacket(cpu,q[3],Array.from(q.subarray(0,3)));
              const e=Math.abs(v[0]-ref.value);
              if(!Array.from(v).every(Number.isFinite)||e>1e-5)throw Error("A8C2B_FIELD "+JSON.stringify({q:Array.from(q),v:Array.from(v),ref}));
              reliefFieldMax=Math.max(reliefFieldMax,e);reliefPointCount++;
              if(ref.normal&&v[7]===1){
                const e=Math.hypot(...ref.normal.map((x,j)=>x-v[4+j]));
                if(e>.001)throw Error("A8C2B_NORMAL "+JSON.stringify({q:Array.from(q),v:Array.from(v),ref}));
                reliefRegular++;reliefNormalMax=Math.max(reliefNormalMax,e);
              }
            }
            read.unmap();
          }finally{for(const buffer of buffers)buffer.destroy();}
        }
        const reliefGrid={checked,gpuHits,gpuMisses,gpuUnknown,cpuUnknown,ambiguous,roundMaxDepth,roundMaxNormal,roundMaxRGB,roundMaxWork,
          seedChanged,expanded,displaced,protectedCount:protectedRays.length,reliefPointCount,reliefRegular,reliefFieldMax,reliefNormalMax};
        if(seedChanged<180||expanded<20||displaced<180||gpuUnknown>checked*.35||ambiguous>checked*.03||reliefRegular<reliefPointCount*.9)
          throw Error("A8C2B_COVERAGE "+JSON.stringify(reliefGrid));
        // A8-D: compile the full-evaluation variant independently and compare
        // actual GPU ray records, including work, status, owner and normals.
        const boundedCall="rrEvalBounded(a,r,q0+mid*dir,hp,L*(hi-lo)*0.5+guard)";
        if(reliefAnalyticRayShader.split(boundedCall).length!==2||reliefMotifRayShader.split(boundedCall).length!==2)
          throw Error("A8D_PREFIX_SHADER_CONTRACT");
        // Compare both optimizations against the independent full-evaluation
        // sorting variant, preserving the existing ray witness and pipeline count.
        const tauFast="  if(eligibleCount==1u){return m-w;}";
        const fullCode=code=>{
          if(code.split(tauFast).length!==2)throw Error("A8D_TAU_SHADER_CONTRACT");
          return code.replace(boundedCall,"rrEval(a,r,q0+mid*dir,hp)").replace(tauFast,"");
        };
        const fullPipe=await makePipe(fullCode(reliefAnalyticRayShader)),
          fullMotifPipe=await makePipe(fullCode(reliefMotifRayShader));
        const prefixRays=[...gridRays.filter((_,i)=>i%7===0),...oblique.filter((_,i)=>i%7===0)];
        let prefixChecked=0;
        for(const [p,rays,fast,full] of [
          ...reliefCases.map(p=>[p,prefixRays,reliefPipe,fullPipe]),
          [withNoise(mr),motifRays.filter((_,i)=>i%17===0),reliefMotifPipe,fullMotifPipe]
        ]){
          const a=await runRounded(p,rays,fast),b=await runRounded(p,rays,full);
          for(let i=0;i<a.length;i++)if(a[i]!==b[i])throw Error("A8D_PREFIX_GPU "+JSON.stringify({i,fast:a[i],full:b[i]}));
          prefixChecked+=rays.length;
        }
        reliefGrid.adaptivePrefix={checked:prefixChecked,exact:true,referenceSorting:true};
        // Actual paired GPU records, same device, same field and camera rays.
        // The only difference is the cache of FULL endpoint evaluations.
        const uncached=await makePipe(reliefEndpointReuseShader(reliefMotifRayShader,false));
        const pairedPacket=withNoise(mr);
        const pairedRays=[...motifRays.filter((_,i)=>i%5===0),...prefixRays,
          ...prefixRays.filter((_,i)=>i%5===0).map(([o,d])=>[o,d,32])];
        let saved=0,oldWork=0,newWork=0,known=0,newlyKnown=0,changedUnknownWork=0;
        const old=await runRounded(pairedPacket,pairedRays,uncached);
        const next=await runRounded(pairedPacket,pairedRays,reliefMotifPipe);
        for(let i=0;i<old.length;i+=16){
          // A budget-exhausted reference may stop before the new path.
          // Compare work only for completed paths or both unresolved paths.
          if(old[i]!==2){
            known++;
            for(let j=0;j<16;j++)if(j!==3&&old[i+j]!==next[i+j])
              throw Error("A8D_ENDPOINT_PARITY "+JSON.stringify({i:i/16,j,old:old[i+j],next:next[i+j]}));
            if(next[i+3]>old[i+3])throw Error("A8D_ENDPOINT_WORK");
            oldWork+=old[i+3];newWork+=next[i+3];saved+=old[i+3]-next[i+3];
          }else if(next[i]!==2)newlyKnown++;
          else if(old[i+3]!==next[i+3])changedUnknownWork++;
        }
        if(known===0||saved===0)throw Error("A8D_ENDPOINT_COVERAGE");
        // Exercise the new 16-word layout with the same diagnostic solver.
        const extended=(await admitAnalyticBundle(await deriveExtendedReliefBundle(await buildReliefSeatBundle()))).packet;
        const extendedPipe=await makePipe(extendedReliefShader(reliefMotifRayShader));
        const extendedRays=[];
        for(let i=0;i<7;i++)for(let j=0;j<7;j++)extendedRays.push([[8+i*1.1,8+j*1.1,32],[0,0,-1]]);
        const ext=await runRounded({geometry:extended.rounded.geometry,rounding:extended.rounded.rounding,reliefData:extended.reliefData},extendedRays,extendedPipe);
        let extHits=0;for(let i=0;i<ext.length;i+=16)if(ext[i]===1)extHits++;
        if(extHits===0)throw Error("A8D_EXTENDED_GPU_COVERAGE");
        reliefGrid.extended={rays:extendedRays.length,hits:extHits};
        reliefGrid.endpointReuse={rays:pairedRays.length,known,newlyKnown,changedUnknownWork,oldWork,newWork,saved};
        console.log("STUDIO_A8D_ENDPOINT_REUSE_PASS",JSON.stringify(reliefGrid.endpointReuse));
        return {reliefGrid,adapter:adapter.info?.architecture};
        }
        const reliefGrid={};
        // Compare both appearance layouts, same ray/frame entry, and two fixed zooms.
        // Include a zero-amplitude control using the same binding layout.
        const reliefFrame=await compareRoundedFrames([
          [reliefCases[0],reliefAnalyticFrameShader,reliefPipe],
          [withNoise(mr),reliefMotifFrameShader,reliefMotifPipe],
          [withNoise(cases[0],undefined,0),reliefAnalyticFrameShader,reliefPipe]
        ]);
        if(reliefFrame.pixels!==4608||reliefFrame.statuses[0]===0||reliefFrame.statuses[1]===0)
          throw Error("A8C2B2A_FRAME_COVERAGE "+JSON.stringify(reliefFrame));
        // Malformed profile must not be painted as a surface or a clear miss.
        const unresolvedFrame=await compareRoundedFrames([[invalid,reliefAnalyticFrameShader,reliefPipe]]);
        if(unresolvedFrame.pixels!==1536||unresolvedFrame.statuses[2]!==1536)
          throw Error("A8C2B2A_UNRESOLVED_FRAME "+JSON.stringify(unresolvedFrame));
        // Neutral RGB is constant in the diagnostic model. At a close-up of
        // a single regular face only the geometric normal may vary the preview.
        const neutral=part(1,[0,0,0],[1,1,1]);neutral[11]=0;
        const neutralBox=rounded(packet(neutral),roundData());
        const neutralFrame=await compareRoundedFrames([
          [withNoise(neutralBox),reliefAnalyticFrameShader,reliefPipe,{yaw:0,pitch:0}],
          [withNoise(neutralBox,undefined,0),reliefAnalyticFrameShader,reliefPipe,{yaw:0,pitch:0}]
        ]);
        if(neutralFrame.closeups[0].hits<700||neutralFrame.closeups[0].colors<2||
          neutralFrame.closeups[1].hits!==768||neutralFrame.closeups[1].colors!==1)
          throw Error("A8_NEUTRAL_LIGHT "+JSON.stringify(neutralFrame));
        // Actual model, actual production status shader and CPU recovery.
        async function checkSeatMultiView(actual,frameCode,zooms,requireRecovery,{w=32,h=24,yaws=[0,Math.PI/2,Math.PI,3*Math.PI/2],settled=false}={}){
        const rowBytes=Math.ceil(w*4/256)*256,resources=[];
        const buffer=(size,usage)=>{const v=device.createBuffer({size,usage});resources.push(v);return v};
        const tex=device.createTexture({size:[w,h],format:"rgba8unorm",usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.COPY_SRC});
        const views=[];
        try{
          const fp=await makePipe(reliefRecoveryShader(frameCode),"frame"),
            model=buffer(actual.rounded.geometry.data.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),
            round=buffer(actual.rounded.rounding.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),
            relief=buffer(actual.reliefData.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),
            uniform=buffer(64,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST),
            read=buffer(rowBytes*h,GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ);
          for(const [target,bytes] of [[model,actual.rounded.geometry.data],[round,actual.rounded.rounding],[relief,actual.reliefData]])device.queue.writeBuffer(target,0,bytes);
          const input=device.createBindGroup({layout:fp.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:model}},{binding:4,resource:{buffer:round}},{binding:5,resource:{buffer:relief}}]});
          const camera=device.createBindGroup({layout:fp.getBindGroupLayout(1),entries:[{binding:0,resource:{buffer:uniform}},{binding:1,resource:tex.createView()}]});
          for(const yaw of yaws)for(const zoom of zooms){
            const started=performance.now();
            const pitch=Math.asin(1/Math.sqrt(3)),params=analyticGpuCamera(actual,{yaw,pitch,zoom,width:w,height:h});
            device.queue.writeBuffer(uniform,0,params);
            const enc=device.createCommandEncoder(),pass=enc.beginComputePass();pass.setPipeline(fp);pass.setBindGroup(0,input);pass.setBindGroup(1,camera);
            pass.dispatchWorkgroups(Math.ceil(w/8),Math.ceil(h/8));pass.end();
            enc.copyTextureToBuffer({texture:tex},{buffer:read,bytesPerRow:rowBytes},{width:w,height:h});device.queue.submit([enc.finish()]);
            await read.mapAsync(GPUMapMode.READ);const raw=new Uint8Array(read.getMappedRange().slice(0));read.unmap();
            const gpuMs=performance.now()-started;
            let hits=0,misses=0,unknown=0;
            for(let y=0;y<h;y++)for(let x=0;x<w;x++){
              const status=raw[y*rowBytes+x*4+3];if(status===255)hits++;else if(status===64)misses++;else if(status===0)unknown++;else throw Error("A8D_FRAME_STATUS");
            }
            const recoveryStart=performance.now();
            const c=settled?await refineReliefPixels(actual,raw,rowBytes,w,h,params):recoverReliefPixels(actual,raw,rowBytes,w,h,params,8192,2048,1024);
            if(!c||c.initial!==unknown||c.remaining!==0||c.edgeRays!==(settled?16:4)*c.edgeRetried)throw Error("A8D_SEAT_MULTIVIEW "+JSON.stringify({yaw,zoom,hits,misses,c}));
            views.push({yaw,zoom,hits,misses,...c,gpuMs,recoveryMs:performance.now()-recoveryStart});
          }
        }finally{tex.destroy();for(const v of resources)v.destroy();}
        if(requireRecovery&&(!views.some(v=>v.initial>0)||!views.some(v=>v.edgeMixed>0)))throw Error("A8D_SEAT_MULTIVIEW_COVERAGE");
        if(views.length!==yaws.length*zooms.length||views.some(v=>v.hits+v.misses+v.initial!==w*h)||!views.some(v=>v.hits>0)||!views.some(v=>v.misses>0))throw Error("A8D_SEAT_MULTIVIEW_STATUS_COVERAGE");
        return {views,pixels:views.length*w*h,remaining:views.reduce((a,v)=>a+v.remaining,0)};
        }
        const seatText=await buildReliefSeatBundle();
        const actual=(await admitAnalyticBundle(seatText)).packet;
        reliefGrid.seatMultiView=await checkSeatMultiView(actual,reliefMotifFrameShader,[1,1.73,100],true);
        // Same complete seat, extended packet and production recovery shader.
        const extended=(await admitAnalyticBundle(await deriveExtendedReliefBundle(seatText))).packet;
        if(extended.reliefData.length!==16*extended.rounded.geometry.ids.length)throw Error("A8D_EXTENDED_FRAME_LAYOUT");
        const extFrame=extendedReliefShader(reliefMotifFrameShader);
        reliefGrid.seatMultiViewExtended=await checkSeatMultiView(extended,extFrame,[1,4,10,100],false);
        // Explicit maximum-size frame on the same GPU kernel and settled CPU pass.
        // The application retains its lower raster budget on software adapters.
        reliefGrid.extendedFullFrame=await checkSeatMultiView(extended,extFrame,[1],false,{w:840,h:630,yaws:[Math.PI/4],settled:true});
        if(reliefGrid.extendedFullFrame.pixels!==529200||reliefGrid.extendedFullFrame.views[0].edgeRetried===0)throw Error("A8D_EXTENDED_FULL_FRAME_COVERAGE");
        // Separately compare the actual extended frame kernel to its ray witness.
        const extendedPipe=await makePipe(extendedReliefShader(reliefMotifRayShader));
        const extFrameParity=await compareRoundedFrames([[{geometry:extended.rounded.geometry,rounding:extended.rounded.rounding,reliefData:extended.reliefData},extFrame,extendedPipe]]);
        if(extFrameParity.pixels!==1536||extFrameParity.statuses[1]===0)throw Error("A8D_EXTENDED_FRAME_PARITY_COVERAGE");
        reliefGrid.extendedFrameParity=extFrameParity;
        reliefGrid.frame={...reliefFrame,unresolvedControl:unresolvedFrame,neutralFrame};
        return {reliefGrid,adapter:adapter.info?.architecture};
      }
    }finally{device.destroy()}
  })();
};

export async function runStudioGpuWitness(page,lane,detailText,motifText){
  if(!mathLanes.includes(lane))throw Error("E_STUDIO_MATH_LANE");
  const start=performance.now();
  if(lane==="base")console.log("STUDIO_A5A_PARAMETERIZED_GPU_PASS",JSON.stringify(await page.evaluate(witnessAnalyticPacket)));
  const result=await page.evaluate(witnessAnalyticRays,{detailText,motifText,lane});
  if(lane==="base"){
    console.log("STUDIO_A5B2_GPU_RAY_PASS",JSON.stringify(result));
    console.log("STUDIO_A7A_GPU_PARITY_PASS",JSON.stringify(result.detailGrid));
    console.log("STUDIO_A7B1_GPU_MOTIF_PASS",JSON.stringify(result.motifGrid));
    console.log("STUDIO_A8B3B1_GPU_ROUNDED_PASS",JSON.stringify(result.roundedGrid));
  }else if(lane==="relief-rays")console.log("STUDIO_A8C2B1_GPU_RELIEF_PASS",JSON.stringify(result.reliefGrid));
  else {
    console.log("STUDIO_A8C2B2A_GPU_FRAME_PASS",JSON.stringify(result.reliefGrid.frame));
    console.log("STUDIO_A8D_GPU_MULTIVIEW_PASS",JSON.stringify(result.reliefGrid.seatMultiView));
    console.log("STUDIO_A8D_GPU_MULTIVIEW_EXTENDED_PASS",JSON.stringify(result.reliefGrid.seatMultiViewExtended));
    console.log("STUDIO_A8D_GPU_EXTENDED_FRAME_PARITY_PASS",JSON.stringify(result.reliefGrid.extendedFrameParity));
    console.log("STUDIO_A8D_GPU_EXTENDED_FULL_FRAME_PASS",JSON.stringify(result.reliefGrid.extendedFullFrame));
  }
  console.log("STUDIO_GPU_MATH_LANE_PASS",JSON.stringify({lane,ms:performance.now()-start,adapter:result.adapter}));
  return result;
}
