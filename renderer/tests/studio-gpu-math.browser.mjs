// Exact checkout, real Chromium, local-only diagnostic source; no product asset changes.
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {chromium} from "playwright";
import {localBrowserContext} from "./local-browser.mjs";
import {mathLanes,buildDetailFixture,buildMotifFixture,runStudioGpuWitness} from "./studio-gpu-witness.mjs";
const lane=process.argv[2];
assert.ok(process.argv.length===3&&mathLanes.includes(lane),"E_STUDIO_MATH_LANE");
assert.equal(process.env.FGM_WEBGPU_PRESENTATION,"1");
assert.ok(process.env.DISPLAY,"E_STUDIO_PRESENTATION_DISPLAY");
const revision=execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim();
if(process.env.SOURCE_REV)assert.equal(revision,process.env.SOURCE_REV);
const source=await readFile("renderer/studio/r05-view.mjs");
assert.deepEqual(source,execFileSync("git",["show","HEAD:renderer/studio/r05-view.mjs"]));
const unexpected=[];
const server=createServer((req,res)=>{
  const path=new URL(req.url,"http://localhost").pathname;
  if(req.method!=="GET"||!["/","/r05-view.mjs","/favicon.ico"].includes(path)){
    unexpected.push(req.method+" "+path);res.writeHead(404).end();return;
  }
  if(path==="/favicon.ico"){res.writeHead(204).end();return;}
  if(path==="/r05-view.mjs"){res.writeHead(200,{"Content-Type":"text/javascript; charset=utf-8","Cache-Control":"no-store"}).end(source);return;}
  res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"}).end("<!doctype html><meta charset=utf-8><title>FGM GPU witness</title>");
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
let browser,network;
try{
  browser=await chromium.launch({headless:true,executablePath:process.env.FGM_CHROMIUM,args:["--no-sandbox","--enable-unsafe-webgpu","--use-angle=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist","--enable-gpu","--enable-features=Vulkan","--use-vulkan=swiftshader"]});
  network=await localBrowserContext(browser);
  const page=await network.context.newPage();
  await page.goto("http://127.0.0.1:"+server.address().port);
  const detail=await page.evaluate(buildDetailFixture),motif=await page.evaluate(buildMotifFixture);
  await runStudioGpuWitness(page,lane,detail.text,motif);
  assert.deepEqual(unexpected,[]);network.assertLocal();
  console.log("STUDIO_GPU_MATH_SOURCE_PASS",JSON.stringify({revision,lane,sha256:createHash("sha256").update(source).digest("hex")}));
}finally{try{await browser?.close()}finally{server.close()}}
