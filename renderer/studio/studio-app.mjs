// R02/R03/R04/R05/R06/C05 execute in pinned WASM.
import { syntheticFixture } from "./synthetic.mjs";
import { paintR05, sha256, verifyR05Observation, fitTreeOptical, opticalTreePackage, paintTreeComparison, paintTreeOptical, surfaceComparison, surfaceRecipe, paintSurfaceComparison, paintObservedOptical, agentShapes, fitAgentPrototype, publishedPrototypes, galleryPan, agentPrototypePackage, paintMarsMicro, createMarsMicroGpu, seatResearchRevision, buildSeatResearchBundle, currentSeatRevision, buildCurrentSeatBundle, reliefSeatRevision, buildReliefSeatBundle, createAnalyticGalleryGpu, admitAnalyticBundle, readAnalyticBundleBytes, paintAnalyticPacket, analyticBundleLimit } from "./r05-view.mjs";
import { indexGameFolder, resolveFile, mapRoutePresence, catalogElementKey, ElementSpritePicker, verifyCatalogThumbnails, paintCatalogSprite } from "./ufo-catalog.mjs";
const CORE = "ba91a5e96d9f4f9580c9b2e9a9460b97acb7f01b";
const MAX = 4 * 1024 * 1024, CHUNK = 16384;
const $ = id => document.getElementById(id);
const fields = ["map","loft","pck","tab","palette"];
let selected = new Map(), activeWorker = null, activeController = null, generation = 0, result = null;
let sourceMode = "empty", catalog = null, inspectedMap = null;
let selectedPlacement=null,placementPage=null,placementEpoch=0,placementLoading=null,choosingPlacement=false;
let objectDraft=null,objectLastError="";
const mapMenu = $("catalog-map"), elementMenu = $("catalog-element");
const thumbnailPicker = new ElementSpritePicker({
  button:elementMenu,listbox:$("catalog-element-options"),decode:decodeCatalogSprites,
  onChoose:()=>elementMenu.dispatchEvent(new Event("change",{bubbles:true}))
});
let yaw = -0.78, pitch = .57, zoom = 1, mesh = null, drag = null, observation = null;
let op2Fit=null,op2Package=null,op2Recipe=null,op2Comparison=null,op2Inspect=null,op2Binding=null;
const op2Free=()=>["optical","optical-color","optical-origin"].includes(modeControl.value);
const op2Mode=()=>modeControl.value.startsWith("optical");
function op2Reset(){
  op2Fit=null;op2Package=null;op2Recipe=null;op2Comparison=null;op2Inspect=null;op2Binding=null;
  $("op2-recipe-save").disabled=true;$("op2-recipe-load").disabled=true;$("op2-recipe-load").value="";
  $("op2-r05").disabled=true;$("op2-inspect").textContent="";
  $("op2-fit").disabled=true;$("op2-export").disabled=true;
  for(const option of modeControl.options)if(option.value.startsWith("optical"))option.disabled=true;
  if(op2Mode())modeControl.value="overlay";
  $("op2-status").dataset.state="NO_SOURCE";$("op2-status").textContent="OP2 · Сначала реконструируйте исходную часть «Объект».";
}
const view = $("preview"), context = view.getContext("2d");
const modeControl = $("view-mode");
const hints = {
  original: "Полный исходный кадр 32×40 в выбранной палитре.",
  reconstructed: "Голубым показан силуэт проверенной FGM-занятости в проекции R05.",
  overlay: "Зелёный — совпадение, голубой — только реконструкция, янтарный — только оригинал.",
  difference: "Голубой — только реконструкция, янтарный — только оригинал.",
  collision: "Проекция игровой LOFT-занятости на плоскость R05. Пурпурный отмечает пиксели, покрытые занятыми вокселями.",
  mesh: "Диагностический вид сетки OBJ. Мышью вращайте, колесом изменяйте масштаб.",
  optical: "OP2 · Оптическая гипотеза дерева. Мышью вращайте, колесом изменяйте масштаб. Скрытая форма и освещение не восстановлены из оригинала.",
  "optical-compare": "OP2 · Силуэт гипотезы в R05: зелёный — совпадение, голубой — лишнее, янтарный — недостающее.",
  "optical-color":"Цвет оригинала без повторного освещения. Серый — скрытая сторона; охра — неоднозначность; лиловый — вне кадра; голубовато-серый — прозрачный пиксель. Мышь — вращение, колесо — масштаб.",
  "optical-origin":"Происхождение: зелёный — условная привязка наблюдения; серый — скрытая сторона; охра — неоднозначность; лиловый — вне кадра; голубовато-серый — прозрачность.",
  "optical-r05":"Оригинал, геометрия 1.33 и цветная гипотеза в одной исходной проекции, одинаковый масштаб и якорь.",
  "optical-error":"Янтарный — нет поверхности, голубой — лишняя форма, зелёный — цвет привязан, охра — неопределённость."
};
const validId = s => /^[A-Za-z0-9_-]{1,48}$/.test(s);
const setState = (state, message) => {
  $("status").dataset.state = state;
  $("status").textContent = state + " · " + message;
};
function updateRunButton() {
  const pageReady=Boolean(inspectedMap && placementPage &&
    placementPage.map===inspectedMap.mapId &&
    placementPage.sourceDigest===inspectedMap.sourceDigest &&
    String(placementPage.floor)===$("source-floor").value);
  const type=pageReady?inspectedMap.elements.get(elementMenu.value):null;
  const bound=sourceMode==="manual" || (pageReady &&
    ((Boolean(selectedPlacement) && selectedPlacement.tile[2]===placementPage.floor) ||
     type?.tile[2]===placementPage.floor));
  $("run").disabled=Boolean(activeWorker) || !bound;
  // Do not advertise a runnable selected type when its representative is on
  // another floor or the verified R02 page has not arrived.
  if(sourceMode==="catalog"&&inspectedMap?.elements.has(elementMenu.value)&&
     ["READY","BLOCKED"].includes($("status").dataset.state)){
    const representative=inspectedMap.elements.get(elementMenu.value);
    if(activeWorker||!pageReady)setState("BLOCKED","Ожидание проверенной страницы R02");
    else if(!bound)setState("BLOCKED","Выбранный тип находится на этаже Z="+representative.tile[2]+". Выберите этот этаж или размещение.");
    else setState("READY","Элемент готов к реконструкции");
  }
}
// Owner-issued Source evidence: a native-verified R05 is never inferred from an OBJ frame.
function u5SourceEvidence(){
  const state=op2Mode()?"OPTICAL_HYPOTHESIS":observation&&modeControl.value!=="mesh"?"R05_READY":mesh?"OBJ_DIAGNOSTIC":"NO_VERIFIED_VIEW";
  const proof=result?JSON.parse(result.proof):null;
  return {state,generation,sourcePartRef:result?selectedPlacement?.sourcePartRef??null:null,
    sourceDigest:result?inspectedMap?.sourceDigest??null:null,
    modelSha256:proof?.model_sha256??null,mode:modeControl.value};
}
function u5PublishSource(state){
  document.dispatchEvent(new CustomEvent("fgm-studio:source-evidence",
    {detail:{...u5SourceEvidence(),...(state?{state}:{})}}));
}
// A source mutation invalidates the entire prior run, including its async replies.
function invalidateRun() {
  ++generation;
  if(activeController) activeController.abort();
  if(activeWorker) activeWorker.terminate();
  activeWorker=null;activeController=null;
  result=null;mesh=null;observation=null;drag=null;op2Reset();
  $("downloads").replaceChildren();
  $("metrics").textContent="Результатов пока нет";
  $("stage").textContent="Алгоритм r06-cell/1, одна атомарная операция step";
  updateRunButton();$("cancel").disabled=true;
  paint();u5PublishSource("SOURCE_INVALIDATED");
}
function resetElements() {
  // Invalidate the old source's semantic applicability BEFORE any async File/Worker read.
  if(objectDraft)objectDraft.stale=true;
  u3Reset();
  inspectedMap=null;selectedPlacement=null;placementPage=null;placementLoading=null;++placementEpoch;
  $("source-placement-panel").hidden=true;
  $("source-grid").replaceChildren();$("source-floor").replaceChildren();
  $("source-floor").disabled=true;$("source-prev").disabled=true;$("source-next").disabled=true;
  $("source-page-status").textContent="Нет размещений";
  $("source-placement-status").textContent="Часть исходной клетки не выбрана.";
  thumbnailPicker.reset();renderObjectDraft();u3RenderLibrary();
}
function resetCatalog() {
  catalog=null;
  resetElements();
  mapMenu.replaceChildren(new Option("— выбрать карту —",""));
  mapMenu.disabled=true;
}
function setSource(mode) {
  sourceMode=mode;
  u4Reset();
  resetCatalog();
  selected=new Map();
  clearBindings();
  invalidateRun();
  $("manual-fields").disabled=mode!=="manual";
  $("catalog-summary").textContent=mode==="manual" ? "Выбрана ручная привязка." : "Выберите папку игры.";
}
function clearBindings() {
  for(const id of fields) {
    const sel=$(id);
    sel.replaceChildren(new Option("— выбрать —",""));
  }
  $("dataset-lines").value="";
  $("file-summary").textContent="Нет выбранных файлов";
}
function selectFiles(files) {
  // Fail closed even when file validation throws. Never retain a previous pack.
  setSource("manual");
  const candidate = new Map();
  for (const file of files) {
    const name=file.webkitRelativePath || file.name;
    if(!name || candidate.has(name)) throw Error("E_STUDIO_DUPLICATE_FILE");
    candidate.set(name,file);
  }
  // Publish the complete validated map in one step; never a partial selection.
  selected=candidate;
  const options = [...candidate.keys()].sort((a,b)=>a.localeCompare(b,"ru"));
  for (const id of fields) {
    const sel = $(id);
    sel.replaceChildren(new Option("— выбрать —",""));
    for (const name of options) sel.add(new Option(name,name));
    const patterns = {map:/\.map$/i,loft:/loftemps/i,pck:/\.pck$/i,tab:/\.tab$/i,palette:/palettes\.dat$|\.pal$/i};
    const match=options.filter(name=>patterns[id].test(name));
    if (match.length===1) sel.value=match[0];
  }
  const mcd=options.filter(name=>/\.mcd$/i.test(name));
  $("dataset-lines").value=mcd.map(name=>{
    const id=name.split("/").at(-1).replace(/\.mcd$/i,"").replace(/[^A-Za-z0-9_-]/g,"_");
    return id+"="+name;
  }).join("\n");
  $("file-summary").textContent=selected.size+" выбранных файлов; MCD порядок необходимо проверить вручную";
}
$("local-files").addEventListener("change",ev=>{
  const files=ev.target.files;
  try {selectFiles(files);setState("READY","Файлы выбраны локально")}
  catch(error){setSource("empty");setState("ERROR",error.message)}
});
$("directory").addEventListener("change",ev=>{
  if(!ev.target.files.length)return;
  void scanFolder(ev.target.files);
  ev.target.value="";
});
$("demo").addEventListener("click",()=>{
  try {
  selectFiles(syntheticFixture());
  for(const id of fields) $(id).value=id;
  $("dataset-lines").value="BLANKS=blanks\nTERRAIN=terrain";
  $("sprite-dataset").value="TERRAIN";
  $("part").value="north_wall";$("tile-x").value=0;$("tile-y").value=0;$("tile-z").value=0;
  $("slot").value=0;$("tab-bits").value=16;$("palette-index").value=0;$("material").value="stone";
  setState("READY","Свободная синтетическая клетка");
  } catch(error) {
    setSource("empty");
    setState("ERROR",error.message);
  }
});
// Any change to the source binding or RunSpec invalidates the displayed model.
for(const id of [...fields,"dataset-lines","sprite-dataset","tile-x","tile-y","tile-z",
  "part","slot","tab-bits","palette-index","material"]) {
  $(id).addEventListener("input",()=>{
    if(sourceMode!=="manual")return;
    invalidateRun();
    setState("READY","Параметры или привязки изменены; выполните новый запуск");
  });
}
function boundInteger(id,max) {
  const v=$(id).value;
  if(!/^(0|[1-9]\d*)$/.test(v) || Number(v)>max)throw Error("E_STUDIO_PARAMETER");
  return Number(v);
}
function inputSpec() {
  if(sourceMode==="catalog")return catalogInputSpec();
  const filenames=fields.map(id=>$(id).value);
  if(filenames.some(x=>!selected.has(x)))throw Error("E_STUDIO_MISSING_FILE");
  const lines=$("dataset-lines").value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  if(!lines.length||lines.length>16)throw Error("E_STUDIO_DATASET_ORDER");
  const datasets=[], inputs=new Map(), used=new Set();
  function bind(path,logical) {
    if(!selected.has(path) || used.has(path))throw Error("E_STUDIO_BINDING");
    used.add(path);inputs.set(logical,selected.get(path));return logical;
  }
  const map=bind($( "map").value,"map"),loft=bind($("loft").value,"loft");
  for(const [i,line] of lines.entries()) {
    const pos=line.indexOf("=");
    if(pos<1)throw Error("E_STUDIO_DATASET_ORDER");
    const id=line.slice(0,pos).trim(),path=line.slice(pos+1).trim();
    if(!validId(id)||datasets.some(d=>d.id===id))throw Error("E_STUDIO_DATASET_ORDER");
    datasets.push({id,file:bind(path,"ds"+i)});
  }
  const spriteId=$("sprite-dataset").value.trim();
  if(!datasets.some(d=>d.id===spriteId))throw Error("E_STUDIO_SPRITE_BINDING");
  const pck=bind($("pck").value,"pck"),tab=bind($("tab").value,"tab"),palette=bind($("palette").value,"palette");
  const material=$("material").value.trim();
  if(!/^[a-z][a-z0-9_]{0,47}$/.test(material))throw Error("E_STUDIO_MATERIAL");
  checkInputSizes(inputs);
  return {inputs,spec:{
    algorithm:"r06-cell/1",coreRevision:CORE,budget:6144,
    sourceBindings:{map,loft,datasets,sprite:{dataset:spriteId,pck,tab,palette}},
    parameters:{tile:[boundInteger("tile-x",254),boundInteger("tile-y",254),boundInteger("tile-z",254)],
      part:$("part").value,material,frameSlot:boundInteger("slot",7),
      tabBits:Number($("tab-bits").value),paletteIndex:boundInteger("palette-index",8191)}
  }};
}
function checkInputSizes(inputs) {
  const sizes=[...inputs.values()].map(value=>value instanceof Uint8Array ? value.length : value.size);
  if(inputs.size>21 || sizes.some(size=>size===0) || sizes.reduce((total,size)=>total+size,0)>MAX)
    throw Error("E_STUDIO_LIMIT");
}
const hex = bytes => {
  const digits="0123456789abcdef";let s="";
  for(const b of bytes)s+=digits[b>>>4]+digits[b&15];
  return s;
};
function connection(worker,signal) {
  return request => new Promise((resolve,reject)=>{
    if(signal.aborted){reject(Error("E_STUDIO_CANCELLED"));return}
    const cleanup=()=>{worker.removeEventListener("message",onReply);worker.removeEventListener("error",onError);signal.removeEventListener("abort",onAbort)};
    const onReply=e=>{
      cleanup();
      try {
        if(typeof e.data!=="string")throw Error("E_STUDIO_TRANSPORT");
        const row=JSON.parse(e.data);
        if(row.error)throw Error(row.error);
        resolve(row);
      }catch(error){reject(error)}
    };
    const onError=()=>{cleanup();reject(Error("E_STUDIO_WORKER"))};
    const onAbort=()=>{cleanup();reject(Error("E_STUDIO_CANCELLED"))};
    signal.addEventListener("abort",onAbort,{once:true});
    worker.addEventListener("message",onReply,{once:true});
    worker.addEventListener("error",onError,{once:true});
    worker.postMessage(JSON.stringify({v:1,...request}));
  });
}
function openWorker() {
  const worker=new Worker("./engine/worker.mjs",{type:"module"});
  activeWorker=worker;
  activeController=new AbortController();
  updateRunButton();
  return {worker,call:connection(worker,activeController.signal)};
}
function closeWorker(worker) {
  if(worker)worker.terminate();
  if(activeWorker===worker){activeWorker=null;activeController=null}
  updateRunButton();
}
function ensureCurrent(epoch) {
  if(epoch!==generation)throw Error("E_STUDIO_CANCELLED");
}
async function appendInputs(call,inputs,epoch,progress) {
  let sent=0;
  for(const [name,input] of inputs) {
    const bytes=input instanceof Uint8Array ? input : new Uint8Array(await input.arrayBuffer());
    ensureCurrent(epoch);
    for(let offset=0;offset<bytes.length;offset+=CHUNK) {
      const chunk=bytes.subarray(offset,offset+CHUNK);
      await call({action:"append",file:name,offset,hex:hex(chunk)});
      ensureCurrent(epoch);
      sent+=chunk.length;
      if(progress)progress(sent);
    }
  }
}
const catalogErrors={
  E_STUDIO_CATALOG_ROOT:"Выберите папку одной установки игры с каталогами MAPS, TERRAIN и GEODATA.",
  E_STUDIO_CATALOG_MAPS:"В папке игры нет тактических карт.",
  E_STUDIO_CATALOG_DUPLICATE:"В папке найдены совпадающие имена ресурсов.",
  E_STUDIO_DUPLICATE_FILE:"В папке найдены повторяющиеся пути.",
  E_STUDIO_CATALOG_INDEX_LIMIT:"Список путей слишком длинный. Выберите папку самой игры.",
  E_STUDIO_CATALOG_PATH:"В выбранной папке есть неподдерживаемый путь.",
  E_R02_MAP_LENGTH:"Размер карты не соответствует её заголовку.",
  E_R02_MAP_HEADER:"Карта повреждена или пуста.",
  E_STUDIO_LIMIT:"Файлы карты превышают лимит реконструкции."
};
function showCatalogError(error, fallback) {
  const code=/^E_[A-Z0-9_]+$/.test(error.message)?error.message:"E_STUDIO_UI";
  const message=(catalogErrors[code]??fallback)+" ("+code+")";
  $("catalog-summary").textContent=message;
  u3Status("ERROR · "+code+" · "+message);
  setState("ERROR",message);
}
async function scanFolder(files) {
  setSource("catalog");
  $("catalog-summary").textContent="Проверяю состав папки…";
  const epoch=generation;
  let worker=null;
  try {
    const {index,request}=indexGameFolder(files);
    let call;
    ({worker,call}=openWorker());
    const {catalog:result}=await call(request);
    ensureCurrent(epoch);
    if(result?.schema!=="fgmr-ufo-library/1")throw Error("E_STUDIO_CATALOG_SCHEMA");
    const maps=new Map(result.maps.map(map=>[map.id,map]));
    const usable=result.maps.filter(map=>map.datasets && !map.missing.length).length;
    catalog={index,maps,result};
    u4CatalogReady();
    for(const map of result.maps) {
      const state=!map.datasets ? " · профиль неизвестен" : map.missing.length ? " · неполный комплект" : "";
      mapMenu.add(new Option(map.name+" ("+map.id+")"+state,map.id));
    }
    mapMenu.disabled=false;
    u3RenderLibrary();
    $("file-summary").textContent="Тактических карт: "+result.maps.length+". Готовы к выбору: "+usable+".";
    $("catalog-summary").textContent=usable ? "Выберите карту, затем элемент." : "Проверьте состав папки по списку карт.";
    setState("READY","Папка игры проверена");
  } catch(error) {
    if(epoch===generation)showCatalogError(error,"Не удалось открыть каталог игры.");
  } finally {
    closeWorker(worker);
  }
}
async function inspectSelectedMap() {
  resetElements();
  invalidateRun();
  const snapshot=catalog;
  const map=snapshot?.maps.get(mapMenu.value);
  if(!map){$("catalog-summary").textContent="Выберите карту.";return}
  if(!map.datasets || map.missing.length) {
    $("catalog-summary").textContent=!map.datasets ? "Профиль этой карты неизвестен." :
      "Для этой карты не хватает файлов "+map.missing.join(", ")+".";
    u3RenderLibrary();
    u3Status(!map.datasets
      ? "PROFILE_UNKNOWN · исходный MAP "+map.id+" не имеет подтверждённого MCD-профиля."
      : "INCOMPLETE · блок "+map.id+" не имеет полного набора исходных файлов.");
    setState("READY","Выберите карту с полным комплектом");
    return;
  }
  const epoch=generation;
  $("catalog-summary").textContent="Читаю элементы карты…";
  setState("READY","Определяю элементы карты");
  let worker=null;
  try {
    const {index,result}=snapshot;
    const datasets=map.datasets.map((id,i)=>({id,file:"ds"+i}));
    const files=new Map([["map",resolveFile(index,map.path)],
      ...datasets.map(({id,file})=>[file,resolveFile(index,result.terrain[id].mcd)])]);
    checkInputSizes(files);
    let call;
    ({worker,call}=openWorker());
    const entries=await Promise.all([...files].map(async ([id,file])=>[id,new Uint8Array(await file.arrayBuffer())]));
    ensureCurrent(epoch);
    const inputs=new Map(entries);
    await appendInputs(call,inputs,epoch);
    const {catalog:report}=await call({action:"catalog-map",map:map.id});
    ensureCurrent(epoch);
    if(report?.schema!=="fgmr-ufo-map-elements/1" || report.map!==map.id)
      throw Error("E_STUDIO_CATALOG_SCHEMA");
    // Same exact staged MAP/MCD bytes, same R02 native decoder, bounded page.
    const {catalog:placements}=await call({
      action:"catalog-placements",map:map.id,floor:0,offset:0,limit:128,sourceDigest:""
    });
    ensureCurrent(epoch);
    verifyPlacementPage(placements,map.id,null,0,0);
    const elements=new Map(report.elements.map(entry=>[catalogElementKey(map.id,entry),entry]));
    inspectedMap={inputs,datasets,elements,mapId:map.id,dimensions:report.dimensions,
                  sourceDigest:placements.sourceDigest};
    thumbnailPicker.load([...elements],{slot:0,paletteIndex:result.paletteIndex});
    const floors=$("source-floor");
    for(let z=0;z<report.dimensions[2];z++)floors.add(new Option("Z = "+z,String(z)));
    floors.value="0";floors.disabled=false;
    $("source-placement-panel").hidden=false;
    renderPlacementPage(placements);
    renderObjectDraft();
    u3MapReady();
    $("catalog-summary").textContent=elements.size ? "Выберите элемент для реконструкции." : "В этой карте нет распознанных элементов.";
    setState("READY","Элементы карты готовы");
  } catch(error) {
    if(epoch===generation)showCatalogError(error,"Не удалось прочитать элементы карты.");
  } finally {
    closeWorker(worker);
  }
}
async function decodeCatalogSprites(dataset,records,signal) {
  const epoch=generation,snapshot=catalog,current=inspectedMap;
  if(!snapshot || !current || signal.aborted || !current.datasets.some(x=>x.id===dataset))
    throw Error("E_STUDIO_CANCELLED");
  const terrain=snapshot.result.terrain[dataset];
  if(!terrain)throw Error("E_STUDIO_THUMB_BINDING");
  const id=current.datasets.find(x=>x.id===dataset).file;
  const inputs=new Map([
    ["mcd",current.inputs.get(id)],
    ["pck",resolveFile(snapshot.index,terrain.pck)],
    ["tab",resolveFile(snapshot.index,terrain.tab)],
    ["palette",resolveFile(snapshot.index,snapshot.result.palette)]
  ]);
  checkInputSizes(inputs);
  const worker=new Worker("./engine/worker.mjs",{type:"module"});
  const call=connection(worker,signal);
  try{
    await appendInputs(call,inputs,epoch);
    ensureCurrent(epoch);
    const {thumbnails}=await call({
      action:"catalog-thumbnails",dataset,records,frameSlot:0,
      tabBits:snapshot.result.tabBits,paletteIndex:snapshot.result.paletteIndex
    });
    ensureCurrent(epoch);
    if(signal.aborted)throw Error("E_STUDIO_CANCELLED");
    return thumbnails;
  }finally{worker.terminate()}
}


