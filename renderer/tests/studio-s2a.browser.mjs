import {localBrowserContext} from './local-browser.mjs';
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve,join,extname } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import { studioCellFixture, writeStudioUfoCatalogFixture } from "./studio-ufo-catalog.fixture.mjs";

const root=resolve(process.argv[2]||"build/studio");
const MIME={".html":"text/html; charset=utf-8",".mjs":"text/javascript; charset=utf-8",
  ".wasm":"application/wasm",".json":"application/json; charset=utf-8"};
const allowed=new Set(["/","/index.html","/studio-app.mjs","/synthetic.mjs","/r05-view.mjs",
  "/engine/worker.mjs","/engine/fgmr-studio.mjs","/engine/fgmr-studio.wasm",
  "/studio-manifest.json","/ufo-catalog.mjs","/whole-ui.mjs","/favicon.ico"]);
const unexpected=[];
const server=createServer(async(request,response)=>{
  const url=new URL(request.url||"/","http://localhost");
  if(request.method!=="GET"||!allowed.has(url.pathname)){
    unexpected.push(request.method+" "+url.pathname);response.writeHead(404).end();return;
  }
  if(url.pathname==="/favicon.ico"){response.writeHead(204).end();return}
  try{
    const file=url.pathname==="/"?"/index.html":url.pathname;
    const bytes=await readFile(join(root,file));
    response.writeHead(200,{"Content-Type":MIME[extname(file)]||"application/octet-stream","Cache-Control":"no-store"}).end(bytes);
  }catch{response.writeHead(404).end()}
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const url="http://127.0.0.1:"+server.address().port;
// The presentation lane requires Vulkan compositor and a display.
// https://issues.chromium.org/issues/575926500
const presentation=process.env.FGM_WEBGPU_PRESENTATION==="1";
if(presentation)assert.ok(process.env.DISPLAY,"E_STUDIO_PRESENTATION_DISPLAY");
const args=["--no-sandbox","--enable-unsafe-webgpu","--use-angle=swiftshader","--enable-unsafe-swiftshader"];
if(presentation)args.push("--ignore-gpu-blocklist","--enable-gpu","--enable-features=Vulkan","--use-vulkan=swiftshader");
const browser=await chromium.launch({headless:true,executablePath:process.env.FGM_CHROMIUM,args});
const network=await localBrowserContext(browser);
try{
  // Independent known-red-pixel presentation canary, not an FGM test.
  const canary=await network.context.newPage();
  try{
    await canary.goto(url);
    const evidence=await canary.evaluate(async()=>{
      const canvas=document.createElement("canvas");
      canvas.width=64;canvas.height=64;
      Object.assign(canvas.style,{position:"fixed",top:"0",left:"0",width:"64px",height:"64px",minWidth:"64px",maxWidth:"64px",minHeight:"64px",maxHeight:"64px",boxSizing:"border-box",padding:"0",border:"0",zIndex:"2147483647"});
      canvas.id="presentation-canary";document.body.appendChild(canvas);
      const bounds=canvas.getBoundingClientRect();
      if(bounds.width!==64||bounds.height!==64)throw Error("E_STUDIO_PRESENTATION_BOUNDS "+bounds.width+"×"+bounds.height);
      const adapter=await navigator.gpu?.requestAdapter();
      if(!adapter)throw Error("E_STUDIO_PRESENTATION_ADAPTER");
      const device=await adapter.requestDevice(),context=canvas.getContext("webgpu");
      if(!context)throw Error("E_STUDIO_PRESENTATION_CONTEXT");
      globalThis.__presentationCanary={device,context};
      let loss="";void device.lost.then(info=>{loss=info.reason+": "+info.message});
      device.pushErrorScope("validation");
      context.configure({device,format:navigator.gpu.getPreferredCanvasFormat(),alphaMode:"opaque"});
      const encoder=device.createCommandEncoder();
      encoder.beginRenderPass({colorAttachments:[{view:context.getCurrentTexture().createView(),
        clearValue:{r:1,g:0,b:0,a:1},loadOp:"clear",storeOp:"store"}]}).end();
      device.queue.submit([encoder.finish()]);
      try{await device.queue.onSubmittedWorkDone()}catch(error){throw Error("E_STUDIO_PRESENTATION_QUEUE: "+error.message+" · "+loss)}
      const validation=await device.popErrorScope();
      if(validation)throw Error("E_STUDIO_PRESENTATION_VALIDATION: "+validation.message);
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      return {adapter:adapter.info?.description??"",fallback:adapter.info?.isFallbackAdapter===true,loss};
    });
    const png=await canary.locator("#presentation-canary").screenshot();
    const pixels=await canary.evaluate(async bytes=>{
      const bitmap=await createImageBitmap(new Blob([new Uint8Array(bytes)],{type:"image/png"}));
      const c=document.createElement("canvas");c.width=bitmap.width;c.height=bitmap.height;
      const ctx=c.getContext("2d");ctx.drawImage(bitmap,0,0);
      const data=ctx.getImageData(0,0,c.width,c.height).data;
      let red=0;for(let i=0;i<data.length;i+=4)if(data[i]>=250&&data[i+1]<=5&&data[i+2]<=5&&data[i+3]===255)red++;
      bitmap.close();return {width:c.width,height:c.height,red,total:data.length/4};
    },Array.from(png));
    assert.equal(evidence.loss,"","E_STUDIO_PRESENTATION_LOSS");
    assert.equal(pixels.width,64,"E_STUDIO_PRESENTATION_WIDTH");
    assert.equal(pixels.height,64,"E_STUDIO_PRESENTATION_HEIGHT");
    assert.equal(pixels.total,4096,"E_STUDIO_PRESENTATION_PIXEL_COUNT");
    assert.equal(pixels.red,4096,"E_STUDIO_PRESENTATION_CAPTURE "+JSON.stringify(pixels));
    console.log("STUDIO_WEBGPU_PRESENTATION_CANARY_PASS",JSON.stringify({presentation,evidence,pixels}));
  }finally{await canary.evaluate(async()=>{
    const s=globalThis.__presentationCanary;if(!s)return;
    try{s.context.unconfigure()}finally{s.device.destroy();await s.device.lost}
  }).catch(()=>{});await canary.close()}
  const page=await network.context.newPage();
  // Deterministic adversarial scheduling: only delay dispatch of the genuine
  // WASM Worker's step request. No mock engine, synthetic replies or fake FGM.
  // The optional proof mutation operates on a real finalize reply.
  await page.addInitScript(() => {
    const NativeWorker=globalThis.Worker;
    globalThis.__u6DialogDecision=true;
    globalThis.confirm=()=>globalThis.__u6DialogDecision;
    globalThis.__studioGateStep=false;
    globalThis.__studioStepGated=false;
    globalThis.__studioReleaseStep=null;
    globalThis.__studioGateCatalog=false;
    globalThis.__studioReleaseCatalog=null;
    globalThis.__studioU3PlacementCalls=[];
    globalThis.__studioVL1Calls=[];
    globalThis.__studioVL1Gate=false;
    globalThis.__studioVL1Gated=false;
    globalThis.__studioVL1Release=null;
    globalThis.__studioGatePlacements=false;
    globalThis.__studioPlacementsGated=false;
    globalThis.__studioReleasePlacements=null;
    globalThis.__studioBadPlacementDigest=false;
    globalThis.__studioGateThumb=false;globalThis.__studioThumbGated=false;
    globalThis.__studioReleaseThumb=null;
    globalThis.__u5WholeEvents=[];
    globalThis.__u5SourceEvents=[];
    document.addEventListener("fgm-studio:whole-evidence",e=>globalThis.__u5WholeEvents.push(e.detail));
    document.addEventListener("fgm-studio:source-evidence",e=>globalThis.__u5SourceEvents.push(e.detail));
    globalThis.__studioReads={};
    globalThis.__studioFileReadCalls=[];
    const readFileBytes=File.prototype.arrayBuffer;
    File.prototype.arrayBuffer=function(){
      globalThis.__studioFileReadCalls.push(this.name);
      const path=this.webkitRelativePath;
      if(path)globalThis.__studioReads[path]=(globalThis.__studioReads[path]??0)+1;
      return readFileBytes.call(this);
    };
    globalThis.__studioTamperProof=false;
    globalThis.__studioVisualFault="";
    // Capture only real devices returned by the existing GPU backend.
    if(globalThis.GPUAdapter?.prototype){
      const originalRequestDevice=GPUAdapter.prototype.requestDevice;
      GPUAdapter.prototype.requestDevice=async function(...args){
        const device=await originalRequestDevice.apply(this,args);
        globalThis.__studioU0Device=device;
        return device;
      };
    }
    globalThis.Worker=class InstrumentedWorker extends NativeWorker {
      constructor(...args) {
        super(...args);
        this._wrappedListeners=new WeakMap();
      }
      postMessage(data,...args) {
        const request=typeof data==="string"?JSON.parse(data):null;
        if(request?.action)globalThis.__studioVL1Calls.push(request.action);
        if(globalThis.__studioVL1Gate&&request?.action==="catalog-visual-page"){
          globalThis.__studioVL1Gated=true;globalThis.__studioVL1Release=()=>super.postMessage(data,...args);return;
        }
        if(request?.action==="catalog-placements")
          globalThis.__studioU3PlacementCalls.push({
            map:request.map,floor:request.floor,offset:request.offset,
            digest:request.sourceDigest
          });
        if(globalThis.__studioBadPlacementDigest && request?.action==="catalog-placements")
          return super.postMessage(JSON.stringify({...request,sourceDigest:"0".repeat(64)}),...args);
        if(globalThis.__studioGatePlacements && request?.action==="catalog-placements") {
          globalThis.__studioPlacementsGated=true;
          globalThis.__studioReleasePlacements=()=>super.postMessage(data,...args);
          return;
        }
        if(globalThis.__studioGateCatalog && request?.action==="catalog-map") {
          globalThis.__studioReleaseCatalog=()=>super.postMessage(data,...args);
          return;
        }
        if(globalThis.__studioGateThumb && request?.action==="catalog-thumbnails") {
          globalThis.__studioThumbGated=true;
          globalThis.__studioReleaseThumb=()=>super.postMessage(data,...args);
          return;
        }
        if(globalThis.__studioGateStep && request?.action==="step") {
          globalThis.__studioStepGated=true;
          globalThis.__studioReleaseStep=()=>super.postMessage(data,...args);
          return;
        }
        return super.postMessage(data,...args);
      }
      addEventListener(type,listener,options) {
        if(type!=="message" || typeof listener!=="function")
          return super.addEventListener(type,listener,options);
        const wrapped=event=>{
          let original=event;
          if((globalThis.__studioTamperProof || globalThis.__studioVisualFault) && typeof event.data==="string") {
            const response=JSON.parse(event.data);
            if(response.result?.proof) {
              const proof=JSON.parse(response.result.proof);
              if(globalThis.__studioTamperProof)proof.mesh_sha256="0".repeat(64);
              if(globalThis.__studioVisualFault==="digest")proof.r05_visual_sha256="0".repeat(64);
              if(globalThis.__studioVisualFault==="bytes")response.result.visual+=" ";
              if(globalThis.__studioVisualFault==="missing")delete response.result.visual;
              response.result.proof=JSON.stringify(proof);
              original=new MessageEvent("message",{data:JSON.stringify(response)});
            }
          }
          listener(original);
        };
        this._wrappedListeners.set(listener,wrapped);
        return super.addEventListener(type,wrapped,options);
      }
      removeEventListener(type,listener,options) {
        return super.removeEventListener(type,this._wrappedListeners.get(listener)||listener,options);
      }
    };
  });
  const waitState=state=>page.waitForFunction(s=>
    document.querySelector("#status").dataset.state===s,state,{timeout:60000});
  const assertNoResult=async()=>{
    assert.equal(await page.locator("#downloads button").count(),0);
    assert.equal(await page.locator("#metrics").textContent(),"Результатов пока нет");
  };
  const pixelsWithColor=color=>page.locator("#preview").evaluate((canvas,[r,g,b])=>{
    const data=canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height).data;
    let count=0;
    for(let i=0;i<data.length;i+=4)if(data[i]===r && data[i+1]===g && data[i+2]===b)count++;
    return count;
  },color);
  const browserErrors=[],requests=[];
  page.on("pageerror",e=>browserErrors.push(e.message));
  page.on("request",request=>requests.push({url:request.url(),method:request.method()}));
  await page.goto(url+"/");
  assert.match(await page.title(),/Reconstruction Studio/);
  if (process.env.STUDIO_RENDERER_REV) {
    const revision = process.env.STUDIO_RENDERER_REV;
    const expectedVersion = process.env.STUDIO_VERSION;
    assert.match(expectedVersion, /^[1-9][0-9]*\.(0|[1-9][0-9]*)$/);
    const version = page.locator("#studio-version");
    assert.equal(await version.isVisible(), true);
    assert.equal(await version.textContent(), "Версия " + expectedVersion);
    assert.equal(await version.getAttribute("title"), revision);
  }

  const workspace=key=>page.locator('#studio-workspaces [data-workspace="'+key+'"]');
  assert.equal(await page.locator('#studio-workspaces button').count(),5);
  assert.equal(await workspace('source').getAttribute('aria-current'),'page');
  await workspace('source').focus();
  await workspace('source').press('ArrowRight');
  assert.equal(await workspace('object').getAttribute('aria-current'),'page');
  assert.equal(await workspace('object').evaluate(el=>document.activeElement===el),true);
  assert.equal(await page.locator('#preview').isVisible(),false);
  assert.equal(await page.locator('#studio-workspace-placeholder').isVisible(),true);
  await workspace('mapblock').click();
  assert.equal(await page.locator('#mapblock-inspector').isVisible(),true);
  assert.equal(await page.locator('#studio-workspace-placeholder').isVisible(),false);
  assert.match(await page.locator('#mapblock-status').textContent(),/NO_SOURCE/);
  assert.equal(await page.locator('#whole-preview').isVisible(),false);
  await workspace('map').click();
  assert.equal(await page.locator('#battlescape-panel').isVisible(),true);
  assert.match(await page.locator('#battlescape-heading').textContent(),/50×50/);
  assert.equal(await page.locator('#studio-workspace-placeholder').isVisible(),false);
  await workspace('world').click();
  assert.match(await page.locator('#studio-workspace-heading').textContent(),/RESEARCH_ONLY/);
  await workspace('source').click();
  assert.equal(await page.locator('#preview').isVisible(),true);
  await page.locator('#preview').evaluate(el=>{window.__studioU0OriginalPreview=el});
  await page.setViewportSize({width:390,height:844});
  assert.deepEqual(await page.evaluate(()=>[document.documentElement.scrollWidth,document.documentElement.clientWidth]),[390,390]);
  await page.setViewportSize({width:1280,height:900});
  console.log("STUDIO_D4_U0_NAV_AND_ACCESSIBILITY_PASS");
  await page.locator("#demo").click();
  await page.locator("#run").click();
  await page.waitForFunction(()=>document.querySelector("#status").dataset.state==="COMPLETED",null,{timeout:60000});
  let metrics=JSON.parse(await page.locator("#metrics").textContent());
  assert.equal(metrics.occupied,18);
  assert.equal(metrics.voxels_checked,6144);
  assert.equal(metrics.silhouette.common,1);
  assert.equal(metrics.silhouette.observed_only,1);
  assert.equal(await page.locator("#downloads button").count(),4);
  assert.equal(await page.locator("#file-summary").textContent().then(x=>x.includes("7 выбранных")),true);
  console.log("STUDIO_S2A_SYNTHETIC_PASS");

  const sourceBefore=await page.locator('#metrics').textContent();
  await workspace('object').click();
  await workspace('source').click();
  assert.equal(await page.locator('#metrics').textContent(),sourceBefore);
  assert.equal(await page.locator('#downloads button').count(),4);
  assert.equal(await page.locator('#preview').isVisible(),true);
  assert.equal(await page.locator('#preview').evaluate(el=>el===window.__studioU0OriginalPreview),true);
  console.log("STUDIO_D4_U0_SOURCE_HIDE_SHOW_PASS");

  const view=page.locator("#view-mode");
  const green=[159,223,163], blue=[102,218,255], amber=[255,188,107], purple=[227,175,255];
  for(const [mode,colors] of [
    ["original",[[252,160,72],[176,224,252]]],
    ["reconstructed",[blue]],["overlay",[green,blue,amber]],
    ["difference",[blue,amber]],["collision",[purple]]
  ]){
    await view.selectOption(mode);
    for(const color of colors)assert.ok(await pixelsWithColor(color)>0,mode+" "+color);
    if(mode==="difference")assert.equal(await pixelsWithColor(green),0);
  }
  await view.selectOption("mesh");
  assert.match(await page.locator("#hint").textContent(),/OBJ/);
  await view.selectOption("overlay");
  console.log("STUDIO_S2B_R05_VIEWS_PASS");
  // The same content enters via the real input[type=file] rather than the Demo button.
  const fixtures=studioCellFixture();
  const manual=page.locator("#manual-bindings");
  if(await manual.count())await manual.locator("summary").click();
  await page.locator("#local-files").setInputFiles(Object.entries(fixtures).map(([name,buffer])=>
    ({name,mimeType:"application/octet-stream",buffer})));
  for(const id of ["map","loft","pck","tab","palette"])await page.locator("#"+id).selectOption(id);
  await page.locator("#dataset-lines").fill("BLANKS=blanks\nTERRAIN=terrain");
  await page.locator("#sprite-dataset").fill("TERRAIN");
  await page.locator("#run").click();
  await page.waitForFunction(()=>document.querySelector("#status").dataset.state==="COMPLETED",null,{timeout:60000});
  metrics=JSON.parse(await page.locator("#metrics").textContent());
  assert.equal(metrics.occupied,18);
  console.log("STUDIO_S2A_LOCAL_FILE_PASS");
  // OP2: actual local-file PCK -> WASM R04/R05 -> bounded optical hypothesis.
  const treeFiles=studioCellFixture(),treePck=[0];let cursor=0;
  for(let y=0;y<40;y++)for(let x=0;x<32;x++){
    const trunk=x>=15&&x<=16&&y>=16&&y<=30;
    const crown=[[12,16,6],[20,16,6],[16,10,5]].some(([u,v,r])=>(x+.5-u)**2+(y+.5-v)**2<r*r);
    if(!trunk&&!crown)continue;
    let skip=y*32+x-cursor;
    while(skip>0){const n=Math.min(255,skip);treePck.push(254,n);skip-=n}
    treePck.push(crown?91:42);cursor=y*32+x+1;
  }
  treePck.push(255);treeFiles.pck=Buffer.from(treePck);
  treeFiles.palette.set([28,17,5],42*3);treeFiles.palette.set([13,49,10],91*3);
  await page.locator("#local-files").setInputFiles(Object.entries(treeFiles).map(([name,buffer])=>
    ({name,mimeType:"application/octet-stream",buffer})));
  for(const id of ["map","loft","pck","tab","palette"])await page.locator("#"+id).selectOption(id);
  await page.locator("#dataset-lines").fill("BLANKS=blanks\nTERRAIN=terrain");
  await page.locator("#sprite-dataset").fill("TERRAIN");
  await page.locator("#part").selectOption("object");
  await page.locator("#run").click();await waitState("COMPLETED");
  const op2Baseline=await page.locator("#metrics").textContent();
  assert.equal(await page.locator("#op2-status").getAttribute("data-state"),"FORM_UNSELECTED");
  await page.locator("#op2-fit").click();
  await page.waitForFunction(()=>document.querySelector("#op2-status").dataset.state==="OP2_READY");
  assert.equal(await view.inputValue(),"optical-r05");
  assert.match(await page.locator("#op2-status").textContent(),/полная RGB-ошибка/);
  assert.equal(await page.locator("#op2-labels").isVisible(),true);
  assert.equal(await page.locator("#op2-label-result").textContent(),"Цвет оригинала");
  await page.locator("#preview").evaluate(c=>{
    window.__g1R05={w:c.width,h:c.height,rgba:c.getContext("2d").getImageData(0,0,c.width,c.height).data};
  });
  await view.selectOption("optical-color");
  assert.equal(await page.locator("#op2-labels").isVisible(),false);
  assert.equal(await page.locator("#op2-export").isEnabled(),true);
  assert.equal(await page.locator("#metrics").textContent(),op2Baseline);
  assert.equal(await page.locator("#downloads button").count(),4);
  const preview=page.locator("#preview"),beforeOptical=await preview.evaluate(c=>c.toDataURL());
  const rect=await preview.boundingBox();
  await page.mouse.move(rect.x+rect.width*.6,rect.y+rect.height*.5);await page.mouse.down();
  await page.mouse.move(rect.x+rect.width*.6+60,rect.y+rect.height*.5+25);await page.mouse.up();
  const rotated=await preview.evaluate(c=>c.toDataURL());assert.notEqual(rotated,beforeOptical);
  await page.mouse.wheel(0,-150);await page.waitForFunction(old=>document.querySelector("#preview").toDataURL()!==old,rotated);
  await view.selectOption("optical-origin");assert.notEqual(await preview.evaluate(c=>c.toDataURL()),rotated);
  await page.locator("#op2-r05").click();assert.equal(await view.inputValue(),"optical-r05");
  const sourceReturn=await preview.evaluate(c=>{
    const a=window.__g1R05,b=c.getContext("2d").getImageData(0,0,c.width,c.height).data;
    let changed=0,first=null,last=null;
    for(let i=0;i<b.length;i+=4)if([0,1,2,3].some(j=>a.rgba[i+j]!==b[i+j])){
      const p=[(i/4)%c.width,Math.floor(i/4/c.width)];changed++;first??=p;last=p;
    }
    return {sameSize:a.w===c.width&&a.h===c.height,changed,first,last};
  });
  assert.deepEqual(sourceReturn,{sameSize:true,changed:0,first:null,last:null},"R05 return must reproduce every RGBA pixel");
  console.log("STUDIO_G1_R05_EXACT_RGBA_PASS",JSON.stringify(sourceReturn));
  await view.selectOption("optical-error");assert.ok(await pixelsWithColor(green)>0);
  assert.equal(await page.locator("#op2-label-result").textContent(),"Карта ошибок");
  assert.equal(await page.locator("#op2-recipe-save").isEnabled(),true);
  const g1Save=async(p,selector="#op2-recipe-save")=>{
    const event=p.waitForEvent("download");
    await p.locator(selector).click();
    return readFile(await (await event).path());
  };
  const g1Load=(p,bytes,name="recipe.json")=>p.locator("#op2-recipe-load").setInputFiles({name,mimeType:"application/json",buffer:bytes});
  const g1Wait=(p,state)=>p.waitForFunction(s=>document.querySelector("#op2-status").dataset.state===s,state);
  const recipeBytes=await g1Save(page),recipe=JSON.parse(recipeBytes);
  const proofBytes=await g1Save(page,'#downloads button:text-is("viewer-proof.json")'),g1Proof=JSON.parse(proofBytes);
  assert.equal(recipe.reportSha256,g1Proof.report_sha256);
  assert.equal(recipe.observationSha256,g1Proof.r05_visual_sha256);
  assert.equal(recipe.loftSha256,g1Proof.model_sha256);
  assert.equal(recipe.binding.scope,"MANUAL_CELL");
  assert.equal(recipe.binding.sourcePartRef,null);
  assert.equal(recipe.modelSha256,createHash("sha256").update(await g1Save(page,"#op2-export")).digest("hex"));
  await page.locator("#run").click();
  await g1Wait(page,"FORM_UNSELECTED");await waitState("COMPLETED");
  assert.equal(await page.locator("#op2-status").getAttribute("data-state"),"FORM_UNSELECTED");
  await g1Load(page,recipeBytes);await g1Wait(page,"OP2_READY");
  assert.deepEqual(await g1Save(page),recipeBytes,"rebuild same native source and local recipe");
  const wrongRecipe=Buffer.from(JSON.stringify({...recipe,reportSha256:"0".repeat(64)}));
  await g1Load(page,wrongRecipe);await g1Wait(page,"OP2_ERROR");
  assert.match(await page.locator("#op2-status").textContent(),/E_OP2_RECIPE_SOURCE/);
  assert.equal(await page.locator("#op2-export").isDisabled(),true);
  assert.equal(await page.locator("#op2-recipe-save").isDisabled(),true);
  await g1Load(page,recipeBytes);await g1Wait(page,"OP2_READY");
  // The selected object has identical geometry and observation even when
  // a different MAP part changes. The native report must still bind the recipe.
  const changedMap=Buffer.from(treeFiles.map);changedMap[4]=0;
  const g1Files=async(files)=>{
    await page.locator("#local-files").setInputFiles(Object.entries(files).map(([name,buffer])=>
      ({name,mimeType:"application/octet-stream",buffer})));
    for(const id of ["map","loft","pck","tab","palette"])await page.locator("#"+id).selectOption(id);
    await page.locator("#dataset-lines").fill("BLANKS=blanks\nTERRAIN=terrain");
    await page.locator("#sprite-dataset").fill("TERRAIN");
    await page.locator("#part").selectOption("object");
    await page.locator("#run").click();await g1Wait(page,"FORM_UNSELECTED");await waitState("COMPLETED");
  };
  await g1Files({...treeFiles,map:changedMap});
  await page.locator("#op2-fit").click();await g1Wait(page,"OP2_READY");
  const changedRecipe=JSON.parse(await g1Save(page));
  assert.equal(changedRecipe.modelSha256,recipe.modelSha256);
  assert.equal(changedRecipe.observationSha256,recipe.observationSha256);
  assert.notEqual(changedRecipe.reportSha256,recipe.reportSha256);
  await g1Load(page,recipeBytes);await g1Wait(page,"OP2_ERROR");
  assert.equal(await page.locator("#op2-recipe-save").isDisabled(),true);
  await g1Files(treeFiles);
  await g1Load(page,recipeBytes);await g1Wait(page,"OP2_READY");
  // Force a real File.text() await; source invalidation must win.
  await page.evaluate(()=>{
    const text=File.prototype.text;
    File.prototype.text=function(){
      if(this.name!=="g1-delayed.json")return text.call(this);
      return new Promise(resolve=>{window.__g1Release=async()=>{File.prototype.text=text;resolve(await text.call(this))}});
    };
  });
  await g1Load(page,recipeBytes,"g1-delayed.json");
  await page.waitForFunction(()=>typeof window.__g1Release==="function");
  await page.locator("#sprite-dataset").fill("UNKNOWN");
  await page.evaluate(()=>window.__g1Release());
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await page.locator("#op2-status").getAttribute("data-state"),"NO_SOURCE");
  assert.equal(await page.locator("#op2-export").isDisabled(),true);
  assert.equal(await page.locator("#op2-recipe-save").isDisabled(),true);
  await g1Files(treeFiles);
  await g1Load(page,recipeBytes);await g1Wait(page,"OP2_READY");
  console.log("STUDIO_G1_RECIPE_SOURCE_AND_STALE_PASS");
  // Preserve historical OP2 controls, but run-id metrics may now differ
  // after rebuilding the same source. The current R06 metrics must stay fixed.
  const g1RebuiltMetrics=await page.locator("#metrics").textContent();
  await view.selectOption("optical-compare");assert.ok(await pixelsWithColor(green)>0);
  await view.selectOption("original");assert.equal(await page.locator("#metrics").textContent(),g1RebuiltMetrics);
  await page.locator("#sprite-dataset").fill("UNKNOWN");
  assert.equal(await page.locator("#op2-export").isDisabled(),true);
  assert.equal(await page.locator("#op2-recipe-save").isDisabled(),true);
  assert.equal(await page.locator('#view-mode option[value="optical"]').isDisabled(),true);
  // Restore the pre-OP2 test presentation state for the next historical case.
  await view.selectOption("overlay");
  console.log("STUDIO_OP2_OPTICAL_TREE_PASS");
  // A separate real local-directory fixture: one MCD type in two R02 placements.
  // Never confuse the representative type selection with an occurrence.
  const g1Dir=await mkdtemp(join(tmpdir(),"studio-g1-occurrences-"));
  const g1Page=await network.context.newPage();
  try{
    await writeStudioUfoCatalogFixture(g1Dir);
    await writeFile(join(g1Dir,"MAPS/CULTA00.MAP"),Buffer.from([2,1,1,0,0,0,2,0,0,0,2]));
    // Use the matching MCD (frame slot 0 -> frame 0), not the catalogue
    // fixture's frame 1 with a single-frame replacement TAB.
    await writeFile(join(g1Dir,"TERRAIN/CULTIVAT.MCD"),treeFiles.terrain);
    await writeFile(join(g1Dir,"TERRAIN/CULTIVAT.PCK"),treeFiles.pck);
    await writeFile(join(g1Dir,"TERRAIN/CULTIVAT.TAB"),treeFiles.tab);
    const pal=Buffer.alloc(3864);
    pal.set(treeFiles.palette,4*774);
    await writeFile(join(g1Dir,"GEODATA/PALETTES.DAT"),pal);
    await g1Page.goto(url);
    await g1Page.locator("#directory").setInputFiles(g1Dir);
    await g1Page.locator("#catalog-map option[value=CULTA00]").waitFor({state:"attached"});
    await g1Page.locator("#catalog-map").selectOption("CULTA00");
    const objs=g1Page.locator('#source-grid button[data-part="object"]');
    await g1Page.waitForFunction(()=>document.querySelectorAll('#source-grid button[data-part="object"]').length===2);
    const runG1=async()=>{
      await g1Page.locator("#run").click();
      await g1Page.waitForFunction(()=>document.querySelector("#op2-status").dataset.state==="FORM_UNSELECTED"||document.querySelector("#status").dataset.state==="ERROR",null,{timeout:60000});
      assert.equal(await g1Page.locator("#op2-status").getAttribute("data-state"),"FORM_UNSELECTED",await g1Page.locator("#status").textContent());
      await g1Page.waitForFunction(()=>document.querySelector("#status").dataset.state==="COMPLETED",null,{timeout:60000});
      assert.equal(await g1Page.locator("#op2-status").getAttribute("data-state"),"FORM_UNSELECTED");
      await g1Page.locator("#op2-fit").click();await g1Wait(g1Page,"OP2_READY");
      return g1Save(g1Page);
    };
    await g1Page.locator("#catalog-element").click();
    await g1Page.locator('#catalog-element-options [role="option"]').first().click();
    const typeBytes=await runG1(),type=JSON.parse(typeBytes);
    assert.equal(type.binding.scope,"TYPE_REPRESENTATIVE");assert.equal(type.binding.sourcePartRef,null);
    await objs.first().click();
    const occBytes=await runG1(),occ=JSON.parse(occBytes);
    assert.equal(occ.binding.scope,"R02_OCCURRENCE");
    assert.equal(occ.binding.sourcePartRef,await objs.first().getAttribute("data-source-part-ref"));
    assert.deepEqual(occ.binding.source,type.binding.source);
    assert.equal(occ.observationSha256,type.observationSha256);
    assert.equal(occ.reportSha256,type.reportSha256);
    await g1Load(g1Page,typeBytes);await g1Wait(g1Page,"OP2_ERROR");
    await g1Load(g1Page,occBytes);await g1Wait(g1Page,"OP2_READY");
    await objs.last().click();
    assert.equal(await g1Page.locator("#op2-recipe-save").isDisabled(),true);
    const secondBytes=await runG1(),second=JSON.parse(secondBytes);
    assert.equal(second.binding.sourcePartRef,await objs.last().getAttribute("data-source-part-ref"));
    assert.notEqual(second.binding.sourcePartRef,occ.binding.sourcePartRef);
    assert.deepEqual(second.binding.source,occ.binding.source);
    assert.equal(second.loftSha256,occ.loftSha256);
    await g1Load(g1Page,occBytes);await g1Wait(g1Page,"OP2_ERROR");
    assert.equal(await g1Page.locator("#op2-export").isDisabled(),true);
    await g1Load(g1Page,secondBytes);await g1Wait(g1Page,"OP2_READY");
    assert.deepEqual(await g1Save(g1Page),secondBytes);
    console.log("STUDIO_G1_R02_OCCURRENCE_RECIPE_PASS");
    const gallery=await network.context.newPage();
    try{
      await gallery.addInitScript(()=>{
        if(globalThis.GPUAdapter?.prototype){
          const original=GPUAdapter.prototype.requestDevice;
          GPUAdapter.prototype.requestDevice=async function(...args){
            const device=await original.apply(this,args);globalThis.__r4bGalleryDevice=device;return device;
          };
        }
      });
      const canvas=gallery.locator("#gallery-preview");
      const waitFrame=async(old)=>gallery.waitForFunction(n=>Number(document.querySelector("#gallery-preview").dataset.frame)>n,old);
      const frame=()=>canvas.evaluate(c=>Number(c.dataset.frame||0));
      const digestFrame=()=>canvas.evaluate(c=>c.toDataURL());
      const change=async(action)=>{const n=await frame();await action();await waitFrame(n)};
      await gallery.goto(url+"/#models");
      const latest=gallery.locator("#gallery-gpu-preview");
      const waitLatest=()=>gallery.waitForFunction(()=>document.querySelector("#gallery-gpu-preview").dataset.revision==="mars27_motifs_a7b1"&&document.querySelector("#gallery-gpu-preview").dataset.state==="READY",null,{timeout:60000});
      await waitLatest();
      assert.equal(await latest.isVisible(),true);assert.equal(await gallery.locator("#gallery-select option").count(),2);
      assert.equal(await gallery.locator("#gallery-micro").isVisible(),false);assert.equal(await gallery.locator("#gallery-source-input").isVisible(),false);
      const currentFrame=await latest.screenshot();
      await gallery.locator("#model-gallery details summary").click();
      const exact=await g1Save(gallery,"#gallery-export");assert.equal(createHash("sha256").update(exact).digest("hex"),"23cc5c7f1e5d9e44982fa4556816d7c992bd9b7a38e280c4a37b73cc32d495b2");
      await gallery.locator("#gallery-archive").check();
      assert.equal(await gallery.locator("#gallery-select option").count(),4);
      await gallery.locator("#gallery-select").selectOption("mars27_r1");await waitFrame(0);
      await gallery.locator("#gallery-archive").uncheck();await waitLatest();
      assert.equal(await gallery.locator("#gallery-select option").count(),2);
      assert.deepEqual(await latest.screenshot(),currentFrame);
      console.log("STUDIO_CURRENT_GALLERY_PASS",{oneCurrent:true,archiveReturn:true,exactExport:true});
      const roundedResource=await gallery.evaluate(async()=>{
        const {prepareAnalyticReliefResource,sha256}=await import("/r05-view.mjs");
        const text='{"feature_min":2,"mask":{"kind":"all"},"primitive":{"center":[0,0,0],"half":[1,1,1],"kind":"box"},"relief":null,"rounding":{"width":0.125}}';
        const d={format:"analytic_relief_v1",sha256:await sha256(text)};
        const evaluate=await prepareAnalyticReliefResource(d,text);
        const edge=evaluate([.96875,.96875,0]),outside=evaluate([.99,.99,0]),face=evaluate([1,0,0]),center=evaluate([0,0,0]);
        let reject=false;try{await prepareAnalyticReliefResource({...d,sha256:await sha256(text+" ")},text+" ")}catch{reject=true}
        return {edge,outside,face,center,reject};
      });
      assert.equal(roundedResource.edge.value,0);
      assert.ok(Math.abs(roundedResource.edge.normal[0]-Math.SQRT1_2)<1e-12);
      assert.ok(Math.abs(roundedResource.edge.normal[1]-Math.SQRT1_2)<1e-12);
      assert.ok(roundedResource.outside.value>0);assert.equal(roundedResource.face.value,0);
      assert.equal(roundedResource.center.normal,null);assert.equal(roundedResource.reject,true);
      console.log("STUDIO_A8B2_BROWSER_FIELD_PASS",{regular:true,changedOccupancy:true,canonicalReject:true});
      const reliefWitness=await gallery.evaluate(async()=>{
        const {prepareAnalyticReliefResource,deriveReliefSeeds,sha256}=await import("/r05-view.mjs");
        const canonical=x=>Array.isArray(x)?"["+x.map(canonical).join(",")+"]":x!==null&&typeof x==="object"?
          "{"+Object.keys(x).sort().map(k=>JSON.stringify(k)+":"+canonical(x[k])).join(",")+"}":JSON.stringify(x);
        const seeds=await deriveReliefSeeds("0".repeat(64),"upper_plate",4);
        const x={primitive:{kind:"box",center:[0,0,0],half:[1,1,1]},rounding:{width:.125},
          mask:{kind:"halfspace",normal:[1,0,0],offset:-.4,width:1},feature_min:2,
          relief:{anchor:[.125,-.375,.5],unit:1,frequency:3,amplitude:.04,decay:.25,octaves:4,seeds}};
        const prepare=async v=>{const text=canonical(v);return prepareAnalyticReliefResource({format:"analytic_relief_v1",sha256:await sha256(text)},text);};
        const full=await prepare(x),base=await prepare({...x,relief:null}),repeat=await prepare(x);
        let inward=0,outward=0,protectedCount=0;
        for(let i=0;i<25;i++)for(let j=0;j<25;j++){
          const y=(i-12)*.06,z=(j-12)*.06,p=[1,y,z],q=[-1,y,z],v=full(p);
          if(JSON.stringify(v)!==JSON.stringify(repeat(p))||JSON.stringify(full(q))!==JSON.stringify(base(q)))throw Error("A8C1_DETERMINISM");
          protectedCount++;
          if(v.value>1e-6)inward++;if(v.value< -1e-6)outward++;
        }
        return {seeds,inward,outward,protectedCount};
      });
      assert.deepEqual(reliefWitness.seeds,[320735348,2632329458,764881088,3320803997]);
      assert.equal(reliefWitness.inward,262);assert.equal(reliefWitness.outward,363);assert.equal(reliefWitness.protectedCount,625);
      console.log("STUDIO_A8C1_BROWSER_FIELD_PASS",JSON.stringify(reliefWitness));
      await gallery.locator("#gallery-archive").check();
      await gallery.locator("#model-gallery details summary").click();
      await change(()=>gallery.locator("#gallery-select").selectOption("mars27_r1"));
      assert.equal(await gallery.locator("#model-gallery").isVisible(),true);
      assert.equal(await gallery.locator("main").isVisible(),false);
      assert.equal(await gallery.locator("#gallery-status").getAttribute("data-state"),"GEOMETRY");
      assert.ok(await canvas.getAttribute("data-revision"));
      const startFrame=await digestFrame();
      const backend=gallery.locator("#gallery-backend"),summary=gallery.locator("#model-gallery details summary");
      assert.equal(await backend.inputValue(),"auto");
      assert.equal(await backend.isVisible(),false);
      assert.equal(await gallery.locator("#gallery-gpu").count(),0);
      assert.equal(await gallery.locator("#gallery-tools #gallery-micro").count(),1);
      const chooseBackend=async(value)=>{
        await summary.click();await backend.selectOption(value);await summary.click();
      };
      await canvas.scrollIntoViewIfNeeded();const box=await canvas.boundingBox();
      await change(async()=>{
        await gallery.mouse.move(box.x+box.width*.5,box.y+box.height*.5);await gallery.mouse.down();
        await gallery.mouse.move(box.x+box.width*.5+55,box.y+box.height*.5+22);await gallery.mouse.up();
      });
      assert.notEqual(await digestFrame(),startFrame);
      await change(()=>gallery.locator("#gallery-10x").click());
      assert.equal(await canvas.getAttribute("data-zoom"),"10");
      await change(()=>gallery.locator("#gallery-100x").click());
      assert.equal(await canvas.getAttribute("data-zoom"),"100");
      await change(()=>gallery.locator("#gallery-reset").click());
      assert.equal(await canvas.getAttribute("data-zoom"),"1");assert.equal(await digestFrame(),startFrame);
      await chooseBackend("cpu");
      await change(()=>gallery.locator("#gallery-micro").click());
      assert.equal(await canvas.getAttribute("data-backend"),"cpu");
      assert.equal(await canvas.getAttribute("data-mode"),"micro");assert.equal(await canvas.getAttribute("data-detail"),"2");
      assert.ok(Number(await canvas.getAttribute("data-micro-pixels"))>0);
      const micro10=await digestFrame();
      await change(()=>gallery.locator("#gallery-100x").click());
      assert.equal(await canvas.getAttribute("data-detail"),"3");assert.ok(Number(await canvas.getAttribute("data-micro-pixels"))>0);
      assert.notEqual(await digestFrame(),micro10);
      await change(()=>gallery.locator("#gallery-1x").click());assert.equal(await canvas.getAttribute("data-detail"),"0");
      await change(()=>gallery.locator("#gallery-reset").click());
      assert.equal(await canvas.getAttribute("data-mode"),"3d");assert.equal(await digestFrame(),startFrame);
      const old=await frame();await gallery.locator("#gallery-micro").click();
      await gallery.waitForFunction(()=>document.querySelector("#gallery-preview").getAttribute("aria-busy")==="true");
      await gallery.locator("#gallery-reset").click();await waitFrame(old);
      assert.equal(await canvas.getAttribute("data-mode"),"3d");
      assert.equal(await canvas.getAttribute("aria-busy"),null);assert.equal(await digestFrame(),startFrame);
      console.log("STUDIO_R4A_MICRO_PREVIEW_PASS");
      // R4b.1 isolated compute research: same fixed profile, no production ABI.
      const diagnostic=await network.context.newPage();
      let gpuMicro;
      try{
        await diagnostic.goto(url);
        gpuMicro=await diagnostic.evaluate(async()=>{
        const {agentShapes,publishedPrototypes,marsMicroRay,marsMicroPoint,marsMicroGpuShader:shader,marsGpuCamera}=await import("/r05-view.mjs");
        const shapes=agentShapes(publishedPrototypes[0].prototype),owners=["lower_plate","upper_plate","upright","stem"];
        const adapter=await navigator.gpu?.requestAdapter();if(!adapter)throw Error("R4B_NO_WEBGPU_ADAPTER");
        const info=Object.fromEntries(["vendor","architecture","device","description","isFallbackAdapter"].map(k=>[k,adapter.info[k]]));
        const device=await adapter.requestDevice();
        try{
          const module=device.createShaderModule({code:shader}),compilation=await module.getCompilationInfo();
          const errors=compilation.messages.filter(m=>m.type==="error");
          if(errors.length)throw Error(errors.map(m=>m.lineNum+": "+m.message).join("\n"));
          const pipeline=await device.createComputePipelineAsync({layout:"auto",compute:{module,entryPoint:"main"}});
          const cases=[];
          const add=(kind,o,d,n=3)=>cases.push({kind,o:o.map(Math.fround),d:d.map(Math.fround),n});
          for(let y=0;y<40;y++)for(let x=0;x<32;x++){
            const u=x+.5-16,v=y+.5-20;add("source",[32,32-u,32-u/2-v],[-1,-1,-1]);
          }
          for(let i=0;i<8;i++)for(let j=0;j<8;j++)add("vertical",[11.375+(i+.5)/4,10.875+(j+.5)/4,30],[0,0,-1]);
          for(let i=0;i<6;i++)for(let j=0;j<6;j++)add("oblique",[11.375+(i+.5)/3-4,10.875+(j+.5)/3-2,29.625],[.2,.1,-1]);
          for(let i=0;i<12;i++){
            const y=10.875+(i+.5)/6;
            add("horizontal",[0,y,9.626],[1,0,0]);add("reverse",[30,y,9.626],[-1,0,0]);
            add("underside",[8+i*.75,12,-5],[0,0,1]);
          }
          for(let i=0;i<10;i++){add("miss",[35+i,0,30],[0,0,-1]);add("occlusion",[6.5,8+i*.5,30],[0,0,-1]);}
          add("tangent",[18.9375,0,1],[0,1,0]);
          for(const n of [0,1,2])for(let i=0;i<8;i++)add("lod",[11.375+(i+.3)/4,11.16,30],[0,0,-1],n);
          async function run(list,repeats){
            const values=new Float32Array(list.flatMap(q=>[...q.o,q.n,...q.d,0])),count=list.length,bytes=count*48;
            const src=device.createBuffer({size:values.byteLength,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
            const dst=device.createBuffer({size:bytes,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
            const read=device.createBuffer({size:bytes,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
            try{
              device.queue.writeBuffer(src,0,values);
              const bind=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:src}},{binding:1,resource:{buffer:dst}}]});
              let out,times=[];
              for(let i=0;i<repeats;i++){
                const start=performance.now(),enc=device.createCommandEncoder(),pass=enc.beginComputePass();
                pass.setPipeline(pipeline);pass.setBindGroup(0,bind);pass.dispatchWorkgroups(Math.ceil(count/64));pass.end();
                enc.copyBufferToBuffer(dst,0,read,0,bytes);device.queue.submit([enc.finish()]);
                await read.mapAsync(GPUMapMode.READ);out=new Float32Array(read.getMappedRange().slice(0));read.unmap();
                times.push(performance.now()-start);
              }
              return {out,times};
            }finally{read.destroy();dst.destroy();src.destroy();}
          }
          const result=await run(cases,2),counts={},failures=[];let maxDepth=0,maxNormal=0;
          for(let i=0;i<cases.length;i++){
            const q=cases[i],r=marsMicroRay(shapes,q.o,q.d,q.n),v=result.out.subarray(i*12,i*12+12),status=["MISS","HIT","UNRESOLVED"][v[2]];
            const key=q.kind+"/"+status;counts[key]=(counts[key]??0)+1;
            // Deliberately partial domain; no unsupported source/descending test.
            if(status==="UNRESOLVED"){
              if(!["horizontal","reverse","underside","tangent"].includes(q.kind))failures.push({i,kind:q.kind,status,ref:r.status});
              continue;
            }
            if(r.status!==status){failures.push({i,kind:q.kind,status,ref:r.status});continue;}
            if(status==="HIT"){
              const delta=Math.max(0,r.t[0]-v[0],v[0]-r.t[1]);maxDepth=Math.max(maxDepth,delta);
              if(delta>2e-4||owners[v[1]]!==shapes[r.owner].id)failures.push({i,kind:q.kind,depth:v[0],ref:r.t,owner:owners[v[1]],refOwner:shapes[r.owner].id});
              const err=Math.abs(Math.hypot(...v.subarray(4,7))-1);maxNormal=Math.max(maxNormal,err);
              if(!Number.isFinite(err)||err>1e-4||!Array.from(v).every(Number.isFinite))failures.push({i,kind:q.kind,normal:Array.from(v)});
              if(q.kind==="vertical"){
                const g=marsMicroPoint(q.o[0],q.o[1],q.n),l=Math.hypot(g.hx,g.hy,1);
                const e=Math.max(Math.abs(v[4]+g.hx/l),Math.abs(v[5]+g.hy/l),Math.abs(v[6]-1/l));
                if(e>2e-4)failures.push({i,kind:q.kind,normalError:e});
              }
            }
          }
          const grid=[];
          for(let y=0;y<210;y++)for(let x=0;x<280;x++)grid.push({o:[12.375+(x+.5-140)*.002,11.875+(y+.5-105)*.002,30],d:[0,0,-1],n:3});
          const bench=await run(grid,8);let hitCount=0,checksum=0;
          for(let i=0;i<grid.length;i++){if(bench.out[i*12+2]===1)hitCount++;checksum+=bench.out[i*12+8];}
          // Diagnostic copy only; the application frame has no COPY_SRC.
          const directPipeline=await device.createComputePipelineAsync({layout:"auto",compute:{module,entryPoint:"frame"}});
          async function direct(params,w,h){
            const stride=Math.ceil(w*4/256)*256;
            const uniform=device.createBuffer({size:64,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
            const tex=device.createTexture({size:[w,h],format:"rgba8unorm",usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.COPY_SRC});
            const read=device.createBuffer({size:stride*h,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
            try{
              device.queue.writeBuffer(uniform,0,params);
              const bind=device.createBindGroup({layout:directPipeline.getBindGroupLayout(1),entries:[{binding:0,resource:{buffer:uniform}},{binding:1,resource:tex.createView()}]});
              const enc=device.createCommandEncoder(),pass=enc.beginComputePass();pass.setPipeline(directPipeline);pass.setBindGroup(1,bind);
              pass.dispatchWorkgroups(Math.ceil(w/8),Math.ceil(h/8));pass.end();
              enc.copyTextureToBuffer({texture:tex},{buffer:read,bytesPerRow:stride},{width:w,height:h});device.queue.submit([enc.finish()]);
              await read.mapAsync(GPUMapMode.READ);const raw=new Uint8Array(read.getMappedRange()),out=new Uint8Array(w*h*4);
              for(let y=0;y<h;y++)out.set(raw.subarray(y*stride,y*stride+w*4),y*w*4);
              read.unmap();return out;
            }finally{read.destroy();tex.destroy();uniform.destroy()}
          }
          const w=40,h=30,params=marsGpuCamera({yaw:Math.PI/4,pitch:1.2,zoom:100,pan:[.09375,-.09375,1.6875],width:w,height:h});
          const cameraRays=[],f=Math.fround;
          for(let y=0;y<h;y++)for(let x=0;x<w;x++){
            const o=[0,1,2].map(i=>f(f(params[i]+f(x*params[4+i]))+f(y*params[8+i])));
            cameraRays.push({o,d:Array.from(params.subarray(12,15)),n:params[3]});
          }
          const rgba=await direct(params,w,h),diagnostic=await run(cameraRays,1);
          let maxChannelError=0,directBad=0;
          for(let i=0;i<w*h;i++){
            const v=diagnostic.out.subarray(i*12,i*12+12);
            const expected=v[2]===2?[212,156,79,255]:Array.from(v.subarray(8,12),Math.round);
            for(let c=0;c<4;c++){const e=Math.abs(rgba[4*i+c]-expected[c]);maxChannelError=Math.max(maxChannelError,e);if(e>1)directBad++;}
          }
          const reverse=new Float32Array([30,10.875+.5/6,9.626,3,0,1/6,0,0,0,0,0,0,-1,0,0,0]);
          const uncertain=await direct(reverse,12,1);let amber=0;
          for(let i=0;i<12;i++)if([212,156,79,255].every((v,c)=>uncertain[4*i+c]===v))amber++;
          return {info,counts,failures,maxDepth,maxNormal,benchmark:{rays:grid.length,hitCount,checksum,times:bench.times},
            direct:{compared:w*h,maxChannelError,directBad,amber}};
        }finally{device.destroy();await device.lost;}
        });
      }finally{await diagnostic.close()}
      assert.deepEqual(gpuMicro.failures,[],JSON.stringify(gpuMicro));
      assert.equal(gpuMicro.counts["source/HIT"],443);assert.equal(gpuMicro.counts["source/MISS"],837);
      assert.equal(gpuMicro.counts["vertical/HIT"],64);assert.equal(gpuMicro.counts["oblique/HIT"],36);
      assert.equal(gpuMicro.counts["reverse/UNRESOLVED"],12);assert.equal(gpuMicro.counts["tangent/UNRESOLVED"],1);
      assert.equal(gpuMicro.benchmark.hitCount,58800);
      assert.equal(gpuMicro.direct.compared,1200);assert.equal(gpuMicro.direct.directBad,0,JSON.stringify(gpuMicro.direct));
      assert.equal(gpuMicro.direct.amber,12,JSON.stringify(gpuMicro.direct));
      console.log("STUDIO_R4B_WEBGPU_COMPUTE_RESEARCH_PASS",JSON.stringify(gpuMicro));
      // Actual direct GPU canvas, no frame readback in the application.
      const gpuCanvas=gallery.locator("#gallery-gpu-preview");
      const gpuFrame=()=>gpuCanvas.evaluate(c=>Number(c.dataset.frame||0));
      const changeGpu=async(action,timeout=60000)=>{
        const n=await gpuFrame();await action();
        try{await gallery.waitForFunction(old=>{
          const c=document.querySelector("#gallery-gpu-preview");
          return Number(c.dataset.frame||0)>old||c.dataset.state==="ERROR";
        },n,{timeout});}catch(error){
          console.error("STUDIO_GPU_FRAME_TIMEOUT",JSON.stringify(await gpuCanvas.evaluate(c=>({...c.dataset,width:c.width,height:c.height}))));throw error;
        }
        assert.equal(await gpuCanvas.getAttribute("data-state"),"READY",(await gpuCanvas.getAttribute("data-error"))??(await gallery.locator("#gallery-render-info").textContent()));
      };
      await chooseBackend("auto");
      await changeGpu(()=>gallery.locator("#gallery-micro").click());
      assert.equal(await gpuCanvas.getAttribute("data-mode"),"micro");assert.equal(await gpuCanvas.getAttribute("data-backend"),"webgpu");
      assert.equal(await gpuCanvas.isVisible(),true);assert.equal(await canvas.isVisible(),false);
      assert.equal(await gpuCanvas.getAttribute("data-detail"),"2");assert.equal(await gpuCanvas.getAttribute("data-uniform-bytes"),"64");
      const shot10=await gpuCanvas.screenshot(),ms10=Number(await gpuCanvas.getAttribute("data-ms"));
      await changeGpu(()=>gallery.locator("#gallery-100x").click());
      assert.equal(await gpuCanvas.getAttribute("data-detail"),"3");
      const shot100=await gpuCanvas.screenshot(),ms100=Number(await gpuCanvas.getAttribute("data-ms"));assert.notDeepEqual(shot100,shot10);
      // Read only a test screenshot (never application readback).
      const colours=await gallery.evaluate(async(bytes)=>{
        const bitmap=await createImageBitmap(new Blob([new Uint8Array(bytes)],{type:"image/png"}));
        const c=document.createElement("canvas");c.width=bitmap.width;c.height=bitmap.height;
        const ctx=c.getContext("2d");ctx.drawImage(bitmap,0,0);
        const data=ctx.getImageData(0,0,c.width,c.height).data,unique=new Set();
        for(let i=0;i<data.length;i+=4)unique.add(data[i]*65536+data[i+1]*256+data[i+2]);
        bitmap.close();return unique.size;
      },Array.from(shot100));
      assert.ok(colours>10,"GPU screenshot must contain visible shaded detail: "+colours);
      await changeGpu(()=>gallery.locator("#gallery-1x").click());assert.equal(await gpuCanvas.getAttribute("data-detail"),"0");
      const ms1=Number(await gpuCanvas.getAttribute("data-ms"));
      const beforeLoss=await frame();
      await gallery.evaluate(()=>globalThis.__r4bGalleryDevice.destroy());
      await waitFrame(beforeLoss);
      assert.equal(await gpuCanvas.getAttribute("data-state"),"ERROR");
      assert.equal(await canvas.isVisible(),true);assert.equal(await gpuCanvas.isVisible(),false);
      assert.equal(await canvas.getAttribute("data-backend"),"cpu");
      assert.equal(await canvas.getAttribute("data-mode"),"micro");
      assert.equal(await canvas.getAttribute("data-zoom"),"1");
      assert.match(await gallery.locator("#gallery-detail").textContent(),/используется CPU/);
      assert.match(await gallery.locator("#gallery-render-info").textContent(),/устройство потеряно/);
      assert.equal(await gallery.locator("#gallery-export").isDisabled(),true);
      // An unavailable adapter also falls back without changing the user mode.
      await gallery.evaluate(()=>{globalThis.__r4bRequestAdapter=GPU.prototype.requestAdapter;GPU.prototype.requestAdapter=async()=>null});
      try{
        await change(()=>gallery.locator("#gallery-micro").click());
        assert.equal(await canvas.getAttribute("data-backend"),"cpu");
        assert.equal(await canvas.getAttribute("data-zoom"),"1");
        assert.match(await gallery.locator("#gallery-detail").textContent(),/используется CPU/);
        assert.equal(await gpuCanvas.isVisible(),false);
      }finally{await gallery.evaluate(()=>{GPU.prototype.requestAdapter=globalThis.__r4bRequestAdapter;delete globalThis.__r4bRequestAdapter})}
      // A deliberately retried real session must produce a new GPU frame.
      await changeGpu(()=>gallery.locator("#gallery-micro").click());
      assert.equal(await gpuCanvas.getAttribute("data-zoom"),"1");
      assert.equal(await canvas.isVisible(),false);
      await change(()=>gallery.locator("#gallery-reset").click());
      assert.equal(await canvas.isVisible(),true);assert.equal(await gpuCanvas.isVisible(),false);
      assert.equal(await digestFrame(),startFrame);
      console.log("STUDIO_R4B_DIRECT_GPU_CANVAS_PASS",JSON.stringify({colours,uniformBytes:64,ms1,ms10,ms100,deviceLoss:true,autoFallback:true,unavailableAdapter:true,realRetry:true,singleMode:true}));


      // A4c/A5c use the same viewer, initially automatic GPU.
      await changeGpu(()=>gallery.locator("#gallery-select").selectOption("mars27_curved_a4b"));
      assert.equal(await gpuCanvas.getAttribute("data-revision"),"mars27_curved_a4b");
      assert.equal(await gpuCanvas.getAttribute("data-mode"),"3d");
      assert.equal(await gpuCanvas.getAttribute("data-uniform-bytes"),"64");
      assert.equal(await gpuCanvas.isVisible(),true);assert.equal(await canvas.isVisible(),false);
      const seatGpuStart=await gpuCanvas.screenshot();
      const seatGpuColors=await gallery.evaluate(async(bytes)=>{
        const bitmap=await createImageBitmap(new Blob([new Uint8Array(bytes)],{type:"image/png"}));
        const c=document.createElement("canvas");c.width=bitmap.width;c.height=bitmap.height;
        const ctx=c.getContext("2d");ctx.drawImage(bitmap,0,0);bitmap.close();
        const d=ctx.getImageData(0,0,c.width,c.height).data,s=new Set();
        for(let i=0;i<d.length;i+=4)s.add(d[i]*65536+d[i+1]*256+d[i+2]);return s.size;
      },Array.from(seatGpuStart));
      assert.ok(seatGpuColors>30,"A5c autonomous GPU colors");
      await changeGpu(()=>gallery.locator("#gallery-100x").click());
      assert.equal(await gpuCanvas.getAttribute("data-zoom"),"100");
      assert.notDeepEqual(await gpuCanvas.screenshot(),seatGpuStart);
      await changeGpu(()=>gallery.locator("#gallery-reset").click());
      assert.deepEqual(await gpuCanvas.screenshot(),seatGpuStart);
      const seatBeforeLoss=await frame();
      await gallery.evaluate(()=>globalThis.__r4bGalleryDevice.destroy());await waitFrame(seatBeforeLoss);
      assert.equal(await gpuCanvas.getAttribute("data-state"),"ERROR");
      assert.equal(await canvas.getAttribute("data-backend"),"cpu");
      assert.equal(await canvas.getAttribute("data-revision"),"mars27_curved_a4b");
      assert.equal(await canvas.isVisible(),true);assert.equal(await gpuCanvas.isVisible(),false);
      assert.match(await gallery.locator("#gallery-detail").textContent(),/используется CPU/);
      await chooseBackend("cpu");
      await changeGpu(()=>chooseBackend("auto"));
      assert.equal(await gpuCanvas.getAttribute("data-revision"),"mars27_curved_a4b");
      await change(()=>chooseBackend("cpu"));
      console.log("STUDIO_A5C_ANALYTIC_CANVAS_PASS",JSON.stringify({colors:seatGpuColors,uniformBytes:64,zoom100:true,deviceLoss:true,retry:true,sharedViewer:true}));
      // Keep the accepted CPU A4c witness unmodified in scope.
      await change(()=>gallery.locator("#gallery-reset").click());
      assert.equal(await canvas.getAttribute("data-revision"),"mars27_curved_a4b");
      assert.equal(await gallery.locator("#gallery-status").getAttribute("data-state"),"AUTONOMOUS");
      assert.equal(await gallery.locator("#gallery-directory").isDisabled(),true);
      assert.equal(await gallery.locator("#gallery-export").isDisabled(),false);
      assert.equal(await gallery.locator("#gallery-micro").isDisabled(),true);
      assert.equal(await gallery.locator("#gallery-compare").isDisabled(),true);
      assert.equal(await canvas.isVisible(),true);assert.equal(await gpuCanvas.isVisible(),false);
      const seatStart=await digestFrame();
      const seatColors=await canvas.evaluate(c=>{const d=c.getContext("2d").getImageData(0,0,c.width,c.height).data,s=new Set();for(let i=0;i<d.length;i+=4)s.add(d[i]+","+d[i+1]+","+d[i+2]);return s.size});
      assert.ok(seatColors>30,"A4b autonomous colors");
      await change(()=>gallery.locator("#gallery-10x").click());
      assert.equal(await canvas.getAttribute("data-zoom"),"10");
      assert.notEqual(await digestFrame(),seatStart);
      await change(()=>gallery.locator("#gallery-100x").click());
      assert.equal(await canvas.getAttribute("data-zoom"),"100");
      await change(()=>gallery.locator("#gallery-reset").click());
      assert.equal(await digestFrame(),seatStart);
      await change(()=>gallery.locator("#gallery-select").selectOption("mars27_r1"));
      assert.equal(await digestFrame(),startFrame);
      assert.equal(await gallery.locator("#gallery-directory").isDisabled(),false);
      console.log("STUDIO_A4C_AUTONOMOUS_SEAT_PASS",JSON.stringify({colors:seatColors,sourceIndependent:true,sharedViewer:true,exportEnabled:true}));
      // A6: export exact admitted bytes, generic one-part model and independent color identity.
      await change(()=>gallery.locator("#gallery-select").selectOption("mars27_curved_a4b"));
      await summary.click();
      const seatBundle=await g1Save(gallery,"#gallery-export");await summary.click();
      const original=Buffer.from(await gallery.evaluate(async()=>{
        const {buildSeatResearchBundle}=await import("/r05-view.mjs");return await buildSeatResearchBundle();
      }));
      assert.deepEqual(seatBundle,original);
      const canonical=x=>Array.isArray(x)?"["+x.map(canonical).join(",")+"]":x!==null&&typeof x==="object"?
        "{"+Object.keys(x).sort().map(k=>JSON.stringify(k)+":"+canonical(x[k])).join(",")+"}":JSON.stringify(x);
      const hash=s=>createHash("sha256").update(s,"utf8").digest("hex");
      function variant(rgb){
        const b=JSON.parse(seatBundle),p=JSON.parse(b.package),a=JSON.parse(b.appearance),c=p.model.contributions.find(x=>x.id==="stem");
        c.id="custom_box";p.model.contributions=[c];p.model.volumes={};b.resources={};
        b.format="fgm-analytic-bundle/1";a.format="fgm-analytic-appearance/1";a.parts={custom_box:a.parts.stem};a.unobserved_rgb=rgb;
        a.model=hash(canonical(["fgm:model:1",{format:p.format,interpreter:p.interpreter,model:p.model}]));
        b.package=canonical(p);b.appearance=canonical(a);b.appearance_sha256=hash(b.appearance);
        return Buffer.from(canonical(b));
      }
      const imported=variant([230,20,50]),recolored=variant([20,210,90]),input=gallery.locator("#gallery-import"),importStatus=gallery.locator("#gallery-import-status");
      const countOptions=()=>gallery.locator("#gallery-select option").count();
      const startCount=await countOptions();
      const upload=async(bytes,name)=>input.setInputFiles({name,mimeType:"application/json",buffer:bytes});
      await change(()=>upload(imported,"custom.json"));
      const id="import_"+hash(imported);assert.equal(await canvas.getAttribute("data-revision"),id);
      assert.equal(await importStatus.getAttribute("data-state"),"READY");assert.equal(await countOptions(),startCount+1);
      const customFrame=await digestFrame();assert.notEqual(customFrame,seatStart);
      await summary.click();assert.deepEqual(await g1Save(gallery,"#gallery-export"),imported);await summary.click();
      await change(()=>upload(imported,"duplicate.json"));assert.equal(await countOptions(),startCount+1);assert.equal(await digestFrame(),customFrame);
      await upload(Buffer.from("invalid"),"broken.json");await gallery.waitForFunction(()=>document.querySelector("#gallery-import-status").dataset.state==="ERROR");
      assert.equal(await canvas.getAttribute("data-revision"),id);assert.equal(await countOptions(),startCount+1);assert.equal(await digestFrame(),customFrame);
      await change(()=>upload(recolored,"recolored.json"));assert.equal(await countOptions(),startCount+2);assert.notEqual(await digestFrame(),customFrame);
      await change(()=>gallery.locator("#gallery-select").selectOption(id));assert.equal(await digestFrame(),customFrame);
      await changeGpu(()=>chooseBackend("auto"));assert.equal(await gpuCanvas.getAttribute("data-revision"),id);
      const customGpu=await gpuCanvas.screenshot();assert.notDeepEqual(customGpu,seatGpuStart);
      await change(()=>gallery.locator("#gallery-select").selectOption("mars27_r1"));assert.equal(await digestFrame(),startFrame);
      const fresh=await network.context.newPage();
      try{
        await fresh.goto(url+"/#models");
        await fresh.locator("#gallery-import").setInputFiles({name:"portable.json",mimeType:"application/json",buffer:imported});
        await fresh.waitForFunction(id=>{const c=document.querySelector("#gallery-gpu-preview");return c.dataset.state==="READY"&&c.dataset.revision===id},id,{timeout:60000});
        assert.deepEqual(await fresh.locator("#gallery-gpu-preview").screenshot(),customGpu);
      }finally{await fresh.close()}
      console.log("STUDIO_A6_IMPORT_EXPORT_PASS",JSON.stringify({bytes:imported.length,distinctColors:true,duplicate:true,atomicReject:true,exactExport:true,freshPage:true,sharedViewer:true}));
      {
        // A8-B3b.2: self-contained rounded box, same viewer and exact export.
        function roundedBox(width){
          const b=JSON.parse(imported),p=JSON.parse(b.package),a=JSON.parse(b.appearance);
          const resource=canonical({primitive:{kind:"box",center:[12.3125,12,3.0625],half:[1.25,1.25,1.3125]},
            rounding:{width},mask:{kind:"all"},relief:null,feature_min:2.5});
          const digest=hash(resource);
          p.model.volumes={rounded_box:{format:"analytic_relief_v1",sha256:digest}};
          p.model.contributions[0].field.program={version:"fgm-0",nodes:[{id:"body",op:"volume",source:"rounded_box"}],root:"body"};
          b.resources={[digest]:resource};
          a.model=hash(canonical(["fgm:model:1",{format:p.format,interpreter:p.interpreter,model:p.model}]));
          b.package=canonical(p);b.appearance=canonical(a);b.appearance_sha256=hash(b.appearance);
          return Buffer.from(canonical(b));
        }
        const roundBundle=roundedBox(.25),roundId="import_"+hash(roundBundle),beforeCount=await countOptions();
        await changeGpu(()=>upload(roundBundle,"rounded.json"));
        assert.equal(await gpuCanvas.getAttribute("data-revision"),roundId);
        assert.equal(await countOptions(),beforeCount+1);
        const roundFrame=await gpuCanvas.screenshot();assert.notDeepEqual(roundFrame,customGpu);
        assert.match(await gallery.locator("#gallery-detail").textContent(),/Скруглённая геометрия/);
        await changeGpu(()=>gallery.locator("#gallery-100x").click());
        assert.equal(await gpuCanvas.getAttribute("data-zoom"),"100");
        await changeGpu(()=>gallery.locator("#gallery-reset").click());
        assert.deepEqual(await gpuCanvas.screenshot(),roundFrame);
        await summary.click();assert.deepEqual(await g1Save(gallery,"#gallery-export"),roundBundle);await summary.click();
        await changeGpu(()=>upload(roundBundle,"rounded-copy.json"));
        assert.equal(await countOptions(),beforeCount+1);assert.deepEqual(await gpuCanvas.screenshot(),roundFrame);
        const beforeLoss=await frame();
        await gallery.evaluate(()=>globalThis.__r4bGalleryDevice.destroy());await waitFrame(beforeLoss);
        assert.equal(await canvas.getAttribute("data-revision"),roundId);assert.equal(await canvas.getAttribute("data-backend"),"cpu");
        assert.match(await gallery.locator("#gallery-detail").textContent(),/Скруглённая геометрия/);
        const roundCpu=await digestFrame();assert.notEqual(roundCpu,customFrame);
        await chooseBackend("cpu");await changeGpu(()=>chooseBackend("auto"));assert.deepEqual(await gpuCanvas.screenshot(),roundFrame);
        const roundedFresh=await network.context.newPage();
        try{
          await roundedFresh.goto(url+"/#models");
          await roundedFresh.locator("#gallery-import").setInputFiles({name:"rounded.json",mimeType:"application/json",buffer:roundBundle});
          await roundedFresh.waitForFunction(id=>{const c=document.querySelector("#gallery-gpu-preview");return c.dataset.state==="READY"&&c.dataset.revision===id},roundId,{timeout:60000});
          assert.deepEqual(await roundedFresh.locator("#gallery-gpu-preview").screenshot(),roundFrame);
        }finally{await roundedFresh.close()}
        await changeGpu(()=>upload(roundedBox(0),"zero-rounded.json"));assert.deepEqual(await gpuCanvas.screenshot(),customGpu);
        await change(()=>gallery.locator("#gallery-select").selectOption("mars27_r1"));
        console.log("STUDIO_A8B3B2_GALLERY_PASS",{exactExport:true,duplicate:true,zoom100:true,deviceLoss:true,retry:true,freshPage:true,zeroExact:true,sharedViewer:true});
      }


      // A8: same viewer admits a generic derived bundle, not a seat-specific renderer.
      {
        const derived=await gallery.evaluate(async text=>{
          const {deriveAnalyticReliefBundle}=await import("/r05-view.mjs");
          const a=await deriveAnalyticReliefBundle(text),b=await deriveAnalyticReliefBundle(text);
          if(a!==b)throw Error("A8_DERIVATION_NONDETERMINISTIC");return a;
        },imported.toString("utf8"));
        const bytes=Buffer.from(derived),id="import_"+hash(bytes);
        await changeGpu(()=>upload(bytes,"generic-relief.json"),120000);
        assert.equal(await gpuCanvas.getAttribute("data-revision"),id);
        const raster=await gpuCanvas.evaluate(c=>({width:c.width,height:c.height,raster:c.dataset.raster}));
        assert.ok(raster.width>280&&raster.width<=840&&raster.height*4===raster.width*3);
        assert.equal(raster.raster,raster.width+"×"+raster.height);
        assert.match(await gallery.locator("#gallery-detail").textContent(),/Геометрический микрорельеф/);
        const first=await gpuCanvas.screenshot();assert.notDeepEqual(first,customGpu);
        await changeGpu(()=>gallery.locator("#gallery-100x").click(),120000);
        assert.equal(await gpuCanvas.getAttribute("data-zoom"),"100");
        await changeGpu(()=>gallery.locator("#gallery-reset").click(),120000);
        assert.deepEqual(await gpuCanvas.screenshot(),first);
        await summary.click();assert.deepEqual(await g1Save(gallery,"#gallery-export"),bytes);await summary.click();
        await change(()=>chooseBackend("cpu"));
        assert.equal(await canvas.getAttribute("data-backend"),"cpu");
        assert.match(await gallery.locator("#gallery-detail").textContent(),/Геометрический микрорельеф/);
        await changeGpu(()=>chooseBackend("auto"),120000);assert.deepEqual(await gpuCanvas.screenshot(),first);
        await changeGpu(()=>gallery.locator("#gallery-select").selectOption("mars27_relief_a8"),120000);
        assert.equal(await gpuCanvas.getAttribute("data-revision"),"mars27_relief_a8");
        assert.match(await gallery.locator("#gallery-detail").textContent(),/Геометрический микрорельеф/);
        const recovery=JSON.parse(await gpuCanvas.getAttribute("data-recovery"));
        assert.ok(recovery.initial>0&&recovery.resolved>0&&recovery.remaining<recovery.initial);
        assert.equal(recovery.resolved,recovery.hit+recovery.miss);assert.equal(recovery.initial,recovery.resolved+recovery.sampled+recovery.remaining);
        assert.equal(recovery.subpixelRays,recovery.subpixelRetried*4);assert.ok(recovery.subpixelRetried<=2048);
        console.log("STUDIO_A8D_SEAT_RECOVERY",JSON.stringify(recovery));
        await change(()=>gallery.locator("#gallery-select").selectOption("mars27_r1"));
        console.log("STUDIO_A8_RELIEF_GALLERY_PASS",{generic:true,seedStable:true,export:true,zoom100:true,cpu:true,seat:true});
      }

      // A7a: materialized constructive data is imported through the same viewer.
      const detail=await gallery.evaluate(async()=>{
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
      });
      const detailBytes=Buffer.from(detail.text),detailId="import_"+detail.digest;
      assert.equal(detail.instances.length,7);
      await changeGpu(()=>upload(detailBytes,"constructive-experiment.json"));
      assert.equal(await gpuCanvas.getAttribute("data-revision"),detailId);
      assert.equal(await importStatus.getAttribute("data-state"),"READY");
      const detailGpu=await gpuCanvas.screenshot();assert.notDeepEqual(detailGpu,seatGpuStart);
      await summary.click();assert.deepEqual(await g1Save(gallery,"#gallery-export"),detailBytes);await summary.click();
      await changeGpu(()=>gallery.locator("#gallery-10x").click());
      assert.equal(await gpuCanvas.getAttribute("data-zoom"),"10");
      await changeGpu(()=>gallery.locator("#gallery-reset").click());
      assert.deepEqual(await gpuCanvas.screenshot(),detailGpu);
      await change(()=>chooseBackend("cpu"));
      assert.equal(await canvas.getAttribute("data-revision"),detailId);
      const detailCpu=await digestFrame();
      await change(()=>gallery.locator("#gallery-10x").click());
      await change(()=>gallery.locator("#gallery-reset").click());
      assert.equal(await digestFrame(),detailCpu);
      await change(()=>gallery.locator("#gallery-select").selectOption("mars27_r1"));
      assert.equal(await digestFrame(),startFrame);await chooseBackend("auto");
      console.log("STUDIO_A7A_CONSTRUCTIVE_VIEW_PASS",JSON.stringify({generated:7,parts:11,bytes:detailBytes.length,exactExport:true,deterministic:true,cpuGpu:true,zoomReturn:true}));

      // A7b.1 independent synthetic motif, not source-derived parameters.
      const motifText=await gallery.evaluate(async()=>{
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
      });
      const motifBytes=Buffer.from(motifText),motifId="import_"+hash(motifBytes);
      await changeGpu(()=>upload(motifBytes,"motif-experiment.json"));
      assert.equal(await gpuCanvas.getAttribute("data-revision"),motifId);
      assert.notDeepEqual(await gpuCanvas.screenshot(),seatGpuStart);
      const motifGpu=await gpuCanvas.screenshot();
      await summary.click();assert.deepEqual(await g1Save(gallery,"#gallery-export"),motifBytes);await summary.click();
      await changeGpu(()=>gallery.locator("#gallery-100x").click());
      await changeGpu(()=>gallery.locator("#gallery-reset").click());
      assert.deepEqual(await gpuCanvas.screenshot(),motifGpu);
      await change(()=>chooseBackend("cpu"));assert.equal(await canvas.getAttribute("data-revision"),motifId);
      assert.notEqual(await digestFrame(),seatStart);
      await change(()=>gallery.locator("#gallery-select").selectOption("mars27_r1"));
      assert.equal(await digestFrame(),startFrame);await chooseBackend("auto");
      console.log("STUDIO_A7B1_MOTIF_VIEW_PASS",JSON.stringify({exactExport:true,cpuGpu:true,zoomReturn:true}));



      // A5a: one model-parameter shader, diagnostic readback only.
      const analytic=await gallery.evaluate(async()=>{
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
      });
      console.log("STUDIO_A5A_PARAMETERIZED_GPU_PASS",JSON.stringify(analytic));

      const analyticRays=await gallery.evaluate(({detailText,motifText})=>{
  return (async()=>{
    const {buildSeatResearchBundle,compileSeatAnalyticPacket,traceAnalyticPacket,
      analyticRayShader,analyticFrameShader,analyticGpuCamera,surfaceCamera,seatResearchFit,analyticPacketFit,analyticMotifRayShader,traceRoundedAnalyticPacket,sampleRoundedAnalyticPacket,roundedAnalyticRayShader,roundedMotifRayShader,roundedAnalyticFrameShader,roundedMotifFrameShader,traceReliefAnalyticPacket,sampleReliefAnalyticPacket,reliefAnalyticRayShader,reliefMotifRayShader,reliefAnalyticFrameShader,reliefMotifFrameShader,reliefPreviewRGB,reliefRecoveryShader,recoverReliefPixels,buildReliefSeatBundle,admitAnalyticBundle}=await import("/r05-view.mjs");
    const base=await compileSeatAnalyticPacket(await buildSeatResearchBundle());
    const alternate={ids:base.ids,data:base.data.slice()},k=base.ids.indexOf("upright")*48;
    alternate.data.set([10,11,14,3,4.5,6.25,8,0,.5,1,0,1],k);alternate.data[k+20]+=3;
    const adapter=await navigator.gpu?.requestAdapter();if(!adapter)throw Error("A5B2_NO_ADAPTER");
    const device=await adapter.requestDevice();
    let maxDepth=0,maxNormal=0,maxRGB=0,grid=0,hitCount=0,missCount=0,unresolved=0,synthetic=0,changed=0;
    try{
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
      const part=(kind,center,half,clip=0,ratio=0,sn=1,cs=0)=>{
        const a=new Float32Array(48);
        a.set([...center,kind,...half,clip,ratio,sn,cs,1,...center,0,...half,0,100,120,140,0]);return a;
      };
      const packet=(...p)=>({data:new Float32Array(p.flatMap(a=>Array.from(a))),ids:p.map((_,i)=>"p"+i)});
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
      const motif=await compileSeatAnalyticPacket(motifText);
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
      const roundPipe=await makePipe(roundedAnalyticRayShader),motifRoundPipe=await makePipe(roundedMotifRayShader);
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
      for(const p of cases)await runRounded(p,gridRays);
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
      for(const p of cases)await runRounded(p,oblique);
      const corners=await runRounded(cases[0],[[[3,.98,0],[-1,0,0]],[[3,0,0],[-2,0,0]],[[0,0,0],[1,0,0]],[[3,1,0],[-1,0,0]],[[3,1.01,0],[-1,0,0]]],roundPipe,true);
      if(Math.abs(corners[1]-2.045)>.0001||Math.abs(corners[4]-2/Math.sqrt(13))>.003||Math.abs(corners[5]-3/Math.sqrt(13))>.003)throw Error("A8B3B_CORNER");
      const limited=await runRounded(cases[0],[[[3,.98,0],[-1,0,0],1]],roundPipe,true);
      if(limited[0]!==2||limited[3]!==1)throw Error("A8B3B_BUDGET");
      await runRounded(cases[2],[[[-.5,0,3],[0,0,-1]]],roundPipe,true);
      await runRounded(rounded(packet(box,box),roundData(),roundData()),[[[3,0,0],[-1,0,0]]],roundPipe,true);
      const mr=rounded(motif,...motif.ids.map(()=>roundData()));
      const motifRays=[];
      for(const zoom of [1,4,100]){
        const cam=surfaceCamera(analyticPacketFit(motif),.71,.43,zoom,16,12);
        for(let y=0;y<12;y++)for(let x=0;x<16;x++){const {o,d}=cam(x,y);motifRays.push([o,d]);}
      }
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
      const roundedGrid={checked,gpuHits,gpuMisses,gpuUnknown,cpuUnknown,ambiguous,roundMaxDepth,roundMaxNormal,roundMaxRGB,roundMaxWork,
        pointCount,pointRegular,pointUnknown,maxPointField,maxPointNormal,budgetReject:true};
      // Compare the actual frame entry against its diagnostic ray kernel.
      async function compareRoundedFrames(frameCases){
      let roundedPixels=0,roundedPixelMax=0;
      const statuses=[0,0,0],closeups=[];
      for(const [p,code,pipe,view={yaw:.71,pitch:.43}] of frameCases){
        const m=device.createShaderModule({code});
        const errors=(await m.getCompilationInfo()).messages.filter(x=>x.type==="error");
        if(errors.length)throw Error("A8B3B2_FRAME "+errors.map(x=>x.message).join("\n"));
        const fp=await device.createComputePipelineAsync({layout:"auto",compute:{module:m,entryPoint:"frame"}});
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
      const roundedFrame=await compareRoundedFrames([[cases[0],roundedAnalyticFrameShader,roundPipe],[mr,roundedMotifFrameShader,motifRoundPipe]]);
      roundedGrid.framePixels=roundedFrame.pixels;roundedGrid.frameMaxChannel=roundedFrame.maxChannel;
      if(gpuHits<300||gpuMisses<1000||gpuUnknown>checked*.25||ambiguous>checked*.03)throw Error("A8B3B_COVERAGE "+JSON.stringify(roundedGrid));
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
        const invalid=withNoise(cases[0]);invalid.reliefData[7]=5;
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
        const fullPipe=await makePipe(reliefAnalyticRayShader.replace(boundedCall,"rrEval(a,r,q0+mid*dir,hp)")),
          fullMotifPipe=await makePipe(reliefMotifRayShader.replace(boundedCall,"rrEval(a,r,q0+mid*dir,hp)"));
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
        reliefGrid.adaptivePrefix={checked:prefixChecked,exact:true};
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
        const actual=(await admitAnalyticBundle(await buildReliefSeatBundle())).packet;
        const w=32,h=24,rowBytes=256,resources=[];
        const buffer=(size,usage)=>{const v=device.createBuffer({size,usage});resources.push(v);return v};
        const tex=device.createTexture({size:[w,h],format:"rgba8unorm",usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.COPY_SRC});
        const views=[];
        try{
          const fp=await makePipe(reliefRecoveryShader(reliefMotifFrameShader),"frame"),
            model=buffer(actual.rounded.geometry.data.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),
            round=buffer(actual.rounded.rounding.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),
            relief=buffer(actual.reliefData.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),
            uniform=buffer(64,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST),
            read=buffer(rowBytes*h,GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ);
          for(const [target,bytes] of [[model,actual.rounded.geometry.data],[round,actual.rounded.rounding],[relief,actual.reliefData]])device.queue.writeBuffer(target,0,bytes);
          const input=device.createBindGroup({layout:fp.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:model}},{binding:4,resource:{buffer:round}},{binding:5,resource:{buffer:relief}}]});
          const camera=device.createBindGroup({layout:fp.getBindGroupLayout(1),entries:[{binding:0,resource:{buffer:uniform}},{binding:1,resource:tex.createView()}]});
          for(const yaw of [0,Math.PI/2,Math.PI,3*Math.PI/2])for(const zoom of [1,1.73,100]){
            const pitch=Math.asin(1/Math.sqrt(3)),params=analyticGpuCamera(actual,{yaw,pitch,zoom,width:w,height:h});
            device.queue.writeBuffer(uniform,0,params);
            const enc=device.createCommandEncoder(),pass=enc.beginComputePass();pass.setPipeline(fp);pass.setBindGroup(0,input);pass.setBindGroup(1,camera);
            pass.dispatchWorkgroups(Math.ceil(w/8),Math.ceil(h/8));pass.end();
            enc.copyTextureToBuffer({texture:tex},{buffer:read,bytesPerRow:rowBytes},{width:w,height:h});device.queue.submit([enc.finish()]);
            await read.mapAsync(GPUMapMode.READ);const raw=new Uint8Array(read.getMappedRange().slice(0));read.unmap();
            let hits=0,misses=0,unknown=0;
            for(let y=0;y<h;y++)for(let x=0;x<w;x++){
              const status=raw[y*rowBytes+x*4+3];if(status===255)hits++;else if(status===64)misses++;else if(status===0)unknown++;else throw Error("A8D_FRAME_STATUS");
            }
            const c=recoverReliefPixels(actual,raw,rowBytes,w,h,params,8192,2048,1024);
            if(c.initial!==unknown||c.remaining!==0||c.edgeRays!==4*c.edgeRetried)throw Error("A8D_SEAT_MULTIVIEW "+JSON.stringify({yaw,zoom,hits,misses,c}));
            views.push({yaw,zoom,hits,misses,...c});
          }
        }finally{tex.destroy();for(const v of resources)v.destroy();}
        if(!views.some(v=>v.initial>0)||!views.some(v=>v.edgeMixed>0))throw Error("A8D_SEAT_MULTIVIEW_COVERAGE");
        reliefGrid.seatMultiView={views,pixels:views.length*w*h,remaining:views.reduce((a,v)=>a+v.remaining,0)};
        reliefGrid.frame={...reliefFrame,unresolvedControl:unresolvedFrame,neutralFrame};
        return {...rayGrid,directPixels,directBad,directMax,detailGrid,motifGrid,roundedGrid,reliefGrid,adapter:adapter.info?.architecture};
      }
    }finally{device.destroy()}
  })();
},{detailText:detail.text,motifText});
      console.log("STUDIO_A5B2_GPU_RAY_PASS",JSON.stringify(analyticRays));
      console.log("STUDIO_A7A_GPU_PARITY_PASS",JSON.stringify(analyticRays.detailGrid));
      console.log("STUDIO_A7B1_GPU_MOTIF_PASS",JSON.stringify(analyticRays.motifGrid));
      console.log("STUDIO_A8B3B1_GPU_ROUNDED_PASS",JSON.stringify(analyticRays.roundedGrid));
      console.log("STUDIO_A8C2B1_GPU_RELIEF_PASS",JSON.stringify(analyticRays.reliefGrid));
      console.log("STUDIO_A8C2B2A_GPU_FRAME_PASS",JSON.stringify(analyticRays.reliefGrid.frame));


      // Exercise exactly the same published module with a public synthetic
      // catalog entry. Only the data literal is changed, not rendering or WASM.
      const nativeReport=JSON.parse(await g1Save(g1Page,'#downloads button:text-is("report.json")'));
      const src={dataset_label:nativeReport.source.dataset_label,local_index:nativeReport.source.local_index,part:nativeReport.source.part,
        frame_id:nativeReport.frame_id,palette_index:nativeReport.palette_index,p_level:nativeReport.p_level,
        input_sha256:Object.fromEntries(["loft","selected_mcd","pck","tab","palette"].map(k=>[k,nativeReport.input_sha256[k]]))};
      const entry={label:"Синтетический контроль",revisionLabel:"Контроль",map:"CULTA00",tile:nativeReport.tile,
        datasets:["BLANKS","CULTIVAT","BARN"],tabBits:16,frameSlot:0,
        prototype:{schema:"fgm-agent-prototype/1",revision:"synthetic_r1",source:src,
          shapes:[{id:"plate",kind:"sphere",center:[8,8,6],radius:4,clip:1.5},
            {id:"panel",kind:"box",center:[8,8,12],half:[1,3,5]}]}};
      const module=await readFile(join(root,"r05-view.mjs"),"utf8");
      const pattern=/export const publishedPrototypes = [^\n]*;/;
      assert.match(module,pattern);
      await gallery.route("**/r05-view.mjs",route=>route.fulfill({status:200,contentType:"text/javascript; charset=utf-8",
        body:module.replace(pattern,()=> "export const publishedPrototypes = "+JSON.stringify([entry])+";")}));
      await gallery.reload();await waitLatest();
      await gallery.locator("#model-gallery details summary").click();await gallery.locator("#gallery-archive").check();
      await gallery.locator("#model-gallery details summary").click();
      await change(()=>gallery.locator("#gallery-select").selectOption("synthetic_r1"));
      assert.equal(await canvas.getAttribute("data-revision"),"synthetic_r1");
      const sourceIndependentFrame=await digestFrame();
      assert.equal(await gallery.locator("#gallery-micro").isDisabled(),true);
      assert.equal(await gallery.locator("#gallery-render-options").isVisible(),false);
      await gallery.locator("#gallery-directory").setInputFiles(g1Dir);
      await gallery.waitForFunction(()=>["READY","ERROR"].includes(document.querySelector("#gallery-status").dataset.state),null,{timeout:60000});
      assert.equal(await gallery.locator("#gallery-status").getAttribute("data-state"),"READY",await gallery.locator("#gallery-status").textContent());
      await gallery.waitForFunction(()=>!document.querySelector("#gallery-export").disabled);
      assert.equal(await gallery.locator("#gallery-compare").isEnabled(),true);
      await change(()=>gallery.locator("#gallery-compare").click());assert.equal(await canvas.getAttribute("data-mode"),"compare");
      await change(()=>gallery.locator("#gallery-3d").click());assert.equal(await canvas.getAttribute("data-mode"),"3d");
      assert.equal(await digestFrame(),sourceIndependentFrame,"loading observations must not change autonomous geometry preview");
      await gallery.locator("#model-gallery details summary").click();
      const candidate=JSON.parse(await g1Save(gallery,"#gallery-export"));
      assert.equal(candidate.format,"fgm-package/1");assert.equal(candidate.model.contributions.length,2);
      const altered=Buffer.from(pal);altered[4*774+17*3]^=1;
      await writeFile(join(g1Dir,"GEODATA/PALETTES.DAT"),altered);
      await gallery.locator("#gallery-directory").evaluate(input=>{input.value=""});
      await gallery.locator("#gallery-directory").setInputFiles(g1Dir);
      await gallery.waitForFunction(()=>document.querySelector("#gallery-status").dataset.state==="ERROR",null,{timeout:60000});
      assert.equal(await gallery.locator("#gallery-compare").isDisabled(),true);
      assert.equal(await gallery.locator("#gallery-export").isDisabled(),true);
      assert.equal(await canvas.isVisible(),true);
      console.log("STUDIO_R2_GALLERY_100X_LOCAL_SOURCE_PASS");
    }finally{await gallery.close()}
  }finally{await g1Page.close();await rm(g1Dir,{recursive:true,force:true})}
  // R4c: bounded, matched workload on the same Chromium and adapter.
  // This is a latency comparison of distinct implementations, not a proof
  // of equivalence or a required speed ratio. No changes to Studio UI.
  const timingPage=await network.context.newPage();
  try{
    await timingPage.goto(url);
    const timing=await timingPage.evaluate(async()=>{
      const {agentShapes,publishedPrototypes,renderMarsMicro,marsGpuCamera,marsMicroLevels,createMarsMicroGpu}=await import("/r05-view.mjs");
      const fit={shapes:agentShapes(publishedPrototypes[0].prototype)};
      const width=280,height=210,pan=[.09375,-.09375,1.6875],yaw=Math.PI/4,pitch=1.2;
      const canvas=document.createElement("canvas");
      canvas.width=width;canvas.height=height;
      Object.assign(canvas.style,{position:"fixed",top:"0",left:"0",width:width+"px",height:height+"px",
        minWidth:width+"px",maxWidth:width+"px",minHeight:height+"px",maxHeight:height+"px",padding:"0",border:"0",zIndex:"2147483647"});
      document.body.appendChild(canvas);
      let session;
      try{
        const initStart=performance.now();
        session=await createMarsMicroGpu(canvas,fit);
        const initMs=performance.now()-initStart;
        const rows=[];
        const cpuFrame=zoom=>{
          const start=performance.now(),frame=renderMarsMicro(null,fit,yaw,pitch,zoom,width,height,pan);
          const ms=performance.now()-start;
          // Consume the completed buffer outside the timing interval.
          let checksum=2166136261;
          for(const b of frame.data)checksum=Math.imul(checksum^b,16777619)>>>0;
          return {ms,levels:frame.levels,bytes:frame.data.byteLength,counts:frame.counts,checksum};
        };
        const gpuFrame=async zoom=>{
          const start=performance.now(),frame=await session.render({yaw,pitch,zoom,pan});
          return {...frame,wallMs:performance.now()-start};
        };
        const stats=a=>{const s=[...a].sort((a,b)=>a-b);return {samples:a,min:s[0],median:s[1],max:s[2]}};
        for(const zoom of [1,10,100]){
          const levels=marsMicroLevels(zoom),params=marsGpuCamera({yaw,pitch,zoom,pan,width,height});
          const warmCpu=cpuFrame(zoom),warmGpu=await gpuFrame(zoom),cpu=[],gpu=[],wall=[];
          for(let k=0;k<3;k++){
            // Alternate ordering to limit systematic scheduling bias.
            let c,g;
            if(k%2===0){c=cpuFrame(zoom);g=await gpuFrame(zoom)}
            else{g=await gpuFrame(zoom);c=cpuFrame(zoom)}
            if(c.levels!==levels||g.levels!==levels||c.bytes!==width*height*4||g.uniformBytes!==64||
              c.checksum!==warmCpu.checksum||JSON.stringify(c.counts)!==JSON.stringify(warmCpu.counts))
              throw Error("E_R4C_FRAME_CONTRACT "+JSON.stringify({zoom,c,g,warmCpu}));
            if(![c.ms,g.ms,g.wallMs].every(x=>Number.isFinite(x)&&x>0))
              throw Error("E_R4C_TIMING");
            cpu.push(c.ms);gpu.push(g.ms);wall.push(g.wallMs);
            // Yield after each completed frame pair, outside the measurements.
            await new Promise(resolve=>requestAnimationFrame(resolve));
          }
          if(warmCpu.levels!==levels||warmGpu.levels!==levels||params.byteLength!==64)throw Error("E_R4C_WARMUP");
          const cs=stats(cpu),gs=stats(gpu);
          rows.push({zoom,levels,cpu:cs,gpuQueue:gs,gpuWall:stats(wall),
            observedLatencyRatio:cs.median/gs.median,cpuCounts:warmCpu.counts,cpuChecksum:warmCpu.checksum,
            warmup:{cpuMs:warmCpu.ms,gpuMs:warmGpu.ms}});
        }
        return {width,height,yaw,pitch,pan,source:"none",adapter:session.adapter,initMs,rows};
      }finally{session?.dispose();canvas.remove()}
    });
    assert.equal(timing.rows.length,3);
    assert.deepEqual(timing.rows.map(r=>r.levels),[0,2,3]);
    assert.deepEqual(timing.rows.map(r=>r.cpu.samples.length),[3,3,3]);
    assert.equal(timing.rows[2].cpuCounts.micro,58800);
    console.log("STUDIO_R4C_MATCHED_LATENCY_PASS",JSON.stringify(timing));
  }finally{await timingPage.close()}

  // Direct R04 choice from a different floor: reproduce the disabled Source
  // button without changing the native placement verification contract.
  const floorDir=await mkdtemp(join(tmpdir(),"studio-source-type-floor-"));
  const floorPage=await network.context.newPage();
  try{
    await writeStudioUfoCatalogFixture(floorDir);
    // MAP stores top floor first; global MCD 3 = BARN, 2 = CULTIVAT.
    await writeFile(join(floorDir,"MAPS/CULTA00.MAP"),Buffer.from([1,1,2,0,0,0,3,0,0,0,2]));
    await floorPage.goto(url);
    await floorPage.locator("#directory").setInputFiles(floorDir);
    await floorPage.locator("#catalog-map option[value=CULTA00]").waitFor({state:"attached"});
    await floorPage.locator("#catalog-map").selectOption("CULTA00");
    await floorPage.waitForFunction(()=>document.querySelector("#source-page-status").textContent.includes("Z=0")&&
      !document.querySelector("#catalog-element").disabled);
    await floorPage.locator("#catalog-element").click();
    await floorPage.locator('#catalog-element-options [role="option"]').filter({hasText:/BARN/}).click();
    await floorPage.waitForFunction(()=>document.querySelector("#source-floor").value==="1"&&
      document.querySelector("#source-page-status").textContent.includes("Z=1")&&
      !document.querySelector("#run").disabled&&document.querySelector("#status").dataset.state==="READY");
    await floorPage.locator("#run").click();
    await floorPage.waitForFunction(()=>document.querySelector("#status").dataset.state==="COMPLETED");
    const result=JSON.parse(await floorPage.locator("#metrics").textContent());
    assert.deepEqual(result.tile,[0,0,1]);assert.equal(result.source.dataset_label,"BARN");
    await floorPage.locator("#gallery-link").click();
    await floorPage.waitForFunction(()=>!document.querySelector("#model-gallery").hidden);
    await floorPage.evaluate(()=>location.hash="#source");
    await floorPage.waitForFunction(()=>document.querySelector("#model-gallery").hidden);
    assert.deepEqual(JSON.parse(await floorPage.locator("#metrics").textContent()).tile,[0,0,1]);
    // A manually changed floor may block a representative, but must say why.
    await floorPage.locator("#source-floor").selectOption("0");
    await floorPage.waitForFunction(()=>document.querySelector("#source-page-status").textContent.includes("Z=0")&&
      document.querySelector("#status").dataset.state==="BLOCKED");
    assert.equal(await floorPage.locator("#run").isDisabled(),true);
    assert.match(await floorPage.locator("#status").textContent(),/Z=1/);
    await floorPage.locator("#catalog-element").click();
    await floorPage.locator('#catalog-element-options [role="option"]').filter({hasText:/CULTIVAT/}).click();
    await floorPage.waitForFunction(()=>!document.querySelector("#run").disabled&&document.querySelector("#status").dataset.state==="READY");
    await floorPage.locator("#run").click();
    await floorPage.waitForFunction(()=>document.querySelector("#status").dataset.state==="COMPLETED");
    assert.deepEqual(JSON.parse(await floorPage.locator("#metrics").textContent()).tile,[0,0,0]);
    console.log("STUDIO_SOURCE_TYPE_FLOOR_AND_GALLERY_ROUTE_PASS");
  }finally{await floorPage.close();await rm(floorDir,{recursive:true,force:true})}

  // Negative source identity: valid bytes are not enough when the binding is wrong.
  await page.locator("#sprite-dataset").fill("UNKNOWN");
  await page.locator("#run").click();
  await page.waitForFunction(()=>document.querySelector("#status").dataset.state==="ERROR",null,{timeout:10000});
  assert.match(await page.locator("#status").textContent(),/E_STUDIO_SPRITE_BINDING/);
  assert.equal(await page.locator("#downloads button").count(),0);
  // BLOCK P2-02: invalid repeated source selection must fail closed.
  await page.locator("#demo").click();
  await page.locator("#run").click();
  await waitState("COMPLETED");
  assert.equal(await page.locator("#downloads button").count(),4);
  await page.locator("#local-files").setInputFiles([
    {name:"duplicate.map",mimeType:"application/octet-stream",buffer:Buffer.from([1])},
    {name:"duplicate.map",mimeType:"application/octet-stream",buffer:Buffer.from([2])}
  ]);
  await waitState("ERROR");
  assert.match(await page.locator("#status").textContent(),/E_STUDIO_DUPLICATE_FILE/);
  await assertNoResult();
  assert.equal(await page.locator("#file-summary").textContent(),"Нет выбранных файлов");
  assert.equal(await page.locator("#map option").count(),1);
  console.log("STUDIO_S2A_DUPLICATE_SELECTION_PASS");

  // BLOCK P2-01: replace A by B while the real Worker has a step pending.
  await page.locator("#demo").click();
  await page.evaluate(()=>{window.__studioGateStep=true;window.__studioStepGated=false});
  await page.locator("#run").click();
  await page.waitForFunction(()=>window.__studioStepGated,null,{timeout:30000});
  await page.locator("#local-files").setInputFiles([
    {name:"replacement.map",mimeType:"application/octet-stream",buffer:Buffer.from([1,1,1,0,1,2,2])}
  ]);
  await waitState("READY");
  await assertNoResult();
  assert.match(await page.locator("#file-summary").textContent(),/1 выбранных файлов/);
  assert.equal(await page.locator("#run").isEnabled(),true);
  assert.equal(await page.locator("#cancel").isDisabled(),true);
  await page.evaluate(()=>{
    window.__studioGateStep=false;
    try {window.__studioReleaseStep?.()}catch{/* terminated Worker */}
  });
  await page.waitForTimeout(300);
  assert.match(await page.locator("#status").textContent(),/^READY/);
  await assertNoResult();
  console.log("STUDIO_S2A_SOURCE_RACE_PASS");

  // U0-V03: real R06 step held across source/object/mapblock navigation.
  await page.locator("#demo").click();
  await page.evaluate(()=>{window.__studioGateStep=true;window.__studioStepGated=false;window.__studioReleaseStep=null});
  await page.locator("#run").click();
  await page.waitForFunction(()=>window.__studioStepGated,null,{timeout:30000});
  assert.match(await page.locator("#status").textContent(),/^RUNNING/);
  const r06Binding=await page.locator("#file-summary").textContent();
  await workspace("object").click();
  await workspace("mapblock").click();
  assert.equal(await page.locator("#preview").isVisible(),false);
  await workspace("source").click();
  assert.equal(await page.locator("#preview").isVisible(),true);
  assert.match(await page.locator("#status").textContent(),/^RUNNING/);
  assert.equal(await page.locator("#file-summary").textContent(),r06Binding);
  assert.equal(await page.locator("#cancel").isDisabled(),false);
  assert.equal(await page.locator("#downloads button").count(),0);
  await page.evaluate(()=>{window.__studioGateStep=false;window.__studioReleaseStep?.()});
  await waitState("COMPLETED");
  assert.equal(JSON.parse(await page.locator("#metrics").textContent()).voxels_checked,6144);
  assert.equal(await page.locator("#downloads button").count(),4);
  assert.equal(await page.locator("#view-mode").inputValue(),"overlay");
  assert.equal(await page.locator("#preview").evaluate(c=>c===window.__studioU0OriginalPreview),true);
  console.log("STUDIO_D4_U0_PENDING_R06_NAV_PASS");

  // U0-V04: real File API replacement while Source is hidden; old run is stale.
  await page.locator("#demo").click();
  await page.evaluate(()=>{window.__studioGateStep=true;window.__studioStepGated=false;window.__studioReleaseStep=null});
  await page.locator("#run").click();
  await page.waitForFunction(()=>window.__studioStepGated,null,{timeout:30000});
  await workspace("mapblock").click();
  await page.locator("#local-files").setInputFiles([
    {name:"revision-switch.map",mimeType:"application/octet-stream",buffer:Buffer.from([1,1,1,0,1,2,2])}
  ]);
  await workspace("source").click();
  assert.match(await page.locator("#status").textContent(),/^READY/);
  await page.evaluate(()=>{window.__studioGateStep=false;try{window.__studioReleaseStep?.()}catch{/* terminated */}});
  await page.waitForTimeout(250);
  assert.match(await page.locator("#file-summary").textContent(),/1 выбранных файлов/);
  await assertNoResult();
  assert.match(await page.locator("#status").textContent(),/^READY/);
  console.log("STUDIO_D4_U0_HIDDEN_SOURCE_MUTATION_PASS");

  // A second adversarial branch: Cancel must prevent any stale result.
  await page.locator("#demo").click();
  await page.evaluate(()=>{window.__studioGateStep=true;window.__studioStepGated=false});
  await page.locator("#run").click();
  await page.waitForFunction(()=>window.__studioStepGated,null,{timeout:30000});
  await page.locator("#cancel").click();
  await waitState("CANCELLED");
  await page.evaluate(()=>{
    window.__studioGateStep=false;
    try {window.__studioReleaseStep?.()}catch{/* terminated Worker */}
  });
  await page.waitForTimeout(300);
  await assertNoResult();
  assert.match(await page.locator("#status").textContent(),/^CANCELLED/);
  console.log("STUDIO_S2A_CANCEL_STALE_PASS");

  // Changing RunSpec while displaying a completed model invalidates the pack.
  await page.locator("#demo").click();
  await page.locator("#run").click();
  await waitState("COMPLETED");
  assert.equal(await page.locator("#downloads button").count(),4);
  await page.locator("#tile-x").fill("1");
  await waitState("READY");
  await assertNoResult();
  console.log("STUDIO_S2A_PARAMETER_INVALIDATION_PASS");

  // A structurally invalid local PCK is rejected by the actual decoder.
  const damaged={...fixtures,pck:Buffer.from([0,42,0])};
  await page.locator("#local-files").setInputFiles(Object.entries(damaged).map(([name,buffer])=>
    ({name,mimeType:"application/octet-stream",buffer})));
  for(const id of ["map","loft","pck","tab","palette"])await page.locator("#"+id).selectOption(id);
  await page.locator("#dataset-lines").fill("BLANKS=blanks\nTERRAIN=terrain");
  await page.locator("#sprite-dataset").fill("TERRAIN");
  // Reset the nonzero X left by the previous parameter-invalidation regression.
  await page.locator("#tile-x").fill("0");
  await page.locator("#run").click();
  await waitState("ERROR");
  assert.match(await page.locator("#status").textContent(),/E_R04_FRAME_TERMINATOR/);
  await assertNoResult();
  console.log("STUDIO_S2A_INVALID_PCK_PASS");

  // Integrity check: mutate only an actual Worker finalize message in transit.
  await page.locator("#demo").click();
  await page.evaluate(()=>{window.__studioTamperProof=true});
  await page.locator("#run").click();
  await waitState("ERROR");
  assert.match(await page.locator("#status").textContent(),/E_STUDIO_PROOF/);
  await assertNoResult();
  await page.evaluate(()=>{window.__studioTamperProof=false});
  console.log("STUDIO_S2A_TAMPERED_PROOF_PASS");

  for(const [fault,code] of [["missing",/^E_STUDIO_VISUAL$/],["bytes",/^E_STUDIO_VISUAL_DIGEST$/],
    ["digest",/^E_STUDIO_VISUAL_DIGEST$/]]){
    await page.locator("#demo").click();
    await page.evaluate(value=>{window.__studioVisualFault=value},fault);
    await page.locator("#run").click();
    await waitState("ERROR");
    assert.match((await page.locator("#status").textContent()).split(" · ")[1],code);
    await assertNoResult();
    assert.equal(await pixelsWithColor(green),0);
  }
  console.log("STUDIO_S2B_VISUAL_INTEGRITY_PASS");


  // Whole-object UI uses the real packaged Worker and the same C++20 builder.
  await page.reload();
  await page.locator("#whole-demo").click();
  await page.waitForFunction(()=>!document.querySelector("#whole-run").disabled,null,{timeout:20000});
  // U0-V03/whole: keep the native whole Worker pending across task tabs.
  await page.evaluate(()=>{window.__studioGateStep=true;window.__studioStepGated=false;window.__studioReleaseStep=null});
  await page.locator("#whole-run").click();
  await page.waitForFunction(()=>window.__studioStepGated,null,{timeout:30000});
  await workspace("object").click();
  assert.equal(await page.locator("#studio-workspace-placeholder").isVisible(),true);
  assert.match(await page.locator("#studio-workspace-description").textContent(),/RUNNING/);
  await workspace("mapblock").click();
  await workspace("source").click();
  await workspace("object").click();
  assert.match(await page.locator("#whole-status").textContent(),/^RUNNING/);
  assert.equal(await page.locator("#whole-downloads button").count(),0);
  await page.evaluate(()=>{window.__studioGateStep=false;window.__studioReleaseStep?.()});
  await page.waitForFunction(()=>["COMPLETED","ERROR"].includes(document.querySelector("#whole-status").dataset.state),null,{timeout:60000});
  assert.match(await page.locator("#whole-status").textContent(),/^COMPLETED/);
  console.log("STUDIO_D4_U0_PENDING_WHOLE_NAV_PASS");
  const whole=JSON.parse(await page.locator("#whole-metrics").textContent());
  assert.equal(whole.cells,4);
  assert.equal(whole.occupied,8);
  assert.equal(whole.checked_centers,24576);
  assert.equal(whole.reran_b1,false);
  assert.equal(whole.rederived_r03,false);
  assert.equal(await page.locator("#whole-downloads button").count(),5);
  assert.equal(await page.locator("#whole-preview").isVisible(),true);

  await workspace('object').click();
  assert.equal(await page.locator('#whole-preview').isVisible(),true);
  await workspace('mapblock').click();
  assert.equal(await page.locator('#whole-preview').isVisible(),false);
  assert.equal(await page.locator('#mapblock-inspector').isVisible(),true);
  assert.equal(await page.locator('#studio-workspace-placeholder').isVisible(),false);
  await workspace('object').click();
  assert.equal(await page.locator('#whole-preview').isVisible(),true);
  await workspace('source').click();
  assert.equal(await page.locator('#preview').isVisible(),true);
  assert.equal(await page.locator('#whole-status').getAttribute('data-state'),'COMPLETED');
  console.log("STUDIO_D4_U0_WHOLE_HIDE_SHOW_PASS");

  // U0-V02: the same verified model and owner canvas survive viewport resize.
  const wholeProofBefore=await page.locator("#whole-metrics").textContent();
  await page.locator("#whole-preview").evaluate(c=>{window.__studioU0WholeCanvas=c});
  await page.setViewportSize({width:390,height:844});
  assert.deepEqual(await page.evaluate(()=>[document.documentElement.scrollWidth,document.documentElement.clientWidth]),[390,390]);
  await workspace("map").click();
  await workspace("object").click();
  await page.setViewportSize({width:1280,height:900});
  assert.equal(await page.locator("#whole-metrics").textContent(),wholeProofBefore);
  assert.equal(await page.locator("#whole-preview").evaluate(c=>c===window.__studioU0WholeCanvas),true);
  assert.equal(await page.locator("#whole-preview").isVisible(),true);
  console.log("STUDIO_D4_U0_WHOLE_RESIZE_RETURN_PASS");

  await page.locator("#whole-cell").selectOption("0");
  await page.locator("#whole-z").fill("3");
  assert.match(await page.locator("#whole-slice").textContent(),/#/);
  console.log("STUDIO_WHOLE_UI_BROWSER_PASS");

  // Real local File API path, two adjacent cells, externally supplied SHA values
  // in reverse JSON field order. Shared boundary must yield ten exterior faces.
  const hashLocal=buffer=>createHash("sha256").update(buffer).digest("hex");
  const kinds=["floor","west_wall","north_wall","object"];
  const inputFiles=[];
  const receipt={schema:"fgm-regenerator/verified-membership-input-v1",
    status:"verified_explicit_membership",instance:"local_pair",prototype:"synthetic",
    provenance:{kind:"synthetic-test"},anchor_xyz:[0,0,0],cell_bindings:[]};
  for(let i=0;i<2;i++){
    const rows=kinds.map(()=>Array.from({length:24},()=>Array(16).fill(0)));
    rows[3][1][2]=i===0?1:32768;
    const loft={schema:"fgm-regenerator/loft-terrain-v1",voxel_dimensions_xyz:[16,16,24],
      terrain_only:true,tile:{xyz:[i,0,0],record_index:i},part_rows:rows,
      sources:kinds.map(part=>part==="object"
        ? {part,source_index:2,present:true,dataset_label:"SYNTH",local_index:1,loft_ids:Array(12).fill(0)}
        : {part,source_index:0,present:false})};
    receipt.cell_bindings.push({xyz:[i,0,0],local_xyz:[i,0,0],
      part:"object",dataset:"SYNTH",record:1,map_record:i});
    const bytes=Buffer.from(JSON.stringify(loft));
    inputFiles.push({name:"loft-"+i+".json",mimeType:"application/json",buffer:bytes});
  }
  const receiptBytes=Buffer.from(JSON.stringify(receipt));
  await page.locator("#whole-files").setInputFiles([
    {name:"receipt.json",mimeType:"application/json",buffer:receiptBytes},...inputFiles]);
  await page.waitForFunction(()=>document.querySelector("#whole-status").dataset.state==="READY"&&
    !document.querySelector("#whole-run").disabled,null,{timeout:60000});
  await page.locator("#whole-expected").fill(JSON.stringify({
    lofts:inputFiles.map(f=>hashLocal(f.buffer)),receipt:hashLocal(receiptBytes)}));
  await page.locator("#whole-run").click();
  await page.waitForFunction(()=>["COMPLETED","ERROR"].includes(document.querySelector("#whole-status").dataset.state),null,{timeout:60000});
  assert.match(await page.locator("#whole-status").textContent(),/^COMPLETED/);
  const localWhole=JSON.parse(await page.locator("#whole-metrics").textContent());
  assert.equal(localWhole.cells,2);
  assert.equal(localWhole.occupied,2);
  const downloading=page.waitForEvent("download");
  await page.locator("#whole-downloads button").filter({hasText:"preview.obj"}).click();
  const downloaded=await downloading;
  assert.equal(downloaded.suggestedFilename(),"preview.obj");
  const obj=await readFile(await downloaded.path(),"utf8");
  assert.equal(obj.split(/\r?\n/).filter(line=>line.startsWith("f ")).length,10);
  console.log("STUDIO_WHOLE_LOCAL_FILE_API_PASS");


  // P2-01: every invalid selection must fail before the first File.arrayBuffer().
  // The test resets the global instrumentation before each attempted import;
  // no engine or File API read is permitted in these negative cases.
  const tiny=Buffer.from("{}");
  const upload=(name,buffer=tiny)=>({name,mimeType:"application/json",buffer});
  const assertRejectedBeforeRead=async (files,error,label)=>{
    await page.evaluate(()=>{window.__studioFileReadCalls=[]});
    await page.locator("#whole-files").setInputFiles(files);
    await page.waitForFunction(()=>document.querySelector("#whole-status").dataset.state==="ERROR",
      null,{timeout:10000});
    assert.match(await page.locator("#whole-status").textContent(),new RegExp(error));
    assert.deepEqual(await page.evaluate(()=>window.__studioFileReadCalls),[],
      label+": invalid files must never reach File.arrayBuffer()");
    assert.equal(await page.locator("#whole-run").isDisabled(),true,label);
    assert.equal(await page.locator("#whole-downloads button").count(),0,label);
    assert.equal(await page.locator("#whole-preview").isVisible(),false,label);
    assert.equal(await page.locator("#whole-expected").inputValue(),"",label);
  };
  await assertRejectedBeforeRead([
    upload("receipt.json",Buffer.alloc(65537)),upload("loft-0.json"),upload("loft-1.json")
  ],"E_WHOLE_LIMIT","one file exceeds 64 KiB");
  await assertRejectedBeforeRead([
    upload("receipt.json",Buffer.alloc(65536)),
    ...Array.from({length:4},(_,i)=>upload("loft-"+i+".json",Buffer.alloc(65536)))
  ],"E_WHOLE_LIMIT","aggregate exceeds 256 KiB");
  await assertRejectedBeforeRead([
    upload("receipt.json"),
    ...Array.from({length:9},(_,i)=>upload("loft-"+i+".json"))
  ],"E_WHOLE_FILES","more than 8 LOFT files");
  await assertRejectedBeforeRead([
    upload("receipt.json"),upload("loft-0.json"),upload("loft-2.json")
  ],"E_WHOLE_FILES","missing LOFT index");
  await assertRejectedBeforeRead([
    upload("receipt.json"),upload("loft-0.json"),upload("loft-0.json")
  ],"E_WHOLE_DUPLICATE","duplicate name");
  console.log("STUDIO_WHOLE_PREFLIGHT_NO_READ_PASS");

  // Invalid imports intentionally clear the active selection. Restore a valid
  // synthetic source before exercising the independent expected-SHA failure.
  await page.locator("#whole-demo").click();
  await page.waitForFunction(()=>!document.querySelector("#whole-run").disabled);
  // Wrong operator-provided SHA must fail closed without publishing stale data.
  await page.locator("#whole-expected").fill(JSON.stringify({
    receipt:"0".repeat(64),lofts:Array(4).fill("0".repeat(64))}));
  await workspace("object").click();
  await page.locator("#whole-run").click();
  await page.waitForFunction(()=>document.querySelector("#whole-status").dataset.state==="ERROR",null,{timeout:10000});
  assert.match(await page.locator("#whole-status").textContent(),/E_WHOLE_DIGEST/);
  assert.equal(await page.locator("#studio-workspace-placeholder").isVisible(),true);
  assert.match(await page.locator("#studio-workspace-description").textContent(),/ERROR.*E_WHOLE_DIGEST/);
  console.log("STUDIO_D4_U0_WHOLE_TERMINAL_STATUS_SYNC_PASS");
  await workspace("source").click();
  assert.equal(await page.locator("#whole-downloads button").count(),0);
  console.log("STUDIO_WHOLE_BAD_SHA_PASS");
  // An atomic C++ step can only be stopped by Worker termination.
  await page.locator("#whole-demo").click();
  await page.waitForFunction(()=>!document.querySelector("#whole-run").disabled);
  await page.evaluate(()=>{window.__studioGateStep=true;window.__studioStepGated=false});
  await page.locator("#whole-run").click();
  await page.waitForFunction(()=>window.__studioStepGated,null,{timeout:30000});
  await page.locator("#whole-cancel").click();
  assert.match(await page.locator("#whole-status").textContent(),/^CANCELLED/);
  await page.evaluate(()=>{
    window.__studioGateStep=false;
    try{window.__studioReleaseStep?.()}catch{/* terminated */}
  });
  await page.waitForTimeout(250);
  assert.equal(await page.locator("#whole-downloads button").count(),0);
  console.log("STUDIO_WHOLE_CANCEL_STALE_PASS");

  // U0-V04/whole: change the actual local whole input while hidden and gated.
  await page.locator("#whole-demo").click();
  await page.waitForFunction(()=>!document.querySelector("#whole-run").disabled);
  await page.evaluate(()=>{window.__studioGateStep=true;window.__studioStepGated=false;window.__studioReleaseStep=null});
  await page.locator("#whole-run").click();
  await page.waitForFunction(()=>window.__studioStepGated,null,{timeout:30000});
  await workspace("mapblock").click();
  await page.locator("#whole-files").setInputFiles([
    {name:"invalid-only.json",mimeType:"application/json",buffer:Buffer.from("{}")}
  ]);
  await page.waitForFunction(()=>document.querySelector("#whole-status").dataset.state==="ERROR");
  await workspace("object").click();
  await page.evaluate(()=>{window.__studioGateStep=false;try{window.__studioReleaseStep?.()}catch{/* terminated */}});
  await page.waitForTimeout(250);
  assert.equal(await page.locator("#whole-downloads button").count(),0);
  assert.equal(await page.locator("#whole-preview").isVisible(),false);
  assert.equal(await page.locator("#whole-view-receipt").textContent(),"");
  assert.match(await page.locator("#studio-workspace-description").textContent(),/ERROR/);
  console.log("STUDIO_D4_U0_HIDDEN_WHOLE_MUTATION_PASS");
  await workspace("source").click();

  // Switching to the previous single-cell workflow while whole step is pending
  // must invalidate and terminate the original Worker (not leak stale output).
  await page.locator("#whole-demo").click();
  await page.waitForFunction(()=>!document.querySelector("#whole-run").disabled);
  await page.evaluate(()=>{window.__studioGateStep=true;window.__studioStepGated=false});
  await page.locator("#whole-run").click();
  await page.waitForFunction(()=>window.__studioStepGated,null,{timeout:30000});
  await page.locator("#demo").click();
  assert.equal(await page.locator("#whole-downloads button").count(),0);
  await page.evaluate(()=>{
    window.__studioGateStep=false;
    try{window.__studioReleaseStep?.()}catch{/* terminated */}
  });
  await page.waitForTimeout(200);
  assert.equal(await page.locator("#whole-downloads button").count(),0);
  assert.equal(await page.locator("#whole-preview").isVisible(),false);
  console.log("STUDIO_WHOLE_SOURCE_SWITCH_PASS");

  // The pre-existing single-cell R05/R06 path remains intact.
  await page.locator("#demo").click();
  await page.locator("#run").click();
  await waitState("COMPLETED");
  assert.equal(JSON.parse(await page.locator("#metrics").textContent()).voxels_checked,6144);
  console.log("STUDIO_WHOLE_SINGLE_FALLBACK_PASS");

  // U0-V06: destroy the *real* WebGPU device during a MapBlock tab visit.
  await page.locator("#whole-demo").click();
  await page.waitForFunction(()=>!document.querySelector("#whole-run").disabled);
  await page.locator("#whole-run").click();
  await page.waitForFunction(()=>["COMPLETED","ERROR"].includes(document.querySelector("#whole-status").dataset.state),null,{timeout:60000});
  assert.match(await page.locator("#whole-status").textContent(),/^COMPLETED/);
  const beforeGpuLoss=await page.locator("#whole-metrics").textContent();
  assert.equal(await page.evaluate(()=>Boolean(window.__studioU0Device)),true,"GPU test requires real RendererSession device");
  await workspace("source").click();
  await page.locator("#u5-view-choice").selectOption("compare");
  await page.waitForFunction(()=>document.querySelector("#u5-compare-status").textContent.includes("WHOLE_FRAME_READY"),null,{timeout:60000});
  assert.match(await page.locator("#u5-compare-status").textContent(),/UNBOUND_DIAGNOSTIC · NOT_PIXEL_COMPARABLE/);
  assert.match(await page.locator("#u5-source-capability").textContent(),/R05_READY/);
  assert.equal(await page.locator("#u5-source-pane").isVisible(),true);
  assert.equal(await page.locator("#u5-whole-pane").isVisible(),true);
  const successfulFrames=await page.evaluate(()=>window.__u5WholeEvents.filter(e=>e.state==="WHOLE_FRAME_READY").length);
  await workspace("mapblock").click();
  await page.evaluate(async()=>{window.__studioU0Device.destroy();await window.__studioU0Device.lost});
  await page.waitForFunction(()=>window.__u5WholeEvents.some(e=>e.state==="WHOLE_FRAME_UNAVAILABLE"),null,{timeout:30000});
  assert.equal(await page.evaluate(()=>window.__u5WholeEvents.filter(e=>e.state==="WHOLE_FRAME_READY").length),successfulFrames,
    "passive loss cannot invoke hidden background redraw");
  await workspace("object").click();
  const alpha=await page.locator("#whole-preview").evaluate(c=>{
    const bytes=c.getContext("2d").getImageData(0,0,c.width,c.height).data;
    let nontransparent=0;
    for(let i=3;i<bytes.length;i+=4)if(bytes[i])nontransparent++;
    return nontransparent;
  });
  assert.equal(alpha,0,"lost GPU republished an old visible frame");
  assert.equal(await page.locator("#whole-metrics").textContent(),beforeGpuLoss,
    "GPU loss must not invalidate independently verified C++/WASM model");
  await workspace("source").click();
  await page.locator("#u5-view-choice").selectOption("compare");
  assert.match(await page.locator("#u5-compare-status").textContent(),/WHOLE_FRAME_UNAVAILABLE/);
  assert.match(await page.locator("#u5-source-capability").textContent(),/R05_READY/);
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
  assert.equal(await page.locator("#u5-whole-pane").isVisible(),true);
  await page.setViewportSize({width:1280,height:900});
  await page.locator("#u5-view-choice").focus();
  assert.equal(await page.evaluate(()=>document.activeElement?.id),"u5-view-choice");
  assert.equal(await page.locator("#whole-metrics").textContent(),beforeGpuLoss);
  console.log("STUDIO_D4_U0_GPU_LOSS_RETURN_PASS");
  console.log("STUDIO_D4_U5_COMPARE_PASSIVE_GPU_LOSS_NATIVE_WASM_PASS");
  // Keep the following catalogue tests on a clean GPU/session.
  await page.reload();

  if(process.argv.includes("--catalog")) {
    await page.reload();
    assert.equal(await page.locator("#catalog-map").count(),1,"папка игры должна открывать каталог");
    assert.equal(await page.locator("#manual-bindings").getAttribute("open"),null);
    const rootDir=await mkdtemp(join(tmpdir(),"studio-ufo-"));
    try {
      await writeStudioUfoCatalogFixture(rootDir);
      const mapMenu=page.locator("#catalog-map"), elementMenu=page.locator("#catalog-element");
      const pick=async()=>{
        await page.locator("#directory").setInputFiles(rootDir);
        await mapMenu.locator("option[value=CULTA00]").waitFor({state:"attached"});
      };
      await pick();
      assert.equal(await mapMenu.locator("option").count(),6);
      assert.equal(await mapMenu.locator("option[value=INTICON]").count(),0);
      assert.equal(await page.locator("#run").isDisabled(),true);
      await mapMenu.selectOption("MAP3");
      assert.match(await page.locator("#catalog-summary").textContent(),/неизвест/i);
      await mapMenu.selectOption("FOREST00");
      assert.match(await page.locator("#catalog-summary").textContent(),/не хватает/i);
      await mapMenu.selectOption("CULTA02");
      await waitState("ERROR");
      assert.match(await page.locator("#status").textContent(),/E_R02_MAP_LENGTH/);
      const before=await page.evaluate(()=>window.__studioReads);
      await mapMenu.selectOption("CULTA00");
      await page.waitForFunction(()=>!document.querySelector("#catalog-element").disabled);
      assert.equal(await elementMenu.getAttribute("role"),"combobox");
      assert.equal(await elementMenu.getAttribute("aria-expanded"),"false");
      await elementMenu.click();
      assert.equal(await elementMenu.getAttribute("aria-expanded"),"true");
      const item=dataset=>page.locator('#catalog-element-options [role="option"]')
        .filter({hasText:new RegExp(dataset+" №")}).first();
      const rgb=async (row,x)=>row.locator("canvas").evaluate((canvas,x)=>{
        const v=canvas.getContext("2d").getImageData(x,0,1,1).data;
        return Array.from(v);
      },x);
      await page.waitForFunction(()=>{
        const rows=[...document.querySelectorAll('#catalog-element-options [role="option"]')];
        return rows.length>=4 && rows.every(r=>!r.querySelector("canvas").hidden);
      },null,{timeout:30000});
      assert.deepEqual(await rgb(item("BLANKS"),5),[0,0,252,255]);
      assert.deepEqual(await rgb(item("CULTIVAT"),10),[0,252,0,255]);
      const fullDoor=page.locator('#catalog-element-options [role="option"]')
        .filter({hasText:/Дверь/}).filter({hasNotText:/правая половина/}).first();
      assert.deepEqual(await rgb(fullDoor,5),[252,0,0,255]);
      assert.deepEqual(await rgb(fullDoor,20),[252,0,0,255]);
      const rightDoor=page.locator('#catalog-element-options [role="option"]')
        .filter({hasText:/Дверь.*правая половина/}).first();
      assert.deepEqual(await rgb(rightDoor,5),[0,0,0,0]);
      assert.deepEqual(await rgb(rightDoor,20),[252,0,0,255]);
      console.log("STUDIO_R04_THUMB_PRESELECT_PIXELS_PASS");
      assert.equal(await elementMenu.evaluate(el=>el.value),"");
      await elementMenu.press("End");
      assert.ok(await elementMenu.getAttribute("aria-activedescendant"));
      await elementMenu.press("Home");
      await elementMenu.press("Escape");
      assert.equal(await elementMenu.getAttribute("aria-expanded"),"false");
      assert.equal(await elementMenu.evaluate(el=>el.value),"");
      await elementMenu.press("ArrowDown");
      await elementMenu.press("Enter");
      assert.notEqual(await elementMenu.evaluate(el=>el.value),"");
      assert.equal(await elementMenu.getAttribute("aria-expanded"),"false");
      assert.equal(await page.locator("#catalog-element-icon").isVisible(),true);
      await elementMenu.click();
      const door=page.locator('#catalog-element-options [role="option"]').filter({hasText:/Дверь/}).first();
      await door.waitFor({state:"visible"});
      const key=await door.getAttribute("data-index");
      await door.click();
      await page.locator("#run").click();
      await waitState("COMPLETED");
      metrics=JSON.parse(await page.locator("#metrics").textContent());
      assert.equal(metrics.source.dataset_label,"BARN");
      assert.equal(metrics.source.local_index,0);
      assert.equal(metrics.occupied,18);
      const reads=await page.evaluate(()=>window.__studioReads);
      for(const file of ["CULTA00.MAP","BARN.MCD"]) {
        const path=Object.keys(reads).find(path=>path.endsWith("/"+file));
        assert.ok(path);
        assert.equal(reads[path]-(before[path]??0),1);
      }
      assert.equal(Object.keys(reads).some(path=>path.includes("/GEOGRAPH/")),false);

      // D4-U1 SourcePartRef is the true R02 placement, not the type's first tile.
      const grid=page.locator("#source-grid button[data-source-part-ref]");
      await page.waitForFunction(()=>document.querySelectorAll(
        "#source-grid button[data-source-part-ref]").length>=4);
      assert.equal(await page.locator("#source-placement-panel").isVisible(),true);
      assert.equal(await page.locator("#source-floor").inputValue(),"0");
      const digestLabel=await page.locator("#source-page-status").textContent();
      assert.match(digestLabel,/SHA-256 [0-9a-f]{12}/);
      const firstPlacement=grid.first();
      const bound=await firstPlacement.evaluate(b=>({
        ref:b.dataset.sourcePartRef,x:Number(b.dataset.x),y:Number(b.dataset.y)
      }));
      await firstPlacement.click();
      assert.equal(await firstPlacement.getAttribute("aria-pressed"),"true");
      assert.equal(await firstPlacement.evaluate(el=>document.activeElement===el),true);
      assert.match(await page.locator("#source-placement-status").textContent(),/R02.*семантический объект/);
      assert.equal(await page.locator("#run").isDisabled(),false);
      await page.locator("#run").click();
      await waitState("COMPLETED");
      const placementResult=JSON.parse(await page.locator("#metrics").textContent());
      assert.deepEqual(placementResult.tile,[bound.x,bound.y,0]);
      assert.match(await page.locator("#source-placement-status").textContent(),new RegExp(bound.ref.slice(0,12)));
      await page.locator('#studio-workspaces [data-workspace="object"]').click();
      await page.locator('#studio-workspaces [data-workspace="source"]').click();
      assert.equal(await page.locator("#source-grid button[aria-pressed=true]").count(),1);
      assert.deepEqual(JSON.parse(await page.locator("#metrics").textContent()).tile,
        [bound.x,bound.y,0]);
      await grid.first().focus();
      await grid.first().press("End");
      assert.equal(await grid.last().evaluate(el=>document.activeElement===el),true);
      await grid.last().press("Home");
      assert.equal(await grid.first().evaluate(el=>document.activeElement===el),true);
      await grid.first().press("ArrowDown");
      assert.equal(await page.locator("#source-grid").isVisible(),true);
      console.log("STUDIO_D4_U1_SOURCE_GRID_R02_R06_PASS");



      // Adversarial U1 regression against the REAL packaged R02/R04/R06 WASM.
      // 3×11×2 tiles, four present parts each = 132 placements per floor.
      const u1Dir=await mkdtemp(join(tmpdir(),"studio-u1-floors-"));
      try{
        await writeStudioUfoCatalogFixture(u1Dir);
        const multi=Buffer.alloc(3+3*11*2*4,1);
        multi[0]=3;multi[1]=11;multi[2]=2;
        await writeFile(join(u1Dir,"MAPS/CULTA00.MAP"),multi);
        await page.locator("#directory").setInputFiles(u1Dir);
        await mapMenu.locator("option[value=CULTA00]").waitFor({state:"attached"});
        await mapMenu.selectOption("CULTA00");
        const pageLabel=page.locator("#source-page-status");
        await page.waitForFunction(()=>document.querySelectorAll(
          "#source-grid button[data-source-part-ref]").length===128 &&
          document.querySelector("#source-page-status").textContent.includes("Z=0"),
          null,{timeout:60000});
        assert.match(await pageLabel.textContent(),/132 частей/);
        const u1Grid=page.locator("#source-grid button[data-source-part-ref]");
        const sourceInfo=button=>button.evaluate(b=>({
          ref:b.dataset.sourcePartRef,x:Number(b.dataset.x),y:Number(b.dataset.y),
          part:b.dataset.part
        }));
        const a=await sourceInfo(u1Grid.first());
        await u1Grid.first().click();
        await page.locator("#run").click();await waitState("COMPLETED");
        const ma=JSON.parse(await page.locator("#metrics").textContent());
        assert.deepEqual(ma.tile,[a.x,a.y,0]);
        assert.equal(ma.sourcePartRef,a.ref);
        const b=await sourceInfo(u1Grid.nth(4));
        assert.equal(a.part,b.part);
        await u1Grid.nth(4).click();
        await page.locator("#run").click();await waitState("COMPLETED");
        const mb=JSON.parse(await page.locator("#metrics").textContent());
        assert.deepEqual(mb.tile,[b.x,b.y,0]);
        assert.equal(mb.sourcePartRef,b.ref);
        assert.notEqual(ma.sourcePartRef,mb.sourcePartRef);
        assert.deepEqual(ma.source,mb.source,"same original MCD type in two real MAP tiles");

        // D4-U2: same MCD type, two distinct true R02 occurrences, one
        // proposal-only semantic hypothesis. All UI tested in packaged Chromium.
        const workspaceU2=name=>page.locator('#studio-workspaces [data-workspace="'+name+'"]');
        await workspaceU2("object").click();
        assert.match(await page.locator("#object-draft-state").textContent(),/NO_DRAFT/);
        assert.match(await page.locator("#object-selected-part").textContent(),new RegExp(b.ref.slice(0,16)));
        await page.locator("#object-name").fill("Проверяемый объект");
        await page.locator("#object-create").click();
        assert.match(await page.locator("#object-draft-state").textContent(),/DRAFT/);
        assert.equal(await page.locator("#object-hypotheses").inputValue(),"h1");
        await page.locator("#object-add").click();
        assert.equal(await page.locator("#object-members button").count(),1);
        await workspaceU2("source").click();
        assert.deepEqual(JSON.parse(await page.locator("#metrics").textContent()).tile,[b.x,b.y,0],
          "navigation does not destroy valid native R06 result");
        await u1Grid.first().click();
        await workspaceU2("object").click();
        await page.locator("#object-add").click();
        assert.equal(await page.locator("#object-members button").count(),2);
        await page.locator("#object-add").click();
        assert.match(await page.locator("#object-action-status").textContent(),/E_U2_DUPLICATE/);
        assert.equal(await page.locator("#object-members button").count(),2);
        await page.locator("#object-name").fill("Вторая гипотеза");
        await page.locator("#object-create").click();
        assert.equal(await page.locator("#object-hypotheses").inputValue(),"h2");
        await page.locator("#object-add").click();
        assert.match(await page.locator("#object-action-status").textContent(),/E_U2_MEMBER_CONFLICT/);
        assert.equal(await page.locator("#object-members button").count(),0);
        await page.locator("#object-hypotheses").selectOption("h1");
        // Retain a real old h1 DOM control before legitimate P: h1 -> h2 transfer.
        await page.evaluate(ref=>{
          window.__studioU2OldRemove=[...document.querySelectorAll(
            '#object-members button[data-source-part-ref]')]
            .find(button=>button.dataset.sourcePartRef===ref);
        },a.ref);
        assert.equal(await page.evaluate(()=>window.__studioU2OldRemove.isConnected),true);
        await page.locator('#object-members button[data-source-part-ref="'+a.ref+'"]').click();
        assert.equal(await page.locator("#object-members button").count(),1);
        await page.locator("#object-hypotheses").selectOption("h2");
        await page.locator("#object-add").click();
        assert.equal(await page.locator("#object-members button").count(),1);
        assert.equal(await page.evaluate(()=>window.__studioU2OldRemove.isConnected),false);
        const beforeOldAction=await page.locator("#object-action-status").textContent();
        await page.evaluate(()=>window.__studioU2OldRemove.click());
        assert.equal(await page.locator("#object-members button").count(),1,
          "stale h1 click must not unassign PartRef from its new h2 owner");
        assert.equal(await page.locator("#object-action-status").textContent(),beforeOldAction,
          "stale detached event must not claim an APPLIED intent");
        await page.locator("#object-name").fill("Новая подпись");
        await page.locator("#object-rename").click();
        assert.match(await page.locator("#object-hypotheses").textContent(),/Новая подпись/);
        // The R04 type picker legitimately clears SourcePartRef, disabling Add.
        // Unassigning the last h1 member must still leave an enabled focus target.
        await workspaceU2("source").click();
        await elementMenu.click();
        await page.locator('#catalog-element-options [role="option"]').first().click();
        await workspaceU2("object").click();
        assert.match(await page.locator("#object-selected-part").textContent(),/не выбрана/);
        assert.equal(await page.locator("#object-add").isDisabled(),true);
        await page.locator("#object-hypotheses").selectOption("h1");
        await page.locator("#object-members button").first().focus();
        await page.locator("#object-members button").first().press("Enter");
        assert.equal(await page.locator("#object-members button").count(),0);
        assert.equal(await page.locator("#object-hypotheses").evaluate(el=>
          document.activeElement===el && !el.disabled),true,
          "removing with disabled Add must focus an enabled hypothesis control");
        // Restore the exact native part, not an ordinal on a possibly
        // different floor after automatic representative-floor navigation.
        await workspaceU2("source").click();
        if(await page.locator("#source-floor").inputValue()!=="0")
          await page.locator("#source-floor").selectOption("0");
        const originalPart=page.locator('#source-grid button[data-source-part-ref="'+b.ref+'"]');
        await originalPart.waitFor({state:"visible"});
        assert.equal(await page.locator("#source-floor").inputValue(),"0");
        await originalPart.click();
        await workspaceU2("object").click();
        assert.equal(await page.locator("#object-add").isDisabled(),false);
        await page.locator("#object-add").click();
        assert.equal(await page.locator("#object-members button").count(),1);
        await page.locator("#object-hypotheses").selectOption("h2");
        console.log("STUDIO_D4_U2_STALE_OWNER_AND_KEYBOARD_FOCUS_PASS");
        const downloadPromise=page.waitForEvent("download");
        await page.locator("#object-export").click();
        const draftDownload=await downloadPromise;
        const draftJSON=JSON.parse(await readFile(await draftDownload.path(),"utf8"));
        assert.equal(draftJSON.schema,"fgmp-studio-object-hypotheses-draft/1");
        assert.equal(draftJSON.mapId,"CULTA00");
        assert.match(draftJSON.sourceDigest,/^[0-9a-f]{64}$/);
        assert.equal(draftJSON.hypotheses.length,2);
        assert.deepEqual(draftJSON.hypotheses.map(h=>h.members.map(m=>m.sourcePartRef)),[[b.ref],[a.ref]]);
        assert.equal(draftJSON.hypotheses[0].members[0].record,
          draftJSON.hypotheses[1].members[0].record);
        assert.ok(draftJSON.intents.some(e=>e.op==="assign"&&e.outcome==="REJECTED"&&
          e.code==="E_U2_MEMBER_CONFLICT"));
        assert.ok(draftJSON.conflicts.some(c=>c.code==="E_U2_DUPLICATE"));
        assert.equal(draftJSON.intents.filter(i=>
          i.op==="unassign"&&i.sourcePartRef===a.ref&&i.outcome==="APPLIED").length,1,
          "detached h1 control must not add a second successful unassign intent");
        assert.equal(JSON.stringify(draftJSON).includes("indices_hex"),false);
        assert.equal(JSON.stringify(draftJSON).includes("palette_rgb8"),false);
        assert.equal(JSON.stringify(draftJSON).includes("lofts"),false);
        // Native keyboard activation, deletion and typed intent accounting.
        await page.locator("#object-delete").focus();
        await page.locator("#object-delete").press("Enter");
        assert.equal(await page.locator("#object-hypotheses").inputValue(),"h1");
        assert.equal(await page.locator("#object-hypotheses option").count(),2);
        assert.equal(await page.locator("#object-members button").count(),1);
        const deletedExport=page.waitForEvent("download");
        await page.locator("#object-export").click();
        const deletedReceipt=JSON.parse(await readFile(await (await deletedExport).path(),"utf8"));
        assert.equal(deletedReceipt.hypotheses.length,1);
        assert.ok(deletedReceipt.intents.some(i=>i.op==="delete"&&i.hypothesisId==="h2"&&i.outcome==="APPLIED"));
        await page.setViewportSize({width:390,height:844});
        assert.deepEqual(await page.evaluate(()=>[
          document.documentElement.scrollWidth,document.documentElement.clientWidth]),[390,390]);
        await page.setViewportSize({width:1280,height:900});
        console.log("STUDIO_D4_U2_MEMBERSHIP_CONFLICTS_EXPORT_PASS");
        await workspaceU2("source").click();



        // Gate only the genuine catalog-placements message, never fabricate a reply.
        await page.evaluate(()=>{
          window.__studioStaleButton=document.querySelector("#source-grid button");
          window.__studioGatePlacements=true;window.__studioPlacementsGated=false;
          window.__studioReleasePlacements=null;
        });
        await page.locator("#source-floor").selectOption("1");
        await page.waitForFunction(()=>window.__studioPlacementsGated,null,{timeout:60000});
        await page.evaluate(()=>window.__studioStaleButton.click()); // detached old closure
        assert.equal(await u1Grid.count(),0,"old floor is retired during native pending");
        assert.equal(await page.locator("#run").isDisabled(),true);
        await assertNoResult();
        await workspaceU2("object").click();
        assert.equal(await page.locator("#object-add").isDisabled(),true,
          "U2 cannot assign stale selection while real native R02 page is pending");
        assert.equal(await page.locator("#object-members button").count(),1);
        await workspaceU2("source").click();
        await page.evaluate(()=>{
          window.__studioGatePlacements=false;window.__studioReleasePlacements();
        });
        await page.waitForFunction(()=>document.querySelector("#source-page-status")
          .textContent.includes("Z=1") &&
          document.querySelectorAll("#source-grid button").length===128,
          null,{timeout:60000});
        assert.equal(await page.locator("#source-floor").inputValue(),"1");
        const upstairs=u1Grid.first();
        const upstairsInfo=await sourceInfo(upstairs);
        await upstairs.focus();
        await upstairs.press("Space");
        assert.equal(await upstairs.getAttribute("aria-pressed"),"true");
        assert.equal(await upstairs.evaluate(el=>document.activeElement===el),true);
        await page.locator("#run").click();await waitState("COMPLETED");
        const mz=JSON.parse(await page.locator("#metrics").textContent());
        assert.deepEqual(mz.tile,[upstairsInfo.x,upstairsInfo.y,1]);
        assert.equal(mz.sourcePartRef,upstairsInfo.ref);
        assert.notEqual(mz.sourcePartRef,a.ref);
        await workspaceU2("object").click();
        await page.locator("#object-add").focus();
        await page.locator("#object-add").press("Enter");
        assert.equal(await page.locator("#object-members button").count(),2);
        assert.match(await page.locator("#object-members").textContent(),
          new RegExp(upstairsInfo.ref.slice(0,16)));
        console.log("STUDIO_D4_U2_PENDING_NATIVE_GUARD_AND_KEYBOARD_DELETE_PASS");
        await workspaceU2("source").click();

        await page.locator("#source-next").focus();
        await page.locator("#source-next").press("Enter");
        await page.waitForFunction(()=>document.querySelector("#source-page-status")
          .textContent.includes("129–132"),null,{timeout:60000});
        assert.equal(await u1Grid.count(),4);
        assert.equal(await page.locator("#source-next").isDisabled(),true);
        assert.equal(await page.locator("#source-prev").evaluate(el=>document.activeElement===el),true,
          "disabled last-page Next transfers keyboard focus to enabled Prev");
        await u1Grid.first().focus();await u1Grid.first().press("End");
        assert.equal(await u1Grid.last().evaluate(el=>document.activeElement===el),true);
        await u1Grid.last().press("Home");
        assert.equal(await u1Grid.first().evaluate(el=>document.activeElement===el),true);
        await u1Grid.first().press("ArrowDown");
        assert.equal(await u1Grid.nth(1).evaluate(el=>document.activeElement===el),true);
        await u1Grid.nth(1).press("Enter");
        assert.equal(await u1Grid.nth(1).getAttribute("aria-pressed"),"true");
        await page.locator("#source-prev").focus();
        await page.locator("#source-prev").press("Enter");
        await page.waitForFunction(()=>document.querySelector("#source-page-status")
          .textContent.includes("1–128"),null,{timeout:60000});
        assert.equal(await u1Grid.count(),128);
        assert.equal(await page.locator("#source-next").evaluate(el=>document.activeElement===el),true,
          "disabled first-page Prev transfers keyboard focus to enabled Next");

        // Fail the actual native digest check; no obsolete grid or R06 can survive.
        await page.evaluate(()=>{window.__studioBadPlacementDigest=true});
        await page.locator("#source-floor").selectOption("0");
        await page.waitForFunction(()=>document.querySelector("#source-page-status")
          .textContent.includes("E_STUDIO_PLACEMENTS_DIGEST"),null,{timeout:60000});
        assert.equal(await u1Grid.count(),0);
        assert.equal(await page.locator("#run").isDisabled(),true);
        await assertNoResult();
        await page.evaluate(()=>{window.__studioBadPlacementDigest=false});

        // Rapid 0→1→0 flips: release a request on an obsolete terminated Worker.
        await page.locator("#source-floor").selectOption("1");
        await page.waitForFunction(()=>document.querySelector("#source-page-status")
          .textContent.includes("Z=1"),null,{timeout:60000});
        await page.evaluate(()=>{
          window.__studioGatePlacements=true;window.__studioPlacementsGated=false;
          window.__studioReleasePlacements=null;
        });
        await page.locator("#source-floor").selectOption("0");
        await page.waitForFunction(()=>window.__studioPlacementsGated,null,{timeout:60000});
        await page.evaluate(()=>{window.__studioGatePlacements=false});
        await page.locator("#source-floor").selectOption("1");
        await page.waitForFunction(()=>document.querySelector("#source-page-status")
          .textContent.includes("Z=1"),null,{timeout:60000});
        await page.evaluate(()=>{
          try{window.__studioReleasePlacements?.()}catch{/* worker terminated */}
        });
        assert.equal(await page.locator("#source-floor").inputValue(),"1");
        assert.equal(await u1Grid.count(),128);

        // P2-D4-U1-02: picking a real R04 type while floor R02 is gated
        // must re-issue the exact current page, not strand the Source workspace.
        await page.locator("#source-floor").selectOption("0");
        await page.waitForFunction(()=>document.querySelector("#source-page-status")
          .textContent.includes("Z=0"),null,{timeout:60000});
        await page.evaluate(()=>{
          window.__studioGatePlacements=true;window.__studioPlacementsGated=false;
          window.__studioReleasePlacements=null;
        });
        await page.locator("#source-floor").selectOption("1");
        await page.waitForFunction(()=>window.__studioPlacementsGated,null,{timeout:60000});
        await page.evaluate(()=>{window.__studioGatePlacements=false});
        await elementMenu.click();
        const previousType=await elementMenu.evaluate(el=>el.value);
        const differentType=page.locator('#catalog-element-options [role="option"]').last();
        await differentType.waitFor({state:"visible"});
        await differentType.click(); // cancels old page Worker through invalidateRun()
        assert.notEqual(await elementMenu.evaluate(el=>el.value),previousType);
        await page.waitForFunction(()=>document.querySelector("#source-page-status")
          .textContent.includes("Z=1") &&
          document.querySelectorAll("#source-grid button").length===128,
          null,{timeout:60000});
        await page.evaluate(()=>{
          try{window.__studioReleasePlacements?.()}catch{/* stale terminated Worker */}
        });
        assert.equal(await page.locator("#source-floor").inputValue(),"1");
        assert.equal(await u1Grid.count(),128);
        assert.equal(await page.locator('#source-grid button[aria-pressed="true"]').count(),0);
        assert.match(await page.locator("#source-placement-status").textContent(),/размещение не выбрано/);
        await assertNoResult();
        const afterRecovery=await sourceInfo(u1Grid.nth(4));
        await u1Grid.nth(4).click();
        await page.locator("#run").click();await waitState("COMPLETED");
        const recoveryReport=JSON.parse(await page.locator("#metrics").textContent());
        assert.deepEqual(recoveryReport.tile,[afterRecovery.x,afterRecovery.y,1]);
        assert.equal(recoveryReport.sourcePartRef,afterRecovery.ref);
        console.log("STUDIO_D4_U1_R04_DURING_FLOOR_LOAD_RECOVERY_PASS");
        await page.setViewportSize({width:390,height:844});
        assert.deepEqual(await page.evaluate(()=>[
          document.documentElement.scrollWidth,document.documentElement.clientWidth]),[390,390]);
        await u1Grid.first().focus();await u1Grid.first().press("Enter");
        assert.equal(await u1Grid.first().getAttribute("aria-pressed"),"true");
        await page.setViewportSize({width:1280,height:900});
        console.log("STUDIO_D4_U1_FLOOR_PAGE_RACE_AND_IDENTITY_PASS");
      }catch(error){
        console.error("STUDIO_D4_U1_PRIMARY_FAILURE",error);
        throw error;
      }finally{
        // Cleanup may start from Object after a failed assertion. Restore
        // Source explicitly instead of masking the primary failure with a
        // timeout on its hidden catalog control.
        try{
          await workspace("source").click();
          await pick();await mapMenu.selectOption("CULTA00");
          await page.waitForFunction(()=>!document.querySelector("#catalog-element").disabled,
            null,{timeout:60000});
        }finally{await rm(u1Dir,{recursive:true,force:true})}
      }


      // Single-floor paged MAP: there is no floor-change escape hatch if R04
      // cancels page 129–132. The same page must return via real native WASM.
      const oneFloorDir=await mkdtemp(join(tmpdir(),"studio-u1-onefloor-"));
      try {
        await writeStudioUfoCatalogFixture(oneFloorDir);
        const tiles=Buffer.alloc(3+3*11*4,1);
        tiles[0]=3;tiles[1]=11;tiles[2]=1;
        await writeFile(join(oneFloorDir,"MAPS/CULTA00.MAP"),tiles);
        await page.locator("#directory").setInputFiles(oneFloorDir);
        assert.match(await page.locator("#object-draft-state").textContent(),/STALE_SOURCE/);
        assert.equal(await page.locator("#object-add").isDisabled(),true);
        await mapMenu.locator("option[value=CULTA00]").waitFor({state:"attached"});
        await mapMenu.selectOption("CULTA00");
        await page.waitForFunction(()=>document.querySelector("#source-page-status")
          .textContent.includes("132 частей") &&
          document.querySelectorAll("#source-grid button").length===128,
          null,{timeout:60000});
        assert.match(await page.locator("#object-draft-state").textContent(),/STALE_SOURCE/);
        await page.locator('#studio-workspaces [data-workspace="object"]').click();
        await page.locator("#object-reset").click();
        assert.match(await page.locator("#object-draft-state").textContent(),/DRAFT/);
        assert.equal(await page.locator("#object-hypotheses").locator("option").count(),1);
        await page.locator('#studio-workspaces [data-workspace="source"]').click();
        const onlyFloorGrid=page.locator("#source-grid button[data-source-part-ref]");
        await page.evaluate(()=>{
          window.__studioGatePlacements=true;window.__studioPlacementsGated=false;
          window.__studioReleasePlacements=null;
        });
        await page.locator("#source-next").click();
        await page.waitForFunction(()=>window.__studioPlacementsGated,null,{timeout:60000});
        await page.evaluate(()=>{window.__studioGatePlacements=false});
        await elementMenu.click();
        const typeOnPendingPage=page.locator('#catalog-element-options [role="option"]').last();
        await typeOnPendingPage.waitFor({state:"visible"});
        await typeOnPendingPage.click();
        await page.waitForFunction(()=>document.querySelector("#source-page-status")
          .textContent.includes("129–132") &&
          document.querySelectorAll("#source-grid button").length===4,
          null,{timeout:60000});
        await page.evaluate(()=>{
          try{window.__studioReleasePlacements?.()}catch{/* old Worker terminated */}
        });
        assert.equal(await page.locator("#source-floor").locator("option").count(),1);
        assert.equal(await onlyFloorGrid.count(),4);
        const finalPart=await onlyFloorGrid.first().evaluate(el=>({
          ref:el.dataset.sourcePartRef,
          tile:[Number(el.dataset.x),Number(el.dataset.y),0]
        }));
        await onlyFloorGrid.first().press("Enter");
        assert.equal(await page.locator("#run").isDisabled(),false);
        await page.locator("#run").click();await waitState("COMPLETED");
        const finalReport=JSON.parse(await page.locator("#metrics").textContent());
        assert.deepEqual(finalReport.tile,finalPart.tile);
        assert.equal(finalReport.sourcePartRef,finalPart.ref);
        console.log("STUDIO_D4_U1_SINGLE_FLOOR_R04_PAGE_RECOVERY_PASS");
      } finally {
        await pick();await mapMenu.selectOption("CULTA00");
        await page.waitForFunction(()=>!document.querySelector("#catalog-element").disabled,
          null,{timeout:60000});
        await rm(oneFloorDir,{recursive:true,force:true});
      }

      await page.evaluate(()=>{window.__studioGateCatalog=true});
      await mapMenu.selectOption("CULTA01");
      await page.waitForFunction(()=>window.__studioReleaseCatalog!==null);
      await pick();
      await assertNoResult();
      assert.equal(await page.locator("#run").isDisabled(),true);
      await page.evaluate(()=>{
        window.__studioGateCatalog=false;
        try {window.__studioReleaseCatalog?.()} catch {/* terminated Worker */}
      });
      await mapMenu.selectOption("CULTA00");
      await elementMenu.click();
      const doorAfter=page.locator('#catalog-element-options [role="option"]').filter({hasText:/Дверь/}).first();
      await doorAfter.waitFor({state:"visible"});
      assert.equal(await doorAfter.getAttribute("data-index"),key);
      await elementMenu.press("Escape");
      console.log("STUDIO_UFO_CATALOG_BROWSER_PASS");

      // With a fresh selected map, gate a real thumbnail worker before its R04 action.
      await mapMenu.selectOption("CULTA00");
      await page.waitForFunction(()=>!document.querySelector("#catalog-element").disabled);
      await page.evaluate(()=>{window.__studioGateThumb=true;window.__studioThumbGated=false;});
      await elementMenu.click();
      await page.waitForFunction(()=>window.__studioThumbGated,null,{timeout:30000});
      await mapMenu.selectOption("CULTA01");
      assert.equal(await elementMenu.isDisabled(),true);
      assert.equal(await page.locator("#catalog-element-options").isVisible(),false);
      await page.evaluate(()=>{
        window.__studioGateThumb=false;
        try{window.__studioReleaseThumb?.()}catch{/* stale Worker terminated */}
      });
      await page.waitForFunction(()=>!document.querySelector("#catalog-element").disabled,
        null,{timeout:30000});
      assert.equal(await elementMenu.evaluate(el=>el.value),"");
      assert.equal(await elementMenu.getAttribute("aria-expanded"),"false");
      assert.equal(await page.locator("#catalog-element-icon").isVisible(),false);
      console.log("STUDIO_R04_THUMB_STALE_MAP_PASS");

      // U0-V03/R04: genuine pending PCK/TAB sprite decode across task tabs.
      await mapMenu.selectOption("CULTA00");
      await page.waitForFunction(()=>!document.querySelector("#catalog-element").disabled);
      await page.evaluate(()=>{window.__studioGateThumb=true;window.__studioThumbGated=false;window.__studioReleaseThumb=null});
      await elementMenu.click();
      await page.waitForFunction(()=>window.__studioThumbGated,null,{timeout:30000});
      const originalMap=await mapMenu.inputValue();
      await workspace("object").click();
      await workspace("mapblock").click();
      await workspace("source").click();
      assert.equal(await mapMenu.inputValue(),originalMap);
      assert.equal(await elementMenu.evaluate(el=>el.value),"");
      // The proven existing picker closes on document pointerdown outside it.
      // Task-navigation is such a pointerdown: closing is expected, not R04
      // source invalidation. Reopen the real list to display cached/pending sprites.
      assert.equal(await elementMenu.getAttribute("aria-expanded"),"false");
      await elementMenu.click();
      assert.equal(await elementMenu.getAttribute("aria-expanded"),"true");
      await page.evaluate(()=>{window.__studioGateThumb=false;window.__studioReleaseThumb?.()});
      await page.waitForFunction(()=>{
        const rows=[...document.querySelectorAll('#catalog-element-options [role="option"]')];
        return rows.length>=4 && rows.every(r=>!r.querySelector("canvas").hidden);
      },null,{timeout:30000});
      assert.deepEqual(await rgb(item("CULTIVAT"),10),[0,252,0,255]);
      await elementMenu.press("Escape");
      assert.equal(await elementMenu.evaluate(el=>el.value),"");
      console.log("STUDIO_D4_U0_PENDING_R04_NAV_PASS");

      // D4-U3, SCOPE-R1: real synthetic MAP files using canonical WASM R02.
      // These are not spoofed Worker responses or private original UFO bytes.
      const makeU3Map=(w,h,z,fill=4)=>{
        const bytes=Buffer.alloc(3+4*w*h*z);
        bytes[0]=h;bytes[1]=w;bytes[2]=z;
        for(let tile=0;tile<w*h*z;tile++)
          for(let part=0;part<fill;part++)
            bytes[3+4*tile+part]=[2,3,1,2][part]; // Four nonzero slots; valid MCD indices 0..3.
        return bytes;
      };
      await writeFile(join(rootDir,"MAPS","CULTA10.MAP"),makeU3Map(20,20,2));
      await writeFile(join(rootDir,"MAPS","CULTA11.MAP"),makeU3Map(10,10,1,2));
      await writeFile(join(rootDir,"MAPS","CULTA12.MAP"),makeU3Map(5,5,1));
      await writeFile(join(rootDir,"MAPS","CULTA13.MAP"),makeU3Map(10,10,1,0));
      await writeFile(join(rootDir,"MAPS","CULTA14.MAP"),makeU3Map(10,10,1,2));
      const vlMap=makeU3Map(10,10,2,2);
      for(let i=0;i<100;i++)vlMap[3+4*i+1]=0;
      await writeFile(join(rootDir,"MAPS","CULTA15.MAP"),vlMap);
      await mkdir(join(rootDir,"ROUTES"),{recursive:true});
      await writeFile(join(rootDir,"ROUTES","CULTA10.RMP"),Buffer.from([1,2,3]));
      // One selected source never reads RMP raw bytes; this is presence-only.
      await page.locator("#directory").setInputFiles(rootDir);
      await mapMenu.locator('option[value="CULTA10"]').waitFor({state:"attached"});
      await workspace("mapblock").click();
      const library=page.locator("#mapblock-library");
      const blockFloor=page.locator("#mapblock-floor");
      const blockCells=page.locator("#mapblock-grid .mapblock-cell");
      assert.equal(await library.locator('option[value="MAP3"]').count(),1);
      assert.equal(await library.locator('option[value="CULTA10"]').count(),1);
      assert.equal(await blockFloor.isDisabled(),true);
      assert.match(await page.locator("#mapblock-status").textContent(),/NO_SOURCE/);
      await library.selectOption("MAP3");
      assert.match(await page.locator("#catalog-summary").textContent(),/неизвест/i);
      assert.match(await page.locator("#mapblock-status").textContent(),/PROFILE_UNKNOWN/);
      assert.equal(await blockFloor.isDisabled(),true);
      await library.selectOption("FOREST00");
      assert.match(await page.locator("#mapblock-status").textContent(),/INCOMPLETE/);
      await library.selectOption("CULTA02");
      await page.waitForFunction(()=>document.querySelector("#mapblock-status")
        .textContent.includes("E_R02_MAP_LENGTH"),null,{timeout:30000});
      assert.equal(await blockCells.count(),0,"corrupt MAP must not display a previous block");
      await library.selectOption("CULTA10");
      await page.waitForFunction(()=>!document.querySelector("#mapblock-floor").disabled ||
        document.querySelector("#status").dataset.state==="ERROR",null,{timeout:30000});
      await page.waitForTimeout(1200);
      const u3Debug=await page.evaluate(()=>({
        source:document.querySelector("#catalog-summary").textContent,
        state:document.querySelector("#status").textContent,
        block:document.querySelector("#mapblock-status").textContent,
        map:document.querySelector("#catalog-map").value,
        floor:document.querySelector("#mapblock-floor").value,
        active:document.querySelector('body').dataset.workspace,
        library:document.querySelector("#mapblock-library").value,
        cells:document.querySelector("#mapblock-grid").children.length
      }));
      console.log("STUDIO_D4_U3_DIAGNOSTIC",JSON.stringify(u3Debug));
      assert.match(u3Debug.block,/^SOURCE_LAYOUT_2D/,
        "native full-floor failure details: "+JSON.stringify(u3Debug));
      assert.match(await page.locator("#mapblock-status").textContent(),/20×20×2/);
      assert.match(await page.locator("#mapblock-status").textContent(),/1600/);
      assert.equal(await blockCells.count(),400);
      assert.equal(await blockFloor.locator("option").count(),2);
      assert.match(await page.locator("#mapblock-route").textContent(),/ROUTE_FILE_PRESENT_UNPARSED/);
      assert.equal(await page.locator("#mapblock-parts button").count(),4);
      const part0=await page.locator("#mapblock-parts button").first()
        .getAttribute("data-source-part-ref");
      assert.match(part0,/^[a-f0-9]{64}\/\d+-[0-3]$/);
      assert.equal(await blockCells.first().getAttribute("aria-pressed"),"true");
      await blockCells.first().focus();
      await blockCells.first().press("ArrowRight");
      assert.equal(await blockCells.nth(1).evaluate(el=>document.activeElement===el),true);
      await blockCells.nth(1).press("Enter");
      assert.equal(await blockCells.nth(1).getAttribute("aria-pressed"),"true");
      assert.match(await page.locator("#mapblock-selected").textContent(),/клетка \(1,0,0\)/);
      const last=blockCells.last();
      await last.click();
      assert.match(await page.locator("#mapblock-selected").textContent(),/клетка \(19,19,0\)/);
      assert.equal(await page.locator("#mapblock-parts button").count(),4);
      console.log("STUDIO_D4_U3_NATIVE_20X20_2D_LAYOUT_PASS");
      const beforeFloor1=await page.evaluate(()=>window.__studioU3PlacementCalls.length);
      await blockFloor.selectOption("1");
      await page.waitForFunction(()=>document.querySelector("#mapblock-status")
        .textContent.startsWith("SOURCE_LAYOUT_2D") &&
        document.querySelector("#mapblock-floor").value==="1",null,{timeout:60000});
      assert.equal(await blockCells.count(),400);
      assert.equal(await page.locator("#mapblock-parts button").count(),4);
      const part1=await page.locator("#mapblock-parts button").first().getAttribute("data-source-part-ref");
      assert.notEqual(part1,part0);
      const pages=await page.evaluate(start=>window.__studioU3PlacementCalls.slice(start),beforeFloor1);
      assert.deepEqual(pages.filter(p=>p.map==="CULTA10"&&p.floor===1).map(p=>p.offset),
        Array.from({length:13},(_,i)=>128*i));
      assert.ok(pages.every(p=>p.map==="CULTA10"&&p.floor===1&&p.digest?.length===64));
      assert.match(await page.locator("#mapblock-status").textContent(),/1600/);
      console.log("STUDIO_D4_U3_NATIVE_1600_PARTS_13_PAGES_PASS");
      // Regression P2-D4-U3-01: select a genuine MAP part on the *last*
      // R02 page of Z=1. The U3→Source bridge must re-read that page with
      // native WASM, not reuse U3's candidate object as selectedPlacement.
      await blockCells.last().click();
      await page.locator("#mapblock-parts button").first().click();
      const u3TargetRef=await page.locator("#mapblock-parts button").first()
        .getAttribute("data-source-part-ref");
      assert.ok((await page.locator("#mapblock-selected").textContent()).includes("клетка (19,19,1)"));
      const beforeBridge=await page.evaluate(()=>window.__studioU3PlacementCalls.length);
      await page.locator("#mapblock-open-source").click();
      await page.waitForFunction(ref=>{
        const native=document.querySelector('#source-grid button[data-source-part-ref="'+ref+'"]');
        return document.body.dataset.workspace==="source" &&
          document.querySelector("#source-floor").value==="1" &&
          document.querySelector("#source-page-status").textContent.includes("1537") &&
          native?.getAttribute("aria-pressed")==="true";
      },u3TargetRef,{timeout:60000});
      assert.equal(await page.locator("#source-floor").inputValue(),"1");
      assert.match(await page.locator("#source-placement-status").textContent(),
        new RegExp(u3TargetRef.slice(0,20)));
      assert.equal(await page.locator("#run").isEnabled(),true);
      assert.deepEqual((await page.evaluate(n=>window.__studioU3PlacementCalls.slice(n),beforeBridge))
        .filter(p=>p.map==="CULTA10"&&p.floor===1).map(p=>p.offset),[1536]);
      assert.equal(await page.locator("#source-grid button[aria-pressed=true]").count(),1);
      await page.locator("#run").click();await waitState("COMPLETED");
      const bridgeR06=JSON.parse(await page.locator("#metrics").textContent());
      assert.equal(bridgeR06.sourcePartRef,u3TargetRef);
      assert.deepEqual(bridgeR06.tile,[19,19,1]);
      assert.equal(bridgeR06.part,"floor");
      await workspace("mapblock").click();
      assert.equal(await blockFloor.inputValue(),"1");
      assert.equal(await blockCells.count(),400);
      console.log("STUDIO_D4_U3_LAST_PAGE_SOURCE_R06_TRANSFER_PASS");
      await blockCells.first().click();
      const oldCell=await blockCells.first().evaluate(el=>{
        window.__studioU3DetachedCell=el;return el.dataset.x+","+el.dataset.y;
      });
      assert.equal(oldCell,"0,0");
      await page.evaluate(()=>{
        window.__studioGatePlacements=true;window.__studioPlacementsGated=false;
      });
      await blockFloor.selectOption("0");
      await page.waitForFunction(()=>window.__studioPlacementsGated,null,{timeout:60000});
      assert.equal(await blockCells.count(),0,"U3 retires prior floor synchronously");
      await page.evaluate(()=>{window.__studioGatePlacements=false;});
      await library.selectOption("CULTA11");
      await page.waitForFunction(()=>document.querySelector("#mapblock-status")
        .textContent.startsWith("SOURCE_LAYOUT_2D")&&
        document.querySelector("#mapblock-status").textContent.includes("10×10×1"),
        null,{timeout:60000});
      await page.evaluate(()=>{
        window.__studioU3DetachedCell.click();
        try{window.__studioReleasePlacements?.()}catch{/* old worker terminated */}
      });
      assert.equal(await blockCells.count(),100);
      assert.match(await page.locator("#mapblock-status").textContent(),/200/);
      assert.equal(await blockFloor.locator("option").count(),1);
      assert.match(await page.locator("#mapblock-route").textContent(),/ROUTE_FILE_NOT_FOUND/);
      assert.equal(await page.locator("#mapblock-parts button").count(),2);
      console.log("STUDIO_D4_U3_NATIVE_10X10_STALE_WORKER_PASS");
      // VL1 source image: real native R02/R04/R05, not a reconstruction command.
      await library.selectOption("CULTA15");
      await page.waitForFunction(()=>document.querySelector("#mapblock-status").textContent.startsWith("SOURCE_LAYOUT_2D")&&
        document.querySelector("#mapblock-status").textContent.includes("10×10×2"),null,{timeout:60000});
      const showVL=page.locator("#mapblock-show-visual"),vlStatus=page.locator("#mapblock-visual-status");
      const vlCanvas=page.locator("#mapblock-visual");
      const beforeVL=await page.evaluate(()=>window.__studioVL1Calls.length);
      const waitVL=()=>page.waitForFunction(()=>document.querySelector("#mapblock-visual-status").textContent.startsWith("VL1_READY"),null,{timeout:60000});
      await showVL.click();await waitVL();
      assert.match(await vlStatus.textContent(),/200 частей/);
      assert.equal(await vlCanvas.isVisible(),true);
      assert.deepEqual(await vlCanvas.evaluate(c=>[c.width,c.height]),[320,184]);
      const pixel=async(x,y)=>vlCanvas.evaluate((c,[x,y])=>Array.from(c.getContext("2d").getImageData(x,y,1,1).data),[x,y]);
      // Independent pixel coordinates: minX=-144, anchor(0,0,0)=(0,0).
      assert.deepEqual(await pixel(149,0),[252,0,0,255]);
      assert.deepEqual(await pixel(154,0),[0,252,0,255]);
      assert.deepEqual(await pixel(144,0),[0,0,0,0]);
      const vlCalls=await page.evaluate(n=>window.__studioVL1Calls.slice(n),beforeVL);
      assert.equal(vlCalls.filter(x=>x==="catalog-visual-page").length,7);
      assert.ok(!vlCalls.includes("start")&&!vlCalls.includes("step"));
      await page.locator("#mapblock-visual-minus").click();
      assert.equal(await page.locator("#mapblock-visual-zoom").textContent(),"1×");
      await vlCanvas.click({position:{x:149.5,y:0.5}});
      assert.match(await page.locator("#mapblock-selected").textContent(),/клетка \(0,0,0\).*BARN/);
      const selectedVL=await page.locator("#mapblock-parts button[aria-pressed=true]").getAttribute("data-source-part-ref");
      await page.locator("#mapblock-open-source").click();
      await page.waitForFunction(ref=>document.body.dataset.workspace==="source"&&
        document.querySelector('#source-grid button[data-source-part-ref="'+ref+'"]')?.getAttribute("aria-pressed")==="true",selectedVL,{timeout:60000});
      await workspace("mapblock").click();
      await blockFloor.selectOption("1");
      await page.waitForFunction(()=>document.querySelector("#mapblock-status").textContent.startsWith("SOURCE_LAYOUT_2D")&&
        document.querySelector("#mapblock-status").textContent.includes("Z=1"),null,{timeout:60000});
      await showVL.click();await waitVL();
      assert.match(await vlStatus.textContent(),/100 частей/);
      assert.deepEqual(await pixel(149,0),[0,0,0,0]);
      assert.deepEqual(await pixel(154,0),[0,252,0,255]);
      // Retire actual visual Worker during an outstanding native page request.
      await page.evaluate(()=>{window.__studioVL1Gate=true;window.__studioVL1Gated=false});
      await showVL.click();
      await page.waitForFunction(()=>window.__studioVL1Gated,null,{timeout:60000});
      await blockFloor.selectOption("0");
      await page.evaluate(()=>{window.__studioVL1Gate=false;try{window.__studioVL1Release?.()}catch{}});
      await page.waitForFunction(()=>document.querySelector("#mapblock-status").textContent.startsWith("SOURCE_LAYOUT_2D")&&
        document.querySelector("#mapblock-status").textContent.includes("Z=0"),null,{timeout:60000});
      assert.equal(await vlCanvas.isVisible(),false);
      assert.equal(await page.locator("#mapblock-show-visual").isEnabled(),true);
      console.log("STUDIO_VL1_ACTUAL_WASM_SOURCE_PIXELS_PICK_FLOOR_STALE_PASS");

      // VL2.2: actual local source reconstruction, not analytic fixture geometry.
      const vl2Button=page.locator("#mapblock-reconstruct"),vl2Status=page.locator("#mapblock-reconstructed-status");
      const vl2Canvas=page.locator("#mapblock-reconstructed");
      const beforeVL2=await page.evaluate(()=>window.__studioVL1Calls.length);
      await vl2Button.click();
      await page.waitForFunction(()=>/^(VL2_READY|VL2_ERROR)/.test(document.querySelector("#mapblock-reconstructed-status").textContent),null,{timeout:60000});
      assert.match(await vl2Status.textContent(),/^VL2_READY · 8 частей/);
      assert.equal(await vl2Canvas.isVisible(),true);
      const callsVL2=await page.evaluate(n=>window.__studioVL1Calls.slice(n),beforeVL2);
      assert.equal(callsVL2.filter(a=>a==="start").length,8);
      assert.equal(callsVL2.filter(a=>a==="finalize").length,8);
      const imageVL2=()=>vl2Canvas.evaluate(async c=>{
        const rgba=c.getContext("2d").getImageData(0,0,c.width,c.height).data;
        const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",rgba))).map(x=>x.toString(16).padStart(2,"0")).join("");
        let visible=0;for(let i=0;i<rgba.length;i+=4)if(rgba[i]!==16||rgba[i+1]!==27||rgba[i+2]!==43)visible++;
        return {hash,visible,frame:Number(c.dataset.frame)};
      });
      const firstVL2=await imageVL2();assert.ok(firstVL2.visible>50);
      await vl2Canvas.scrollIntoViewIfNeeded();
      const boundsVL2=await vl2Canvas.boundingBox();
      await page.mouse.move(boundsVL2.x+boundsVL2.width/2,boundsVL2.y+boundsVL2.height/2);
      await page.mouse.down();await page.mouse.move(boundsVL2.x+boundsVL2.width/2+45,boundsVL2.y+boundsVL2.height/2+20,{steps:4});await page.mouse.up();
      await page.waitForFunction(n=>Number(document.querySelector("#mapblock-reconstructed").dataset.frame)>n,firstVL2.frame,{timeout:60000});
      const orbitVL2=await imageVL2();assert.notEqual(orbitVL2.hash,firstVL2.hash);
      await page.locator("#mapblock-reconstructed-plus").click();
      await page.waitForFunction(n=>Number(document.querySelector("#mapblock-reconstructed").dataset.frame)>n,orbitVL2.frame,{timeout:60000});
      const zoomVL2=await imageVL2();assert.notEqual(zoomVL2.hash,orbitVL2.hash);
      const optionsVL2=page.locator("#mapblock-reconstructed-part option:not([disabled])");
      assert.ok(await optionsVL2.count()>1);
      const valueVL2=await optionsVL2.nth(1).getAttribute("value");
      assert.ok(valueVL2.startsWith("sp-"));
      await page.locator("#mapblock-reconstructed-part").selectOption(valueVL2);
      await page.waitForFunction(n=>Number(document.querySelector("#mapblock-reconstructed").dataset.frame)>n,zoomVL2.frame,{timeout:60000});
      await blockFloor.selectOption("1");
      assert.equal(await vl2Canvas.isVisible(),false);
      await page.waitForFunction(()=>document.querySelector("#mapblock-status").textContent.startsWith("SOURCE_LAYOUT_2D")&&
        document.querySelector("#mapblock-status").textContent.includes("Z=1"),null,{timeout:60000});
      console.log("STUDIO_VL2_ACTUAL_R06_CLUSTER_ORBIT_ZOOM_PASS",JSON.stringify({firstVL2,orbitVL2,zoomVL2}));


      await library.selectOption("CULTA12");
      await page.waitForFunction(()=>document.querySelector("#mapblock-status")
        .textContent.includes("UNSUPPORTED_U3_SCOPE"),null,{timeout:60000});
      assert.match(await page.locator("#mapblock-status").textContent(),/5×5×1/);
      assert.equal(await blockCells.count(),0);
      await library.selectOption("CULTA10");
      await page.waitForFunction(()=>document.querySelector("#mapblock-status")
        .textContent.startsWith("SOURCE_LAYOUT_2D"),null,{timeout:60000});
      await page.setViewportSize({width:390,height:844});
      assert.deepEqual(await page.evaluate(()=>[
        document.documentElement.scrollWidth,document.documentElement.clientWidth]),[390,390]);
      assert.equal(await page.locator("#mapblock-grid-scroll").evaluate(el=>
        el.scrollWidth>el.clientWidth),true);
      await page.setViewportSize({width:1280,height:900});
      const originalU3=await page.locator("#mapblock-status").textContent();
      await page.locator("#mapblock-open-source").click();
      assert.equal(await workspace("source").getAttribute("aria-current"),"page");
      assert.equal(await mapMenu.inputValue(),"CULTA10");
      await workspace("object").click();
      await workspace("mapblock").click();
      assert.equal(await page.locator("#mapblock-status").textContent(),originalU3);
      assert.equal(await blockCells.count(),400);
      assert.equal((await page.evaluate(()=>Object.keys(window.__studioReads)))
        .some(x=>x.toUpperCase().includes("/ROUTES/")),false);
      console.log("STUDIO_D4_U3_RMP_PRIVACY_NAV_MOBILE_PASS");
      await workspace("source").click();
      // Case-fold collision is a diagnostic, not invented game route identity.
      await writeFile(join(rootDir,"ROUTES","culta10.rmp"),Buffer.from([4]));
      await page.locator("#directory").setInputFiles(rootDir);
      await mapMenu.locator('option[value="CULTA10"]').waitFor({state:"attached"});
      await workspace("mapblock").click();
      await library.selectOption("CULTA10");
      assert.match(await page.locator("#mapblock-route").textContent(),/ROUTE_FILE_AMBIGUOUS/);
      assert.equal((await page.evaluate(()=>window.__studioFileReadCalls))
        .some(name=>/\.rmp$/i.test(name)),false);
      console.log("STUDIO_D4_U3_RMP_DUPLICATE_PRESENCE_ONLY_PASS");
      // D4-U4/SCOPE-R2: distinct source-backed templates are verified by
      // the real R02/WASM Worker WITHOUT selecting global inspectedMap.
      await workspace("source").click();
      const beforeU4=await page.evaluate(()=>({
        source:document.querySelector("#catalog-map").value,
        metrics:document.querySelector("#metrics").textContent,
        object:document.querySelector("#object-draft-state").textContent
      }));
      await workspace("map").click();
      assert.equal(await page.locator("#battlescape-panel").isVisible(),true);
      assert.match(await page.locator("#battlescape-status").textContent(),/CATALOG_READY_NOT_VERIFIED/);
      const u4Template=page.locator("#battlescape-template");
      const u4Verify=page.locator("#battlescape-verify");
      const u4Count=page.locator("#battlescape-count");
      const u4Cells=page.locator("#battlescape-grid .battlescape-slot");
      const waitU4=()=>page.waitForFunction(()=>/NATIVE_DEFINITION_VERIFIED/.test(
        document.querySelector("#battlescape-status").textContent),null,{timeout:60000});
      const chooseU4=async id=>{
        await u4Template.selectOption(id);
        await u4Verify.click();
        await waitU4();
      };
      const u4Slot=async i=>u4Cells.nth(i).click();
      await chooseU4("CULTA10");
      assert.match(await page.locator("#battlescape-status").textContent(),/20×20×2/);
      await u4Slot(0);
      await page.locator("#battlescape-place").click();
      assert.match(await u4Count.textContent(),/1 экземпляров · 4\/25 слотов/);
      const u4Owner=await u4Cells.nth(0).getAttribute("aria-label");
      for(const i of [1,5,6]){
        assert.ok((await u4Cells.nth(i).getAttribute("aria-label")).includes("mbi-1"));
      }
      await page.locator("#battlescape-place").click();
      assert.match(await page.locator("#battlescape-status").textContent(),/E_U4_OVERLAP/);
      assert.match(await u4Count.textContent(),/4\/25 слотов/);
      await u4Slot(24);
      await page.locator("#battlescape-place").click();
      assert.match(await page.locator("#battlescape-status").textContent(),/E_U4_BOUNDS/);
      assert.match(await u4Count.textContent(),/1 экземпляров · 4\/25 слотов/);
      await chooseU4("CULTA11");
      assert.match(await page.locator("#battlescape-status").textContent(),/10×10×1/);
      for(let i=0;i<25;i++){
        if([0,1,5,6].includes(i))continue;
        await u4Slot(i);
        await page.locator("#battlescape-place").click();
      }
      assert.match(await u4Count.textContent(),/22 экземпляров · 25\/25 слотов/);
      assert.match(await u4Count.textContent(),/2 проверенных определений/);
      await chooseU4("CULTA10");
      await u4Slot(7); // interior 20x20 anchor; conflicts with three other instances
      const beforeConflict=await u4Cells.nth(7).getAttribute("aria-label");
      await page.locator("#battlescape-replace").click();
      assert.match(await page.locator("#battlescape-status").textContent(),/E_U4_OVERLAP/);
      assert.equal(await u4Cells.nth(7).getAttribute("aria-label"),beforeConflict);
      assert.match(await u4Count.textContent(),/22 экземпляров · 25\/25 слотов/);
      await chooseU4("CULTA11");
      await u4Slot(5);
      assert.ok((await page.locator("#battlescape-selected").textContent()).includes("mbi-1"));
      assert.equal(await u4Cells.nth(5).getAttribute("aria-pressed"),"true");
      assert.ok((await u4Cells.nth(0).getAttribute("aria-label")).includes("mbi-1"));
      const afterU4=await page.evaluate(()=>({
        source:document.querySelector("#catalog-map").value,
        metrics:document.querySelector("#metrics").textContent,
        object:document.querySelector("#object-draft-state").textContent
      }));
      assert.deepEqual(afterU4,beforeU4,"U4 must not mutate native Source/U2/R06 owners");
      console.log("STUDIO_D4_U4_NATIVE_22_INSTANCES_25_SLOTS_PASS");

      // D4-U6/SCOPE-R2: author intent round-trip, honest local project format.
      // The ordinary active Source must be selected explicitly; project rebind
      // never promotes stored JSON to native verification on its own.
      await workspace("source").click();
      await mapMenu.selectOption("CULTA10");
      await page.waitForFunction(()=>document.querySelectorAll(
        "#source-grid button[data-source-part-ref]").length>0,null,{timeout:60000});
      await page.locator("#source-grid button[data-source-part-ref]").first().click();
      await page.locator("#run").click();await waitState("COMPLETED");
      await workspace("object").click();
      await page.locator("#object-reset").click();
      await page.locator("#object-name").fill("U6 source-bound hypothesis");
      await page.locator("#object-create").click();
      await page.locator("#object-add").click();
      assert.match(await page.locator("#object-draft-state").textContent(),/DRAFT/);
      await workspace("map").click();
      assert.match(await u4Count.textContent(),/22 экземпляров · 25\/25 слотов/);
      const u6Download=page.waitForEvent("download");
      await page.locator("#project-save").click();
      const u6File=await u6Download;
      assert.equal(u6File.suggestedFilename(),"fgm-studio-project.json");
      const u6Bytes=await readFile(await u6File.path(),"utf8");
      const u6JSON=JSON.parse(u6Bytes);
      assert.equal(u6JSON.schema,"fgmp-studio-project/1");
      assert.equal(u6JSON.objectDraft.hypotheses.length,1);
      assert.equal(u6JSON.objectDraft.hypotheses[0].members.length,1);
      assert.equal(u6JSON.battlescapeDraft.instances.length,22);
      assert.equal(u6JSON.battlescapeDraft.sourceDefinitions.length,2);
      for(const forbidden of ["indices_hex","palette_rgb8","lofts","wholeFrame",
        "WHOLE_FRAME_READY","filePath","webkitRelativePath"])
        assert.equal(u6Bytes.includes(forbidden),false,"no private source bytes/proof");
      console.log("STUDIO_D4_U6_EXPORT_LOCAL_BOUNDED_DRAFT_PASS");
      // A07 must preserve an ACTUAL native Whole R06 result, not only
      // an empty owner. Synthetic whole fixture still runs real C++20/WASM.
      await workspace("source").click();
      await page.locator("#whole-demo").click();
      await page.waitForFunction(()=>!document.querySelector("#whole-run").disabled,
        null,{timeout:20000});
      await page.locator("#whole-run").click();
      await page.waitForFunction(()=>document.querySelector("#whole-status")
        .dataset.state==="COMPLETED",null,{timeout:60000});
      // GPU draw is asynchronous after native Whole completion; wait for the
      // final frame before comparing owner-stable states across a declined event.
      await page.waitForFunction(()=>window.__u5WholeEvents.at(-1)?.state===
        "WHOLE_FRAME_READY",null,{timeout:60000});
      assert.equal(await page.locator("#whole-downloads button").count(),5);


      // A07: DECLINE ordinary source mutations in capture phase. Both the
      // existing Source handlers and independent Whole target listeners must
      // remain untouched; this is not the project-only folder selector.
      const u6Before=await page.evaluate(()=>({
        map:document.querySelector("#catalog-map").value,
        metrics:document.querySelector("#metrics").textContent,
        u2:document.querySelector("#object-draft-state").textContent,
        u4:document.querySelector("#battlescape-count").textContent,
        whole:document.querySelector("#whole-status").textContent,
        wholeProof:document.querySelector("#whole-metrics").textContent,
        wholeButtons:document.querySelectorAll("#whole-downloads button").length,
        wholeEvidence:window.__u5WholeEvents.at(-1)?.state??null,
        sourceEvents:window.__u5SourceEvents.length,
        wholeEvents:window.__u5WholeEvents.length
      }));
      await workspace("source").click();
      await page.evaluate(()=>{window.__u6DialogDecision=false});
      await mapMenu.selectOption("CULTA11");
      await page.locator("#directory").setInputFiles(rootDir);
      await page.locator("#local-files").setInputFiles([
        {name:"manual.map",mimeType:"application/octet-stream",buffer:Buffer.from([1,1,1,1])}
      ]);
      assert.equal(await page.locator("#local-files").evaluate(el=>el.files.length),0,
        "decline clears FileList; browser cannot restore previous selection");
      await page.locator("#demo").click();
      const u6After=await page.evaluate(()=>({
        map:document.querySelector("#catalog-map").value,
        metrics:document.querySelector("#metrics").textContent,
        u2:document.querySelector("#object-draft-state").textContent,
        u4:document.querySelector("#battlescape-count").textContent,
        whole:document.querySelector("#whole-status").textContent,
        wholeProof:document.querySelector("#whole-metrics").textContent,
        wholeButtons:document.querySelectorAll("#whole-downloads button").length,
        wholeEvidence:window.__u5WholeEvents.at(-1)?.state??null,
        sourceEvents:window.__u5SourceEvents.length,
        wholeEvents:window.__u5WholeEvents.length
      }));
      assert.deepEqual(u6After,u6Before,
        "decline must block both Source and independent Whole before event dispatch");
      await page.evaluate(()=>{window.__u6DialogDecision=true});
      console.log("STUDIO_D4_U6_A07_CANCEL_BEFORE_OWNER_DISPATCH_PASS");

      const u6WorkDir=await mkdtemp(join(tmpdir(),"studio-u6-project-"));
      try{
        const u6ProjectPath=join(u6WorkDir,"studio-project.json");
        await writeFile(u6ProjectPath,u6Bytes);
        const u6Rejected=join(u6WorkDir,"forged-project.json");
        await writeFile(u6Rejected,JSON.stringify({...u6JSON,
          battlescapeDraft:{...u6JSON.battlescapeDraft,instances:[
            ...u6JSON.battlescapeDraft.instances,
            {...u6JSON.battlescapeDraft.instances[0]}
          ]}}));
        await page.locator("#project-file").setInputFiles(u6Rejected);
        await page.waitForFunction(()=>document.querySelector("#project-status")
          .textContent.startsWith("REJECTED"),null,{timeout:30000});
        assert.equal(await u4Count.textContent(),u6Before.u4);
        assert.equal(await page.locator("#metrics").textContent(),u6Before.metrics);
        console.log("STUDIO_D4_U6_CORRUPT_PROJECT_ZERO_MUTATION_PASS");

        // Verify independent native project root B while current source A and
        // its real R05/U2/U4 stay intact. Same MAP ID with altered bytes fails.
        const u6Other=join(u6WorkDir,"changed-ufo");
        await mkdir(u6Other);
        await writeStudioUfoCatalogFixture(u6Other);
        await writeFile(join(u6Other,"MAPS","CULTA10.MAP"),Buffer.from([10,10,1,...Array(400).fill(1)]));
        await page.locator("#project-file").setInputFiles(u6ProjectPath);
        await page.waitForFunction(()=>document.querySelector("#project-status")
          .textContent.startsWith("PARKED_UNBOUND"),null,{timeout:30000});
        await page.locator("#project-folder").setInputFiles(u6Other);
        await page.locator("#project-verify").click();
        await page.waitForFunction(()=>/PARKED_CONFLICT|PARKED_UNBOUND/.test(
          document.querySelector("#project-status").textContent),null,{timeout:60000});
        assert.equal(await page.locator("#project-apply").isDisabled(),true);
        assert.equal(await u4Count.textContent(),u6Before.u4);
        assert.equal(await page.locator("#metrics").textContent(),u6Before.metrics);
        console.log("STUDIO_D4_U6_DIFFERENT_ROOT_NATIVE_CONFLICT_PASS");
        await page.locator("#project-cancel").click();

        // A05 combined owner regression: original source A has genuine
        // unsaved U2+U4 and a completed real Whole R06/GPU frame. A delayed
        // project-only R02 reply after cancel must not mutate any owner.
        await page.locator("#project-file").setInputFiles(u6ProjectPath);
        await page.waitForFunction(()=>document.querySelector("#project-status")
          .textContent.startsWith("PARKED_UNBOUND"),null,{timeout:30000});
        await page.locator("#project-folder").setInputFiles(rootDir);
        await page.evaluate(()=>{
          window.__studioGateCatalog=true;window.__studioReleaseCatalog=null;
        });
        await page.locator("#project-verify").click();
        await page.waitForFunction(()=>Boolean(window.__studioReleaseCatalog),
          null,{timeout:30000});
        await page.locator("#project-cancel").click();
        await page.evaluate(()=>{
          window.__studioGateCatalog=false;
          try{window.__studioReleaseCatalog?.()}catch{/* terminated real native Worker */}
        });
        await page.waitForTimeout(150);
        const afterLate=await page.evaluate(()=>({
          map:document.querySelector("#catalog-map").value,
          metrics:document.querySelector("#metrics").textContent,
          u2:document.querySelector("#object-draft-state").textContent,
          u4:document.querySelector("#battlescape-count").textContent,
          whole:document.querySelector("#whole-status").textContent,
          wholeProof:document.querySelector("#whole-metrics").textContent,
          wholeButtons:document.querySelectorAll("#whole-downloads button").length,
          wholeEvidence:window.__u5WholeEvents.at(-1)?.state??null
        }));
        assert.deepEqual(afterLate,{
          map:u6Before.map,metrics:u6Before.metrics,u2:u6Before.u2,u4:u6Before.u4,
          whole:u6Before.whole,wholeProof:u6Before.wholeProof,
          wholeButtons:u6Before.wholeButtons,wholeEvidence:u6Before.wholeEvidence
        },"late native reply after cancel preserves U2/U4/R05 and Whole GPU evidence");
        assert.equal(await page.locator("#project-apply").isDisabled(),true);
        console.log("STUDIO_D4_U6_A05_DELAYED_WORKER_WHOLE_AND_UNSAVED_SOURCE_PASS");

        // Reload creates no project state or native proof. Explicitly open the
        // same real source, import, revalidate in separate native R02 and Apply.
        const projectPage=await network.context.newPage();
        projectPage.on("dialog",dialog=>dialog.accept());
        try{
          await projectPage.goto(url+"/");
          assert.match(await projectPage.locator("#project-status").textContent(),/NO_PROJECT/);
          await projectPage.locator("#directory").setInputFiles(rootDir);
          const importedMap=projectPage.locator("#catalog-map");
          await importedMap.locator('option[value="CULTA10"]').waitFor({state:"attached"});
          await importedMap.selectOption("CULTA10");
          await projectPage.waitForFunction(()=>document.querySelectorAll(
            "#source-grid button[data-source-part-ref]").length>0,null,{timeout:60000});
          await projectPage.locator("#project-file").setInputFiles(u6ProjectPath);
          await projectPage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.startsWith("PARKED_UNBOUND"),null,{timeout:30000});
          await projectPage.locator("#project-verify").click();
          await projectPage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.startsWith("APPLY_AVAILABLE"),null,{timeout:90000});
          await projectPage.locator("#project-apply").click();
          assert.match(await projectPage.locator("#project-status").textContent(),/ACTIVE_DRAFT/);
          assert.match(await projectPage.locator("#object-draft-state").textContent(),/DRAFT/);
          assert.match(await projectPage.locator("#battlescape-count").textContent(),
            /22 экземпляров · 25\/25 слотов/);
          assert.equal(await projectPage.locator("#object-members button").count(),1);
          assert.equal(await projectPage.locator("#downloads button").count(),0,
            "R05/R06 must not be fabricated on project rehydrate");
          assert.notEqual(await projectPage.locator("#whole-status").getAttribute("data-state"),
            "COMPLETED");
          console.log("STUDIO_D4_U6_RELOAD_REAL_NATIVE_R02_ATOMIC_APPLY_PASS");

          // A04: U4-only projects need only an active compatible catalog.
          const layoutOnly={...u6JSON,objectDraft:null};
          const u6U4=join(u6WorkDir,"map-only.json");
          await writeFile(u6U4,JSON.stringify(layoutOnly));
          await projectPage.reload();
          await projectPage.locator("#directory").setInputFiles(rootDir);
          await projectPage.locator("#catalog-map")
            .locator('option[value="CULTA10"]').waitFor({state:"attached"});
          await projectPage.locator("#project-file").setInputFiles(u6U4);
          await projectPage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.startsWith("PARKED_UNBOUND"),null,{timeout:30000});
          await projectPage.locator("#project-verify").click();
          await projectPage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.startsWith("APPLY_AVAILABLE"),null,{timeout:90000});
          await projectPage.locator("#project-apply").click();
          assert.match(await projectPage.locator("#battlescape-count").textContent(),
            /22 экземпляров · 25\/25 слотов/);
          console.log("STUDIO_D4_U6_U4_ONLY_NO_INSPECTED_MAP_PASS");

          // A04 symmetric case: U2-only cannot activate until a matching
          // active inspectedMap is separately loaded through normal Source.
          const u6OnlyU2=join(u6WorkDir,"object-only.json");
          await writeFile(u6OnlyU2,JSON.stringify({...u6JSON,battlescapeDraft:null}));
          await projectPage.reload();
          await projectPage.locator("#directory").setInputFiles(rootDir);
          await projectPage.locator("#catalog-map")
            .locator('option[value="CULTA10"]').waitFor({state:"attached"});
          await projectPage.locator("#project-file").setInputFiles(u6OnlyU2);
          await projectPage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.startsWith("PARKED_UNBOUND"),null,{timeout:30000});
          await projectPage.locator("#project-verify").click();
          await projectPage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.includes("STAGED_NATIVE_VERIFIED"),null,{timeout:60000});
          assert.match(await projectPage.locator("#project-status").textContent(),/PARKED_CONFLICT/);
          assert.equal(await projectPage.locator("#project-apply").isDisabled(),true);
          await projectPage.locator("#catalog-map").selectOption("CULTA10");
          await projectPage.waitForFunction(()=>document.querySelectorAll(
            "#source-grid button[data-source-part-ref]").length>0,null,{timeout:60000});
          await projectPage.locator("#project-verify").click();
          await projectPage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.startsWith("APPLY_AVAILABLE"),null,{timeout:90000});
          await projectPage.locator("#project-apply").click();
          assert.match(await projectPage.locator("#object-draft-state").textContent(),/DRAFT/);
          assert.equal(await projectPage.locator("#object-members button").count(),1);
          assert.match(await projectPage.locator("#battlescape-count").textContent(),
            /0 экземпляров · 0\/25 слотов/);
          console.log("STUDIO_D4_U6_A04_U2_ONLY_EXACT_MAP_PASS");
          await projectPage.setViewportSize({width:390,height:844});
          assert.deepEqual(await projectPage.evaluate(()=>[
            document.documentElement.scrollWidth,document.documentElement.clientWidth]),[390,390]);
        }finally{await projectPage.close()}

        // Test-only transparent Worker interception on each *new* page.
        // Original page.addInitScript is page-scoped, not inherited by pages
        // created later in the same BrowserContext.
        const instrumentProjectPage=async target=>target.addInitScript(()=>{
          window.__studioU3PlacementCalls=[];
          window.__studioGateCatalog=false;window.__studioReleaseCatalog=null;
          const NativeWorker=window.Worker;
          window.Worker=class U6ObservedWorker extends NativeWorker{
            postMessage(data,...args){
              const request=typeof data==="string"?JSON.parse(data):null;
              if(request?.action==="catalog-placements")
                window.__studioU3PlacementCalls.push({
                  map:request.map,floor:request.floor,offset:request.offset
                });
              if(window.__studioGateCatalog&&request?.action==="catalog-map"){
                window.__studioReleaseCatalog=()=>super.postMessage(data,...args);
                return;
              }
              return super.postMessage(data,...args);
            }
          };
        });

        // P2-01: stage genuine project files with NO active Source. Rebind and
        // native proof are independent of activation; later Source selection
        // only enables Apply after a fresh second native comparison.
        const stagePage=await network.context.newPage();
        await instrumentProjectPage(stagePage);
        stagePage.on("dialog",dialog=>dialog.accept());
        try{
          await stagePage.goto(url+"/");
          assert.equal(await stagePage.locator("#catalog-map").isDisabled(),true);
          await stagePage.locator("#project-file").setInputFiles(u6ProjectPath);
          await stagePage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.startsWith("PARKED_UNBOUND"),null,{timeout:30000});
          const firstR02=await stagePage.evaluate(()=>window.__studioU3PlacementCalls.length);
          await stagePage.locator("#project-folder").setInputFiles(rootDir);
          await stagePage.locator("#project-verify").click();
          await stagePage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.includes("STAGED_NATIVE_VERIFIED"),null,{timeout:90000});
          assert.match(await stagePage.locator("#project-status").textContent(),/PARKED_UNBOUND/);
          assert.equal(await stagePage.locator("#project-apply").isDisabled(),true);
          assert.equal(await stagePage.locator("#catalog-map").isDisabled(),true);
          assert.equal(await stagePage.locator("#downloads button").count(),0);
          assert.ok((await stagePage.evaluate(()=>window.__studioU3PlacementCalls.length))>firstR02,
            "native R02 pages must be read despite Source being absent");
          console.log("STUDIO_D4_U6_P2_01_NATIVE_STAGED_NO_ACTIVE_SOURCE_PASS");
          await stagePage.locator("#directory").setInputFiles(rootDir);
          await stagePage.locator("#catalog-map")
            .locator('option[value="CULTA10"]').waitFor({state:"attached"});
          await stagePage.locator("#catalog-map").selectOption("CULTA10");
          await stagePage.waitForFunction(()=>document.querySelectorAll(
            "#source-grid button[data-source-part-ref]").length>0,null,{timeout:60000});
          await stagePage.locator("#project-verify").click();
          await stagePage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.startsWith("APPLY_AVAILABLE"),null,{timeout:90000});
          await stagePage.locator("#project-apply").click();
          assert.match(await stagePage.locator("#battlescape-count").textContent(),
            /22 экземпляров · 25\/25 слотов/);
          console.log("STUDIO_D4_U6_P2_01_NATIVE_STAGE_THEN_COMPATIBLE_APPLY_PASS");

          // A05: deterministically delay a real native catalog-map request,
          // cancel or reimport a project and release the stale Worker action.
          const stableBefore=await stagePage.locator("#battlescape-count").textContent();
          await stagePage.locator("#project-file").setInputFiles(u6ProjectPath);
          await stagePage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.startsWith("PARKED_UNBOUND"),null,{timeout:30000});
          await stagePage.evaluate(()=>{
            window.__studioGateCatalog=true;window.__studioReleaseCatalog=null;
          });
          await stagePage.locator("#project-verify").click();
          await stagePage.waitForFunction(()=>Boolean(window.__studioReleaseCatalog),
            null,{timeout:30000});
          await stagePage.locator("#project-cancel").click();
          await stagePage.evaluate(()=>{
            window.__studioGateCatalog=false;
            try{window.__studioReleaseCatalog?.()}catch{/* canceled native Worker */}
          });
          await stagePage.waitForTimeout(150);
          assert.match(await stagePage.locator("#project-status").textContent(),/^NO_PROJECT/);
          assert.equal(await stagePage.locator("#project-apply").isDisabled(),true);
          assert.equal(await stagePage.locator("#battlescape-count").textContent(),stableBefore);
          await stagePage.locator("#project-file").setInputFiles(u6ProjectPath);
          await stagePage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.startsWith("PARKED_UNBOUND"),null,{timeout:30000});
          await stagePage.evaluate(()=>{
            window.__studioGateCatalog=true;window.__studioReleaseCatalog=null;
          });
          await stagePage.locator("#project-verify").click();
          await stagePage.waitForFunction(()=>Boolean(window.__studioReleaseCatalog),
            null,{timeout:30000});
          await stagePage.locator("#project-file").setInputFiles(join(u6WorkDir,"map-only.json"));
          await stagePage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.startsWith("PARKED_UNBOUND"),null,{timeout:30000});
          await stagePage.evaluate(()=>{
            window.__studioGateCatalog=false;
            try{window.__studioReleaseCatalog?.()}catch{/* superseded native Worker */}
          });
          await stagePage.waitForTimeout(150);
          assert.equal(await stagePage.locator("#project-apply").isDisabled(),true);
          assert.equal(await stagePage.locator("#battlescape-count").textContent(),stableBefore);
          console.log("STUDIO_D4_U6_A05_CANCEL_REIMPORT_LATE_NATIVE_PASS");

          // A06: a forced deadline uses the real Worker, not fabricated
          // responses. Only the test's 90s alarm is shortened deterministically.
          await stagePage.evaluate(()=>{
            const real=window.setTimeout;
            window.__u6RestoreTimeout=()=>{window.setTimeout=real};
            window.setTimeout=(fn,delay,...rest)=>real(fn,delay===90000?80:delay,...rest);
            window.__studioGateCatalog=true;window.__studioReleaseCatalog=null;
          });
          await stagePage.locator("#project-verify").click();
          await stagePage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.includes("E_U6_VERIFY_TIMEOUT"),null,{timeout:30000});
          await stagePage.evaluate(()=>{
            window.__u6RestoreTimeout();
            window.__studioGateCatalog=false;
            try{window.__studioReleaseCatalog?.()}catch{/* timed-out native Worker */}
          });
          assert.equal(await stagePage.locator("#project-apply").isDisabled(),true);
          assert.equal(await stagePage.locator("#battlescape-count").textContent(),stableBefore);
          console.log("STUDIO_D4_U6_A06_GLOBAL_DEADLINE_TIMEOUT_PASS");
        }finally{await stagePage.close()}

        // Source A may be incompatible while separately selected project B is
        // successfully checked by R02. Source A remains selected and untouched.
        const conflictPage=await network.context.newPage();
        await instrumentProjectPage(conflictPage);
        conflictPage.on("dialog",dialog=>dialog.accept());
        try{
          await conflictPage.goto(url+"/");
          await conflictPage.locator("#directory").setInputFiles(u6Other);
          await conflictPage.locator("#catalog-map")
            .locator('option[value="CULTA10"]').waitFor({state:"attached"});
          await conflictPage.locator("#catalog-map").selectOption("CULTA10");
          await conflictPage.waitForFunction(()=>document.querySelector("#catalog-map").value===
            "CULTA10"&&document.querySelector("#source-grid button[data-source-part-ref]"),
            null,{timeout:60000});
          const beforeMap=await conflictPage.locator("#catalog-map").inputValue();
          await conflictPage.locator("#project-file").setInputFiles(u6ProjectPath);
          await conflictPage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.startsWith("PARKED_UNBOUND"),null,{timeout:30000});
          await conflictPage.locator("#project-folder").setInputFiles(rootDir);
          const callsBefore=await conflictPage.evaluate(()=>window.__studioU3PlacementCalls.length);
          await conflictPage.locator("#project-verify").click();
          await conflictPage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.includes("STAGED_NATIVE_VERIFIED"),null,{timeout:90000});
          assert.match(await conflictPage.locator("#project-status").textContent(),/PARKED_CONFLICT/);
          assert.ok((await conflictPage.evaluate(()=>window.__studioU3PlacementCalls.length))>
            callsBefore);
          assert.equal(await conflictPage.locator("#catalog-map").inputValue(),beforeMap);
          assert.equal(await conflictPage.locator("#project-apply").isDisabled(),true);
          console.log("STUDIO_D4_U6_P2_01_INCOMPATIBLE_ACTIVE_NATIVE_STAGE_PASS");
        }finally{await conflictPage.close()}

        // A03/A07 accepted ordinary switch is explicitly destructive and does
        // invalidate the independent Whole owner. Declined events were checked
        // earlier with a settled real GPU frame and all four controls.
        const acceptedPage=await network.context.newPage();
        acceptedPage.on("dialog",dialog=>dialog.accept());
        try{
          await acceptedPage.goto(url+"/");
          await acceptedPage.locator("#directory").setInputFiles(rootDir);
          await acceptedPage.locator("#catalog-map")
            .locator('option[value="CULTA10"]').waitFor({state:"attached"});
          await acceptedPage.locator("#catalog-map").selectOption("CULTA10");
          await acceptedPage.waitForFunction(()=>document.querySelectorAll(
            "#source-grid button[data-source-part-ref]").length>0,null,{timeout:60000});
          await acceptedPage.locator("#source-grid button[data-source-part-ref]").first().click();
          await acceptedPage.locator('#studio-workspaces [data-workspace="object"]').click();
          await acceptedPage.locator("#object-name").fill("A03 draft");
          await acceptedPage.locator("#object-create").click();
          await acceptedPage.locator("#object-add").click();
          await acceptedPage.locator('#studio-workspaces [data-workspace="source"]').click();
          await acceptedPage.locator("#whole-demo").click();
          await acceptedPage.waitForFunction(()=>!document.querySelector("#whole-run").disabled);
          await acceptedPage.locator("#whole-run").click();
          await acceptedPage.waitForFunction(()=>document.querySelector("#whole-status")
            .dataset.state==="COMPLETED",null,{timeout:60000});
          await acceptedPage.locator("#catalog-map").selectOption("CULTA11");
          assert.match(await acceptedPage.locator("#object-draft-state").textContent(),
            /STALE|SOURCE_MISMATCH/);
          assert.notEqual(await acceptedPage.locator("#whole-status").getAttribute("data-state"),
            "COMPLETED");
          await acceptedPage.locator("#directory").setInputFiles(rootDir);
          await acceptedPage.locator("#catalog-map")
            .locator('option[value="CULTA10"]').waitFor({state:"attached"});
          assert.equal(await acceptedPage.locator("#battlescape-grid .battlescape-slot[data-occupied=true]").count(),0);
          console.log("STUDIO_D4_U6_A03_A07_ACCEPTED_SOURCE_INVALIDATION_PASS");
        }finally{await acceptedPage.close()}


        // A06: 25 *distinct* native MAP definitions, each occupying one of
        // 25 slots, together with 128 genuine SourcePartRefs in the original
        // 20x20 MAP. No fake Worker replies or in-memory trusted receipts.
        const stressRoot=join(u6WorkDir,"stress-25");
        await writeStudioUfoCatalogFixture(stressRoot);
        await writeFile(join(stressRoot,"MAPS","CULTA10.MAP"),makeU3Map(20,20,2));
        // R02's native catalog recognizes CULTA00..18 (not CULTA20..44).
        // Reserve CULTA10 for the U2 20x20 source and combine 18 CULTA
        // definitions with 7 genuine DESERT00..06 native profiles.
        const cultaIds=Array.from({length:19},(_,i)=>"CULTA"+String(i).padStart(2,"0"))
          .filter(id=>id!=="CULTA10");
        const desertIds=Array.from({length:7},(_,i)=>"DESERT"+String(i).padStart(2,"0"));
        const ids=[...cultaIds,...desertIds];
        assert.equal(ids.length,25);
        for(const id of cultaIds)
          await writeFile(join(stressRoot,"MAPS",id+".MAP"),makeU3Map(10,10,1,2));
        for(const ext of ["MCD","PCK","TAB"])
          await writeFile(join(stressRoot,"TERRAIN","DESERT."+ext),
            await readFile(join(stressRoot,"TERRAIN","CULTIVAT."+ext)));
        for(const id of desertIds)
          await writeFile(join(stressRoot,"MAPS",id+".MAP"),makeU3Map(10,10,1,1));
        const stressPage=await network.context.newPage();
        await instrumentProjectPage(stressPage);
        stressPage.on("dialog",dialog=>dialog.accept());
        try{
          await stressPage.goto(url+"/");
          await stressPage.locator("#directory").setInputFiles(stressRoot);
          await stressPage.locator("#catalog-map")
            .locator('option[value="CULTA10"]').waitFor({state:"attached"});
          await stressPage.locator("#catalog-map")
            .locator('option[value="DESERT00"]').waitFor({state:"attached"});
          // Source digest is deliberately bound to MAP ID as well as bytes and
          // ordered MCD IDs; do not reuse a digest across identical MAP files.
          const nativeDigests=new Map();
          for(const id of ids){
            await stressPage.locator("#catalog-map").selectOption(id);
            await stressPage.waitForFunction(expected=>
              document.querySelector("#catalog-map").value===expected &&
              document.querySelectorAll("#source-grid button[data-source-part-ref]").length>0 &&
              document.querySelector("#source-page-status").textContent.includes("SHA-256"),
              id,{timeout:60000});
            const ref=await stressPage.locator(
              "#source-grid button[data-source-part-ref]").first()
              .getAttribute("data-source-part-ref");
            const digest=ref.split("/")[0];
            assert.match(digest,/^[a-f0-9]{64}$/);
            nativeDigests.set(id,digest);
          }
          assert.equal(nativeDigests.size,25);
          assert.equal(new Set(nativeDigests.values()).size,25);
          await stressPage.locator("#catalog-map").selectOption("CULTA10");
          await stressPage.waitForFunction(()=>
            document.querySelectorAll("#source-grid button[data-source-part-ref]").length===128,
            null,{timeout:60000});
          const native128=await stressPage.locator(
            "#source-grid button[data-source-part-ref]").evaluateAll(buttons=>
              buttons.slice(0,128).map(button=>{
                const match=/ · ([A-Z0-9_]+) №(\d+) · \((\d+),(\d+),(\d+)\)$/.exec(button.title);
                if(!match)throw Error("E_U6_TEST_NATIVE_PART_METADATA");
                return {sourcePartRef:button.dataset.sourcePartRef,
                  tile:[Number(match[3]),Number(match[4]),Number(match[5])],
                  part:button.dataset.part,dataset:match[1],record:Number(match[2])};
              }));
          assert.equal(native128.length,128);
          assert.equal(new Set(native128.map(m=>m.sourcePartRef)).size,128);
          const baseDef=u6JSON.battlescapeDraft.sourceDefinitions.find(
            d=>d.mapId==="CULTA11");
          assert.ok(baseDef,"same native MAP bytes as 10x10 source definition");
          const validDefs=ids.map(id=>({...baseDef,mapId:id,
            sourceDigest:nativeDigests.get(id),
            datasets:id.startsWith("DESERT")?["BLANKS","DESERT"]:[...baseDef.datasets]}));
          const saturated={...u6JSON,
            objectDraft:{...u6JSON.objectDraft,
              hypotheses:[{...u6JSON.objectDraft.hypotheses[0],members:native128}]},
            battlescapeDraft:{...u6JSON.battlescapeDraft,
              sourceDefinitions:validDefs,
              instances:validDefs.map((d,i)=>({id:"mbi-"+(i+1),mapId:d.mapId,
                sourceDigest:d.sourceDigest,anchor:i,slots:1})),
              nextSequence:25,selectedSlot:0}};
          const saturatedPath=join(u6WorkDir,"saturation-25-128.json");
          await writeFile(saturatedPath,JSON.stringify(saturated));
          await stressPage.locator("#project-file").setInputFiles(saturatedPath);
          await stressPage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.startsWith("PARKED_UNBOUND"),null,{timeout:30000});
          const nativeBefore=await stressPage.evaluate(()=>window.__studioU3PlacementCalls.length);
          await stressPage.locator("#project-folder").setInputFiles(stressRoot);
          await stressPage.locator("#project-verify").click();
          await stressPage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.startsWith("APPLY_AVAILABLE") ||
            document.querySelector("#project-status").textContent.startsWith("PARKED_CONFLICT"),
            null,{timeout:90000});
          assert.match(await stressPage.locator("#project-status").textContent(),/^APPLY_AVAILABLE/,
            "25 separate native definitions and 128 parts must revalidate");
          const budgetText=await stressPage.locator("#project-status").textContent();
          const bm=/(\d+) байт и (\d+) страниц/.exec(budgetText);
          assert.ok(bm,"native verification must report bounded work");
          assert.ok(Number(bm[1])<=64*1024*1024);
          assert.ok(Number(bm[2])<=256);
          assert.ok((await stressPage.evaluate(()=>window.__studioU3PlacementCalls.length))-
            nativeBefore>=52,"each 25 MAPs plus U2 source is verified for both roots");
          await stressPage.locator("#project-apply").click();
          assert.match(await stressPage.locator("#battlescape-count").textContent(),
            /25 экземпляров · 25\/25 слотов · 25 проверенных определений/);
          assert.equal(await stressPage.locator("#object-members button").count(),128);
          console.log("STUDIO_D4_U6_A06_NATIVE_25_MAPS_128_PARTS_WITHIN_BUDGET_PASS",budgetText);

          // A06 parser and total-read budget must reject over-limit inputs
          // without partially publishing a replacement of the 25-slot draft.
          const unchanged=await stressPage.locator("#battlescape-count").textContent();
          const overMembers=join(u6WorkDir,"too-many-members.json");
          await writeFile(overMembers,JSON.stringify({...saturated,
            objectDraft:{...saturated.objectDraft,hypotheses:[{
              ...saturated.objectDraft.hypotheses[0],
              members:[...native128,native128[0]]
            }]}}));
          await stressPage.locator("#project-file").setInputFiles(overMembers);
          await stressPage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.startsWith("REJECTED"),null,{timeout:30000});
          assert.equal(await stressPage.locator("#battlescape-count").textContent(),unchanged);
          const overInstances=join(u6WorkDir,"too-many-instances.json");
          await writeFile(overInstances,JSON.stringify({...saturated,
            battlescapeDraft:{...saturated.battlescapeDraft,instances:[
              ...saturated.battlescapeDraft.instances,saturated.battlescapeDraft.instances[0]
            ]}}));
          await stressPage.locator("#project-file").setInputFiles(overInstances);
          await stressPage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.startsWith("REJECTED"),null,{timeout:30000});
          assert.equal(await stressPage.locator("#battlescape-count").textContent(),unchanged);

          const largeMcd=Buffer.alloc(3*1024*1024);
          await writeFile(join(stressRoot,"TERRAIN","CULTIVAT.MCD"),largeMcd);
          await writeFile(join(stressRoot,"TERRAIN","DESERT.MCD"),largeMcd);
          await stressPage.locator("#project-file").setInputFiles(saturatedPath);
          await stressPage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.startsWith("PARKED_UNBOUND"),null,{timeout:30000});
          await stressPage.locator("#project-folder").setInputFiles(stressRoot);
          await stressPage.locator("#project-verify").click();
          await stressPage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.includes("E_U6_VERIFY_BUDGET"),null,{timeout:30000});
          assert.equal(await stressPage.locator("#project-apply").isDisabled(),true);
          assert.equal(await stressPage.locator("#battlescape-count").textContent(),unchanged);
          console.log("STUDIO_D4_U6_A06_TOTAL_64MIB_LIMIT_AND_25_PINNED_PASS");

        }finally{await stressPage.close()}

        // A06 hard pagination boundary: exactly 128 *real* R02 part identities
        // across 128 floors, with one on the 3rd page of floor 0. A separate
        // project-root verification and then live-root verification demand
        // 130+130 native floor/page batches; the 257th must be rejected.
        const paginationRoot=join(u6WorkDir,"page-budget-128-floors");
        await writeStudioUfoCatalogFixture(paginationRoot);
        await writeFile(join(paginationRoot,"MAPS","CULTA10.MAP"),
          makeU3Map(10,10,128,4));
        const pagesPage=await network.context.newPage();
        await instrumentProjectPage(pagesPage);
        pagesPage.on("dialog",dialog=>dialog.accept());
        try{
          await pagesPage.goto(url+"/");
          await pagesPage.locator("#directory").setInputFiles(paginationRoot);
          await pagesPage.locator("#catalog-map")
            .locator('option[value="CULTA10"]').waitFor({state:"attached"});
          await pagesPage.locator("#catalog-map").selectOption("CULTA10");
          await pagesPage.waitForFunction(()=>document.querySelector("#source-floor")
            .options.length===128&&document.querySelectorAll(
              "#source-grid button[data-source-part-ref]").length===128,
              null,{timeout:60000});
          const nativeRef=()=>pagesPage.locator(
            "#source-grid button[data-source-part-ref]").first().evaluate(button=>{
              const match=/ · ([A-Z0-9_]+) №(\d+) · \((\d+),(\d+),(\d+)\)$/.exec(button.title);
              if(!match)throw Error("E_U6_TEST_NATIVE_REF");
              return {sourcePartRef:button.dataset.sourcePartRef,
                tile:[Number(match[3]),Number(match[4]),Number(match[5])],
                part:button.dataset.part,dataset:match[1],record:Number(match[2])};
            });
          const floor=pagesPage.locator("#source-floor"),refs=[];
          await pagesPage.locator("#source-next").click();
          await pagesPage.waitForFunction(()=>document.querySelector("#source-page-status")
            .textContent.includes("показано 129–256"),null,{timeout:30000});
          await pagesPage.locator("#source-next").click();
          await pagesPage.waitForFunction(()=>document.querySelector("#source-page-status")
            .textContent.includes("показано 257–384"),null,{timeout:30000});
          refs.push(await nativeRef()); // floor 0, offset=256
          for(let z=1;z<128;z++){
            await floor.selectOption(String(z));
            await pagesPage.waitForFunction(expected=>
              document.querySelector("#source-page-status")
                .textContent.includes("Z="+expected+" · показано 1–128"),
              z,{timeout:30000});
            refs.push(await nativeRef());
          }
          assert.equal(new Set(refs.map(x=>x.sourcePartRef)).size,128);
          // Export an actual U2 owner bound to the same native source and
          // extend the intended membership with 127 valid R02 occurrences.
          await pagesPage.locator("#source-grid button[data-source-part-ref]").first().click();
          await pagesPage.locator('#studio-workspaces [data-workspace="object"]').click();
          await pagesPage.locator("#object-name").fill("Page budget exact 128");
          await pagesPage.locator("#object-create").click();
          await pagesPage.locator("#object-add").click();
          const download=pagesPage.waitForEvent("download");
          await pagesPage.locator("#project-save").click();
          const exported=await download;
          const p=JSON.parse(await readFile(await exported.path(),"utf8"));
          assert.equal(p.objectDraft.hypotheses.length,1);
          const originalIntents=p.objectDraft.intents;
          assert.equal(originalIntents.length,2);
          const history=refs.slice(0,127).map((member,i)=>({
            ordinal:i+3,op:"assign",hypothesisId:"h1",
            sourceKey:{...p.objectDraft.source},
            sourcePartRef:member.sourcePartRef,outcome:"APPLIED"
          }));
          const project={...p,objectDraft:{...p.objectDraft,
            hypotheses:[{...p.objectDraft.hypotheses[0],members:refs}],
            intents:[...originalIntents,...history]}};
          const projectPath=join(u6WorkDir,"page-budget-256.json");
          await writeFile(projectPath,JSON.stringify(project));
          await pagesPage.locator("#project-file").setInputFiles(projectPath);
          await pagesPage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.startsWith("PARKED_UNBOUND"),null,{timeout:30000});
          await pagesPage.locator("#project-folder").setInputFiles(paginationRoot);
          const countBefore=await pagesPage.evaluate(()=>window.__studioU3PlacementCalls.length);
          await pagesPage.locator("#project-verify").click();
          await pagesPage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.includes("E_U6_VERIFY_BUDGET"),null,{timeout:90000});
          assert.equal(await pagesPage.locator("#project-apply").isDisabled(),true);
          const requests=await pagesPage.evaluate(()=>window.__studioU3PlacementCalls.length);
          assert.equal(requests-countBefore,256,
            "257th native catalog-placements request must be refused before dispatch");
          assert.match(await pagesPage.locator("#object-draft-state").textContent(),/DRAFT/);
          console.log("STUDIO_D4_U6_A06_256_REAL_NATIVE_PAGE_CAP_PASS");
        }finally{await pagesPage.close()}

        // R1 §6 negative format and native binding checks: strict UTF-8,
        // oversize pre-read, unrecognized receipt, forged existing-looking
        // SourcePartRef. None may change current Source/U2/U4.
        const negativePage=await network.context.newPage();
        negativePage.on("dialog",dialog=>dialog.accept());
        try{
          await negativePage.goto(url+"/");
          const noMutation=await negativePage.locator("#downloads button").count();
          const invalidCases=[
            ["oversized.json",Buffer.alloc(512*1024+1,0x20)],
            ["invalid-utf8.json",Buffer.from([0xff,0xfe,0xfa])],
            ["forged-receipt.json",Buffer.from(JSON.stringify({...u6JSON,nativeProof:{approved:true}}))],
            ["polluted.json",Buffer.from(JSON.stringify({...u6JSON,__proto__:null,
              presentation:{...u6JSON.presentation,constructor:{prototype:{x:1}}}}))]
          ];
          for(const [name,buffer] of invalidCases){
            await negativePage.locator("#project-file").setInputFiles([
              {name,mimeType:"application/json",buffer}]);
            await negativePage.waitForFunction(()=>document.querySelector("#project-status")
              .textContent.startsWith("REJECTED"),null,{timeout:30000});
            assert.equal(await negativePage.locator("#project-apply").isDisabled(),true);
            assert.equal(await negativePage.locator("#downloads button").count(),noMutation);
          }

          const overlapped={...u6JSON,battlescapeDraft:{
            ...u6JSON.battlescapeDraft,
            instances:u6JSON.battlescapeDraft.instances.map((item,index)=>
              index===1?{...item,anchor:0}:item)
          }};
          await negativePage.locator("#project-file").setInputFiles([{
            name:"forged-overlap.json",mimeType:"application/json",
            buffer:Buffer.from(JSON.stringify(overlapped))
          }]);
          await negativePage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.startsWith("REJECTED"),null,{timeout:30000});
          const protoJson='{"__proto__":{"compromised":true},'+JSON.stringify(u6JSON).slice(1);
          await negativePage.locator("#project-file").setInputFiles([{
            name:"prototype-injection.json",mimeType:"application/json",
            buffer:Buffer.from(protoJson)
          }]);
          await negativePage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.startsWith("REJECTED"),null,{timeout:30000});
          assert.equal(await negativePage.evaluate(()=>Object.prototype.compromised),undefined);
          const forgedPart={...u6JSON,objectDraft:{...u6JSON.objectDraft,
            hypotheses:u6JSON.objectDraft.hypotheses.map((h,i)=>i!==0?h:{
              ...h,members:h.members.map((m,j)=>j!==0?m:{
                ...m,sourcePartRef:u6JSON.objectDraft.source.sourceDigest+"/999999-0"
              })
            })}};
          await negativePage.locator("#project-file").setInputFiles([{
            name:"forged-native-part.json",mimeType:"application/json",
            buffer:Buffer.from(JSON.stringify(forgedPart))
          }]);
          await negativePage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.startsWith("PARKED_UNBOUND"),null,{timeout:30000});
          await negativePage.locator("#project-folder").setInputFiles(rootDir);
          await negativePage.locator("#project-verify").click();
          await negativePage.waitForFunction(()=>document.querySelector("#project-status")
            .textContent.includes("E_U6_PART_MISMATCH"),null,{timeout:60000});
          assert.equal(await negativePage.locator("#project-apply").isDisabled(),true);
          assert.equal(await negativePage.locator("#downloads button").count(),noMutation);
          console.log("STUDIO_D4_U6_R1_UTF8_OVERSIZE_UNKNOWN_PROOF_REJECTED_PASS");
          console.log("STUDIO_D4_U6_R1_OVERLAP_PROTO_NATIVE_PART_REJECTION_PASS");
        }finally{await negativePage.close()}
      }finally{await rm(u6WorkDir,{recursive:true,force:true})}

      await workspace("mapblock").click();
      await library.selectOption("CULTA11");
      await page.waitForFunction(()=>document.querySelector("#mapblock-status")
        .textContent.startsWith("SOURCE_LAYOUT_2D"),null,{timeout:60000});
      await workspace("map").click();
      assert.match(await u4Count.textContent(),/22 экземпляров · 25\/25 слотов/);
      await u4Slot(5);await page.locator("#battlescape-remove").click();
      assert.match(await u4Count.textContent(),/21 экземпляров · 21\/25 слотов/);
      assert.match(await page.locator("#battlescape-status").textContent(),/DRAFT_CHANGED/);
      await u4Template.selectOption("CULTA12");
      await u4Verify.click();
      await page.waitForFunction(()=>document.querySelector("#battlescape-status")
        .textContent.startsWith("ERROR"),null,{timeout:60000});
      assert.match(await u4Count.textContent(),/21 экземпляров · 21\/25 слотов/);
      console.log("STUDIO_D4_U4_SOURCE_OWNER_ISOLATION_NEGATIVES_PASS");

      // P2-U4-01: all 400 native placement bytes are zero in a correctly
      // dimensioned real MAP. Canonical R02 reports total=0: never VERIFIED.
      const beforeEmptyCount=await u4Count.textContent();
      const beforeEmptyOwner=await u4Cells.nth(7).getAttribute("aria-label");
      await u4Template.selectOption("CULTA13");
      await u4Verify.click();
      await page.waitForFunction(()=>document.querySelector("#battlescape-status")
        .textContent.includes("E_U4_EMPTY_MAP"),null,{timeout:60000});
      assert.equal(await u4Count.textContent(),beforeEmptyCount);
      assert.equal(await u4Cells.nth(7).getAttribute("aria-label"),beforeEmptyOwner);
      await u4Slot(7);
      await page.locator("#battlescape-replace").click();
      assert.match(await page.locator("#battlescape-status").textContent(),/E_U4_UNVERIFIED/);
      assert.equal(await u4Count.textContent(),beforeEmptyCount);
      console.log("STUDIO_D4_U4_EMPTY_NATIVE_MAP_REJECTED_PASS");

      // P2-U4-02: hold the dispatch to the *real* WASM Worker's catalog-map
      // request, without faking a response; verify deadline, recovery, retry
      // and preservation of every preexisting instance/cache entry.
      await u4Template.selectOption("CULTA14");
      await page.evaluate(()=>{
        window.__studioGateCatalog=true;
        window.__studioReleaseCatalog=null;
      });
      await u4Verify.click();
      await page.waitForFunction(()=>Boolean(window.__studioReleaseCatalog),null,
        {timeout:60000});
      assert.equal(await u4Verify.isDisabled(),true);
      await page.locator("#battlescape-replace").click();
      assert.match(await page.locator("#battlescape-status").textContent(),/E_U4_BUSY/);
      await page.waitForFunction(()=>document.querySelector("#battlescape-status")
        .textContent.includes("E_U4_TIMEOUT"),null,{timeout:30000});
      assert.equal(await u4Verify.isEnabled(),true);
      assert.equal(await u4Count.textContent(),beforeEmptyCount);
      assert.equal(await u4Cells.nth(7).getAttribute("aria-label"),beforeEmptyOwner);
      await page.evaluate(()=>{
        window.__studioGateCatalog=false;
        try{window.__studioReleaseCatalog?.()}catch{/* retired Worker */}
        window.__studioReleaseCatalog=null;
      });
      await u4Verify.click();
      await waitU4();
      assert.equal(await u4Count.textContent(),beforeEmptyCount);
      assert.equal(await u4Cells.nth(7).getAttribute("aria-label"),beforeEmptyOwner);
      console.log("STUDIO_D4_U4_TIMEOUT_RECOVERY_NATIVE_RETRY_PASS");

      // Cancel an independent native verification by changing the U4
      // template, then immediately verify a cached template. Old callbacks
      // must not disable or overwrite the new selection.
      await page.evaluate(()=>{
        window.__studioGateCatalog=true;
        window.__studioReleaseCatalog=null;
      });
      await u4Template.selectOption("CULTA14");
      await u4Verify.click();
      await page.waitForFunction(()=>Boolean(window.__studioReleaseCatalog),null,
        {timeout:60000});
      await u4Template.selectOption("CULTA11");
      assert.equal(await u4Verify.isEnabled(),true);
      await page.evaluate(()=>{
        window.__studioGateCatalog=false;
        try{window.__studioReleaseCatalog?.()}catch{/* retired Worker */}
        window.__studioReleaseCatalog=null;
      });
      await u4Verify.click();
      await waitU4();
      assert.equal(await u4Count.textContent(),beforeEmptyCount);
      assert.equal(await u4Cells.nth(7).getAttribute("aria-label"),beforeEmptyOwner);
      console.log("STUDIO_D4_U4_CANCEL_TEMPLATE_RETRY_PASS");

      // P3-U4-R2-01: 25 distinct pinned real-native definitions + 26th
      // verified temporarily, then atomic replacement with no prior eviction.
      const p3Root=await mkdtemp(join(tmpdir(),"studio-u4-cache-"));
      try{
        await writeStudioUfoCatalogFixture(p3Root);
        for(const ext of ["MCD","PCK","TAB"]){
          const bytes=await readFile(join(p3Root,"TERRAIN","CULTIVAT."+ext));
          await writeFile(join(p3Root,"TERRAIN","DESERT."+ext),bytes);
        }
        for(let i=0;i<=18;i++)
          await writeFile(join(p3Root,"MAPS","CULTA"+String(i).padStart(2,"0")+".MAP"),
            makeU3Map(10,10,1,2));
        for(let i=0;i<=7;i++)
          await writeFile(join(p3Root,"MAPS","DESERT"+String(i).padStart(2,"0")+".MAP"),
            makeU3Map(i===7?5:10,i===7?5:10,1,1));
        await page.locator("#directory").setInputFiles(p3Root);
        await u4Template.locator('option[value="DESERT07"]').waitFor({state:"attached"});
        await workspace("map").click();
        const names=[
          ...Array.from({length:19},(_,i)=>"CULTA"+String(i).padStart(2,"0")),
          ...Array.from({length:6},(_,i)=>"DESERT"+String(i).padStart(2,"0"))
        ];
        assert.equal(names.length,25);
        for(let i=0;i<names.length;i++){
          await chooseU4(names[i]);  // genuine R02 native WASM per template
          await u4Slot(i);
          await page.locator("#battlescape-place").click();
          assert.match(await page.locator("#battlescape-status").textContent(),/DRAFT_CHANGED/,
            "native placement "+names[i]);
        }
        assert.match(await u4Count.textContent(),/25 экземпляров · 25\/25 слотов/);
        assert.match(await u4Count.textContent(),/25 проверенных определений/);
        const oldOwner=await u4Cells.nth(0).getAttribute("aria-label");
        // Unsupported candidate fails without evicting a pinned definition.
        await u4Template.selectOption("DESERT07");
        await u4Verify.click();
        await page.waitForFunction(()=>document.querySelector("#battlescape-status")
          .textContent.startsWith("ERROR"),null,{timeout:60000});
        assert.match(await page.locator("#battlescape-status").textContent(),/E_U4_UNSUPPORTED_DIMENSIONS/);
        assert.match(await u4Count.textContent(),/25 проверенных определений/);
        assert.equal(await u4Cells.nth(0).getAttribute("aria-label"),oldOwner);
        await chooseU4("DESERT06"); // 26th distinct native definition
        assert.match(await u4Count.textContent(),/25 проверенных определений/);
        assert.equal(await u4Cells.nth(0).getAttribute("aria-label"),oldOwner);
        await u4Slot(0);
        await page.locator("#battlescape-replace").click();
        assert.match(await page.locator("#battlescape-status").textContent(),/DRAFT_CHANGED/);
        assert.match(await u4Count.textContent(),/25 экземпляров · 25\/25 слотов/);
        assert.match(await u4Count.textContent(),/25 проверенных определений/);
        const updatedOwner=await u4Cells.nth(0).getAttribute("aria-label");
        assert.ok(updatedOwner.includes("DESERT06"));
        assert.ok(updatedOwner.includes("mbi-1"),"atomic replacement preserves stable instance ID");
        console.log("STUDIO_D4_U4_P3_CACHE_FULL_ATOMIC_REPLACE_PASS");

        // New source with the same mapId cannot revive an old pending result.
        await u4Template.selectOption("CULTA00"); // evicted above
        await page.evaluate(()=>{window.__studioGateCatalog=true;window.__studioReleaseCatalog=null;});
        await u4Verify.click();
        await page.waitForFunction(()=>Boolean(window.__studioReleaseCatalog),null,{timeout:60000});
        await page.locator("#directory").setInputFiles(rootDir);
        await u4Template.locator('option[value="CULTA11"]').waitFor({state:"attached"});
        await page.evaluate(()=>{
          window.__studioGateCatalog=false;
          try{window.__studioReleaseCatalog?.()}catch{/* canceled worker */}
        });
        assert.match(await u4Count.textContent(),/0 экземпляров · 0\/25 слотов/);
        assert.match(await page.locator("#battlescape-status").textContent(),/CATALOG_READY_NOT_VERIFIED/);
        console.log("STUDIO_D4_U4_STALE_ROOT_NATIVE_REPLY_REJECTED_PASS");
      }finally{await rm(p3Root,{recursive:true,force:true})}

      await page.setViewportSize({width:390,height:844});
      assert.equal(await page.locator("#battlescape-grid").isVisible(),true);
      assert.deepEqual(await page.evaluate(()=>[
        document.documentElement.scrollWidth,document.documentElement.clientWidth]),[390,390]);
      await page.setViewportSize({width:1280,height:900});
      await workspace("source").click();


      for(const [fault,code] of [
        ["tab","E_R04_TAB_OFFSET"],["pck","E_R04_FRAME_TERMINATOR"],
        ["palette","E_R04_PALETTE_RGB6"]
      ]){
        const badRoot=await mkdtemp(join(tmpdir(),"studio-ufo-thumbs-"));
        try{
          await writeStudioUfoCatalogFixture(badRoot,fault);
          await page.locator("#directory").setInputFiles(badRoot);
          await mapMenu.locator("option[value=CULTA00]").waitFor({state:"attached"});
          await mapMenu.selectOption("CULTA00");
          await page.waitForFunction(()=>!document.querySelector("#catalog-element").disabled);
          await elementMenu.click();
          await page.waitForFunction(expected=>
            [...document.querySelectorAll(".catalog-error")].some(x=>x.textContent===expected),
            code,{timeout:30000});
          assert.ok(await page.locator(".catalog-error").filter({hasText:code}).count()>0);
          await elementMenu.press("Escape");
        }finally{await rm(badRoot,{recursive:true,force:true})}
      }
      console.log("STUDIO_R04_THUMB_CORRUPT_ASSETS_PASS");

      // Large-list UX is a separate synthetic DOM stress test. Actual pixel
      // provenance was already proved above with real C++/WASM on local files.
      const stress=await page.evaluate(async()=>{
        const {ElementSpritePicker}=await import("./ufo-catalog.mjs");
        const host=document.createElement("div");
        host.id="sprite-picker-stress";
        host.className="catalog-picker";
        host.innerHTML='<button type="button" id="stress-combo"><canvas width="32" height="40" hidden></canvas><span id="catalog-element-text"></span></button>'+
          '<div class="catalog-list" id="stress-list" role="listbox" aria-label="600 test entries" hidden></div>';
        document.body.append(host);
        const button=host.querySelector("#stress-combo");
        const listbox=host.querySelector("#stress-list");
        let maximumRequestedBatch=0,requests=0;
        const picker=new ElementSpritePicker({button,listbox,onChoose:()=>{},
          decode:async (dataset,records)=>{
            if(dataset!=="STRESS")throw Error("E_STUDIO_THUMB_BINDING");
            maximumRequestedBatch=Math.max(maximumRequestedBatch,records.length);
            requests++;
            return {schema:"fgmr-ufo-catalog-thumbnails/1",dataset,frameSlot:0,
              palette_rgb8:Array.from({length:256},()=>[0,0,0]),
              items:records.map(record=>({record,frameId:0,indices_hex:"00".repeat(1280)}))};
          }});
        const entries=Array.from({length:600},(_,i)=>[
          "stress:"+i,{name:"Объект",dataset:"STRESS",record:i,part:"object",
                        rightHalf:false,tile:[0,0,0]}]);
        picker.load(entries);
        picker.open();
        const initial=listbox.querySelectorAll('[role="option"]').length;
        listbox.scrollTop=500*64;
        picker.render();
        const afterScroll=[...listbox.querySelectorAll('[role="option"]')]
          .map(el=>Number(el.dataset.index));
        const cacheLimitProbe=Array.from({length:80},(_,i)=>i);
        for(const i of cacheLimitProbe)picker.remember("stress-cache-"+i,{error:"E_R04_FRAME_INDEX"});
        const bound=picker.cache.size;
        // Check Home/End without creating all 600 option nodes.
        button.dispatchEvent(new KeyboardEvent("keydown",{key:"End",bubbles:true,cancelable:true}));
        const active=picker.active;
        const afterEnd=listbox.querySelectorAll('[role="option"]').length;
        button.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}));
        const closed=listbox.hidden;
        picker.reset();host.remove();
        return {initial,afterScroll,bound,active,afterEnd,closed,maximumRequestedBatch,requests};
      });
      assert.ok(stress.initial>0 && stress.initial<=16);
      assert.ok(stress.afterScroll.length>0 && stress.afterScroll.length<=16);
      assert.ok(stress.afterScroll.some(index=>index>=498&&index<=502));
      assert.equal(stress.bound,48);
      assert.equal(stress.active,599);
      assert.ok(stress.afterEnd>0&&stress.afterEnd<=16);
      assert.equal(stress.closed,true);
      assert.ok(stress.maximumRequestedBatch<=8);
      console.log("STUDIO_R04_THUMB_VIRTUALIZED_600_PASS",JSON.stringify(stress));
    } finally {
      await rm(rootDir,{recursive:true,force:true});
    }
  }

  assert.deepEqual(browserErrors,[]);
  assert.deepEqual(unexpected,[]);
  assert.ok(requests.length>0);
  assert.ok(requests.every(x=>x.method==="GET"&&x.url.startsWith(url+"/")));
  assert.deepEqual([...new Set(requests.map(x=>new URL(x.url).pathname))].sort(),
    [...new Set(requests.map(x=>new URL(x.url).pathname))].filter(x=>allowed.has(x)).sort());
  console.log("STUDIO_S2B_BROWSER_PASS: real WASM R06/R05, local File API, negative cases, no external requests");
}finally{await browser.close();server.close()}

network.assertLocal();