// D4-U1: this module remains the only owner of source selection/Worker revisions.
// Read-only typed source placements are materialized by the native R02 decoder.
function verifyPlacementPage(page,mapId,digest,floor,offset) {
  if(page?.schema!=="fgmr-ufo-map-placements/1"||page.map!==mapId||
     page.floor!==floor||page.offset!==offset||
     !/^[0-9a-f]{64}$/.test(page.sourceDigest)|| (digest && page.sourceDigest!==digest)||
     !Array.isArray(page.dimensions)||page.dimensions.length!==3||
     !Number.isSafeInteger(page.total)||page.total<0||
     !Array.isArray(page.placements)||page.placements.length>128||
     page.placements.length>page.total-page.offset)
    throw Error("E_STUDIO_PLACEMENTS_SCHEMA");
  const ids=new Set();
  for(const entry of page.placements){
    if(typeof entry.sourcePartRef!=="string"||
       !entry.sourcePartRef.startsWith(page.sourceDigest+"/")||
       ids.has(entry.sourcePartRef)||
       !Array.isArray(entry.tile)||entry.tile.length!==3||
       entry.tile[2]!==floor ||
       entry.tile.some((n,i)=>!Number.isInteger(n)||n<0||n>=page.dimensions[i])||
       !["floor","west_wall","north_wall","object"].includes(entry.part)||
       !Number.isInteger(entry.record)||entry.record<0||
       typeof entry.dataset!=="string")
      throw Error("E_STUDIO_PLACEMENTS_SCHEMA");
    ids.add(entry.sourcePartRef);
  }
  if(page.nextOffset!==null && page.nextOffset!==page.offset+page.placements.length)
    throw Error("E_STUDIO_PLACEMENTS_SCHEMA");
  if(page.nextOffset===null && page.offset+page.placements.length!==page.total)
    throw Error("E_STUDIO_PLACEMENTS_SCHEMA");
  return page;
}
function renderSelectedPlacement() {
  const p=selectedPlacement;
  $("source-placement-status").textContent=p
    ? "R02 "+p.sourcePartRef+" · ("+p.tile.join(",")+") "+p.part+
      " · "+p.dataset+" №"+p.record+" · "+(p.rightHalf?"R05 правая половина":"R05 полный кадр")+
      " · проверено по локальному MAP/MCD, семантический объект ещё не определён."
    : "Отдельное размещение не выбрано; список типов R04 остаётся доступным.";
  renderObjectDraft();
}
function renderPlacementPage(page) {
  const pageEpoch=placementEpoch;
  placementPage=page;
  const grid=$("source-grid");
  grid.replaceChildren();
  grid.style.gridTemplateColumns="repeat("+page.dimensions[0]+",minmax(80px,1fr))";
  const cells=new Map(),buttons=[];
  for(const placement of page.placements){
    const [x,y,z]=placement.tile;
    const key=x+","+y;
    let tile=cells.get(key);
    if(!tile){
      tile=document.createElement("div");tile.className="source-cell";
      tile.style.gridColumn=String(x+1);tile.style.gridRow=String(y+1);
      const label=document.createElement("small");label.textContent=x+","+y+" · Z"+z;
      tile.append(label);cells.set(key,tile);grid.append(tile);
    }
    const button=document.createElement("button");
    button.type="button";button.dataset.sourcePartRef=placement.sourcePartRef;
    button.dataset.x=String(x);button.dataset.y=String(y);button.dataset.part=placement.part;
    button.title=placement.name+" · "+placement.dataset+" №"+placement.record+
      " · ("+placement.tile.join(",")+")";
    button.setAttribute("aria-label",button.title);
    button.setAttribute("aria-pressed",String(selectedPlacement?.sourcePartRef===placement.sourcePartRef));
    button.textContent=({floor:"Пол",west_wall:"З",north_wall:"С",object:"О"})[placement.part];
    button.addEventListener("click",()=>{
      // Detached/old-floor buttons must never cancel a newer native page request.
      if(!button.isConnected || pageEpoch!==placementEpoch || placementPage!==page ||
         inspectedMap?.mapId!==page.map ||
         inspectedMap?.sourceDigest!==page.sourceDigest ||
         $("source-floor").value!==String(page.floor))return;
      // Existing original R04 thumbnail picker remains the ONLY sprite decoder/UI.
      // Type-level picker selection intentionally uses its representative tile;
      // R06 gets the occurrence's real native coordinate only via selectedPlacement.
      const entries=thumbnailPicker.items;
      const position=entries.findIndex(({entry})=>entry.part===placement.part &&
        entry.dataset===placement.dataset && entry.record===placement.record &&
        entry.rightHalf===placement.rightHalf);
      if(position<0){$("source-placement-status").textContent="E_STUDIO_PLACEMENTS_TYPE";return}
      choosingPlacement=true;
      try{thumbnailPicker.choose(position)}finally{choosingPlacement=false}
      selectedPlacement=placement;
      for(const b of buttons)b.setAttribute("aria-pressed",String(b===button));
      renderSelectedPlacement();
      updateRunButton();
      button.focus();
    });
    tile.append(button);buttons.push(button);
  }
  for(let i=0;i<buttons.length;i++){
    const btn=buttons[i];
    btn.addEventListener("keydown",e=>{
      if(!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Home","End"].includes(e.key))return;
      e.preventDefault();
      const [x,y]=[Number(btn.dataset.x),Number(btn.dataset.y)];
      let dest;
      if(e.key==="Home")dest=buttons[0];
      else if(e.key==="End")dest=buttons.at(-1);
      else{
        const [dx,dy]=e.key==="ArrowLeft"?[-1,0]:e.key==="ArrowRight"?[1,0]:
          e.key==="ArrowUp"?[0,-1]:[0,1];
        dest=buttons.find(b=>Number(b.dataset.x)===x+dx&&
          Number(b.dataset.y)===y+dy&&b.dataset.part===btn.dataset.part);
        if(!dest)dest=buttons[Math.max(0,Math.min(buttons.length-1,i+(dx+dy)))];
      }
      dest?.focus();
    });
  }
  $("source-prev").disabled=page.offset===0;
  $("source-next").disabled=page.nextOffset===null;
  $("source-page-status").textContent="R02: "+page.total+" частей на этаже Z="+page.floor+
    " · показано "+(page.offset+1)+"–"+(page.offset+page.placements.length)+
    " · страница "+(Math.floor(page.offset/128)+1)+
    " · SHA-256 "+page.sourceDigest.slice(0,12)+"… (не аутентификация).";
  renderSelectedPlacement();
}
async function loadPlacementPage(floor,offset) {
  const current=inspectedMap;
  if(!current || !catalog || activeWorker)return;
  const epoch=generation,token=++placementEpoch;
  // Pending request identity is needed only to retry a same-source R04 choice.
  placementLoading={mapId:current.mapId,sourceDigest:current.sourceDigest,floor,offset,token};
  const focusNav=document.activeElement===$("source-next")?"next":
    document.activeElement===$("source-prev")?"prev":null;
  // Retire old page synchronously before yielding to any Worker/file operation.
  placementPage=null;
  $("source-grid").replaceChildren();
  $("source-prev").disabled=true;$("source-next").disabled=true;
  $("source-page-status").textContent="Нативная загрузка R02…";
  $("source-placement-status").textContent="Страница исходных размещений загружается.";
  updateRunButton();
  let worker=null;
  try {
    let call;({worker,call}=openWorker());
    await call({action:"clear"});
    await appendInputs(call,current.inputs,epoch);
    ensureCurrent(epoch);
    const {catalog:page}=await call({
      action:"catalog-placements",map:current.mapId,floor,offset,limit:128,
      sourceDigest:current.sourceDigest
    });
    ensureCurrent(epoch);
    if(token!==placementEpoch || current!==inspectedMap ||
       $("source-floor").value!==String(floor))throw Error("E_STUDIO_CANCELLED");
    verifyPlacementPage(page,current.mapId,current.sourceDigest,floor,offset);
    renderPlacementPage(page);
    updateRunButton();
    if(focusNav){
      const preferred=$("source-"+focusNav);
      const other=$("source-"+(focusNav==="next"?"prev":"next"));
      (preferred.disabled ? (other.disabled ? $("source-floor") : other) : preferred).focus();
    }
  }catch(error) {
    if(token===placementEpoch && current===inspectedMap && epoch===generation) {
      // Failed page must not expose a previous R06 receipt or runnable old tile.
      selectedPlacement=null;
      invalidateRun();
      renderSelectedPlacement();
      $("source-page-status").textContent="Не удалось прочитать размещения: "+error.message;
      $("source-prev").disabled=true;$("source-next").disabled=true;
      if(focusNav)$("source-floor").focus();
    }
  }finally{
    if(placementLoading?.token===token)placementLoading=null;
    closeWorker(worker);
  }
}
$("source-floor").addEventListener("change",()=>{
  // Different floor changes the active source coordinate; invalidate R06.
  selectedPlacement=null;invalidateRun();
  renderSelectedPlacement();
  if(inspectedMap?.elements.has(elementMenu.value))
    setState("BLOCKED","Ожидание проверенной страницы R02");
  void loadPlacementPage(Number($("source-floor").value),0);
});
$("source-prev").addEventListener("click",()=> {
  if(placementPage && placementPage.offset>0)
    void loadPlacementPage(placementPage.floor,Math.max(0,placementPage.offset-128));
});
$("source-next").addEventListener("click",()=>{
  if(placementPage?.nextOffset!==null && placementPage?.nextOffset!==undefined)
    void loadPlacementPage(placementPage.floor,placementPage.nextOffset);
});

function catalogInputSpec() {
  if(!inspectedMap || !placementPage ||
     placementPage.sourceDigest!==inspectedMap.sourceDigest ||
     placementPage.floor!==Number($("source-floor").value) ||
     (selectedPlacement && (selectedPlacement.tile[2]!==placementPage.floor ||
       !selectedPlacement.sourcePartRef.startsWith(placementPage.sourceDigest+"/"))))
    throw Error("E_STUDIO_PLACEMENTS_STALE");
  const element=selectedPlacement ?? inspectedMap?.elements.get(elementMenu.value);
  if(!element || !catalog || element.tile?.[2]!==placementPage.floor)
    throw Error("E_STUDIO_CATALOG_BINDING");
  const {index,result}=catalog;
  const terrain=result.terrain[element.dataset];
  const inputs=new Map(inspectedMap.inputs);
  for(const [name,path] of [["loft",result.loft],["pck",terrain.pck],["tab",terrain.tab],["palette",result.palette]])
    inputs.set(name,resolveFile(index,path));
  checkInputSizes(inputs);
  return {inputs,element,spec:{
    algorithm:"r06-cell/1",coreRevision:CORE,budget:6144,
    sourceBindings:{map:"map",loft:"loft",datasets:inspectedMap.datasets,
      sprite:{dataset:element.dataset,pck:"pck",tab:"tab",palette:"palette"}},
    parameters:{tile:element.tile,part:element.part,material:"stone",frameSlot:0,
      tabBits:result.tabBits,paletteIndex:result.paletteIndex}
  }};
}
mapMenu.addEventListener("change",()=>void inspectSelectedMap());
elementMenu.addEventListener("change",()=>{
  // R04 type selection invalidates R06, but it must not strand a pending R02 page.
  // Retain only an exact same-map/digest/floor request, never an obsolete source.
  const pending=placementLoading;
  const retry=pending && inspectedMap && catalog &&
    pending.mapId===inspectedMap.mapId &&
    pending.sourceDigest===inspectedMap.sourceDigest &&
    String(pending.floor)===$("source-floor").value
    ? {floor:pending.floor,offset:pending.offset} : null;
  selectedPlacement=null;
  for(const node of $("source-grid").querySelectorAll('button[aria-pressed="true"]'))
    node.setAttribute("aria-pressed","false");
  renderSelectedPlacement();
  thumbnailPicker.cancelPending();
  invalidateRun();
  const element=inspectedMap?.elements.get(elementMenu.value);
  $("catalog-summary").textContent=element?element.name+" · экземпляров на карте: "+element.instances+".":"Выберите элемент.";
  setState("READY",element?"Элемент выбран":"Ожидание выбора элемента");
  // A direct type choice on a verified stable page should open its native
  // representative floor. An occurrence choice must retain its actual tile.
  // A gated page recovery retains the existing exact request contract.
  if(retry)void loadPlacementPage(retry.floor,retry.offset);
  else if(!choosingPlacement&&element&&placementPage&&
    placementPage.sourceDigest===inspectedMap.sourceDigest&&
    String(placementPage.floor)===$("source-floor").value&&
    element.tile[2]!==placementPage.floor){
    $("source-floor").value=String(element.tile[2]);
    void loadPlacementPage(element.tile[2],0);
  }
  updateRunButton();
});
async function verifyPack(pack, tile) {
  if(!pack || typeof pack!=="object")throw Error("E_STUDIO_RESULT");
  for(const key of ["model","preview","report","proof"])if(typeof pack[key]!=="string")throw Error("E_STUDIO_RESULT");
  const report=JSON.parse(pack.report), proof=JSON.parse(pack.proof);
  if(report.schema!=="fgmr-studio-cell/1"||proof.schema!=="fgmr-studio-c05-proof/1"||proof.voxels_checked!==6144)throw Error("E_STUDIO_PROOF");
  const [model,preview,receipt]=await Promise.all([sha256(pack.model),sha256(pack.preview),sha256(pack.report)]);
  if(model!==proof.model_sha256||model!==report.package_bytes_sha256||
     preview!==proof.mesh_sha256||receipt!==proof.report_sha256)throw Error("E_STUDIO_PROOF");
  const visual=await verifyR05Observation(pack.visual,proof.r05_visual_sha256,tile,report.silhouette);
  return {report,visual};
}
async function execute() {
  if(activeWorker)return;
  let worker=null;
  invalidateRun();
  // Reserve a fresh epoch after cleanup; invalidateRun() also prevents stale export.
  const runEpoch=generation;
  $("run").disabled=true;$("cancel").disabled=false;
  $("stage").textContent="Проверка входов и подготовка нового запуска";
  try {
    const {inputs,spec,element}=inputSpec();
    let call;
    ({worker,call}=openWorker());
    await call({action:"clear"});
    await appendInputs(call,inputs,runEpoch,sent=>{$("stage").textContent="Передано "+sent+" байт локальному Worker"});
    const started=await call({action:"start",spec});
    if(started.state!=="RUNNING")throw Error("E_STUDIO_STATE");
    if(runEpoch!==generation)throw Error("E_STUDIO_CANCELLED");
    setState("RUNNING","R06 · 6144 проверок C05");
    const stepped=await call({action:"step",runId:started.runId});
    if(stepped.state!=="COMPLETED")throw Error("E_STUDIO_STATE");
    const final=await call({action:"finalize",runId:started.runId});
    if(final.state!=="COMPLETED")throw Error("E_STUDIO_STATE");
    const {report,visual}=await verifyPack(final.result,spec.parameters.tile);
    if(runEpoch!==generation)throw Error("E_STUDIO_CANCELLED");
    if(element && (report.source.dataset_label!==element.dataset || report.source.local_index!==element.record ||
        report.source.part!==element.part || report.right_half!==element.rightHalf))
      throw Error("E_STUDIO_CATALOG_BINDING");
    const nextMesh=loadObj(final.result.preview);
    if(runEpoch!==generation)throw Error("E_STUDIO_CANCELLED");
    result=final.result;mesh=nextMesh;observation=visual;
    const eligible=spec.parameters.part==="object"&&!visual.sprite.right_half&&visual.sprite.p_level<=64;
    $("op2-fit").disabled=!eligible;$("op2-recipe-load").disabled=!eligible;
    op2Binding={scope:selectedPlacement?"R02_OCCURRENCE":sourceMode==="catalog"?"TYPE_REPRESENTATIVE":"MANUAL_CELL",
      mapId:sourceMode==="catalog"?inspectedMap.mapId:null,
      source:report.source,tile:report.tile,sourcePartRef:selectedPlacement?.sourcePartRef??null,
      sourceDigest:sourceMode==="catalog"?inspectedMap.sourceDigest:null,frameSlot:spec.parameters.frameSlot,
      paletteIndex:spec.parameters.paletteIndex};
    $("op2-status").dataset.state=eligible?"FORM_UNSELECTED":"UNSUPPORTED";
    $("op2-status").textContent=eligible?"Форма не выбрана. Дерево — ручная сравнительная гипотеза, не распознавание класса. "+
      (op2Binding.scope==="R02_OCCURRENCE"?"Привязка R02.":"Просмотр отдельной клетки; выберите размещение на карте для привязки R02."):"OP2 · Нужен полный кадр части «Объект» в допустимом диапазоне P_Level.";
    $("metrics").textContent=JSON.stringify({
      runId:started.runId,source:report.source,part:spec.parameters.part,tile:report.tile,
      sourcePartRef:selectedPlacement?.sourcePartRef??null,
      sourceDigest:selectedPlacement?inspectedMap?.sourceDigest??null:null,
      occupied:report.occupied,
      boxes:report.boxes,voxels_checked:report.voxel_checks,silhouette:report.silhouette,
      model_sha256:JSON.parse(result.proof).model_sha256,
    },null,2);
    setState("COMPLETED","FGM, OBJ и сравнение R05 проверены");
    $("stage").textContent="Реконструкция завершена; файл остаётся на вашем компьютере";
    const items=[["model","model.fgm.json","application/json"],["preview","preview.obj","text/plain"],
      ["report","report.json","application/json"],["proof","viewer-proof.json","application/json"]];
    for(const [key,name,mime] of items) {
      const button=document.createElement("button");button.textContent=name;
      const pack=result;
      button.addEventListener("click",()=>{
        if(runEpoch!==generation || result!==pack) return;
        const url=URL.createObjectURL(new Blob([pack[key]],{type:mime}));
        const a=document.createElement("a");a.href=url;a.download=name;a.click();
        setTimeout(()=>URL.revokeObjectURL(url),500);
      });
      $("downloads").append(button);
    }
    paint();u5PublishSource();
  } catch(error) {
    if(runEpoch===generation) {
      result=null;mesh=null;observation=null;op2Reset();
      $("downloads").replaceChildren();
      $("metrics").textContent="Результатов пока нет";
      paint();u5PublishSource("SOURCE_INVALIDATED");
      setState("ERROR",/^E_[A-Z0-9_]+$/.test(error.message)?error.message:"E_STUDIO_UI");
    }
  } finally {
    closeWorker(worker);
    if(runEpoch===generation)$("cancel").disabled=true;
  }
}
$("run").addEventListener("click",execute);
$("cancel").addEventListener("click",()=>{
  invalidateRun();
  setState("CANCELLED","Worker остановлен; неполный результат отброшен");
});
function loadObj(obj) {
  const vertices=[],faces=[];
  for(const line of obj.split(/\r?\n/)) {
    if(line.startsWith("v ")) {
      const v=line.slice(2).trim().split(/\s+/).map(Number);
      if(v.length!==3||v.some(n=>!Number.isFinite(n)))throw Error("E_STUDIO_OBJ");
      vertices.push(v);
    } else if(line.startsWith("f ")) {
      const f=line.slice(2).trim().split(/\s+/).map(x=>Number(x.split("/")[0])-1);
      if(f.length<3||f.length>4||f.some(n=>!Number.isInteger(n)||n<0||n>=vertices.length))throw Error("E_STUDIO_OBJ");
      faces.push(f);
    }
    if(vertices.length>200000||faces.length>200000)throw Error("E_STUDIO_OBJ_LIMIT");
  }
  return {vertices,faces};
}
function paint() {
  const w=view.width,h=view.height;
  const mode=modeControl.value;
  op2Inspect=null;$("op2-inspect").textContent="";
  $("op2-labels").hidden=!(op2Fit&&(mode==="optical-r05"||mode==="optical-error"));
  $("op2-label-result").textContent=mode==="optical-error"?"Карта ошибок":"Цвет оригинала";
  view.dataset.mode=mode;
  view.setAttribute("aria-label",modeControl.selectedOptions[0].textContent);
  $("hint").textContent=hints[mode]+(observation?.sprite.right_half && ["overlay","difference"].includes(mode)
    ? " Для этой части сравнивается правая половина исходного кадра." : "");
  context.fillStyle="#101b2b";context.fillRect(0,0,w,h);
  if(op2Mode()&&op2Fit&&observation){
    if(mode==="optical")paintTreeOptical(context,observation,op2Fit,yaw,pitch,zoom);
    else if(mode==="optical-color"||mode==="optical-origin")
      op2Inspect=paintObservedOptical(context,observation,op2Fit,yaw,pitch,zoom,mode==="optical-origin");
    else if(mode==="optical-r05"||mode==="optical-error")
      op2Inspect=paintSurfaceComparison(context,observation,op2Fit,op2Comparison,mode==="optical-error");
    else paintTreeComparison(context,observation,op2Fit);
    return;
  }
  if(mode!=="mesh" && observation) {
    paintR05(context,observation,mode);
    return;
  }
  if(!mesh?.vertices.length) {
    context.fillStyle="#90adc0";context.font="19px system-ui";
    context.textAlign="center";context.fillText("Модель ещё не построена",w/2,h/2);
    return;
  }
  const c=Math.cos(yaw),s=Math.sin(yaw),cp=Math.cos(pitch),sp=Math.sin(pitch);
  const points=mesh.vertices.map(([x,y,z])=>{
    const horizontal=x*c-y*s,depth=x*s+y*c;
    return [horizontal,depth*sp-z*cp,depth*cp+z*sp];
  });
  const ext=[Infinity,Infinity,-Infinity,-Infinity];
  for(const p of points){ext[0]=Math.min(ext[0],p[0]);ext[1]=Math.min(ext[1],p[1]);ext[2]=Math.max(ext[2],p[0]);ext[3]=Math.max(ext[3],p[1])}
  const scale=Math.min(w/(ext[2]-ext[0]+2),h/(ext[3]-ext[1]+2))*.84*zoom;
  const center=[(ext[0]+ext[2])/2,(ext[1]+ext[3])/2];
  const faces=mesh.faces.map(f=>({f,z:f.reduce((a,i)=>a+points[i][2],0)/f.length})).sort((a,b)=>a.z-b.z);
  for(const {f,z} of faces) {
    context.beginPath();
    f.forEach((i,j)=>{
      const p=points[i],px=w/2+(p[0]-center[0])*scale,py=h/2+(p[1]-center[1])*scale;
      if(j===0)context.moveTo(px,py);else context.lineTo(px,py);
    });context.closePath();
    context.fillStyle=z>0?"#668c9c":"#517485";
    context.fill();context.strokeStyle="#91b7c1";context.lineWidth=.8;context.stroke();
  }
}
modeControl.addEventListener("change",()=>{drag=null;paint();u5PublishSource()});
view.addEventListener("pointerdown",e=>{if(modeControl.value!=="mesh"&&!op2Free())return;drag={x:e.clientX,y:e.clientY};view.setPointerCapture(e.pointerId)});
view.addEventListener("pointermove",e=>{if(!drag)return;yaw+=(e.clientX-drag.x)*.012;pitch=Math.max(-1.3,Math.min(1.3,pitch+(e.clientY-drag.y)*.01));drag={x:e.clientX,y:e.clientY};paint()});
view.addEventListener("pointerup",()=>drag=null);
view.addEventListener("pointercancel",()=>drag=null);
view.addEventListener("wheel",e=>{if(modeControl.value!=="mesh"&&!op2Free())return;e.preventDefault();zoom=Math.max(.3,Math.min(4,zoom*(e.deltaY>0?.91:1.1)));paint()},{passive:false});
async function activateOp2(file=null){
  if(!observation||!result||$("op2-fit").disabled)return;
  const epoch=generation,pack=result,image=observation,binding=op2Binding;
  $("op2-fit").disabled=true;$("op2-export").disabled=true;$("op2-recipe-load").disabled=true;
  $("op2-recipe-save").disabled=true;
  try{
    const fit=fitTreeOptical(image),proof=JSON.parse(pack.proof);
    const model=await opticalTreePackage(fit,proof.r05_visual_sha256,proof.model_sha256);
    const recipe=await surfaceRecipe(fit,image,model,proof,binding);
    if(file&&(file.size>16384||await file.text()!==recipe))throw Error("E_OP2_RECIPE_SOURCE");
    if(epoch!==generation||pack!==result)return;
    const comparison=surfaceComparison(image,fit);
    op2Fit=fit;op2Package=model;op2Recipe=recipe;op2Comparison=comparison;
    for(const option of modeControl.options)if(option.value.startsWith("optical"))option.disabled=false;
    yaw=Math.PI/4;pitch=Math.asin(1/Math.sqrt(3));zoom=1;modeControl.value="optical-r05";
    const iou=s=>(100*s.common/s.union).toFixed(1)+"%";
    $("op2-status").dataset.state="OP2_READY";
    $("op2-status").textContent="OP2_READY · LOFT "+iou(fit.baseline)+" → оптика "+iou(fit.score)+
      " · "+fit.attempts+" гипотез · 1 ствол + 3 сферы. "+(fit.score.common*fit.baseline.union<fit.baseline.common*fit.score.union?
      "Силуэт хуже LOFT. ":"")+"Форма с обратной стороны неизвестна.";
    const c=comparison.counts;
    $("op2-status").textContent+=" · Цвет: "+c.bound+"/"+c.observed+" · пропуск "+c.missing+
      " · лишнее "+c.extra+" · неопределённо "+c.unresolved+" · вне кадра "+c.outside+
      " · прозрачность "+c.transparent+" · расхождение границы "+c.mismatch+
      " · полная RGB-ошибка "+(100*comparison.oldError).toFixed(1)+"% → "+(100*comparison.newError).toFixed(1)+"%.";
    $("op2-export").disabled=false;$("op2-recipe-save").disabled=false;$("op2-r05").disabled=false;paint();u5PublishSource();
  }catch(error){
    if(epoch!==generation||pack!==result)return;
    op2Reset();op2Binding=binding;$("op2-status").dataset.state="OP2_ERROR";
    $("op2-status").textContent="OP2_ERROR · "+error.message;paint();u5PublishSource();
  }finally{if(epoch===generation&&pack===result){$("op2-fit").disabled=false;$("op2-recipe-load").disabled=false;$("op2-recipe-load").value=""}}
}
$("op2-fit").addEventListener("click",()=>void activateOp2());
$("op2-recipe-load").addEventListener("change",()=>{const f=$("op2-recipe-load").files[0];if(f)void activateOp2(f)});
$("op2-r05").addEventListener("click",()=>{
  if(!op2Fit)return;
  yaw=Math.PI/4;pitch=Math.asin(1/Math.sqrt(3));zoom=1;modeControl.value="optical-r05";paint();u5PublishSource();
});
$("op2-recipe-save").addEventListener("click",()=>{
  if(!op2Recipe||!result)return;
  const url=URL.createObjectURL(new Blob([op2Recipe],{type:"application/json"}));
  const a=document.createElement("a");a.href=url;a.download="op2-surface-recipe.json";a.click();
  setTimeout(()=>URL.revokeObjectURL(url),500);
});
view.addEventListener("click",e=>{
  if(!op2Inspect)return;
  const rect=view.getBoundingClientRect();
  const s=op2Inspect((e.clientX-rect.x)*view.width/rect.width,(e.clientY-rect.y)*view.height/rect.height);
  $("op2-inspect").textContent=s?[
    s.status,s.owner==null?"":"part_"+s.owner,s.source?"R05 "+s.source.join(", "):"",
    s.index==null?"":"индекс "+s.index,"банк "+(op2Binding?.paletteIndex??"не указан")
  ].filter(Boolean).join(" · "):"Нет привязки.";
});
$("op2-export").addEventListener("click",()=>{
  if(!op2Package||!result)return;
  const url=URL.createObjectURL(new Blob([op2Package],{type:"application/json"}));
  const a=document.createElement("a");a.href=url;a.download="op2-tree-hypothesis.fgm.json";a.click();
  setTimeout(()=>URL.revokeObjectURL(url),500);
});
op2Reset();paint();


// D4-U2: proposal-only local membership; no new R02 parser, Worker, persistence
// authority, ObjectDefinition or automatic BuildWholeObject invocation.
const U2_MAX_HYPOTHESES=16,U2_MAX_MEMBERS=128,U2_MAX_INTENTS=256;
const u2Key=()=>sourceMode==="catalog" && inspectedMap &&
  /^[0-9a-f]{64}$/.test(inspectedMap.sourceDigest)
  ? {mapId:inspectedMap.mapId,sourceDigest:inspectedMap.sourceDigest} : null;
const u2Same=(a,b)=>Boolean(a&&b&&a.mapId===b.mapId&&a.sourceDigest===b.sourceDigest);
const u2Active=()=>objectDraft?.hypotheses.find(h=>h.hypothesisId===objectDraft.activeId);
const u2Ready=()=>Boolean(objectDraft&&!objectDraft.stale&&u2Same(u2Key(),objectDraft.source));
const u2Selection=()=>{
  const key=u2Key(),p=selectedPlacement;
  if(!key||!p||!Array.isArray(p.tile)||p.tile.length!==3||
     !new RegExp("^"+key.sourceDigest+"/[0-9]+-[0-3]$").test(p.sourcePartRef)||
     !["floor","west_wall","north_wall","object"].includes(p.part)||
     !p.tile.every(Number.isInteger)||typeof p.dataset!=="string"||
     !Number.isInteger(p.record)||p.record<0)return null;
  return {sourcePartRef:p.sourcePartRef,tile:[...p.tile],part:p.part,
    dataset:p.dataset,record:p.record};
};
const u2Count=()=>objectDraft?.hypotheses.reduce((n,h)=>n+h.members.length,0)??0;
function u2Status(message,error=false){
  objectLastError=error?message:"";
  $("object-action-status").dataset.state=error?"ERROR":"READY";
  $("object-action-status").textContent=message;
}
function u2Intent(op,hypothesisId,sourcePartRef,outcome,code){
  if(!objectDraft || objectDraft.intents.length>=U2_MAX_INTENTS)return;
  const entry={ordinal:objectDraft.intents.length+1,op,hypothesisId,
    sourceKey:{...objectDraft.source},outcome};
  if(sourcePartRef)entry.sourcePartRef=sourcePartRef;
  if(code)entry.code=code;
  objectDraft.intents.push(entry);
}
function u2Action(op,fn,ref=""){
  const h=u2Active(),id=h?.hypothesisId??"";
  let code="";
  try{
    if(!u2Ready() && !(op==="create"&&!objectDraft&&u2Key()))
      throw Error("E_U2_SOURCE_MISMATCH");
    if((objectDraft?.intents.length??0)>=U2_MAX_INTENTS)throw Error("E_U2_LIMIT");
    const done=fn(h);
    u2Intent(op,done?.hypothesisId??id,ref||done?.sourcePartRef||"","APPLIED");
    u2Status("APPLIED · "+op);
  }catch(error){
    code=/^E_U2_[A-Z_]+$/.test(error.message)?error.message:"E_U2_BINDING";
    u2Intent(op,id,ref,"REJECTED",code);
    u2Status(code,true);
  }
  renderObjectDraft();
}
function u2NewDraft(){
  const source=u2Key();
  if(!source){u2Status("E_U2_STALE_SELECTION",true);return}
  objectDraft={source:{...source},hypotheses:[],intents:[],activeId:"",
    nextId:1,stale:false};
  u2Status("DRAFT · новый черновик привязан к нативному MAP/MCD.");
  renderObjectDraft();
}
function renderObjectDraft(){
  const source=u2Key(),selected=u2Selection();
  const ready=u2Ready(),h=u2Active();
  $("object-selected-part").textContent=selected
    ? "R02 "+selected.sourcePartRef+" · ("+selected.tile.join(",")+") "+selected.part+
       " · "+selected.dataset+" №"+selected.record
    : "Нативная исходная часть не выбрана; вернитесь в «Источник».";
  const state=objectDraft
    ? objectDraft.stale||!u2Same(objectDraft.source,source)?"STALE_SOURCE"
      : objectLastError?"CONFLICT":"DRAFT"
    : source?"NO_DRAFT":"NO_SOURCE";
  $("object-draft-state").textContent=state+(objectDraft
    ? " · "+objectDraft.source.mapId+" · "+objectDraft.source.sourceDigest.slice(0,12)+
      "… · "+objectDraft.hypotheses.length+" гипотез, "+u2Count()+" частей."
    : " · "+(source?"Создайте первую гипотезу.":"Выберите исходную карту."));
  const list=$("object-hypotheses"),prior=list.value;
  list.replaceChildren(new Option("— нет гипотез —",""));
  if(objectDraft)for(const item of objectDraft.hypotheses)
    list.add(new Option(item.label+" · "+item.hypothesisId,item.hypothesisId));
  list.value=h?.hypothesisId??"";
  list.disabled=!ready||!objectDraft?.hypotheses.length;
  $("object-create").disabled=!source||(objectDraft&&!ready)||
    (objectDraft?.hypotheses.length??0)>=U2_MAX_HYPOTHESES;
  $("object-rename").disabled=!ready||!h;
  $("object-delete").disabled=!ready||!h;
  $("object-add").disabled=!ready||!h||!selected;
  $("object-export").disabled=!objectDraft;
  $("object-reset").disabled=!source;
  const members=$("object-members");members.replaceChildren();
  for(const m of h?.members??[]){
    // Each control belongs to exactly this draft, hypothesis and native member.
    // A detached control must never mutate a later owner of the same PartRef.
    const ownerDraft=objectDraft,ownerHypothesis=h;
    const item=document.createElement("div");item.className="object-member";
    const label=document.createElement("span");
    label.textContent="R02 "+m.sourcePartRef+" · ("+m.tile.join(",")+") "+m.part+
      " · "+m.dataset+" №"+m.record;
    const remove=document.createElement("button");remove.type="button";
    remove.textContent="Исключить";remove.dataset.sourcePartRef=m.sourcePartRef;
    remove.disabled=!ready;
    remove.setAttribute("aria-label","Исключить "+m.sourcePartRef);
    remove.addEventListener("click",()=>{
      // Check identity BEFORE u2Action, state mutation or any APPLIED intent.
      // All draft edits render a fresh member list, retiring previous buttons.
      if(!remove.isConnected||remove.disabled||!members.contains(remove)||
         objectDraft!==ownerDraft||!u2Ready()||
         u2Active()!==ownerHypothesis||
         objectDraft.activeId!==ownerHypothesis.hypothesisId||
         !ownerHypothesis.members.includes(m))return;
      const index=[...members.querySelectorAll("button[data-source-part-ref]")].indexOf(remove);
      u2Action("unassign",current=>{
        if(current!==ownerHypothesis||!current.members.includes(m))
          throw Error("E_U2_BINDING");
        current.members=current.members.filter(x=>x!==m);
        return {sourcePartRef:m.sourcePartRef};
      },m.sourcePartRef);
      // The clicked node is now detached; transfer keyboard focus to a live,
      // enabled member button or a stable enabled hypothesis control.
      const after=members.querySelectorAll("button[data-source-part-ref]");
      const next=after[Math.min(index,after.length-1)]||
        [$("object-add"),$("object-hypotheses"),$("object-create"),$("object-reset")]
          .find(node=>node.isConnected&&!node.disabled);
      next?.focus();
    });
    item.append(label,remove);members.append(item);
  }
}
$("object-reset").addEventListener("click",u2NewDraft);
$("object-create").addEventListener("click",()=>{
  const label=$("object-name").value.trim();
  u2Action("create",()=>{
    if(!label||label.length>80)throw Error("E_U2_BINDING");
    if(!objectDraft){objectDraft={source:{...u2Key()},hypotheses:[],intents:[],
      activeId:"",nextId:1,stale:false}}
    if(objectDraft.hypotheses.length>=U2_MAX_HYPOTHESES)throw Error("E_U2_LIMIT");
    const id="h"+objectDraft.nextId++;
    objectDraft.hypotheses.push({hypothesisId:id,label,members:[]});
    objectDraft.activeId=id;
    return {hypothesisId:id};
  });
});
$("object-hypotheses").addEventListener("change",()=>{
  if(u2Ready() && objectDraft.hypotheses.some(h=>h.hypothesisId===$("object-hypotheses").value))
    objectDraft.activeId=$("object-hypotheses").value;
  u2Status("DRAFT · выбор рабочей гипотезы.");renderObjectDraft();
});
$("object-rename").addEventListener("click",()=>{
  const label=$("object-name").value.trim();
  u2Action("rename",h=>{
    if(!h||!label||label.length>80)throw Error("E_U2_BINDING");
    h.label=label;
  });
});
$("object-add").addEventListener("click",()=>{
  const selected=u2Selection();
  u2Action("assign",h=>{
    if(!h||!selected||!u2Same(u2Key(),objectDraft.source))
      throw Error("E_U2_STALE_SELECTION");
    if(h.members.some(x=>x.sourcePartRef===selected.sourcePartRef))
      throw Error("E_U2_DUPLICATE");
    if(objectDraft.hypotheses.some(x=>x.hypothesisId!==h.hypothesisId &&
      x.members.some(m=>m.sourcePartRef===selected.sourcePartRef)))
      throw Error("E_U2_MEMBER_CONFLICT");
    if(u2Count()>=U2_MAX_MEMBERS)throw Error("E_U2_LIMIT");
    h.members.push(selected);return {sourcePartRef:selected.sourcePartRef};
  },selected?.sourcePartRef??"");
});
$("object-delete").addEventListener("click",()=>{
  u2Action("delete",h=>{
    if(!h)throw Error("E_U2_BINDING");
    objectDraft.hypotheses=objectDraft.hypotheses.filter(x=>x!==h);
    objectDraft.activeId=objectDraft.hypotheses[0]?.hypothesisId??"";
    return {hypothesisId:h.hypothesisId};
  });
});
$("object-export").addEventListener("click",()=>{
  if(!objectDraft)return;
  const state=objectDraft.stale||!u2Same(objectDraft.source,u2Key())
    ?"STALE_SOURCE":objectLastError?"CONFLICT":"DRAFT";
  const data={schema:"fgmp-studio-object-hypotheses-draft/1",
    mapId:objectDraft.source.mapId,sourceDigest:objectDraft.source.sourceDigest,
    status:state,hypotheses:objectDraft.hypotheses.map(h=>({
      hypothesisId:h.hypothesisId,label:h.label,members:h.members.map(m=>({
        ...m,tile:[...m.tile]
      }))
    })),intents:objectDraft.intents.map(e=>({...e,sourceKey:{...e.sourceKey}})),
    conflicts:objectDraft.intents.filter(e=>e.outcome==="REJECTED").map(e=>({
      ordinal:e.ordinal,code:e.code,sourcePartRef:e.sourcePartRef??null
    }))};
  const bytes=JSON.stringify(data);
  if(bytes.length>131072){u2Status("E_U2_LIMIT",true);return}
  const url=URL.createObjectURL(new Blob([bytes],{type:"application/json"}));
  const a=document.createElement("a");
  a.href=url;a.download="fgm-object-hypotheses-draft.json";a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
  u2Status("DRAFT · JSON скачан локально; импорт U6 не реализован.");
  renderObjectDraft();
});
renderObjectDraft();

// D4-U3: a read-only, source-bound view of canonical native R02 MAP facts.
// The worker URL/protocol is unchanged; this consumer owns no new source truth.
const U3_PAGE=128,U3_MAX_PAGES=16,U3_MAX_PARTS=2048;
const U3_PARTS=["floor","west_wall","north_wall","object"];
let u3Active=false,u3Epoch=0,u3Worker=null,u3Abort=null,u3FloorData=null;
let u3SelectedCell=null,u3SelectedPart=null,u3TransferEpoch=0;

// VL1: source-only sprite composition. R02, R04 and R05 stay native.
let vl1Epoch=0,vl1Worker=null,vl1Abort=null,vl1Frame=null,vl1Drag=null,vl1Zoom=2;
const vl1Canvas=$("mapblock-visual"),vl1Viewport=$("mapblock-visual-scroll");
function vl1Retire() {
  ++vl1Epoch;vl1Abort?.abort();vl1Worker?.terminate();
  vl1Worker=null;vl1Abort=null;vl1Frame=null;vl1Drag=null;
  vl1Canvas.width=1;vl1Canvas.height=1;
  vl1Viewport.hidden=true;$("mapblock-visual-controls").hidden=true;
  $("mapblock-show-visual").disabled=true;
  $("mapblock-diagnostics").open=true;
  $("mapblock-visual-status").textContent="Исходное изображение не загружено.";
}
function vl1Ready() {
  const ready=u3Active&&u3FloorData?.width===10&&u3FloorData?.height===10;
  $("mapblock-show-visual").disabled=!ready;
  if(u3FloorData&&!ready)$("mapblock-visual-status").textContent=
    "VL1: изображение пока доступно для блоков 10×10; схема R02 сохранена.";
}
function vl1SetZoom(n) {
  if(!vl1Frame)return;
  vl1Zoom=Math.max(1,Math.min(4,n));
  vl1Canvas.style.width=vl1Canvas.width*vl1Zoom+"px";
  vl1Canvas.style.height=vl1Canvas.height*vl1Zoom+"px";
  $("mapblock-visual-zoom").textContent=vl1Zoom+"×";
}
function vl1Validate(v,data,offset,digest,settings) {
  const rows=data.rows.slice(offset,offset+32),page=v?.catalog;
  if(v?.schema!=="fgmr-map-visual-page/1"||v.visualDigest!==digest||
     v.frameSlot!==0||v.tabBits!==settings.tabBits||v.paletteIndex!==settings.paletteIndex||
     !page||page.total!==data.total||
     page.nextOffset!==(offset+rows.length<data.total?offset+rows.length:null)||
     JSON.stringify(page.placements)!==JSON.stringify(rows)||
     !Array.isArray(v.visuals)||v.visuals.length!==rows.length||
     !Array.isArray(v.sprites)||v.sprites.length>rows.length)
    throw Error("E_VL1_PAGE");
  u3CheckPage(page,data.source,data.floor,offset,data.total,-1);
  const keys=new Set(),used=new Set();
  const sprites=v.sprites.map(s=>{
    if(!s||typeof s.dataset!=="string"||!Number.isInteger(s.record)||s.record<0||
       !Number.isInteger(s.pLevel)||s.pLevel<0||s.pLevel>255)throw Error("E_VL1_SPRITE");
    const key=s.dataset+":"+s.record;
    if(keys.has(key))throw Error("E_VL1_SPRITE_DUPLICATE");
    keys.add(key);
    return verifyCatalogThumbnails({schema:"fgmr-ufo-catalog-thumbnails/1",dataset:s.dataset,
      frameSlot:0,palette_rgb8:v.palette_rgb8,items:[s]},s.dataset,[s.record],0).get(s.record);
  });
  const result=rows.map((p,i)=>{
    const x=v.visuals[i],j=x?.spriteIndex,s=v.sprites[j],sprite=sprites[j];
    if(x?.sourcePartRef!==p.sourcePartRef||!Number.isInteger(j)||j<0||j>=sprites.length||
       s.dataset!==p.dataset||s.record!==p.record||typeof p.rightHalf!=="boolean"||
       !Array.isArray(x.anchor)||x.anchor.length!==2||
       !x.anchor.every(n=>Number.isSafeInteger(n)&&Math.abs(n)<=8192))
      throw Error("E_VL1_BINDING");
    used.add(j);
    if(sprite.error)throw Error(sprite.error+" · "+p.sourcePartRef);
    return {part:p,anchor:x.anchor,sprite};
  });
  if(used.size!==sprites.length)throw Error("E_VL1_UNUSED_SPRITE");
  return result;
}
function vl1Publish(data,items) {
  // Fixed source projection; provisional painter order, not original engine parity.
  const ordered=[...items].sort((a,b)=>{
    const [x,y]=a.part.tile,[u,v]=b.part.tile;
    return x+y-u-v||y-v||x-u||a.part.partIndex-b.part.partIndex;
  });
  const minX=ordered.length?Math.min(...ordered.map(v=>v.anchor[0])):0;
  const minY=ordered.length?Math.min(...ordered.map(v=>v.anchor[1])):0;
  const w=ordered.length?Math.max(...ordered.map(v=>v.anchor[0]+32))-minX:1;
  const h=ordered.length?Math.max(...ordered.map(v=>v.anchor[1]+40))-minY:1;
  if(w<1||h<1||w>1024||h>1024||ordered.length>400)throw Error("E_VL1_RASTER_LIMIT");
  const target=document.createElement("canvas"),tile=document.createElement("canvas");
  target.width=w;target.height=h;tile.width=32;tile.height=40;
  const ctx=target.getContext("2d");if(!ctx)throw Error("E_VL1_CANVAS");
  for(const entry of ordered) {
    paintCatalogSprite(tile,entry.sprite,entry.part.rightHalf);
    ctx.drawImage(tile,entry.anchor[0]-minX,entry.anchor[1]-minY);
  }
  vl1Canvas.width=w;vl1Canvas.height=h;
  const output=vl1Canvas.getContext("2d");if(!output)throw Error("E_VL1_CANVAS");
  output.drawImage(target,0,0);
  vl1Frame={data,ordered,minX,minY};vl1SetZoom(2);
  vl1Viewport.scrollLeft=0;vl1Viewport.scrollTop=0;vl1Viewport.hidden=false;
  $("mapblock-visual-controls").hidden=false;$("mapblock-diagnostics").open=false;
}
async function vl1Start() {
  const data=u3FloorData,snapshot=catalog;
  if(!data||!snapshot||!u3Active||data.source!==inspectedMap||data.width!==10||data.height!==10)return;
  vl1Retire();const token=vl1Epoch,controller=new AbortController();
  vl1Abort=controller;
  const current=data.source,settings=snapshot.result;
  const check=()=>{
    if(token!==vl1Epoch||controller.signal.aborted||!u3Active||u3FloorData!==data||
       inspectedMap!==current||catalog!==snapshot||String(data.floor)!==$("mapblock-floor").value)
      throw Error("E_VL1_CANCELLED");
  };
  const status=$("mapblock-visual-status");status.textContent="VL1_LOADING · R02/R04/R05…";
  let worker=null;
  const started=performance.now();
  try {
    const inputs=new Map(current.inputs);
    for(const [i,{id}] of current.datasets.entries()){
      const terrain=settings.terrain[id];
      if(!terrain)throw Error("E_VL1_BINDING");
      inputs.set("pck"+i,resolveFile(snapshot.index,terrain.pck));
      inputs.set("tab"+i,resolveFile(snapshot.index,terrain.tab));
    }
    inputs.set("palette",resolveFile(snapshot.index,settings.palette));
    checkInputSizes(inputs);
    worker=new Worker("./engine/worker.mjs",{type:"module"});vl1Worker=worker;
    const call=connection(worker,controller.signal);
    await call({action:"clear"});check();
    const hashes=[];
    for(const [name,input] of [...inputs].sort(([a],[b])=>a<b?-1:a>b?1:0)){
      const bytes=input instanceof Uint8Array?input:new Uint8Array(await input.arrayBuffer());
      check();
      if(bytes.length!==(input instanceof Uint8Array?input.length:input.size))throw Error("E_VL1_INPUT_SIZE");
      const hash=hex(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)));check();
      hashes.push(name+":"+hash);
      for(let offset=0;offset<bytes.length;offset+=CHUNK){
        await call({action:"append",file:name,offset,hex:hex(bytes.subarray(offset,offset+CHUNK))});check();
      }
    }
    const digest=await sha256(["fgmr-map-visual/1",current.mapId,data.floor,current.sourceDigest,
      0,settings.tabBits,settings.paletteIndex,...hashes].join("\n")+"\n");check();
    const items=[];
    for(let offset=0;;offset+=32){
      if(offset>400)throw Error("E_VL1_PAGE_LIMIT");
      const {visual}=await call({action:"catalog-visual-page",map:current.mapId,floor:data.floor,
        offset,limit:32,sourceDigest:current.sourceDigest,visualDigest:digest,frameSlot:0,
        tabBits:settings.tabBits,paletteIndex:settings.paletteIndex});check();
      items.push(...vl1Validate(visual,data,offset,digest,settings));
      if(visual.catalog.nextOffset===null)break;
    }
    if(items.length!==data.total)throw Error("E_VL1_CARDINALITY");
    check();vl1Publish(data,items);
    status.textContent="VL1_READY · "+items.length+" частей · "+
      Math.round(performance.now()-started)+" мс · SHA-256 "+digest+" · исходные спрайты, не FGM";
  }catch(error){
    if(token===vl1Epoch&&u3Active&&u3FloorData===data){
      vl1Retire();status.textContent="VL1_ERROR · "+error.message+" · схема R02 сохранена.";vl1Ready();
    }
  }finally{
    worker?.terminate();
    if(vl1Worker===worker){vl1Worker=null;vl1Abort=null;vl1Ready()}
  }
}
function vl1Pick(e) {
  const frame=vl1Frame;
  if(!frame||!u3Active||u3FloorData!==frame.data)return;
  const rect=vl1Canvas.getBoundingClientRect();
  const px=Math.floor((e.clientX-rect.left)*vl1Canvas.width/rect.width)+frame.minX;
  const py=Math.floor((e.clientY-rect.top)*vl1Canvas.height/rect.height)+frame.minY;
  for(let i=frame.ordered.length-1;i>=0;i--){
    const entry=frame.ordered[i],x=px-entry.anchor[0],y=py-entry.anchor[1];
    if(x<0||x>=32||y<0||y>=40||(entry.part.rightHalf&&x<16)||!entry.sprite.indices[y*32+x])continue;
    const [cx,cy]=entry.part.tile;u3CellSelect({x:cx,y:cy});
    [...$("mapblock-parts").querySelectorAll("button")].find(b=>b.dataset.sourcePartRef===entry.part.sourcePartRef)?.click();
    break;
  }
}
$("mapblock-show-visual").addEventListener("click",()=>void vl1Start());
$("mapblock-visual-minus").addEventListener("click",()=>vl1SetZoom(vl1Zoom-1));
$("mapblock-visual-plus").addEventListener("click",()=>vl1SetZoom(vl1Zoom+1));
vl1Canvas.addEventListener("pointerdown",e=>{
  if(!vl1Frame||e.button!==0)return;
  vl1Drag={id:e.pointerId,x:e.clientX,y:e.clientY,left:vl1Viewport.scrollLeft,
    top:vl1Viewport.scrollTop,moved:false};vl1Canvas.setPointerCapture(e.pointerId);
});
vl1Canvas.addEventListener("pointermove",e=>{
  const d=vl1Drag;if(!d||d.id!==e.pointerId)return;
  if(Math.abs(e.clientX-d.x)+Math.abs(e.clientY-d.y)>4)d.moved=true;
  if(d.moved){vl1Viewport.scrollLeft=d.left+d.x-e.clientX;vl1Viewport.scrollTop=d.top+d.y-e.clientY}
});
vl1Canvas.addEventListener("pointerup",e=>{
  const d=vl1Drag;vl1Drag=null;if(d&&d.id===e.pointerId&&!d.moved)vl1Pick(e);
});
vl1Canvas.addEventListener("pointercancel",()=>{vl1Drag=null});

const u3Name=part=>({floor:"Пол",west_wall:"Западная стена",
                       north_wall:"Северная стена",object:"Объект"})[part];
function u3Status(value){$("mapblock-status").textContent=value}

// VL2.2: bounded source-linked R06 cluster. One session, distinct source occurrences.
let vl2Epoch=0,vl2Worker=null,vl2Abort=null,vl2Scene=null,vl2Drag=null;
let vl2Canvas=$("mapblock-reconstructed");
const vl2Status=$("mapblock-reconstructed-status"),vl2Pick=$("mapblock-reconstructed-part");
function vl2Retire() {
  ++vl2Epoch;vl2Abort?.abort();vl2Worker?.terminate();
  vl2Abort=null;vl2Worker=null;vl2Drag=null;
  const old=vl2Scene;vl2Scene=null;if(old)void old.session.dispose();
  vl2Canvas.hidden=true;$("mapblock-reconstructed-controls").hidden=true;
  vl2Pick.replaceChildren();$("mapblock-reconstruct").disabled=true;
  $("mapblock-reconstruct-cancel").disabled=true;
  vl2Status.textContent="Выберите клетку для реконструкции участка 2×2.";
}
function vl2Ready() {
  $("mapblock-reconstruct").disabled=!(u3Active&&u3FloorData?.width===10&&
    u3FloorData?.height===10&&u3SelectedCell&&!vl2Worker);
}
function vl2CheckReport(part,pack,report,hashes,datasets) {
  const proof=JSON.parse(pack.proof);
  const expected={map:hashes.get("map"),loft:hashes.get("loft"),palette:hashes.get("palette"),
    selected_mcd:hashes.get(datasets.find(d=>d.id===part.dataset)?.file),
    pck:hashes.get("pck:"+part.dataset),tab:hashes.get("tab:"+part.dataset)};
  if(JSON.stringify(report.tile)!==JSON.stringify(part.tile)||
    report.source?.dataset_label!==part.dataset||report.source?.local_index!==part.record||
    report.source?.part!==part.part||report.source_index!==part.sourceIndex||
    report.right_half!==part.rightHalf||report.material!=="stone"||report.slot!==0||
    !Number.isInteger(report.occupied)||report.occupied<0||report.occupied>6144||
    report.voxel_checks!==6144||proof.occupied!==report.occupied||
    Object.entries(expected).some(([k,v])=>!v||report.input_sha256?.[k]!==v)||
    JSON.stringify(report.dataset_order)!==JSON.stringify(datasets.map(d=>({id:d.id,sha256:hashes.get(d.file)}))))
    throw Error("E_VL2_SOURCE_BINDING");
  return proof;
}
function vl2View(scene) {
  return {schema:"fgmv-view-state/1",revision:"vl2-view-"+(++scene.serial),
    camera:{kind:"orbit-3d",yaw:scene.yaw,pitch:scene.pitch,distance:scene.distance,
      orthographicHeight:scene.height,focusWorld:scene.focus},
    viewport:{width:840,height:540,pixelRatio:1},showCellGrid:false,
    ...(vl2Pick.value?{selectedInstanceId:vl2Pick.value}:{})};
}
async function vl2Draw(scene) {
  const v=scene.session.setView(vl2View(scene));
  const result=await scene.session.renderFrame({expectedSceneRevision:scene.revision,
    expectedViewRevision:v.viewRevision,sessionEpoch:v.sessionEpoch});
  if(vl2Scene!==scene||scene.epoch!==vl2Epoch)return;
  if(result.status!=="rendered")throw Error(result.reason??"E_VL2_FRAME");
  vl2Canvas.dataset.frame=String(result.frameNumber);
}
function vl2Schedule() {
  const scene=vl2Scene;if(!scene)return;
  scene.pending=true;if(scene.drawing)return;
  scene.drawing=true;
  void (async()=>{
    try{
      while(scene.pending&&vl2Scene===scene){scene.pending=false;await vl2Draw(scene)}
    }catch(error){
      if(vl2Scene===scene){vl2Retire();vl2Status.textContent="VL2_ERROR · "+error.message;vl2Ready()}
    }finally{scene.drawing=false}
  })();
}
function vl2Bind(canvas) {
  canvas.addEventListener("pointerdown",e=>{
    if(!vl2Scene||canvas!==vl2Canvas||e.button!==0)return;
    vl2Drag={id:e.pointerId,x:e.clientX,y:e.clientY};canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove",e=>{
    const d=vl2Drag,scene=vl2Scene;if(!d||!scene||canvas!==vl2Canvas||d.id!==e.pointerId)return;
    scene.yaw+=(e.clientX-d.x)*.012;scene.pitch=Math.max(-1.5,Math.min(1.5,scene.pitch+(e.clientY-d.y)*.012));
    d.x=e.clientX;d.y=e.clientY;vl2Schedule();
  });
  for(const name of ["pointerup","pointercancel","lostpointercapture"])canvas.addEventListener(name,()=>{vl2Drag=null});
  canvas.addEventListener("wheel",e=>{
    if(!vl2Scene||canvas!==vl2Canvas)return;e.preventDefault();vl2Zoom(e.deltaY>0?1.15:1/1.15);
  },{passive:false});
}
function vl2Zoom(factor) {
  const scene=vl2Scene;if(!scene)return;
  scene.distance=Math.max(.35,Math.min(4,scene.distance*factor));vl2Schedule();
}
async function vl2Start() {
  const data=u3FloorData,snapshot=catalog,cell=u3SelectedCell;
  if(!data||!snapshot||!cell||!u3Active||data.source!==inspectedMap||
     data.width!==10||data.height!==10)return;
  vl2Retire();
  const token=vl2Epoch,controller=new AbortController();vl2Abort=controller;
  const current=data.source,settings=snapshot.result;
  const ax=Math.min(cell.x,8),ay=Math.min(cell.y,8);
  const rows=data.rows.filter(p=>p.tile[0]>=ax&&p.tile[0]<ax+2&&p.tile[1]>=ay&&p.tile[1]<ay+2);
  const check=()=>{
    if(token!==vl2Epoch||controller.signal.aborted||!u3Active||u3FloorData!==data||
      inspectedMap!==current||catalog!==snapshot||String(data.floor)!==$("mapblock-floor").value||
      u3SelectedCell?.x!==cell.x||u3SelectedCell?.y!==cell.y)throw Error("E_VL2_CANCELLED");
  };
  let worker=null,active=null;
  $("mapblock-reconstruct-cancel").disabled=false;
  vl2Status.textContent="VL2_LOADING · локальная реконструкция участка ("+ax+","+ay+")…";
  const started=performance.now();
  try{
    if(!rows.length||rows.length>16||new Set(rows.map(p=>p.sourcePartRef)).size!==rows.length)
      throw Error("E_VL2_SCOPE");
    const inputs=new Map(current.inputs);
    inputs.set("loft",resolveFile(snapshot.index,settings.loft));
    inputs.set("palette",resolveFile(snapshot.index,settings.palette));
    for(const dataset of new Set(rows.map(p=>p.dataset))){
      const terrain=settings.terrain[dataset];if(!terrain)throw Error("E_VL2_BINDING");
      inputs.set("pck:"+dataset,resolveFile(snapshot.index,terrain.pck));
      inputs.set("tab:"+dataset,resolveFile(snapshot.index,terrain.tab));
    }
    checkInputSizes(inputs);
    const bytes=new Map(),hashes=new Map();
    for(const [name,input] of inputs){
      const b=input instanceof Uint8Array?input.slice():new Uint8Array(await input.arrayBuffer());
      check();if(b.length!==(input instanceof Uint8Array?input.length:input.size))throw Error("E_VL2_INPUT_SIZE");
      bytes.set(name,b);hashes.set(name,hex(new Uint8Array(await crypto.subtle.digest("SHA-256",b))));check();
    }
    worker=new Worker("./engine/worker.mjs",{type:"module"});vl2Worker=worker;
    const call=connection(worker,controller.signal),models=[],instances=[],packages=[],geometries=[],sources=[];
    const seen=new Map(),encoder=new TextEncoder();
    let empty=0,totalBytes=0,expandedVertices=0,expandedFaces=0;
    for(const [i,part] of rows.entries()){
      check();vl2Status.textContent="VL2_LOADING · R06 "+(i+1)+"/"+rows.length+" · "+part.dataset+" №"+part.record;
      const staged=new Map([...current.inputs.keys()].map(k=>[k,bytes.get(k)]));
      for(const [name,key] of [["loft","loft"],["palette","palette"],["pck","pck:"+part.dataset],["tab","tab:"+part.dataset]])staged.set(name,bytes.get(key));
      checkInputSizes(staged);await call({action:"clear"});check();
      for(const [file,b] of staged)for(let offset=0;offset<b.length;offset+=CHUNK){
        await call({action:"append",file,offset,hex:hex(b.subarray(offset,offset+CHUNK))});check();
      }
      const spec={algorithm:"r06-cell/1",coreRevision:CORE,budget:6144,
        sourceBindings:{map:"map",loft:"loft",datasets:current.datasets,
          sprite:{dataset:part.dataset,pck:"pck",tab:"tab",palette:"palette"}},
        parameters:{tile:part.tile,part:part.part,material:"stone",frameSlot:0,
          tabBits:settings.tabBits,paletteIndex:settings.paletteIndex}};
      const run=await call({action:"start",spec});check();
      if(run.state!=="RUNNING")throw Error("E_VL2_R06_STATE");
      const step=await call({action:"step",runId:run.runId});check();
      if(step.state!=="COMPLETED")throw Error("E_VL2_R06_STATE");
      const final=await call({action:"finalize",runId:run.runId});check();
      if(final.state!=="COMPLETED")throw Error("E_VL2_R06_STATE");
      const pack=final.result,{report}=await verifyPack(pack,part.tile);check();
      const proof=vl2CheckReport(part,pack,report,hashes,current.datasets);
      if(report.tab_bits!==settings.tabBits||report.palette_index!==settings.paletteIndex)throw Error("E_VL2_SOURCE_BINDING");
      if(report.occupied===0){
        if(/^(v|f) /m.test(pack.preview))throw Error("E_VL2_EMPTY_MESH");
        empty++;sources.push({part,empty:true});continue;
      }
      const key="m-"+proof.model_sha256,previous=seen.get(key);
      const nV=(pack.preview.match(/^v /gm)??[]).length,nF=(pack.preview.match(/^f /gm)??[]).length;
      expandedVertices+=nV;expandedFaces+=nF;
      if(!nV||!nF||expandedVertices>20000||expandedFaces>20000)throw Error("E_VL2_GEOMETRY_LIMIT");
      if(previous&&previous!==proof.mesh_sha256)throw Error("E_VL2_GEOMETRY_BINDING");
      if(!previous){
        const model=JSON.parse(pack.model),pb=encoder.encode(pack.model),mb=encoder.encode(pack.preview);
        totalBytes+=pb.length+mb.length;if(totalBytes>2*1024*1024)throw Error("E_VL2_GEOMETRY_LIMIT");
        const params=await sha256(JSON.stringify(model.generation));check();
        models.push({key,package:{format:"fgm-package/1",byteLength:pb.length,packageSha256:proof.model_sha256}});
        packages.push({modelKey:key,bytes:pb});
        geometries.push({modelKey:key,bytes:mb,geometry:{schema:"fgmv-derived-geometry/1",
          sourcePackageSha256:proof.model_sha256,meshSha256:proof.mesh_sha256,meshFormat:"obj/1",
          recipe:{schema:"fgmv-geometry-recipe/1",algorithmId:"r06-cell",algorithmVersion:"1",
            parametersSha256:params,deterministicSeed:model.model.seed,detailDepth:0}}});
        seen.set(key,proof.mesh_sha256);
      }
      const instanceId="sp-"+part.sourcePartRef.replace("/",":");
      const [x,y,z]=part.tile;
      instances.push({instanceId,modelKey:key,stateRevision:"r06",placement:{units:"fgm-voxel",
        translation:{x:16*x,y:16*y,z:24*z},quarterTurnsZ:0}});
      sources.push({part,instanceId,modelSha256:proof.model_sha256,meshSha256:proof.mesh_sha256});
    }
    if(!instances.length)throw Error("E_VL2_NO_GEOMETRY");
    check();
    const revision="vl2-"+await sha256(JSON.stringify({sourceDigest:current.sourceDigest,
      region:[ax,ay,data.floor],sources: sources.map(s=>[s.part.sourcePartRef,s.modelSha256??null,s.meshSha256??null])}));check();
    const {createRendererSessionV1}=await import("./whole-ui.mjs");check();
    const target=vl2Canvas.cloneNode(false);target.width=840;target.height=540;
    active=await createRendererSessionV1({canvas:target,preferredBackend:"webgpu",fallbackPolicy:"reject"});check();
    const loaded=await active.loadScene({snapshot:{schema:"fgmv-scene-snapshot/1",revision,models,instances},
      packages,geometries},{signal:controller.signal});check();
    const scene={session:active,revision:loaded.sceneRevision,epoch:token,serial:0,
      yaw:.65,pitch:.6,distance:1,height:64,focus:{x:16*ax+16,y:16*ay+16,z:24*data.floor+12},
      pending:false,drawing:false};
    vl2Pick.replaceChildren(new Option("Все части",""));
    for(const s of sources){
      const label=s.part.tile.join(",")+" · "+u3Name(s.part.part)+" · "+s.part.dataset+" №"+s.part.record;
      const option=new Option(label+(s.empty?" · пустая геометрия":""),s.instanceId??"");
      if(s.empty)option.disabled=true;
      vl2Pick.add(option);
    }
    const v=active.setView(vl2View(scene));
    const first=await active.renderFrame({expectedSceneRevision:scene.revision,expectedViewRevision:v.viewRevision,sessionEpoch:v.sessionEpoch,signal:controller.signal});check();
    if(first.status!=="rendered")throw Error(first.reason??"E_VL2_FRAME");
    vl2Canvas.replaceWith(target);vl2Canvas=target;vl2Bind(target);
    vl2Scene=scene;target.dataset.frame=String(first.frameNumber);target.hidden=false;
    $("mapblock-reconstructed-controls").hidden=false;
    active.subscribeBackendEvents(()=>{
      if(vl2Scene===scene){vl2Retire();vl2Status.textContent="VL2_ERROR · E_SESSION_DEVICE_LOST";vl2Ready()}
    });
    if(vl2Scene!==scene)throw Error("E_SESSION_DEVICE_LOST");
    vl2Status.textContent="VL2_READY · "+rows.length+" частей · "+instances.length+" экземпляров · "+
      models.length+" моделей · "+empty+" пустых · "+Math.round(performance.now()-started)+" мс · R06, не R07";
  }catch(error){
    if(token===vl2Epoch){vl2Retire();vl2Status.textContent="VL2_ERROR · "+error.message;vl2Ready()}
  }finally{
    worker?.terminate();
    if(vl2Worker===worker){vl2Worker=null;vl2Abort=null;vl2Ready()}
    if(active&&vl2Scene?.session!==active)await active.dispose();
    if(token===vl2Epoch)$("mapblock-reconstruct-cancel").disabled=true;
  }
}
$("mapblock-reconstruct").addEventListener("click",()=>void vl2Start());
$("mapblock-reconstruct-cancel").addEventListener("click",()=>{vl2Retire();vl2Ready()});
$("mapblock-reconstructed-minus").addEventListener("click",()=>vl2Zoom(1.25));
$("mapblock-reconstructed-plus").addEventListener("click",()=>vl2Zoom(.8));
$("mapblock-reconstructed-reset").addEventListener("click",()=>{
  if(!vl2Scene)return;Object.assign(vl2Scene,{yaw:.65,pitch:.6,distance:1});vl2Schedule();
});
vl2Pick.addEventListener("change",vl2Schedule);

function u3Retire() {
  vl2Retire();vl1Retire();
  ++u3Epoch;
  u3Abort?.abort();
  u3Worker?.terminate();
  u3Abort=null;u3Worker=null;u3FloorData=null;
  u3SelectedCell=null;u3SelectedPart=null;
  $("mapblock-grid").replaceChildren();
  $("mapblock-parts").replaceChildren();
  $("mapblock-selected").textContent="Клетка не выбрана.";
  $("mapblock-open-source").disabled=true;
}
function u3Reset() {
  ++u3TransferEpoch;
  u3Retire();
  $("mapblock-floor").replaceChildren();
  $("mapblock-floor").disabled=true;
  u3Status("NO_SOURCE · выберите папку игры и настоящий MAP-блок.");
  $("mapblock-route").textContent="ROUTE_INDEX_UNAVAILABLE";
}
function u3RenderLibrary() {
  const list=$("mapblock-library"),selectedId=mapMenu.value;
  list.replaceChildren();
  list.disabled=!catalog;
  if(!catalog){list.add(new Option("— выберите папку игры —",""));return}
  for(const map of catalog.result.maps) {
    const state=!map.datasets?"PROFILE_UNKNOWN":map.missing.length?"INCOMPLETE":"READY";
    list.add(new Option(map.name+" · "+map.id+" · "+state,map.id));
  }
  if(catalog.maps.has(selectedId))list.value=selectedId;
  else list.selectedIndex=-1;
  const selected=catalog.maps.get(selectedId);
  $("mapblock-route").textContent=selected
    ? mapRoutePresence(catalog.index,selected.path)
    : "ROUTE_INDEX_UNAVAILABLE";
}
function u3MapReady() {
  u3RenderLibrary();
  const source=inspectedMap;
  if(!source || sourceMode!=="catalog")return;
  const dims=source.dimensions;
  const f=$("mapblock-floor");
  f.replaceChildren();
  for(let z=0;z<dims[2];z++)f.add(new Option("Z = "+z,String(z)));
  f.value="0";f.disabled=false;
  u3Status("NATIVE_MAP_READY · "+source.mapId+" · "+dims.join("×")+
    " · SHA-256 "+source.sourceDigest.slice(0,12)+"… (не аутентификация)");
  if(u3Active)void u3LoadFloor();
}
function u3CheckPage(page,current,floor,offset,total,prior) {
  verifyPlacementPage(page,current.mapId,current.sourceDigest,floor,offset);
  const [w,h,z]=current.dimensions;
  if(![10,20].includes(w)||w!==h||w*h>400||!Number.isInteger(z)||z<1||
     page.dimensions.some((v,i)=>v!==current.dimensions[i])||
     page.total>w*h*4||page.total>U3_MAX_PARTS||
     (total!==null&&page.total!==total)||
     page.placements.length===0 && page.nextOffset!==null)
    throw Error("E_U3_NATIVE_PAGE");
  let last=prior;
  for(const p of page.placements){
    const expectedIndex=(z-1-floor)*w*h+p.tile[1]*w+p.tile[0];
    if(!Number.isInteger(p.tileIndex)||p.tileIndex!==expectedIndex||
       !Number.isInteger(p.partIndex)||p.partIndex<0||p.partIndex>3||
       p.part!==U3_PARTS[p.partIndex]||
       p.sourcePartRef!==current.sourceDigest+"/"+expectedIndex+"-"+p.partIndex||
       !Number.isInteger(p.sourceIndex)||p.sourceIndex<1||p.sourceIndex>255||
       typeof p.name!=="string"||typeof p.kind!=="string")
      throw Error("E_U3_NATIVE_BINDING");
    const order=expectedIndex*4+p.partIndex;
    if(order<=last)throw Error("E_U3_NATIVE_ORDER");
    last=order;
  }
  return last;
}
function u3CellSelect(cell,button=null,focus=false) {
  const data=u3FloorData;
  if(!data||!u3Active||data.source!==inspectedMap ||
     $("mapblock-floor").value!==String(data.floor)||!cell)return;
  if(u3SelectedCell?.x!==cell.x||u3SelectedCell?.y!==cell.y)vl2Retire();
  u3SelectedCell=cell;u3SelectedPart=null;vl2Ready();
  for(const node of $("mapblock-grid").querySelectorAll(".mapblock-cell"))
    node.setAttribute("aria-pressed",String(Number(node.dataset.x)===cell.x&&
      Number(node.dataset.y)===cell.y));
  const parts=$("mapblock-parts");parts.replaceChildren();
  const present=data.cells.get(cell.y*data.width+cell.x)??[];
  const show=part=>{
    u3SelectedPart=part??null;
    $("mapblock-selected").textContent="R02 · "+data.source.mapId+
      " · SHA-256 "+data.source.sourceDigest+" · клетка ("+
      [cell.x,cell.y,data.floor].join(",")+") · "+
      (part ? part.sourcePartRef+" · "+u3Name(part.part)+" · "+
        part.dataset+" №"+part.record+" · sourceIndex="+part.sourceIndex
        : "частей: "+present.length+"; выберите исходную часть для Source/R04/R06.");
    for(const n of parts.querySelectorAll("button"))
      n.setAttribute("aria-pressed",String(part?.sourcePartRef===n.dataset.sourcePartRef));
  };
  for(const part of present){
    const b=document.createElement("button");
    b.type="button";b.dataset.sourcePartRef=part.sourcePartRef;
    b.textContent=u3Name(part.part)+" · "+part.dataset+" №"+part.record;
    b.addEventListener("click",()=>{
      if(!b.isConnected||!u3Active||u3FloorData!==data||
         !present.includes(part)||u3SelectedCell!==cell)return;
      show(part);b.focus();
    });
    parts.append(b);
  }
  show(null);
  $("mapblock-open-source").disabled=false;
  if(button&&focus)button.focus();
}
function u3RenderFloor(data) {
  const grid=$("mapblock-grid");grid.replaceChildren();
  grid.style.gridTemplateColumns="repeat("+data.width+",42px)";
  const buttons=[];
  for(let y=0;y<data.height;y++)for(let x=0;x<data.width;x++){
    const present=data.cells.get(y*data.width+x)??[];
    const b=document.createElement("button");
    b.type="button";b.className="mapblock-cell";
    b.dataset.x=String(x);b.dataset.y=String(y);
    b.dataset.count=String(present.length);
    b.setAttribute("aria-label","Клетка "+x+","+y+" этаж "+data.floor+
      ", нативных частей "+present.length);
    b.setAttribute("aria-pressed","false");
    b.textContent=x+","+y+" · "+present.length;
    const cell={x,y};
    b.addEventListener("click",()=>{
      if(!b.isConnected||!u3Active||u3FloorData!==data||
         $("mapblock-floor").value!==String(data.floor)||
         !$("mapblock-grid").contains(b)||data.source!==inspectedMap)return;
      u3CellSelect(cell,b,true);
    });
    b.addEventListener("keydown",e=>{
      if(!["ArrowRight","ArrowLeft","ArrowUp","ArrowDown","Home","End"].includes(e.key))return;
      e.preventDefault();
      const [dx,dy]=e.key==="ArrowRight"?[1,0]:e.key==="ArrowLeft"?[-1,0]:
        e.key==="ArrowDown"?[0,1]:e.key==="ArrowUp"?[0,-1]:[0,0];
      const nx=e.key==="Home"?0:e.key==="End"?data.width-1:
        Math.max(0,Math.min(data.width-1,x+dx));
      const ny=e.key==="Home"?0:e.key==="End"?data.height-1:
        Math.max(0,Math.min(data.height-1,y+dy));
      buttons[ny*data.width+nx]?.focus();
    });
    grid.append(b);buttons.push(b);
  }
  if(buttons.length)u3CellSelect({x:0,y:0});
}
async function u3LoadFloor() {
  const current=inspectedMap,raw=$("mapblock-floor").value;
  if(!u3Active||sourceMode!=="catalog"||!current||!catalog||
     !/^(0|[1-9]\d*)$/.test(raw))return;
  u3Retire();
  const token=u3Epoch,floor=Number(raw),[w,h,z]=current.dimensions;
  if(!Number.isInteger(floor)||floor<0||floor>=z||
     !((w===10&&h===10)||(w===20&&h===20))) {
    u3Status("UNSUPPORTED_U3_SCOPE · нативные размеры "+
      current.dimensions.join("×")+"; просмотр 2D ограничен 10×10 и 20×20.");
    return;
  }
  const check=()=>{
    if(token!==u3Epoch||!u3Active||current!==inspectedMap||
       sourceMode!=="catalog"||mapMenu.value!==current.mapId||
       $("mapblock-floor").value!==raw)
      throw Error("E_U3_CANCELLED");
  };
  let worker=null;
  const controller=new AbortController();
  u3Abort=controller;
  u3Status("LOADING_NATIVE_R02 · "+current.mapId+" · Z="+floor+
    " · ожидается весь этаж, без частичного отображения.");
  try{
    worker=new Worker("./engine/worker.mjs",{type:"module"});
    u3Worker=worker;
    const call=connection(worker,controller.signal);
    await call({action:"clear"});
    const inputs=current.inputs;
    for(const [name,input] of inputs) {
      const bytes=input instanceof Uint8Array?input:new Uint8Array(await input.arrayBuffer());
      check();
      for(let start=0;start<bytes.length;start+=CHUNK){
        await call({action:"append",file:name,offset:start,
                    hex:hex(bytes.subarray(start,start+CHUNK))});
        check();
      }
    }
    const rows=[],refs=new Set();
    let offset=0,total=null,last=-1,finished=false;
    for(let n=0;n<U3_MAX_PAGES;n++){
      check();
      const {catalog:page}=await call({
        action:"catalog-placements",map:current.mapId,floor,
        offset,limit:U3_PAGE,sourceDigest:current.sourceDigest});
      check();
      last=u3CheckPage(page,current,floor,offset,total,last);
      if(total===null)total=page.total;
      for(const p of page.placements){
        if(refs.has(p.sourcePartRef))throw Error("E_U3_NATIVE_DUPLICATE");
        refs.add(p.sourcePartRef);rows.push(p);
      }
      if(page.nextOffset===null){finished=true;break}
      if(page.nextOffset<=offset)throw Error("E_U3_NATIVE_PAGE");
      offset=page.nextOffset;
    }
    if(!finished||rows.length!==total)throw Error("E_U3_PAGE_LIMIT");
    check();
    const cells=new Map();
    for(const p of rows){
      const key=p.tile[1]*w+p.tile[0];
      if(!cells.has(key))cells.set(key,[]);
      const list=cells.get(key);
      if(list.some(x=>x.partIndex===p.partIndex))throw Error("E_U3_NATIVE_DUPLICATE");
      list.push(p);
    }
    const data={source:current,floor,width:w,height:h,cells,rows,total};
    check();
    u3FloorData=data;u3RenderFloor(data);vl1Ready();
    u3Status("SOURCE_LAYOUT_2D · "+current.mapId+" · "+w+"×"+h+"×"+z+
      " · Z="+floor+" · клеток "+w*h+" · исходных частей "+total+
      " · SHA-256 "+current.sourceDigest.slice(0,12)+"… (не подлинность).");
  }catch(error){
    if(token===u3Epoch&&u3Active&&current===inspectedMap){
      u3FloorData=null;$("mapblock-grid").replaceChildren();
      u3Status("E_U3_FLOOR · "+error.message+" · неполный этаж не отображается.");
    }
  }finally{
    worker?.terminate();
    if(u3Worker===worker){u3Worker=null;u3Abort=null}
  }
}
function u3SetActive(active){
  // Every workspace transition invalidates an earlier Source transfer.
  ++u3TransferEpoch;
  u3Active=active;
  if(!active){
    vl2Retire();vl1Retire();
    if(u3Worker){
      u3Retire();
      u3Status("READY · повторно откройте MapBlock для чтения этажа.");
    }
    return;
  }
  u3RenderLibrary();
  if(inspectedMap && !$("mapblock-floor").disabled && !u3FloorData)
    void u3LoadFloor();
  else {vl1Ready();vl2Ready()}
}
$("mapblock-library").addEventListener("change",()=>{
  const id=$("mapblock-library").value;
  if(!catalog?.maps.has(id))return;
  if(mapMenu.value===id && inspectedMap?.mapId===id)return;
  mapMenu.value=id;
  mapMenu.dispatchEvent(new Event("change",{bubbles:true}));
});
$("mapblock-floor").addEventListener("change",()=>void u3LoadFloor());
$("mapblock-open-source").addEventListener("click",()=>{
  const data=u3FloorData,part=u3SelectedPart,cell=u3SelectedCell;
  if(!data || data.source!==inspectedMap || !u3Active ||
     $("mapblock-floor").value!==String(data.floor))return;
  // A cell without an explicitly chosen part navigates, but does not claim
  // to bind a SourcePartRef or change the existing Source selection.
  if(!part){
    document.querySelector('#studio-workspaces [data-workspace="source"]').click();
    return;
  }
  const rows=data.rows,index=rows.indexOf(part);
  if(index<0 || !cell ||
     part.tile[0]!==cell.x || part.tile[1]!==cell.y ||
     part.tile[2]!==data.floor ||
     !data.cells.get(cell.y*data.width+cell.x)?.includes(part))return;
  const target={mapId:data.source.mapId,sourceDigest:data.source.sourceDigest,
    floor:data.floor,offset:Math.floor(index/U3_PAGE)*U3_PAGE,
    sourcePartRef:part.sourcePartRef,tile:[...part.tile],
    part:part.part,dataset:part.dataset,record:part.record,
    sourceIndex:part.sourceIndex,rightHalf:part.rightHalf};
  // Navigate first, then perform the only authorized Source selection path.
  document.querySelector('#studio-workspaces [data-workspace="source"]').click();
  const token=u3TransferEpoch,current=data.source;
  if(document.body.dataset.workspace!=="source" || inspectedMap!==current ||
     sourceMode!=="catalog")return;
  selectedPlacement=null;
  $("source-floor").value=String(target.floor);
  invalidateRun();renderSelectedPlacement();
  const epoch=generation,previousPageEpoch=placementEpoch;
  const pending=loadPlacementPage(target.floor,target.offset);
  const newPageEpoch=placementEpoch;
  const stillCurrent=()=>token===u3TransferEpoch && epoch===generation &&
    inspectedMap===current && sourceMode==="catalog" &&
    document.body.dataset.workspace==="source" &&
    $("source-floor").value===String(target.floor) &&
    placementEpoch===newPageEpoch;
  void (async()=>{
    await pending;
    if(!stillCurrent())return; // source/floor/tab changed during genuine R02
    const page=placementPage;
    const nativePart=page?.placements?.find(p=>p.sourcePartRef===target.sourcePartRef);
    const same=page?.map===target.mapId &&
      page?.sourceDigest===target.sourceDigest &&
      page?.floor===target.floor && page?.offset===target.offset &&
      nativePart && nativePart.part===target.part &&
      nativePart.dataset===target.dataset && nativePart.record===target.record &&
      nativePart.sourceIndex===target.sourceIndex &&
      nativePart.rightHalf===target.rightHalf &&
      nativePart.tile.length===3 &&
      nativePart.tile.every((n,i)=>n===target.tile[i]);
    const button=[...$("source-grid").querySelectorAll("button[data-source-part-ref]")]
      .find(node=>node.dataset.sourcePartRef===target.sourcePartRef);
    if(newPageEpoch===previousPageEpoch || !same || !button?.isConnected){
      $("source-placement-status").textContent="E_U3_SOURCE_TRANSFER · не удалось подтвердить выбранную часть на странице R02.";
      return;
    }
    // Execute the native Source page's existing trusted R04/R06 selection
    // callback: never assign a candidate directly to selectedPlacement.
    button.click();
    if(selectedPlacement?.sourcePartRef!==target.sourcePartRef)
      $("source-placement-status").textContent="E_U3_SOURCE_TRANSFER · исходный тип R04 не подтверждён.";
  })().catch(error=>{
    if(stillCurrent())$("source-placement-status").textContent=
      "E_U3_SOURCE_TRANSFER · "+error.message;
  });
});

// D4-U4: a local, source-bound 2D composer. Definition metadata is independently
// verified by canonical R02; U1/U2/U3 Worker/selection/result ownership is untouched.
const U4_SIDE=5,U4_LIMIT=25,U4_VERIFY_TIMEOUT_MS=12000;
let u4Catalog=null,u4Epoch=0,u4Request=0,u4Pending=null;
let u4Definitions=new Map(),u4Candidate=null,u4Instances=new Map(),u4Slots=Array(25).fill(null);
let u4SelectedSlot=0,u4Sequence=0;
function u4Status(message){$("battlescape-status").textContent=message}
function u4RetirePending(){
  ++u4Request;
  if(u4Pending?.timeoutId!==undefined)clearTimeout(u4Pending.timeoutId);
  u4Pending?.controller.abort();
  u4Pending?.worker.terminate();
  u4Pending=null;
}
function u4Reset(){
  ++u4Epoch;u4RetirePending();
  u4Catalog=null;u4Definitions=new Map();u4Candidate=null;
  u4Instances=new Map();u4Slots=Array(25).fill(null);
  u4SelectedSlot=0;u4Sequence=0;
  const picker=$("battlescape-template");
  picker.replaceChildren(new Option("— выберите папку UFO —",""));picker.disabled=true;
  $("battlescape-verify").disabled=true;
  u4Status("NO_SOURCE · выберите папку UFO.");u4Render();
}
function u4CatalogReady(){
  u4Catalog=catalog;u4Candidate=null;
  const picker=$("battlescape-template");picker.replaceChildren();
  picker.add(new Option("— выберите MAP —",""));
  for(const map of catalog.result.maps){
    const state=!map.datasets?"PROFILE_UNKNOWN":map.missing.length?"INCOMPLETE":"UNVERIFIED";
    picker.add(new Option(map.name+" · "+map.id+" · "+state,map.id));
  }
  picker.value="";picker.disabled=false;
  $("battlescape-verify").disabled=false;
  u4Status("CATALOG_READY_NOT_VERIFIED · выберите MAP и проверьте нативно.");
  u4Render();
}
function u4Footprint(def,anchor){
  if(!def || !Number.isInteger(anchor)||anchor<0||anchor>=25 ||
     ![1,2].includes(def.slots))throw Error("E_U4_FOOTPRINT");
  const x=anchor%5,y=Math.floor(anchor/5);
  if(x+def.slots>5||y+def.slots>5)throw Error("E_U4_BOUNDS");
  const indexes=[];
  for(let dy=0;dy<def.slots;dy++)for(let dx=0;dx<def.slots;dx++)
    indexes.push((y+dy)*5+x+dx);
  return indexes;
}
function u4Render(){
  const grid=$("battlescape-grid"),buttons=[];
  grid.replaceChildren();
  for(let i=0;i<25;i++){
    const id=u4Slots[i],instance=id?u4Instances.get(id):null;
    const button=document.createElement("button");
    button.type="button";button.className="battlescape-slot";
    button.dataset.slot=String(i);button.dataset.occupied=String(Boolean(instance));
    button.setAttribute("aria-pressed",String(i===u4SelectedSlot));
    const x=i%5,y=Math.floor(i/5);
    button.setAttribute("aria-label","Слот "+x+","+y+
      (instance?", экземпляр "+instance.id+", MAP "+instance.mapId:", пустой"));
    button.textContent=x+","+y+(instance?" · "+instance.mapId+" · "+instance.id:" · пусто");
    button.addEventListener("click",()=>{
      if(!button.isConnected||u4Catalog!==catalog||sourceMode!=="catalog")return;
      u4SelectedSlot=i;u4Render();grid.children[i]?.focus();
    });
    button.addEventListener("keydown",event=>{
      if(!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Home","End"].includes(event.key))return;
      event.preventDefault();
      const dx=event.key==="ArrowRight"?1:event.key==="ArrowLeft"?-1:0;
      const dy=event.key==="ArrowDown"?1:event.key==="ArrowUp"?-1:0;
      const next=event.key==="Home"?0:event.key==="End"?24:
        Math.max(0,Math.min(4,y+dy))*5+Math.max(0,Math.min(4,x+dx));
      buttons[next]?.focus();
    });
    grid.append(button);buttons.push(button);
  }
  const id=u4Slots[u4SelectedSlot],item=id?u4Instances.get(id):null;
  $("battlescape-selected").textContent="Слот ("+(u4SelectedSlot%5)+","+
    Math.floor(u4SelectedSlot/5)+") · "+
    (item?"экземпляр "+item.id+" · "+item.mapId+" · "+item.sourceDigest.slice(0,12)+"…"+
      " · якорь ("+(item.anchor%5)+","+Math.floor(item.anchor/5)+")":"пустой");
  const filled=u4Slots.filter(Boolean).length;
  $("battlescape-count").textContent="DRAFT_LAYOUT_2D · "+u4Instances.size+
    " экземпляров · "+filled+"/25 слотов · "+u4Definitions.size+
    " проверенных определений в кэше; подлинность/игровая совместимость НЕ проверены.";
}
function u4CheckSession(snapshot,token,epoch){
  if(u4Catalog!==snapshot||catalog!==snapshot||sourceMode!=="catalog"||
     u4Epoch!==epoch||u4Request!==token)
    throw Error("E_U4_STALE_SOURCE");
}
async function u4Verify(){
  const snapshot=u4Catalog,id=$("battlescape-template").value;
  if(!snapshot||snapshot!==catalog||sourceMode!=="catalog")
    {u4Status("E_U4_NO_SOURCE");return}
  const map=snapshot.maps.get(id);
  if(!map||!map.datasets||map.missing.length){
    u4Candidate=null;u4Status("E_U4_PROFILE · MAP без полного MCD-профиля.");return;
  }
  if(u4Pending){u4Status("E_U4_BUSY · дождитесь завершения проверки.");return}
  const stored=u4Definitions.get(id);
  if(stored){
    u4Candidate=stored;
    u4Status("NATIVE_DEFINITION_VERIFIED · "+id+" · "+stored.dimensions.join("×")+
      " · SHA-256 "+stored.sourceDigest.slice(0,12)+"… (не подлинность).");
    return;
  }
  u4Candidate=null;
  const token=++u4Request,epoch=u4Epoch;
  const controller=new AbortController();
  let worker=null;
  $("battlescape-verify").disabled=true;
  u4Status("VERIFYING_NATIVE_R02 · "+id+" · без изменения Source и R06.");
  try{
    const datasets=map.datasets.map((dataset,i)=>({id:dataset,file:"ds"+i}));
    const inputs=new Map([["map",resolveFile(snapshot.index,map.path)],
      ...datasets.map(({id,file})=>[file,resolveFile(snapshot.index,snapshot.result.terrain[id].mcd)])]);
    checkInputSizes(inputs);
    worker=new Worker("./engine/worker.mjs",{type:"module"});
    // A request deadline owns only U4. Retire its token before aborting,
    // so a late native/file reply cannot overwrite a retry or existing draft.
    const timeoutId=setTimeout(()=>{
      if(u4Pending?.token!==token||u4Request!==token||
         u4Epoch!==epoch||u4Catalog!==snapshot||catalog!==snapshot||
         sourceMode!=="catalog")return;
      ++u4Request;
      u4Pending=null;
      u4Candidate=null;
      controller.abort();
      worker?.terminate();
      $("battlescape-verify").disabled=false;
      u4Status("ERROR · E_U4_TIMEOUT · нативная проверка прервана; компоновка "+
        "не изменена, повторная проверка доступна.");
    },U4_VERIFY_TIMEOUT_MS);
    u4Pending={worker,controller,token,timeoutId};
    const call=connection(worker,controller.signal);
    const check=()=>u4CheckSession(snapshot,token,epoch);
    await call({action:"clear"});check();
    for(const [name,file] of inputs){
      const bytes=file instanceof Uint8Array?file:new Uint8Array(await file.arrayBuffer());
      check();
      for(let offset=0;offset<bytes.length;offset+=CHUNK){
        await call({action:"append",file:name,offset,hex:hex(bytes.subarray(offset,offset+CHUNK))});
        check();
      }
    }
    const {catalog:report}=await call({action:"catalog-map",map:id});
    check();
    if(report?.schema!=="fgmr-ufo-map-elements/1"||report.map!==id||
       !Array.isArray(report.dimensions)||report.dimensions.length!==3)
      throw Error("E_U4_NATIVE_SCHEMA");
    const [w,h,z]=report.dimensions;
    if(!((w===10&&h===10)||(w===20&&h===20))||
       !Number.isInteger(z)||z<1||z>255)
      throw Error("E_U4_UNSUPPORTED_DIMENSIONS");
    const {catalog:page}=await call({
      action:"catalog-placements",map:id,floor:0,offset:0,limit:128,sourceDigest:""
    });
    check();
    verifyPlacementPage(page,id,null,0,0);
    // Native R02 can return a structurally valid MAP with zero placed parts.
    // Such an empty block is not a reusable source-backed definition.
    if(page.total===0)throw Error("E_U4_EMPTY_MAP");
    if(page.dimensions.some((value,i)=>value!==report.dimensions[i]))
      throw Error("E_U4_NATIVE_DIMENSIONS");
    // Reuse U3's strict native tile index, part index and ordinal checks.
    u3CheckPage(page,{mapId:id,sourceDigest:page.sourceDigest,
      dimensions:report.dimensions},0,0,null,-1);
    const def=Object.freeze({mapId:id,path:map.path,sourceDigest:page.sourceDigest,
      dimensions:Object.freeze([...report.dimensions]),
      datasets:Object.freeze([...map.datasets]),slots:w/10,session:epoch});
    u4Candidate=def;
    // With 25 pinned definitions this is one transient verification slot,
    // not an eviction. Commit decides which unreferenced entry can leave.
    u4Status("NATIVE_DEFINITION_VERIFIED · "+id+" · "+def.dimensions.join("×")+
      " · SHA-256 "+def.sourceDigest.slice(0,12)+
      "… · только структурные данные R02, не вся карта и не подлинность.");
  }catch(error){
    if(u4Catalog===snapshot&&u4Epoch===epoch&&u4Request===token){
      u4Candidate=null;u4Status("ERROR · "+error.message+" · компоновка не изменена.");
    }
  }finally{
    worker?.terminate();
    if(u4Pending?.token===token){
      clearTimeout(u4Pending.timeoutId);
      u4Pending=null;
    }
    // A superseded request must never re-enable a newer pending verification.
    if(u4Catalog===snapshot&&u4Epoch===epoch&&u4Request===token){
      $("battlescape-verify").disabled=false;
    }
  }
}
function u4Change(action){
  const snapshot=u4Catalog,def=u4Candidate,slot=u4SelectedSlot;
  if(!snapshot||snapshot!==catalog||sourceMode!=="catalog")
    {u4Status("E_U4_NO_SOURCE");return}
  if(u4Pending){u4Status("E_U4_BUSY · компоновка не изменена.");return}
  const oldId=u4Slots[slot],old=oldId?u4Instances.get(oldId):null;
  if(action==="remove"&&!old){u4Status("E_U4_EMPTY");return}
  if(action==="place"&&old){u4Status("E_U4_OVERLAP");return}
  if(action==="replace"&&!old){u4Status("E_U4_EMPTY");return}
  if(action!=="remove"&&(!def||def.session!==u4Epoch)){
    u4Status("E_U4_UNVERIFIED · сначала проверьте шаблон нативно.");return;
  }
  try{
    const instances=new Map(u4Instances),slots=u4Slots.slice();
    const anchor=old&&action!=="place"?old.anchor:slot;
    if(old){
      for(let i=0;i<25;i++)if(slots[i]===old.id)slots[i]=null;
      instances.delete(old.id);
    }
    if(action!=="remove"){
      const footprint=u4Footprint(def,anchor);
      if(footprint.some(i=>slots[i]))throw Error("E_U4_OVERLAP");
      const id=old?old.id:"mbi-"+(u4Sequence+1);
      const instance=Object.freeze({id,mapId:def.mapId,
        sourceDigest:def.sourceDigest,anchor,slots:def.slots});
      instances.set(id,instance);
      for(const i of footprint)slots[i]=id;
    }
    // Stage all changes before commit. Retain definitions referenced by the
    // new instances; transient candidate can replace a pinned 25th entry.
    const nextDefinitions=new Map(u4Definitions);
    if(action!=="remove")nextDefinitions.set(def.mapId,def);
    const used=new Set([...instances.values()].map(x=>x.mapId));
    for(const id of nextDefinitions.keys())if(!used.has(id))nextDefinitions.delete(id);
    if(nextDefinitions.size>U4_LIMIT)throw Error("E_U4_CACHE_LIMIT");
    // Single synchronous transaction: failure above leaves old map/cache intact.
    u4Instances=instances;u4Slots=slots;u4Definitions=nextDefinitions;
    if(action==="place")++u4Sequence;
    u4Status("DRAFT_CHANGED · "+action+" · источник не изменён; "+instances.size+
      " экземпляров, "+slots.filter(Boolean).length+"/25 слотов.");
    u4Render();
  }catch(error){u4Status("ERROR · "+error.message+" · атомарная операция отклонена.");}
}
$("battlescape-template").addEventListener("change",()=>{
  u4RetirePending();u4Candidate=null;
  // Retiring a pending native request must not leave verification disabled.
  $("battlescape-verify").disabled=
    !u4Catalog||u4Catalog!==catalog||sourceMode!=="catalog";
  u4Status("UNVERIFIED · проверка выбранного MAP ещё не выполнена.");
});
$("battlescape-verify").addEventListener("click",()=>void u4Verify());
$("battlescape-place").addEventListener("click",()=>u4Change("place"));
$("battlescape-replace").addEventListener("click",()=>u4Change("replace"));
$("battlescape-remove").addEventListener("click",()=>u4Change("remove"));
u4Render();

// D4-U0 UI-only coordinator: Worker and scene owners remain the existing modules.
// Keep the legacy whole-object controls accessible in Source during this migration.
function startStudioWorkspaces() {
  const names=Object.freeze({
    source:["Источник","Локальный каталог, оригинальный R04, R06, сравнение R05 и OBJ."],
    object:["Объект","D4-U2: локальные ObjectHypothesis по настоящим SourcePartRef — только гипотезы. Сборка whole R06 остаётся независимой."],
    mapblock:["MapBlock · SOURCE_LAYOUT_2D","D4-U3: только исходный 2D MAP по нативным R02 и имена ROUTES/RMP, без реконструкции или маршрутизации."],
    map:["Карта · DRAFT_LAYOUT_2D","D4-U4: локальный 2D-конструктор 50×50 из отдельно проверенных нативных MAP, без 3D, генерации и подлинности."],
    world:["Мир · RESEARCH_ONLY","Фрактальный мир и выбор графического backend исследуются. Генерация недоступна."]
  });
  const tabs=[...document.querySelectorAll("#studio-workspaces [data-workspace]")];
  const placeholder=$("studio-workspace-placeholder"),heading=$("studio-workspace-heading"),
    description=$("studio-workspace-description"),inspector=$("studio-workspace-context");
  const choice=$("u5-view-choice"),pair=$("u5-viewport-pair"),sourcePane=$("u5-source-pane"),
    wholePane=$("u5-whole-pane"),sourceStatus=$("u5-source-capability"),
    wholeEmpty=$("u5-whole-empty"),comparison=$("u5-compare-status");
  let workspace="source",wholeAvailable=false,userChosen=false;
  let wholeEvidence={state:"WHOLE_INVALIDATED",backendKind:null,modelSha256:null};
  const render=()=>{
    document.body.dataset.workspace=workspace;
    const sourceWorkspace=workspace==="source",objectWorkspace=workspace==="object";
    const mode=choice.value,compare=sourceWorkspace&&mode==="compare";
    const sourceVisible=sourceWorkspace&&(mode==="source"||compare);
    const wholeVisible=(objectWorkspace&&wholeAvailable)||(sourceWorkspace&&(mode==="whole"||compare));
    const wholeFrame=wholeEvidence.state==="WHOLE_FRAME_READY"&&wholeAvailable;
    pair.hidden=!sourceVisible&&!wholeVisible;
    pair.dataset.layout=compare?"compare":"single";
    document.body.dataset.u5View=compare?"compare":"single";
    sourcePane.hidden=!sourceVisible;wholePane.hidden=!wholeVisible;
    $("preview").hidden=!sourceVisible;
    const whole=document.getElementById("whole-preview"); // Whole owner may replace this node.
    if(whole)whole.hidden=!wholeVisible||!wholeAvailable;
    sourceStatus.textContent=u5SourceEvidence().state+
      (u5SourceEvidence().sourcePartRef?" · "+u5SourceEvidence().sourcePartRef:" · SOURCE_SCOPE_ONLY");
    wholeEmpty.hidden=!wholeVisible||wholeFrame;
    wholeEmpty.textContent=wholeEvidence.state+" · "+
      (wholeEvidence.modelSha256??"NO_VERIFIED_WHOLE_MODEL")+
      " · "+(wholeEvidence.backendKind??"NO_BACKEND");
    comparison.hidden=!compare;
    comparison.textContent="UNBOUND_DIAGNOSTIC · NOT_PIXEL_COMPARABLE · "+
      u5SourceEvidence().state+" / "+wholeEvidence.state;
    const empty=workspace==="world"||(objectWorkspace&&!wholeAvailable);
    $("mapblock-inspector").hidden=workspace!=="mapblock";
    $("battlescape-panel").hidden=workspace!=="map";
    placeholder.hidden=!empty;
    if(empty){
      heading.textContent=names[workspace][0];
      const owner=$("whole-status");
      description.textContent=!objectWorkspace?names[workspace][1]
        :owner.dataset.state==="COMPLETED"
          ? "COMPLETED · Сборка проверена, но графический viewport недоступен. Метрики и артефакты остаются в инструментах объекта."
          :owner.textContent||names[workspace][1];
    }
    $("view-toolbar").hidden=!sourceWorkspace;
    $("hint").hidden=!sourceVisible;
    $("whole-views").hidden=!wholeVisible||!wholeAvailable;
    $("whole-view-status").hidden=!wholeVisible||!wholeAvailable;
    inspector.textContent=names[workspace][1];
    for(const tab of tabs){
      if(tab.dataset.workspace===workspace)tab.setAttribute("aria-current","page");
      else tab.removeAttribute("aria-current");
    }
  };
  const select=next=>{
    if(!Object.hasOwn(names,next))return;
    const previous=workspace;
    workspace=next;renderObjectDraft();
    if(next==="source"&&previous!==next){choice.value="source";userChosen=false}
    u3SetActive(next==="mapblock");
    // Navigation is presentation only: no R06 run, Worker, or source/draft mutation.
    render();
  };
  choice.addEventListener("change",()=>{userChosen=true;render()});
  for(let i=0;i<tabs.length;i++){
    const tab=tabs[i];
    tab.addEventListener("click",()=>select(tab.dataset.workspace));
    tab.addEventListener("keydown",e=>{
      let j=i;
      if(e.key==="ArrowRight")j=(i+1)%tabs.length;
      else if(e.key==="ArrowLeft")j=(i+tabs.length-1)%tabs.length;
      else if(e.key==="Home")j=0;
      else if(e.key==="End")j=tabs.length-1;
      else return;
      e.preventDefault();tabs[j].focus();select(tabs[j].dataset.workspace);
    });
  }
  document.addEventListener("fgm-studio:source-evidence",render);
  document.addEventListener("fgm-studio:whole-evidence",e=>{
    wholeEvidence=e.detail??{state:"WHOLE_INVALIDATED"};render();
  });
  document.addEventListener("fgm-studio:whole-visibility",e=>{
    wholeAvailable=e.detail?.show===true;
    if(workspace==="source"&&!userChosen)choice.value=wholeAvailable?"whole":"source";
    render();
  });
  document.addEventListener("fgm-studio:whole-status",()=>{
    if(workspace==="object")render();
  });
  render();
}
startStudioWorkspaces();



// D4-U6: standalone local author-intent project, not a native proof or second Core.
// Import/rebind runs in a separate Worker and NEVER calls source/whole owner resets.
const U6_SCHEMA="fgmp-studio-project/1",U6_FILE_MAX=512*1024;
const U6_READ_MAX=64*1024*1024,U6_PAGE_MAX=256,U6_DEADLINE_MS=90000;
const U6_SHA=/^[0-9a-f]{64}$/;
let u6Meta={projectId:crypto.randomUUID(),revision:0};
let u6Project=null,u6FolderFiles=null,u6Epoch=0,u6Pending=null,u6Ready=null,u6Staged=null;
let u6CommittedMap="";
const u6Node=id=>$(id);
const u6Valid=(condition,code="E_U6_SCHEMA")=>{if(!condition)throw Error(code)};
const u6Exact=(value,keys,optional=[])=>{
  u6Valid(value!==null&&typeof value==="object"&&!Array.isArray(value));
  const set=new Set([...keys,...optional]);
  u6Valid(Object.keys(value).every(key=>set.has(key))&&keys.every(key=>Object.hasOwn(value,key)));
  return value;
};
const u6Str=(v,max=80,min=1)=>u6Valid(typeof v==="string"&&v.length>=min&&v.length<=max);
const u6Int=(v,min,max=Number.MAX_SAFE_INTEGER)=>u6Valid(Number.isSafeInteger(v)&&v>=min&&v<=max);
const u6Id=(v)=>{u6Str(v,48);u6Valid(/^[a-zA-Z0-9_-]+$/.test(v));return v;};
const u6Digest=v=>{u6Valid(typeof v==="string"&&U6_SHA.test(v));return v;};
const u6Part=(v,source)=>{
  u6Exact(v,["sourcePartRef","tile","part","dataset","record"]);
  u6Valid(typeof v.sourcePartRef==="string"&&
    new RegExp("^"+source.sourceDigest+"/[0-9]+-[0-3]$").test(v.sourcePartRef));
  u6Valid(Array.isArray(v.tile)&&v.tile.length===3);
  for(const n of v.tile)u6Int(n,0,254);
  u6Valid(["floor","west_wall","north_wall","object"].includes(v.part));
  u6Id(v.dataset);u6Int(v.record,0,65535);
  return {sourcePartRef:v.sourcePartRef,tile:v.tile.slice(),part:v.part,
    dataset:v.dataset,record:v.record};
};
const u6Source=v=>{u6Exact(v,["mapId","sourceDigest"]);u6Id(v.mapId);u6Digest(v.sourceDigest);return {...v};};
function u6Object(v){
  if(v===null)return null;
  u6Exact(v,["source","activeId","nextId","hypotheses","intents"]);
  const source=u6Source(v.source);
  u6Valid(Array.isArray(v.hypotheses)&&v.hypotheses.length<=U2_MAX_HYPOTHESES);
  u6Valid(Array.isArray(v.intents)&&v.intents.length<=U2_MAX_INTENTS);
  u6Valid(typeof v.activeId==="string");
  const ids=new Set(),members=new Set(),out=[];
  let maxId=0;
  for(const h of v.hypotheses){
    u6Exact(h,["hypothesisId","label","members"]);
    u6Valid(typeof h.hypothesisId==="string"&&/^h[1-9][0-9]*$/.test(h.hypothesisId));
    const id=Number(h.hypothesisId.slice(1));u6Int(id,1);
    u6Valid(!ids.has(h.hypothesisId));ids.add(h.hypothesisId);maxId=Math.max(maxId,id);
    u6Str(h.label,80);u6Valid(Array.isArray(h.members));
    const bound=h.members.map(m=>{
      const part=u6Part(m,source);
      u6Valid(!members.has(part.sourcePartRef));members.add(part.sourcePartRef);
      return part;
    });
    out.push({hypothesisId:h.hypothesisId,label:h.label,members:bound});
  }
  u6Valid(members.size<=U2_MAX_MEMBERS);
  u6Valid(v.activeId===""||ids.has(v.activeId));
  u6Int(v.nextId,maxId+1);
  const intents=v.intents.map((e,i)=>{
    u6Exact(e,["ordinal","op","hypothesisId","sourceKey","outcome"],
      ["sourcePartRef","code"]);
    u6Valid(e.ordinal===i+1&&["create","rename","delete","assign","unassign"].includes(e.op));
    u6Valid(typeof e.hypothesisId==="string"&&
      (e.hypothesisId===""||/^h[1-9][0-9]*$/.test(e.hypothesisId)));
    const key=u6Source(e.sourceKey);
    u6Valid(key.mapId===source.mapId&&key.sourceDigest===source.sourceDigest);
    u6Valid(["APPLIED","REJECTED"].includes(e.outcome));
    if(e.sourcePartRef!==undefined){
      u6Valid(typeof e.sourcePartRef==="string"&&
        (e.sourcePartRef===""||new RegExp("^"+source.sourceDigest+"/[0-9]+-[0-3]$").test(e.sourcePartRef)));
    }
    if(e.code!==undefined)u6Valid(typeof e.code==="string"&&/^E_U2_[A-Z_]+$/.test(e.code));
    const safe={ordinal:e.ordinal,op:e.op,hypothesisId:e.hypothesisId,sourceKey:key,outcome:e.outcome};
    if(e.sourcePartRef!==undefined)safe.sourcePartRef=e.sourcePartRef;
    if(e.code!==undefined)safe.code=e.code;
    return safe;
  });
  return {source,activeId:v.activeId,nextId:v.nextId,hypotheses:out,intents};
}
function u6Layout(v){
  if(v===null)return null;
  u6Exact(v,["grid","sourceDefinitions","instances","selectedSlot","nextSequence"]);
  u6Exact(v.grid,["widthSlots","heightSlots","slotCells"]);
  u6Valid(v.grid.widthSlots===5&&v.grid.heightSlots===5&&v.grid.slotCells===10);
  u6Valid(Array.isArray(v.sourceDefinitions)&&v.sourceDefinitions.length<=25&&
    Array.isArray(v.instances)&&v.instances.length<=25);
  const definitions=new Map(),instances=[],slots=Array(25).fill(null);
  for(const d of v.sourceDefinitions){
    u6Exact(d,["mapId","sourceDigest","dimensions","datasets"]);
    u6Id(d.mapId);u6Digest(d.sourceDigest);
    u6Valid(Array.isArray(d.dimensions)&&d.dimensions.length===3&&
      ((d.dimensions[0]===10&&d.dimensions[1]===10)||
       (d.dimensions[0]===20&&d.dimensions[1]===20)));
    u6Int(d.dimensions[2],1,255);
    u6Valid(Array.isArray(d.datasets)&&d.datasets.length>=1&&d.datasets.length<=16);
    d.datasets.forEach(u6Id);
    u6Valid(new Set(d.datasets).size===d.datasets.length&&!definitions.has(d.mapId));
    definitions.set(d.mapId,{mapId:d.mapId,sourceDigest:d.sourceDigest,
      dimensions:[...d.dimensions],datasets:[...d.datasets],slots:d.dimensions[0]/10});
  }
  const ids=new Set();let maxSequence=0;
  for(const item of v.instances){
    u6Exact(item,["id","mapId","sourceDigest","anchor","slots"]);
    u6Valid(typeof item.id==="string"&&/^mbi-[1-9][0-9]*$/.test(item.id));
    const id=Number(item.id.slice(4));u6Int(id,1);
    maxSequence=Math.max(maxSequence,id);
    u6Valid(!ids.has(item.id));ids.add(item.id);
    u6Id(item.mapId);u6Digest(item.sourceDigest);
    const def=definitions.get(item.mapId);
    u6Valid(def&&def.sourceDigest===item.sourceDigest&&def.slots===item.slots);
    u6Int(item.anchor,0,24);
    const cells=u4Footprint(def,item.anchor);
    for(const cell of cells){u6Valid(slots[cell]===null,"E_U6_OVERLAP");slots[cell]=item.id;}
    instances.push({id:item.id,mapId:item.mapId,sourceDigest:item.sourceDigest,
      anchor:item.anchor,slots:item.slots});
  }
  u6Valid([...definitions.keys()].every(key=>instances.some(item=>item.mapId===key)));
  u6Int(v.selectedSlot,0,24);u6Int(v.nextSequence,maxSequence);
  return {grid:{widthSlots:5,heightSlots:5,slotCells:10},
    sourceDefinitions:[...definitions.values()].map(({mapId,sourceDigest,dimensions,datasets})=>
      ({mapId,sourceDigest,dimensions,datasets})),
    instances,selectedSlot:v.selectedSlot,nextSequence:v.nextSequence};
}
function u6Parse(data){
  u6Exact(data,["schema","projectId","revision","label","objectDraft","battlescapeDraft","presentation"]);
  u6Valid(data.schema===U6_SCHEMA,"E_U6_VERSION");
  u6Str(data.projectId,80);u6Valid(/^[a-zA-Z0-9_-]+$/.test(data.projectId));
  u6Int(data.revision,1,1000000000);u6Str(data.label,80);
  u6Exact(data.presentation,["workspace","viewport"]);
  u6Valid(["source","object","mapblock","map","world"].includes(data.presentation.workspace)&&
    ["source","whole","compare"].includes(data.presentation.viewport));
  return {schema:U6_SCHEMA,projectId:data.projectId,revision:data.revision,label:data.label,
    objectDraft:u6Object(data.objectDraft),battlescapeDraft:u6Layout(data.battlescapeDraft),
    presentation:{workspace:data.presentation.workspace,viewport:data.presentation.viewport}};
}
function u6Capture(){
  return u6Parse({schema:U6_SCHEMA,projectId:u6Meta.projectId,
    revision:Math.max(1,u6Meta.revision+1),label:u6Node("project-label").value.trim()||"Новый проект",
    objectDraft:objectDraft?{source:{...objectDraft.source},activeId:objectDraft.activeId,
      nextId:objectDraft.nextId,hypotheses:objectDraft.hypotheses.map(h=>({
        hypothesisId:h.hypothesisId,label:h.label,members:h.members.map(m=>({...m,tile:[...m.tile]}))
      })),intents:objectDraft.intents.map(e=>({...e,sourceKey:{...e.sourceKey}}))}:null,
    battlescapeDraft:u4Instances.size?{grid:{widthSlots:5,heightSlots:5,slotCells:10},
      sourceDefinitions:[...u4Definitions.values()].map(d=>({
        mapId:d.mapId,sourceDigest:d.sourceDigest,dimensions:[...d.dimensions],datasets:[...d.datasets]
      })),instances:[...u4Instances.values()].map(x=>({...x})),
      selectedSlot:u4SelectedSlot,nextSequence:u4Sequence}:null,
    presentation:{workspace:document.body.dataset.workspace,
      viewport:document.getElementById("u5-view-choice").value}});
}
function u6Status(state,message){
  const node=u6Node("project-status");
  node.dataset.state=state==="PARKED_CONFLICT"?"CONFLICT":state==="APPLY_AVAILABLE"?"READY":
    state==="REJECTED"?"ERROR":"PARKED";
  node.textContent=state+" · "+message;
  u6Node("project-verify").disabled=!u6Project||!!u6Pending;
  u6Node("project-apply").disabled=!u6Ready;
}
function u6Preview(){
  const p=u6Project;
  u6Node("project-preview").textContent=p
    ? p.label+" · проект "+p.projectId+" · revision "+p.revision+
      "\nU2: "+(p.objectDraft?.hypotheses.length??0)+" гипотез, "+
      (p.objectDraft?.hypotheses.reduce((n,h)=>n+h.members.length,0)??0)+
      " частей\nU4: "+(p.battlescapeDraft?.instances.length??0)+
      " экземпляров, "+(p.battlescapeDraft?.sourceDefinitions.length??0)+
      " исходных MAP\nИсходные файлы и результаты реконструкции НЕ сохранены."
    : "Файл проекта ещё не выбран.";
}
function u6Retire(preserveVerifiedPreview=false){
  ++u6Epoch;u6Ready=null;
  // Staged native facts may remain visible as non-authoritative preview after
  // a deliberate ordinary Source switch; eligibility is always invalidated.
  if(!preserveVerifiedPreview)u6Staged=null;
  if(u6Pending){u6Pending.controller.abort();u6Pending.worker.terminate();
    clearTimeout(u6Pending.timeout);u6Pending=null;}
  u6Node("project-apply").disabled=true;
}
function u6Download(name,body){
  const link=document.createElement("a"),url=URL.createObjectURL(
    new Blob([body],{type:"application/json"}));
  link.href=url;link.download=name;link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
u6Node("project-save").addEventListener("click",()=>{
  try{
    const value=u6Capture(),bytes=JSON.stringify(value);
    u6Valid(new TextEncoder().encode(bytes).length<=U6_FILE_MAX,"E_U6_LIMIT");
    u6Meta={projectId:value.projectId,revision:value.revision};
    u6Download("fgm-studio-project.json",bytes);
    u6Status("SAVED_LOCAL","Сохранены только черновики U2/U4; R05/R06/GPU не включены.");
  }catch(error){u6Status("REJECTED",error.message);}
});
u6Node("project-file").addEventListener("change",async event=>{
  const input=event.currentTarget,chosen=input.files?.[0];
  u6Retire();u6Project=null;u6FolderFiles=null;u6Preview();
  const token=u6Epoch;
  input.value="";
  if(!chosen){u6Status("NO_PROJECT","Файл не выбран.");return;}
  try{
    u6Valid(chosen.size>0&&chosen.size<=U6_FILE_MAX,"E_U6_LIMIT");
    const bytes=new Uint8Array(await chosen.arrayBuffer());
    if(token!==u6Epoch)return;
    u6Valid(bytes.length<=U6_FILE_MAX,"E_U6_LIMIT");
    const decoded=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
    const project=u6Parse(JSON.parse(decoded));
    if(token!==u6Epoch)return;
    u6Project=project;
    u6Node("project-label").value=project.label;
    u6Preview();u6Status("PARKED_UNBOUND","Загрузите исходный Source, затем проверьте проект через R02.");
  }catch(error){if(token===u6Epoch)u6Status("REJECTED",/^E_U6_/.test(error.message)?
    error.message:"E_U6_SCHEMA");}
});
u6Node("project-folder").addEventListener("change",event=>{
  u6Retire();
  const files=[...event.currentTarget.files];
  event.currentTarget.value="";
  u6FolderFiles=files.length?files:null;
  u6Status(u6Project?"PARKED_UNBOUND":"NO_PROJECT",
    files.length?"Отдельная папка выбрана; текущее Source не переключено.":"Отдельная папка не выбрана.");
});
u6Node("project-cancel").addEventListener("click",()=>{
  u6Retire();u6Project=null;u6FolderFiles=null;u6Preview();
  u6Status("NO_PROJECT","Импорт отменён. Текущие U2/U4 и Source/Whole не изменены.");
});
// Whole is also a *target* listener for these same events. A cancelled normal
// source switch must be intercepted in capture phase BEFORE either owner runs.
for(const id of ["directory","local-files","catalog-map","demo"]){
  const control=u6Node(id),eventType=id==="demo"?"click":"change";
  document.addEventListener(eventType,event=>{
    if(event.target!==control)return;
    // Derived Source/Whole output alone is reproducible and must not block
    // unattended historical catalogue/HTTP smoke; guard actual unsaved intent.
    const draftDirty=!!objectDraft||u4Instances.size>0;
    const hasWork=draftDirty||!!u6Project;
    if(hasWork&&!window.confirm("Смена обычного источника может сбросить U2/U4, R05 и Whole R06. Несохранённое лучше экспортировать. Продолжить?")){
      event.preventDefault();event.stopImmediatePropagation();
      if(id==="catalog-map")control.value=u6CommittedMap;
      if(id==="directory"||id==="local-files")control.value="";
      return;
    }
    u6Retire(true);
    if(id==="catalog-map")u6CommittedMap=control.value;
    else u6CommittedMap="";
    if(u6Project)u6Status("PARKED_UNBOUND",
      "Обычный Source изменён; требуется новая проверка привязки проекта.");
  },true);
}
async function u6NativeVerify(project,stagedFiles,token){
  const controller=new AbortController(),worker=new Worker("./engine/worker.mjs",{type:"module"});
  let budgetBytes=0,budgetPages=0,expired=false;
  const timeout=setTimeout(()=>{expired=true;controller.abort();worker.terminate();},
    U6_DEADLINE_MS);
  u6Pending={worker,controller,timeout,token};
  const call=connection(worker,controller.signal);
  const check=()=>{
    if(expired)throw Error("E_U6_VERIFY_TIMEOUT");
    if(token!==u6Epoch||controller.signal.aborted)throw Error("E_U6_STALE");
  };
  const read=async file=>{
    u6Valid(file.size>0&&file.size<=MAX,"E_U6_VERIFY_BUDGET");
    budgetBytes+=file.size;
    u6Valid(budgetBytes<=U6_READ_MAX,"E_U6_VERIFY_BUDGET");
    const bytes=new Uint8Array(await file.arrayBuffer());check();
    u6Valid(bytes.length===file.size,"E_U6_VERIFY_BUDGET");
    return bytes;
  };
  const page=async (mapId,digest,floor,offset)=>{
    check();u6Valid(++budgetPages<=U6_PAGE_MAX,"E_U6_VERIFY_BUDGET");
    const {catalog:answer}=await call({
      action:"catalog-placements",map:mapId,floor,offset,limit:128,sourceDigest:digest??""
    });check();
    return verifyPlacementPage(answer,mapId,digest,floor,offset);
  };
  const expected=new Map();
  for(const d of project.battlescapeDraft?.sourceDefinitions??[])
    expected.set(d.mapId,{definition:d,members:[]});
  const od=project.objectDraft;
  if(od){
    const entry=expected.get(od.source.mapId)??{definition:null,members:[]};
    entry.members.push(...od.hypotheses.flatMap(h=>h.members));
    expected.set(od.source.mapId,entry);
  }
  u6Valid(expected.size<=26,"E_U6_VERIFY_BUDGET");
  const pinnedCatalog=catalog,pinnedMap=inspectedMap,gen=generation,
    u4epoch=u4Epoch,u4request=u4Request;
  const loadRoot=async files=>{
    check();
    const spec=indexGameFolder(files);
    const {catalog:result}=await call(spec.request);check();
    u6Valid(result?.schema==="fgmr-ufo-library/1"&&Array.isArray(result.maps),
      "E_U6_CATALOG");
    return {index:spec.index,result,maps:new Map(result.maps.map(m=>[m.id,m]))};
  };
  const verifyRoot=async (root,label)=>{
    const output=new Map();
    // Fail closed BEFORE native execution on an inevitably over-budget root.
    // Each MAP independently reads its MAP plus ordered MCD inputs; the same
    // MCD may be read again for another definition and must be counted again.
    let projected=0;
    for(const id of expected.keys()){
      check();
      const map=root.maps.get(id);
      u6Valid(map?.datasets&&map.datasets.length&&!map.missing.length,
        "E_U6_SOURCE_MISSING");
      const sizes=[resolveFile(root.index,map.path).size,...map.datasets.map(dataset=>
        resolveFile(root.index,root.result.terrain[dataset].mcd).size)];
      u6Valid(sizes.every(n=>Number.isSafeInteger(n)&&n>0),"E_U6_VERIFY_BUDGET");
      u6Valid(sizes.reduce((a,b)=>a+b,0)<=MAX,"E_U6_VERIFY_BUDGET");
      projected+=sizes.reduce((a,b)=>a+b,0);
      u6Valid(budgetBytes+projected<=U6_READ_MAX,"E_U6_VERIFY_BUDGET");
    }
    for(const [id,expect] of [...expected.entries()].sort((a,b)=>a[0].localeCompare(b[0]))){
      check();
      const map=root.maps.get(id);
      u6Valid(map?.datasets&&map.datasets.length&&!map.missing.length,
        "E_U6_SOURCE_MISSING");
      const spec=expect.definition;
      if(spec)u6Valid(JSON.stringify(map.datasets)===JSON.stringify(spec.datasets),
        "E_U6_DEFINITION_MISMATCH");
      const datasets=map.datasets.map((dataset,i)=>({id:dataset,file:"ds"+i}));
      const inputFiles=new Map([["map",resolveFile(root.index,map.path)],
        ...datasets.map(({id:dataset,file})=>[file,
          resolveFile(root.index,root.result.terrain[dataset].mcd)])]);
      checkInputSizes(inputFiles);
      await call({action:"clear"});check();
      for(const [filename,input] of inputFiles){
        const bytes=await read(input);
        for(let offset=0;offset<bytes.length;offset+=CHUNK){
          await call({action:"append",file:filename,offset,
            hex:hex(bytes.subarray(offset,offset+CHUNK))});
          check();
        }
      }
      const {catalog:report}=await call({action:"catalog-map",map:id});check();
      u6Valid(report?.schema==="fgmr-ufo-map-elements/1"&&report.map===id&&
        Array.isArray(report.dimensions)&&report.dimensions.length===3,
        "E_U6_NATIVE_SCHEMA");
      const initial=await page(id,null,0,0),digest=initial.sourceDigest;
      const targetDigest=spec?.sourceDigest??od?.source.sourceDigest;
      u6Valid(digest===targetDigest,"E_U6_SOURCE_MISMATCH");
      if(spec){
        u6Valid(JSON.stringify(report.dimensions)===JSON.stringify(spec.dimensions)&&
          initial.total>0,"E_U6_DEFINITION_MISMATCH");
        u3CheckPage(initial,{mapId:id,sourceDigest:digest,
          dimensions:report.dimensions},0,0,null,-1);
      }
      const byFloor=new Map();
      for(const part of expect.members){
        const floor=part.tile[2];
        if(!byFloor.has(floor))byFloor.set(floor,new Map());
        byFloor.get(floor).set(part.sourcePartRef,part);
      }
      for(const [floor,wanted] of byFloor){
        u6Valid(floor<report.dimensions[2],"E_U6_PART_MISMATCH");
        let offset=0,first=true;
        while(wanted.size){
          const current=first&&floor===0?initial:await page(id,digest,floor,offset);
          first=false;
          for(const entry of current.placements){
            const target=wanted.get(entry.sourcePartRef);
            if(!target)continue;
            u6Valid(entry.tile.length===3&&
              entry.tile.every((x,i)=>x===target.tile[i])&&
              entry.part===target.part&&entry.dataset===target.dataset&&
              entry.record===target.record,"E_U6_PART_MISMATCH");
            wanted.delete(entry.sourcePartRef);
          }
          if(!wanted.size)break;
          if(current.nextOffset===null)throw Error("E_U6_PART_MISMATCH");
          u6Valid(current.nextOffset>offset,"E_U6_NATIVE_SCHEMA");
          offset=current.nextOffset;
        }
      }
      output.set(id,{mapId:id,path:map.path,sourceDigest:digest,
        dimensions:report.dimensions,datasets:[...map.datasets],slots:report.dimensions[0]/10,
        signature:JSON.stringify([id,digest,report.dimensions,map.datasets])});
    }
    return output;
  };
  try{
    // FIRST: native-check project-local MAP/MCD/SourcePartRef even with no
    // active Source or an incompatible Source. This stage never writes owners.
    // Without a separately chosen folder the current catalog may serve as
    // stage input, but cannot be conjured from a project JSON descriptor.
    if(!stagedFiles)u6Valid(sourceMode==="catalog"&&pinnedCatalog,
      "E_U6_SOURCE_UNBOUND");
    const localRoot=stagedFiles?await loadRoot(stagedFiles):pinnedCatalog;
    const staged=await verifyRoot(localRoot,"project");
    check();
    const candidate={token,project,staged,live:null,catalog:pinnedCatalog,
      inspectedMap:pinnedMap,gen,u4epoch,u4request,budgetBytes,budgetPages};
    // SECOND: a separately authorized *existing* live Source is required
    // for Apply, not for independent native project staging.
    const hasLive=sourceMode==="catalog"&&pinnedCatalog&&u4Catalog===pinnedCatalog;
    const matchingMap=!od||(pinnedMap&&pinnedMap.mapId===od.source.mapId&&
      pinnedMap.sourceDigest===od.source.sourceDigest);
    if(!hasLive||!matchingMap){
      candidate.state=hasLive?"PARKED_CONFLICT":"PARKED_UNBOUND";
      candidate.reason=hasLive?"E_U6_SOURCE_MISMATCH":"E_U6_SOURCE_UNBOUND";
      return candidate;
    }
    const live=localRoot===pinnedCatalog?staged:await verifyRoot(pinnedCatalog,"active");
    for(const [key,entry] of staged)
      u6Valid(entry.signature===live.get(key)?.signature,"E_U6_SOURCE_MISMATCH");
    check();
    u6Valid(catalog===pinnedCatalog&&sourceMode==="catalog"&&generation===gen&&
      inspectedMap===pinnedMap&&u4Epoch===u4epoch&&u4Request===u4request&&
      !u4Pending,"E_U6_STALE");
    return {...candidate,state:"APPLY_AVAILABLE",live,
      budgetBytes,budgetPages};
  }catch(error){
    // An AbortSignal rejection may beat the post-await check. Preserve
    // the project-level 90-second deadline as the reported error.
    if(expired)throw Error("E_U6_VERIFY_TIMEOUT");
    throw error;
  }finally{
    clearTimeout(timeout);controller.abort();worker.terminate();
    if(u6Pending?.token===token)u6Pending=null;
  }
}
u6Node("project-verify").addEventListener("click",async()=>{
  if(!u6Project)return;
  u6Retire();const token=u6Epoch,project=u6Project,folder=u6FolderFiles;
  u6Status("VERIFYING","Настоящий нативный R02; ни один живой владелец не изменяется.");
  try{
    const candidate=await u6NativeVerify(project,folder,token);
    if(token!==u6Epoch)return;
    u6Staged=candidate;u6Ready=candidate.state==="APPLY_AVAILABLE"?candidate:null;
    const bytes=candidate.budgetBytes,pg=candidate.budgetPages;
    if(u6Ready)u6Status("APPLY_AVAILABLE","R02 сверил действующий Source; "+
      bytes+" байт и "+pg+" страниц. Подтвердите замену черновиков.");
    else u6Status(candidate.state,"STAGED_NATIVE_VERIFIED · "+
      candidate.reason+" · "+bytes+" байт и "+pg+
      " страниц. Проект проверен, но применить его нельзя до совпадения текущего Source.");
  }catch(error){
    if(token!==u6Epoch)return;
    u6Ready=null;u6Staged=null;
    const code=expiredFromError(error);
    u6Status(code==="E_U6_SOURCE_UNBOUND"?"PARKED_UNBOUND":"PARKED_CONFLICT",
      code+" · текущие Source/U2/U4/Whole не изменены.");
  }finally{if(token===u6Epoch)u6Node("project-verify").disabled=false;}
});
function expiredFromError(error){
  return /^E_[A-Z0-9_]+$/.test(error?.message??"")?error.message:"E_U6_NATIVE";
}
function u6IsReady(q){
  if(!q||q.token!==u6Epoch||u6Project!==q.project||u6Pending||
    catalog!==q.catalog||sourceMode!=="catalog"||u4Catalog!==catalog||
    generation!==q.gen||inspectedMap!==q.inspectedMap||
    u4Epoch!==q.u4epoch||u4Request!==q.u4request||u4Pending)return false;
  const od=q.project.objectDraft;
  return !od||Boolean(u2Same(u2Key(),od.source));
}
u6Node("project-apply").addEventListener("click",()=>{
  const candidate=u6Ready;
  if(!u6IsReady(candidate)){
    u6Ready=null;u6Status("PARKED_CONFLICT","Source или Worker изменился; нужна повторная проверка.");
    return;
  }
  if(!window.confirm("Заменить оба текущих черновика U2 и U4 содержимым локального проекта? Отмена сохраняет текущую работу."))return;
  if(!u6IsReady(candidate)){
    u6Ready=null;u6Status("PARKED_CONFLICT","Source изменился во время подтверждения.");
    return;
  }
  const p=candidate.project,nextEpoch=u4Epoch+1;
  // All validation and construction happens BEFORE the atomic assignment group.
  let nextDraft=null;
  if(p.objectDraft){
    const o=p.objectDraft;
    nextDraft={source:{...o.source},hypotheses:o.hypotheses.map(h=>({
      hypothesisId:h.hypothesisId,label:h.label,members:h.members.map(m=>({...m,tile:[...m.tile]}))
    })),intents:o.intents.map(e=>({...e,sourceKey:{...e.sourceKey}})),
      activeId:o.activeId,nextId:o.nextId,stale:false};
  }
  const layout=p.battlescapeDraft,definitions=new Map(),instances=new Map(),
    slots=Array(25).fill(null);
  if(layout){
    for(const def of layout.sourceDefinitions){
      const verified=candidate.live.get(def.mapId);
      if(!verified||verified.sourceDigest!==def.sourceDigest){
        u6Ready=null;u6Status("PARKED_CONFLICT","Нативное определение изменилось.");return;
      }
      definitions.set(def.mapId,Object.freeze({mapId:def.mapId,path:verified.path,
        sourceDigest:def.sourceDigest,dimensions:Object.freeze([...def.dimensions]),
        datasets:Object.freeze([...def.datasets]),slots:def.dimensions[0]/10,session:nextEpoch}));
    }
    for(const item of layout.instances){
      const snapshot=Object.freeze({...item});
      instances.set(item.id,snapshot);
      for(const index of u4Footprint(definitions.get(item.mapId),item.anchor)){
        if(slots[index]){u6Ready=null;u6Status("PARKED_CONFLICT","E_U6_OVERLAP");return;}
        slots[index]=item.id;
      }
    }
  }
  // Exactly one synchronous owner commit; NO await, Worker or source transition.
  ++u4Request;u4Epoch=nextEpoch;u4Candidate=null;
  objectDraft=nextDraft;objectLastError="";
  u4Catalog=catalog;u4Definitions=definitions;u4Instances=instances;
  u4Slots=slots;u4SelectedSlot=layout?.selectedSlot??0;u4Sequence=layout?.nextSequence??0;
  u6Meta={projectId:p.projectId,revision:p.revision};
  u6Ready=null;
  renderObjectDraft();u4Render();u4Status("DRAFT_RESTORED · R02 источник проверен; не Stage A.");
  u6Status("ACTIVE_DRAFT","Черновики U2/U4 восстановлены, Source/R05/R06/Whole не изменены.");
  const tab=document.querySelector('#studio-workspaces [data-workspace="'+p.presentation.workspace+'"]');
  tab?.click();
  u6Node("u5-view-choice").value=p.presentation.viewport;
  u6Node("u5-view-choice").dispatchEvent(new Event("change",{bubbles:true}));
});

// Published reconstruction review: isolated from Source/Whole lifecycle.
// A single local directory selection binds the same native observation used by the agent.
(()=>{
  const select=$("gallery-select"),canvas=$("gallery-preview"),ctx=canvas.getContext("2d"),gpuCanvas=$("gallery-gpu-preview");
  const status=$("gallery-status"),rev=$("gallery-revision"),files=$("gallery-directory"),viewportNode=$("gallery-viewport"),frameStatus=$("gallery-frame-status");
  let entry=null,fit=null,image=null,comparison=null,model=null,folder=null,controller=null,worker=null,epoch=0;
  let yaw=Math.PI/4,pitch=Math.asin(1/Math.sqrt(3)),zoom=1,pan=[0,0,0],drag=null,mode="3d",queued=false,frameEpoch=0;
  let gpu=null,gpuBusy=false,gpuGeneration=0,gpuFailure="",previewPending=false,idleTimer=null;
  const reliefMode=()=>Boolean(entry?.admitted?.packet?.reliefData)&&gpuMode()&&autoGpu();
  function clearIdle(){if(idleTimer!==null){clearTimeout(idleTimer);idleTimer=null;}}
  const backend=$("gallery-backend"),renderInfo=$("gallery-render-info");
  const autoGpu=()=>backend.value==="auto"&&!gpuFailure;
  const gpuMode=()=>mode==="micro"||(entry?.research&&mode==="3d");
  const experimentNote="Экспериментальная геометрия и цвет. Сравнение и экспорт относятся к R1.";
  const current={label:"U_WALL02 №27–30 — сидение",revisionLabel:"Актуальная реконструкция",prototype:{revision:currentSeatRevision},research:true,builder:buildCurrentSeatBundle};
  const previous={label:"Сидение",revisionLabel:"A4b · архив",prototype:{revision:seatResearchRevision},research:true,builder:buildSeatResearchBundle,archived:true};
  const reliefExample={label:"U_WALL02 №27–30 — сидение",revisionLabel:"A8 · гипотеза микрорельефа",prototype:{revision:reliefSeatRevision},research:true,builder:buildReliefSeatBundle};
  const galleryEntries=[current,reliefExample,...publishedPrototypes.map(p=>({...p,archived:true})),previous],registry=new Map();
  const importer=$("gallery-import"),importStatus=$("gallery-import-status"),exporter=$("gallery-export"),archive=$("gallery-archive");
  let importEpoch=0;
  function addOption(item){select.add(new Option(item.label+" · "+item.revisionLabel,item.prototype.revision))}
  function rebuildOptions(){
    const old=select.value;select.replaceChildren();
    for(const item of galleryEntries)if(!item.archived||archive.checked)addOption(item);
    select.value=Array.from(select.options).some(o=>o.value===old)?old:currentSeatRevision;
  }
  rebuildOptions();
  archive.addEventListener("change",()=>{rebuildOptions();if(entry?.prototype.revision!==select.value)choose()});
  async function ensureBuiltIn(item){
    if(item.admitted)return item.admitted;
    if(!item.pending)item.pending=(async()=>{
      const admitted=await admitAnalyticBundle(await item.builder());
      item.admitted=admitted;registry.set(admitted.digest,item);return admitted;
    })().catch(error=>{item.pending=null;throw error});
    return item.pending;
  }
  function exportState(){exporter.disabled=!model||mode==="micro";exporter.textContent=entry?.research?"Экспорт модели FGM (JSON)":"FGM геометрии R1"}
  importer.addEventListener("change",async()=>{
    const file=importer.files[0];importer.value="";if(!file)return;
    const token=++importEpoch;
    importStatus.textContent="Проверка комплекта…";importStatus.dataset.state="LOADING";
    try{
      if(file.size>analyticBundleLimit)throw Error("E_ANALYTIC_BUNDLE_SIZE");
      const admitted=await readAnalyticBundleBytes(new Uint8Array(await file.arrayBuffer()));
      await Promise.all([ensureBuiltIn(current),ensureBuiltIn(previous),ensureBuiltIn(reliefExample)]);
      if(token!==importEpoch)return;
      let item=registry.get(admitted.digest);
      const duplicate=Boolean(item);
      if(!item){
        if(registry.size>=18)throw Error("E_ANALYTIC_REGISTRY_LIMIT");
        item={label:file.name.slice(0,80),revisionLabel:"Импорт · "+admitted.digest.slice(0,12),
          prototype:{revision:"import_"+admitted.digest},research:true,admitted};
        registry.set(admitted.digest,item);galleryEntries.push(item);addOption(item);
      }
      if(item.archived&&!archive.checked){archive.checked=true;rebuildOptions()}
      select.value=item.prototype.revision;choose();
      importStatus.dataset.state="READY";importStatus.textContent=duplicate?"Комплект уже в библиотеке.":"Комплект загружен в текущий сеанс.";
    }catch(error){if(token===importEpoch){importStatus.dataset.state="ERROR";importStatus.textContent="Импорт отклонён: "+error.message}}
  });
  function researchGeometry(){const p=entry.admitted.packet;return p.rounded?.geometry??p.geometry??p}
  function researchDescription(){
    const p=entry.admitted.packet;
    return (p.rounded?"Скруглённая геометрия · Геометрический микрорельеф (гипотеза) · ":p.geometry?"Скруглённая геометрия · ":"")+(researchGeometry().stride===112?"Процедурная окраска":"Автономная окраска");
  }
  function showCpu(){gpuCanvas.hidden=true;canvas.hidden=false}
  function stopGpu(){clearIdle();previewPending=false;gpuGeneration++;gpu?.dispose();gpu=null;showCpu()}
  function queueDraw(){if(!queued){queued=true;requestAnimationFrame(draw)}}
  function gpuFallback(reason){
    gpuFailure=reason;stopGpu();gpuCanvas.removeAttribute("aria-busy");gpuCanvas.dataset.state="ERROR";
    gpuCanvas.dataset.error=reason;renderInfo.textContent="CPU · причина: "+reason;
    if(gpuMode()&&backend.value==="auto"&&!$("model-gallery").hidden)schedule();
  }
  async function drawGpu(token,detail,cancelled){
    if(gpuBusy)return;
    gpuBusy=true;const generation=gpuGeneration,research=Boolean(entry.research),item=entry;
    const sessionCancelled=()=>generation!==gpuGeneration||entry!==item||!gpuMode()||!autoGpu()||$("model-gallery").hidden;
    let renderCancelled=cancelled;
    const note=research?researchDescription()+".":experimentNote;
    detail.hidden=false;exportState();
    if(detail.textContent!==note)detail.textContent=note;
    frameStatus.textContent=previewPending?"Предварительный вид · макрогеометрия":"Уточнение поверхности…";
    renderInfo.textContent="WebGPU · вычисляется кадр";
    canvas.removeAttribute("aria-busy");
    gpuCanvas.setAttribute("aria-busy","true");gpuCanvas.dataset.state="RENDERING";
    try{
      if(!gpu){
        const onLoss=reason=>{
          if(generation!==gpuGeneration)return;
          gpu=null;gpuFallback("устройство потеряно · "+reason);
        };
        const viewport={cssWidth:Math.max(1,viewportNode.getBoundingClientRect().width),dpr:window.devicePixelRatio||1,onStage:stage=>{if(generation===gpuGeneration){gpuCanvas.dataset.stage=stage;renderInfo.textContent="WebGPU · "+stage;}}};
        if(!research){gpuCanvas.width=280;gpuCanvas.height=210;}
        const created=research?await createAnalyticGalleryGpu(gpuCanvas,entry.admitted.packet,onLoss,viewport):
          await createMarsMicroGpu(gpuCanvas,fit,onLoss);
        if(generation!==gpuGeneration||!gpuMode()||!autoGpu()||$("model-gallery").hidden){created.dispose();return;}
        gpu=created;
      }
      if(cancelled()||sessionCancelled())return;
      // Coalesce rapid camera input: a completed preview of this same model
      // may be presented even if another camera epoch is already requested.
      // Never publish a superseded final frame or a different model/session.
      const camera={yaw,pitch,zoom,pan:pan.slice()},preview=previewPending;
      renderCancelled=()=>sessionCancelled()||(!preview&&cancelled());
      const result=await gpu.render({...camera,preview,cancelled:renderCancelled});
      if(renderCancelled()||result.cancelled)return;
      gpuCanvas.dataset.renderEpoch=String(token);
      gpuCanvas.hidden=false;canvas.hidden=true;
      gpuCanvas.dataset.state=result.preview?"PREVIEW":"READY";gpuCanvas.dataset.stage=result.preview?"preview":"ready";delete gpuCanvas.dataset.error;gpuCanvas.dataset.mode=mode;gpuCanvas.dataset.backend="webgpu";gpuCanvas.dataset.revision=entry.prototype.revision;
      if(research)delete gpuCanvas.dataset.detail;else gpuCanvas.dataset.detail=String(result.levels);
      gpuCanvas.dataset.zoom=String(camera.zoom);gpuCanvas.dataset.uniformBytes=String(result.uniformBytes);
      gpuCanvas.dataset.ms=String(result.ms);if(result.gpuMs!==null)gpuCanvas.dataset.gpuMs=String(result.gpuMs);else delete gpuCanvas.dataset.gpuMs;if(result.recoveryMs!==null)gpuCanvas.dataset.recoveryMs=String(result.recoveryMs);else delete gpuCanvas.dataset.recoveryMs;if(result.recovery)gpuCanvas.dataset.recovery=JSON.stringify(result.recovery);else delete gpuCanvas.dataset.recovery;gpuCanvas.dataset.raster=result.width+"×"+result.height;
      if(result.preview)gpuCanvas.dataset.previewFrame=String(Number(gpuCanvas.dataset.previewFrame||0)+1);
      else gpuCanvas.dataset.frame=String(Number(gpuCanvas.dataset.frame||0)+1);
      $("gallery-zoom").textContent=Number(camera.zoom.toFixed(2))+"×";$("gallery-comparison-labels").hidden=true;
      const adapter=gpu.adapter;
      frameStatus.textContent=result.preview?"Предварительный вид · макрогеометрия (без микрорельефа)":result.recovery&&result.recovery.remaining?"Уточнённый кадр · неразрешённых пикселей: "+result.recovery.remaining:"Уточнённый кадр";
      // Keep the description above the viewport stable. All variable-length
      // diagnostics belong below it, inside the existing diagnostics panel.
      renderInfo.textContent="WebGPU · "+(adapter.fallback?"программный адаптер":(adapter.vendor||"адаптер"))+
        (research?" · аналитическая трассировка":" · уровень "+result.levels+"/3")+" · "+result.width+"×"+result.height+" · "+result.ms.toFixed(1)+" мс"+(result.recovery?" · CPU: "+result.recovery.resolved+"; субпиксели: "+result.recovery.sampled+"; сглаживание: "+result.recovery.edgeSampled+"; неразрешённые: "+result.recovery.remaining:"");
      if(research)$("gallery-metrics").textContent=JSON.stringify({revision:entry.prototype.revision,bundle:entry.admitted.digest,model:researchGeometry().model,appearance:researchGeometry().appearance,rounded:Boolean(entry.admitted.packet.geometry||entry.admitted.packet.rounded),relief:Boolean(entry.admitted.packet.reliefData),backend:"webgpu",quality:result.preview?"preview":"final",camera_epoch:token,raster:[result.width,result.height],recovery:result.recovery,gpu_ms:result.gpuMs,recovery_ms:result.recoveryMs,frame_ms:result.ms,uniform_bytes:result.uniformBytes},null,2);
    }catch(error){
      if(!renderCancelled()&&!sessionCancelled()){
        gpuFallback(error.message);
      }
    }finally{
      gpuCanvas.removeAttribute("aria-busy");gpuBusy=false;
      if(token!==frameEpoch&&gpuMode()&&autoGpu()&&!$("model-gallery").hidden)queueDraw();
    }
  }
  async function draw(){
    queued=false;if($("model-gallery").hidden||!fit)return;
    const token=frameEpoch,detail=$("gallery-detail"),micro=mode==="micro";
    const cancelled=()=>token!==frameEpoch||$("model-gallery").hidden;
    if(gpuMode()&&autoGpu()){await drawGpu(token,detail,cancelled);return;}
    showCpu();frameStatus.textContent="CPU";detail.hidden=!micro;exportState();
    if(micro){
      detail.textContent=(gpuFailure?"GPU недоступен — используется CPU. ":"")+experimentNote;
      renderInfo.textContent="CPU · вычисляется кадр"+(gpuFailure?" · причина: "+gpuFailure:"");
      canvas.setAttribute("aria-busy","true");
      let result;
      try{result=await paintMarsMicro(ctx,null,fit,yaw,pitch,zoom,pan,cancelled)}
      catch(error){
        if(!cancelled()){
          canvas.removeAttribute("aria-busy");detail.textContent="Эксперимент не выполнен: "+error.message+" · показан прежний кадр";
        }
        return;
      }
      if(!result||cancelled())return;
      canvas.dataset.detail=String(result.levels);canvas.dataset.microPixels=String(result.counts.micro??0);canvas.dataset.backend="cpu";
      renderInfo.textContent="CPU · уровень "+result.levels+"/3 · неразрешённых лучей: "+(result.counts.UNRESOLVED??0)+(gpuFailure?" · причина: "+gpuFailure:"");
    }else{
      delete canvas.dataset.detail;delete canvas.dataset.microPixels;delete canvas.dataset.backend;renderInfo.textContent="Детализация не активна."
      if(entry.research){
        const counts=paintAnalyticPacket(ctx,entry.admitted.packet,yaw,pitch,zoom,pan);
        canvas.dataset.backend="cpu";detail.hidden=false;
        detail.textContent=(gpuFailure?"GPU недоступен — используется CPU. ":"")+researchDescription()+"; янтарный — неопределённость.";
        renderInfo.textContent="CPU · исследовательская модель"+(gpuFailure?" · причина: "+gpuFailure:"");
        $("gallery-metrics").textContent=JSON.stringify({revision:entry.prototype.revision,bundle:entry.admitted.digest,model:researchGeometry().model,appearance:researchGeometry().appearance,rounded:Boolean(entry.admitted.packet.geometry||entry.admitted.packet.rounded),relief:Boolean(entry.admitted.packet.reliefData),...counts},null,2);
      }else if(mode==="compare"&&image){paintSurfaceComparison(ctx,image,fit,comparison);}
      else paintObservedOptical(ctx,mode==="origin"?image:null,fit,yaw,pitch,zoom,mode==="origin",pan);
    }
    canvas.removeAttribute("aria-busy");
    $("gallery-zoom").textContent=Number(zoom.toFixed(2))+"×";canvas.dataset.zoom=String(zoom);
    canvas.dataset.mode=mode;canvas.dataset.revision=entry.prototype.revision;
    canvas.dataset.frame=String(Number(canvas.dataset.frame||0)+1);
    $("gallery-comparison-labels").hidden=mode!=="compare";
  }
  function schedule(interactive=false){
    clearIdle();previewPending=Boolean(interactive&&reliefMode());
    const request=()=>{frameEpoch++;gpuCanvas.dataset.requestedEpoch=String(frameEpoch);queueDraw();};
    request();
    if(previewPending){const settle=()=>{idleTimer=null;if(drag){idleTimer=setTimeout(settle,180);return;}previewPending=false;request();};idleTimer=setTimeout(settle,180);}
  }
  function resetView(){yaw=Math.PI/4;pitch=Math.asin(1/Math.sqrt(3));zoom=1;pan=[0,0,0];mode="3d";schedule()}
  function neutral(){
    drag=null;frameStatus.textContent="";
    image=null;comparison=null;model=entry.research?entry.admitted?.text??null:null;
    fit=entry.research?entry.admitted?.fit??null:{shapes:agentShapes(entry.prototype)};
    $("gallery-original").hidden=true;$("gallery-metrics").textContent="Оригинальные данные не загружены.";
    $("gallery-compare").disabled=true;$("gallery-origin").disabled=true;
    exportState();
    status.dataset.state=entry.research?(fit?"AUTONOMOUS":"LOADING"):"GEOMETRY";
    status.textContent=entry.research?(fit?"Самостоятельная цветная модель · оригинал не требуется":"Проверка математической модели…"):"Геометрическая гипотеза R1 · поверхность не восстановлена";
    if(!fit)ctx.clearRect(0,0,canvas.width,canvas.height);
    gpuFailure="";stopGpu();gpuCanvas.dataset.state="PENDING";delete gpuCanvas.dataset.error;resetView();
  }
  function cancel(){epoch++;controller?.abort();worker?.terminate();controller=null;worker=null}
  async function bind(){
    cancel();neutral();
    if(entry.research){
      if(entry.admitted)return;
      const token=epoch,item=entry;
      try{await ensureBuiltIn(item);if(token===epoch&&entry===item)neutral()}
      catch(error){if(token===epoch&&entry===item){status.dataset.state="ERROR";status.textContent=error.message}}
      return;
    }
    if(!folder)return;
    const token=epoch,item=entry;controller=new AbortController();const signal=controller.signal;
    let localWorker=null;
    try{
      status.dataset.state="LOADING";status.textContent="Проверка локальных ресурсов…";
      const {index}=indexGameFolder(folder);
      const suffix="MAPS/"+item.map+".MAP";
      const roots=[...index.keys()].filter(p=>p.toUpperCase().endsWith("/"+suffix)||p.toUpperCase()===suffix);
      if(roots.length!==1)throw Error("E_GALLERY_MAP");
      const root=roots[0].slice(0,-suffix.length).toUpperCase();
      const local=path=>{const hits=[...index.keys()].filter(p=>p.toUpperCase()===root+path);if(hits.length!==1)throw Error("E_GALLERY_SOURCE");return resolveFile(index,hits[0])};
      const dataset=item.prototype.source.dataset_label;
      const inputs=new Map([["map",local(suffix)],["loft",local("GEODATA/LOFTEMPS.DAT")],
        ["palette",local("GEODATA/PALETTES.DAT")],["pck",local("TERRAIN/"+dataset+".PCK")],["tab",local("TERRAIN/"+dataset+".TAB")]]);
      const datasets=item.datasets.map((id,i)=>{const file="ds"+i;inputs.set(file,local("TERRAIN/"+id+".MCD"));return {id,file}});
      checkInputSizes(inputs);
      const current=()=>{if(token!==epoch||signal.aborted)throw Error("E_STUDIO_CANCELLED")};
      localWorker=new Worker("./engine/worker.mjs",{type:"module"});worker=localWorker;
      const call=connection(localWorker,signal);await call({action:"clear"});
      for(const [file,input] of inputs){const bytes=new Uint8Array(await input.arrayBuffer());current();
        for(let offset=0;offset<bytes.length;offset+=CHUNK){await call({action:"append",file,offset,hex:hex(bytes.subarray(offset,offset+CHUNK))});current()}}
      const spec={algorithm:"r06-cell/1",coreRevision:CORE,budget:6144,
        sourceBindings:{map:"map",loft:"loft",datasets,sprite:{dataset,pck:"pck",tab:"tab",palette:"palette"}},
        parameters:{tile:item.tile,part:item.prototype.source.part,material:"stone",frameSlot:item.frameSlot,tabBits:item.tabBits,paletteIndex:item.prototype.source.palette_index}};
      const start=await call({action:"start",spec});current();if(start.state!=="RUNNING")throw Error("E_STUDIO_STATE");
      const step=await call({action:"step",runId:start.runId});current();if(step.state!=="COMPLETED")throw Error("E_STUDIO_STATE");
      const end=await call({action:"finalize",runId:start.runId});current();if(end.state!=="COMPLETED")throw Error("E_STUDIO_STATE");
      const {report,visual}=await verifyPack(end.result,item.tile);current();
      const nextFit=fitAgentPrototype(visual,report,item.prototype),nextComparison=surfaceComparison(visual,nextFit);
      const proof=JSON.parse(end.result.proof);
      const nextModel=await agentPrototypePackage(nextFit,proof.r05_visual_sha256,proof.model_sha256);
      current();image=visual;fit=nextFit;comparison=nextComparison;model=nextModel;
      $("gallery-export").disabled=false;
      status.dataset.state="READY";status.textContent="Оригинал проверен для сравнения · самостоятельная поверхность не восстановлена";
      $("gallery-compare").disabled=false;$("gallery-origin").disabled=false;
      $("gallery-metrics").textContent=JSON.stringify({revision:item.prototype.revision,IoU:fit.score.common/fit.score.union,...comparison.counts,fullRgbError:comparison.newError},null,2);
      paintCatalogSprite($("gallery-original"),{indices:visual.indices,palette:visual.sprite.palette_rgb8});
      resetView();
    }catch(error){if(token===epoch){neutral();status.dataset.state="ERROR";status.textContent="Оригинал не привязан: "+error.message+". 3D-форма доступна."}}
    finally{localWorker?.terminate();if(token===epoch){worker=null;controller=null}}
  }
  function choose(){importEpoch++;entry=galleryEntries.find(p=>p.prototype.revision===select.value)||galleryEntries[0];if(!entry)return;
    files.disabled=Boolean(entry.research);
    $("gallery-source-input").hidden=Boolean(entry.research);
    for(const id of ["gallery-compare","gallery-origin","gallery-3d"])$(id).hidden=Boolean(entry.research);
    $("gallery-micro").hidden=entry.prototype.revision!=="mars27_r1";$("gallery-micro").disabled=entry.prototype.revision!=="mars27_r1";
    select.value=entry.prototype.revision;rev.textContent=entry.revisionLabel;
    $("gallery-render-options").hidden=!entry.research&&entry.prototype.revision!=="mars27_r1";void bind()}
  function route(){const on=location.hash==="#models";document.body.dataset.gallery=String(on);$("model-gallery").hidden=!on;if(on){if(!entry)choose();else schedule()}else{importEpoch++;frameEpoch++;stopGpu();canvas.removeAttribute("aria-busy")}}
  select.addEventListener("change",choose);files.addEventListener("change",()=>{folder=files.files.length?[...files.files]:null;void bind()});
  $("gallery-3d").addEventListener("click",()=>{mode="3d";schedule()});
  $("gallery-micro").addEventListener("click",()=>{
    if(!fit||entry.prototype.revision!=="mars27_r1")return;
    if(mode!=="micro"){yaw=Math.PI/4;pitch=1.2;zoom=10;pan=[.09375,-.09375,1.6875]}
    gpuFailure="";if(backend.value==="auto"){gpuCanvas.dataset.state="PENDING";delete gpuCanvas.dataset.error}
    mode="micro";schedule();
  });
  backend.addEventListener("change",()=>{
    gpuFailure="";
    if(backend.value==="cpu")stopGpu();
    else {gpuCanvas.dataset.state="PENDING";delete gpuCanvas.dataset.error;}
    if(gpuMode())schedule();
  });
  $("gallery-compare").addEventListener("click",()=>{if(image){mode="compare";schedule()}});
  $("gallery-origin").addEventListener("click",()=>{if(image){mode="origin";schedule()}});
  $("gallery-reset").addEventListener("click",resetView);
  $("gallery-export").addEventListener("click",()=>{
    if(!model||mode==="micro")return;
    const url=URL.createObjectURL(new Blob([model],{type:"application/json"})),a=document.createElement("a");
    a.href=url;a.download=entry.prototype.revision+(entry.research?".fgm-bundle.json":".fgm.json");a.click();setTimeout(()=>URL.revokeObjectURL(url),500);
  });
  const point=e=>{const b=e.currentTarget.getBoundingClientRect();return [(e.clientX-b.left)/b.width,(e.clientY-b.top)/b.height]};
  const scale=(f,at=[.5,.5],interactive=false)=>{
    if(!fit)return;
    const next=Math.max(.3,Math.min(100,zoom*f));pan=galleryPan(fit,yaw,pitch,zoom,next,pan,at,at);
    zoom=next;if(mode!=="micro")mode="3d";schedule(interactive);
  };
  $("gallery-minus").addEventListener("click",()=>scale(.8));$("gallery-plus").addEventListener("click",()=>scale(1.25));
  $("gallery-1x").addEventListener("click",()=>scale(1/zoom));
  $("gallery-10x").addEventListener("click",()=>scale(10/zoom));$("gallery-100x").addEventListener("click",()=>scale(100/zoom));
  const target=viewportNode;
  target.addEventListener("contextmenu",e=>e.preventDefault());
  target.addEventListener("pointerdown",e=>{
    if(mode==="compare"||!fit||drag||!(e.button===0||e.button===2))return;
    e.preventDefault();drag={pointerId:e.pointerId,x:e.clientX,y:e.clientY,point:point(e),pan:e.shiftKey||e.button===2};
    target.setPointerCapture(e.pointerId);
    // Interrupt a heavy final frame at press, not at the first move.
    if(reliefMode())schedule(true);
  });
  target.addEventListener("pointermove",e=>{if(!drag||e.pointerId!==drag.pointerId)return;
    if(drag.pan)pan=galleryPan(fit,yaw,pitch,zoom,zoom,pan,drag.point,point(e));
    else{yaw+=(e.clientX-drag.x)*.012;pitch=Math.max(-1.5,Math.min(1.5,pitch+(e.clientY-drag.y)*.012))}
    drag={...drag,x:e.clientX,y:e.clientY,point:point(e)};schedule(true);
  });
  for(const event of ["pointerup","pointercancel","lostpointercapture"])target.addEventListener(event,e=>{if(!drag||e.pointerId!==drag.pointerId)return;drag=null;if(reliefMode())schedule();});
  target.addEventListener("wheel",e=>{e.preventDefault();scale(e.deltaY>0?1/1.2:1.2,point(e),true)},{passive:false});
  window.addEventListener("resize",()=>{if(entry?.admitted?.packet?.reliefData&&gpuMode()&&autoGpu()&&!$("model-gallery").hidden){stopGpu();schedule();}});
  window.addEventListener("hashchange",route);route();
})();
