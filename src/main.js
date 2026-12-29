;(()=>{
'use strict';
const $=id=>document.getElementById(id), all=(s,r=document)=>Array.from(r.querySelectorAll(s));
const icon=i=>`<svg aria-hidden="true" class="icon"><use href="#i-${i}"/></svg>`;
all('i[data-i]').forEach(i=>i.outerHTML=icon(i.dataset.i));
const show=(id,v=true)=>$(id).hidden=!v;
show('offline',/^https?:$/.test(location.protocol));
const esc=s=>String(s).replace(/[&"'<>]/g,m=>({'&':'&amp;','"':'&quot;',"'":'&#39;','<':'&lt;','>':'&gt;'})[m]);
const txt=(id,s)=>$(id).textContent=s;
const names={bw:'黑白',color:'彩色',split:'套印',blank:'空白'}, labels={bw:'黑白打印机',color:'彩色打印机'};
const chip=k=>`<span class="chip ${k}">${names[k]}</span>`;
const formatSize=n=>n>1048576?(n/1048576).toFixed(1)+' MB':Math.max(1,Math.round(n/1024))+' KB';
const pause=()=>new Promise(ok=>setTimeout(ok,0));
let clock;
function toast(s){clearTimeout(clock);txt('toast',s);show('toast');clock=setTimeout(()=>show('toast',false),3800)}
function warn(s=''){txt('warning',s);show('warning',!!s)}
function modal(title,content,large=false){
  txt('modalTitle',title);$('modal').classList.toggle('large',large);
  $('modalContent').innerHTML=content;
  if(!$('modal').open)$('modal').showModal();$('modal').scrollTop=0;
}
const close=()=>$('modal').close();
$('close').onclick=close;
$('modal').onclick=e=>{if(e.target===$('modal')&&!e.target.matches(':hover'))close()};
const vendor=JSON.parse($('bundle').textContent), sources={};
async function inflate(key){
  const bytes=Uint8Array.fromBase64?Uint8Array.fromBase64(vendor[key]):Uint8Array.from(atob(vendor[key]),x=>x.charCodeAt(0));
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).blob();
}
function url(key){
  const keys=key==='writer'?['writer','jobs']:key==='reader'?['reader','ink']:[key];
  return sources[key]??=Promise.all(keys.map(inflate)).then(parts=>URL.createObjectURL(new Blob(parts.flatMap(p=>[p,'\n;\n']),{type:'text/javascript'})));
}
const canceled=new Error('canceled');
let file=null,doc=null,reader=null,transport=null,engine=null,scanned=[],preview=0,plan=null,filter='all',chunk=0,job=null,configKey='',overrides={},dirty=false,docLayers=false,renderId=0,turn=0;
function busy(kind,caption){
  const o=job={kind,halt:null};
  for(const id of ['config','demo','batch','replace','reset','remove','rescan','exportAll','cal','help'])$(id).disabled=true;
  show('busy');show('review',false);show('routes',false);show('empty',true);
  $('meter').removeAttribute('value');txt('activity',caption);warn();return o;
}
function idle(o){
  if(o!==job)return;
  job=null;
  for(const id of ['config','demo','batch','replace','reset','remove','rescan','cal','help'])$(id).disabled=false;
  show('busy',false);refresh();
}
function ensure(o){if(o!==job)throw canceled}
$('stop').onclick=()=>{
  if(!job)return;
  const o=job;o.halt?.();
  if(o.kind==='scan'){discard();scanned=[];file=null;overrides={}}
  idle(o);toast('已取消本次操作');
};
function freeReader(){
  turn++;
  if(reader){reader.destroy()?.catch(()=>{});reader=null}
  transport?.destroy();transport=null;engine?.terminate();engine=null;doc=null;
}
function discard(){
  freeReader();
  scanned.forEach(a=>URL.revokeObjectURL(a.url));scanned=[];configKey='';plan=null;
}
async function runJob(m,o){
  const src=await url('writer');
  if(o)ensure(o);
  const w=new Worker(src);
  try{
    return await new Promise((resolve,reject)=>{
      if(o)o.halt=()=>reject(canceled);
      w.onerror=e=>reject(Error('PDF 导出引擎无法运行。'+(e.message||'')));
      w.onmessage=({data:d})=>{
        if(d.error)return reject(Error(d.error));
        if(d.file)return resolve(d.file);
        $('meter').value=d.progress;txt('activity','正在生成 '+d.label);
      };
      w.postMessage(m);
    });
  }finally{w.terminate();if(o)o.halt=null}
}
function download(blob,name){
  const a=document.createElement('a');a.download=name;a.href=URL.createObjectURL(blob);
  document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
}
$('offline').onclick=async()=>{
  $('offline').disabled=true;
  try{
    const [head,tail]=JSON.parse(await (await inflate('shell')).text());
    download(new Blob([head,$('bundle').textContent,tail],{type:'text/html;charset=utf-8'}),'FenYin.html');
  }catch(e){toast('无法生成离线版。'+e.message)}
  finally{$('offline').disabled=false}
};
let pdfOps;
async function loadPDF(source,o){
  const [viewer,worker]=await Promise.all([url('viewer').then(x=>import(x)),url('reader')]);ensure(o);
  pdfOps=viewer.OPS;
  engine=new Worker(worker);
  transport=new viewer.PDFWorker({port:engine});
  let fail;
  const problem=new Promise((_,no)=>fail=no);
  engine.onerror=e=>fail(Error('无法初始化离线 PDF 引擎。'+(e.message||'')));
  class LocalRange extends viewer.PDFDataRangeTransport{
    async requestDataRange(first,last){
      try{
        const chunk=new Uint8Array(await source.slice(first,last).arrayBuffer());
        if(job===o||doc&&source===file&&this.serial===turn)this.onDataRange(first,chunk);
      }catch(e){fail(e)}
    }
  }
  const size=512*1024;
  const data=new Uint8Array(await source.slice(0,size).arrayBuffer());ensure(o);
  const range=new LocalRange(source.size,data,true);range.serial=turn;
  const input=source.size<=size?{data}:{range,disableStream:true,disableAutoFetch:true,rangeChunkSize:size};
  reader=viewer.getDocument({...input,worker:transport,useWasm:true,useWorkerFetch:true,stopAtErrors:true,isEvalSupported:false,
    cMapUrl:'offline:/cmaps/',cMapPacked:true,iccUrl:'offline:/iccs/',wasmUrl:'offline:/wasm/',standardFontDataUrl:'offline:/standard_fonts/',
    useSystemFonts:false,enableXfa:false,canvasMaxAreaInBytes:96*1024*1024});
  const pdf=await Promise.race([reader.promise,problem]);ensure(o);
  if(!pdf.numPages)throw Error('此 PDF 没有页面。');
  const meta=await pdf.getMetadata();ensure(o);
  if(meta.info?.EncryptFilterName)throw Error('请先用有权限的软件另存为未加密的 PDF。');
  if(meta.info?.IsXFAPresent)throw Error('动态表单无法可靠重排，请先保存为带有静态打印外观的 PDF。');
  const layers=await pdf.getOptionalContentConfig({intent:'print'});ensure(o);
  docLayers=!layers[Symbol.iterator]().next().done;
  doc=pdf;
}
function imageBounds(coords){
  const a=[];if(!coords)return a;
  for(let i=0;i<coords.length;i+=6){
    const [x,y,l,t,r,b]=coords.subarray(i,i+6),x2=l+r-x,y2=t+b-y;
    const minX=Math.min(x,l,r,x2),minY=Math.min(y,t,b,y2);
    const box={x:minX-.0008,y:minY-.0008,w:Math.max(x,l,r,x2)-minX+.0016,h:Math.max(y,t,b,y2)-minY+.0016};
    if(!Object.values(box).every(Number.isFinite))return [{x:0,y:0,w:1,h:1}];
    a.push(box);
  }return a;
}
async function paint(page,dpi,analysis,items=[]){
  const v=page.getViewport({scale:1}),limit=analysis?12500000:4200000;
  const scale=Math.min(dpi/72,Math.sqrt(limit/(v.width*v.height)),8000/Math.max(v.width,v.height));
  if(!(scale>0&&isFinite(scale)))throw Error('无法解析页面尺寸');
  const vp=page.getViewport({scale}),cv=document.createElement('canvas');
  cv.width=Math.max(1,Math.round(vp.width));cv.height=Math.max(1,Math.round(vp.height));
  // An alpha-capable surface avoids colour fringes from LCD subpixel text.
  const ctx=cv.getContext('2d',{alpha:true,willReadFrequently:true});
  const observer=items.length?PrintAnnotations.observe(items,vp,cv,pdfOps):null;
  let task;
  task=page.render({canvas:cv,canvasContext:ctx,viewport:vp,transform:[cv.width/vp.width,0,0,cv.height/vp.height,0,0],
    background:'#ffffff',intent:'print',recordImages:analysis,
    operationsFilter:observer?i=>observer.filter(task,i):null});
  task.onContinue=f=>{if(globalThis.scheduler?.yield)scheduler.yield().then(f);else setTimeout(f,0)};
  await task.promise;
  return {cv,ctx,scale,widthPt:v.width,heightPt:v.height,boxes:imageBounds(page.imageCoordinates||task.imageCoordinates),
    ...(observer?.finish()||{annotations:[]})};
}
function compute(w,raster,opts,o){
  return new Promise((resolve,reject)=>{
    o.halt=()=>reject(canceled);
    w.onmessage=({data:d})=>d.error?reject(Error(d.error)):resolve(d.result);
    w.onerror=e=>reject(Error('分析线程异常。'+(e.message||'')));
    w.postMessage({raster,opts},[raster.data.buffer]);
  }).finally(()=>{o.halt=null});
}
async function analyze(source,same=false){
  if(job||!source)return;
  if(!source.size){warn('该文件为空。');return}
  const o=busy('scan','正在打开文档…');
  let w;
  try{
    discard();file=source;filter='all';chunk=0;if(!same)overrides={};
    refreshSource();show('rescan',false);
    await loadPDF(source,o);ensure(o);
    const opt=analysisOptions(),workerUrl=await url('scan');ensure(o);w=new Worker(workerUrl);
    const count=doc.numPages;
    for(let index=1;index<=count;index++){
      ensure(o);
      txt('activity',`正在识别第 ${index} / ${count} 页${count>30?' · 已逐页释放分析画布':''}`);$('meter').value=(index-1)/count;
      const page=await doc.getPage(index);ensure(o);
      let thumb,cv;
      try{
        const annotations=await page.getAnnotations({intent:'print'});ensure(o);
        const r=await paint(page,opt.dpi,true,annotations);cv=r.cv;ensure(o);
        const {widthPt,heightPt}=r;
        const stopReason=docLayers?'layers':r.uncertain?'annots':'';
        const raster={data:r.ctx.getImageData(0,0,cv.width,cv.height).data,width:cv.width,height:cv.height,widthPt,heightPt};
        const guards=opt.scanPhoto?r.boxes.filter(q=>q.w<.90||q.h<.90):r.boxes;
        const result=await compute(w,raster,{...opt,split:!stopReason,protectedRects:guards,annotations:r.annotations},o);ensure(o);
        result.visible=r.annotations.filter(a=>a.visible).length;
        result.ignored=r.annotations.length-result.visible;
        result.nativeMarks=r.annotations.filter(a=>Number.isFinite(a.nativeChroma)).length;
        if(result.kind==='mono')result.kind='bw';
        if(stopReason&&result.kind==='color')result.reason=stopReason;
        thumb=document.createElement('canvas');
        const f=Math.min((count>300?154:288)/Math.max(cv.width,cv.height),1);
        thumb.width=Math.max(1,Math.round(cv.width*f));thumb.height=Math.max(1,Math.round(cv.height*f));
        const tc=thumb.getContext('2d');tc.imageSmoothingQuality='high';tc.drawImage(cv,0,0,thumb.width,thumb.height);
        const blob=await new Promise(ok=>thumb.toBlob(ok,'image/webp',.84));ensure(o);
        if(!blob)throw Error('无法生成缩略图');
        scanned.push({...result,url:URL.createObjectURL(blob),widthPt,heightPt,index,images:r.boxes.length,dpi:Math.round(72*r.scale)});
      }catch(e){if(e===canceled)throw e;throw Error('第 '+index+' 页分析失败，已停止生成打印队列。'+e.message)}
      finally{if(thumb)thumb.width=0;if(cv)cv.width=0;page.cleanup()}
      if(index%40===0&&index<count){ensure(o);await doc.cleanup(true)}
      await pause();
    }
    ensure(o);configKey=JSON.stringify(opt);
    if(source.size>=64*1024*1024)freeReader();
    if(same)toast('已按新参数识别，保留手动归类');
  }catch(e){
    if(o===job){
      discard();file=null;overrides={};
      warn(/password|encrypted/i.test(e.message)?'请先提供可打开的未加密 PDF。':'无法处理文档。'+e.message);
    }
  }finally{w?.terminate();idle(o)}
}
function device(){return {input:'down',output:'down',feed:'top',stack:'top',head:'unknown'}}
const defaultPath=()=>({bw:device(),color:device()});
let paths=defaultPath();
$('machines').innerHTML=Object.keys(labels).map(k=>`<label class="machine"><span class="ic ${k}">${icon('print')}</span>${labels[k]}<input type="checkbox" role="switch" aria-label="${labels[k]}自动双面" class="push" id="${k}" ${k==='bw'?'checked':''}></label>`).join('');
const duplex=()=>document.querySelector('[name=duplex]:checked').value==='1';
const analysisOptions=()=>({gapMm:+$('gap').value,dpi:+$('dpi').value,chroma:+$('chroma').value,scanPhoto:$('scanPhoto').checked});
const settings=()=>({duplex:duplex(),first:$('first').value,segment:!!+$('segment').value,binding:$('binding').value,
  bw:{...paths.bw,duplex:$('bw').checked},color:{...paths.color,duplex:$('color').checked}});
function kind(a){return overrides[a.index]||((a.kind==='split'&&!$('split').checked)?'color':a.kind)}
const stem=()=>file.name.replace(/\.pdf$/i,'').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,85);
function refreshSource(){
  for(const id of ['drop','demo'])show(id,!file);
  for(const id of ['replace','remove','stats'])show(id,!!file);
  txt('sourceTitle',file?file.name:'导入文档');
  if(file)txt('stats',formatSize(file.size)+(scanned.length?`　·　${scanned.length} 页`:''));
}
function steps(){
  const conf=settings(),kinds=scanned.map(kind),stride=conf.duplex?2:1;
  const restored=new Set();
  const batch=+$('limit').value*stride||kinds.length;
  const out={sheets:0,groups:0,passes:[],paperFeeds:0,turns:0,blanks:0,warnings:[]};
  const total=Math.ceil(kinds.length/batch);
  for(let n=0;n<total;n++){
    const offset=n*batch;
    const local=PrintPlanner.plan(kinds.slice(offset,offset+batch),conf);
    for(const p of local.passes){
      for(const v of p.pages){
        v.sheet+=offset/stride;v.ref+=offset;if(v.page)v.page+=offset;
        // Restore a visually white source face once whenever that face travels
        // through a job. An artificial odd-page pad must stay empty.
        const raw=(v.sheet-1)*stride+(v.side==='back'?2:1);
        if(kinds[raw-1]==='blank'&&v.ref===raw&&!restored.has(raw)){
          v.page=raw;v.part='full';v.originalWhite=true;restored.add(raw);
        }
      }
      p.group+=out.groups;p.index=out.passes.length+1;p.binding=conf.binding;
      p.firstSheet+=offset/stride;p.lastSheet+=offset/stride;
      const machine=conf[p.printer];
      const head=machine[p.duplex?'duplexHead':'head']||machine.head;
      const top=head==='unknown'?'':(head==='far'?'本遍页顶朝纸盒内侧。':'本遍页顶朝纸盒外侧。');
      const label=(total>1?'第 '+(n+1)+' 批，':'');
      p.load=label+p.load+top;
      if(total>1){
        const adjust=t=>t.replace(/第 (\d+) 张在最上方/g,(_,x)=>'第 '+(+x+offset/stride)+' 张在最上方');
        p.load=adjust(p.load);p.finish=adjust(p.finish);
        if(n&&p.finish&&!p.finish.includes('下方'))p.finish+='放在已完成的纸叠下方。';
      }
      p.name=`${String(p.index).padStart(3,'0')}-${names[p.printer]}-${p.duplex?'自动双面-'+(conf.binding==='long'?'长边':'短边'):p.side==='front'?'单面-正面':'单面-背面'}.pdf`;
      out.passes.push(p);
    }
    for(const k of ['groups','blanks','paperFeeds','turns','sheets'])out[k]+=local[k];
    out.warnings.push(...local.warnings);
  }
  if(total>1)out.warnings.push('分批打印时，按批次号从小到大依次叠放。每批从新纸开始，纸张编号按整份文档计算。');
  if(scanned.some(a=>kind(a)==='split'))out.warnings.push('框内含图中文字和黑色线条，均由彩色机整块打印。先确认两机定位偏差小于留白，避免重叠。');
  if(scanned.some(a=>a.dpi<+$('dpi').value))out.warnings.push('部分大幅面页面的分析精度受画布上限约束。请放大复核细线，输出保留原图。');
  if(docLayers)out.warnings.push('文件包含可选图层，已禁用分区套印。请按相同图层状态打印。');
  const a=scanned[0],mismatch=b=>Math.abs(b.widthPt-a.widthPt)>1||Math.abs(b.heightPt-a.heightPt)>1;
  if(scanned.some(mismatch))out.warnings.push('检测到纸张尺寸或朝向不同，跨机传纸无法保证对齐。请先按纸型和方向分批处理。');
  out.conf=conf;out.warnings=[...new Set(out.warnings)];return out;
}

function refresh(){
  refreshSource();
  show('bindRow',duplex());show('gapRow',$('split').checked);
  dirty=!!file&&configKey!==JSON.stringify(analysisOptions());
  show('rescan',dirty);
  const ready=!!scanned.length&&!job;
  show('review',ready);show('empty',!ready||dirty);show('routes',ready&&!dirty);
  $('exportAll').disabled=!ready||dirty;
  txt('qty','');
  if(!ready){$('empty').innerHTML=icon('print')+'<div>导入 PDF 后，这里会显示打印顺序和装纸步骤</div>';return}
  plan=steps();
  txt('stats',`${formatSize(file.size)}　·　${scanned.length} 页　·　成品 ${plan.sheets} 张纸${plan.groups>1?'　·　'+plan.groups+' 组':''}`);
  if(dirty){
    $('empty').innerHTML=icon('reset')+'识别参数已调整，应用新参数后可导出。';
  }else{
    txt('qty',plan.passes.length+' 遍');
    queue();
  }
  drawGrid();
}
const perPage=8;
const list=()=>filter==='all'?scanned:scanned.filter(a=>kind(a)===filter);
function zones(a){
  return a.rects.map(q=>`<span class="zone" style="left:${q.x*100}%;top:${q.y*100}%;width:${q.w*100}%;height:${q.h*100}%"></span>`).join('');
}
function drawGrid(){
  const counts={all:scanned.length,bw:0,color:0,split:0,blank:0};
  for(const a of scanned)counts[kind(a)]++;
  if(!counts[filter])filter='all';
  show('extractLine',filter!=='all'&&!dirty);
  const group=list(),max=Math.ceil(group.length/perPage);
  chunk=Math.max(0,Math.min(max-1,chunk));
  $('filters').innerHTML=Object.keys(counts).filter(k=>k!=='blank'||counts[k]).map(k=>`<button data-key="${k}" class="${filter===k?'on':''}" aria-pressed="${filter===k}">${k==='all'?'全部':names[k]} ${counts[k]}</button>`).join('');
  $('grid').innerHTML=group.slice(chunk*perPage,(chunk+1)*perPage).map(a=>{
    const ratio=a.widthPt/a.heightPt;
    return `<button class="card" data-page="${a.index}" title="预览第 ${a.index} 页"><span class="frame"><span class="thumb" style="width:${Math.min(100,ratio*129)}%;height:${Math.min(100,100/ratio/1.29)}%"><img alt="" src="${a.url}">${kind(a)==='split'?zones(a):''}</span></span><span class="row"><span>${a.index}${overrides[a.index]?' *':''}</span>${chip(kind(a))}</span></button>`;
  }).join('');
  txt('pagination',(chunk+1)+' / '+max);$('prev').disabled=chunk===0;$('next').disabled=chunk+1>=max;
}
$('filters').onclick=e=>{const t=e.target.closest('[data-key]');if(t){filter=t.dataset.key;chunk=0;drawGrid()}};
$('grid').onclick=e=>{const t=e.target.closest('[data-page]');if(t)inspect(+t.dataset.page)};
$('prev').onclick=()=>{chunk--;drawGrid()};$('next').onclick=()=>{chunk++;drawGrid()};
function itemName(t){
  return !t.page?'空':String(t.page)+(t.originalWhite?'原空白':t.part==='color'?'彩区':t.part==='bw'?'黑白区':'');
}
function queue(){
  const extra=plan.groups>1?' · '+plan.groups+' 组':'';
  const alerts=plan.warnings.map(esc);
  $('routes').innerHTML=`<div class="notice">${alerts.join(' ')}</div><p class="explain">共 ${plan.sheets} 张成品 · 走纸 ${plan.paperFeeds} 张次 · 空白占位 ${plan.blanks} 面${extra}。队列按实际打印顺序排列。</p><div id="jobs"></div>`;
  moreJobs(0);
}
function moreJobs(start){
  const end=Math.min(start+20,plan.passes.length);
  $('loadJobs')?.remove();
  $('jobs').insertAdjacentHTML('beforeend',plan.passes.slice(start,end).map(p=>`<div class="route"><span class="order ${p.printer}">${String(p.index).padStart(2,'0')}</span>
  <article><div class="row"><b>${names[p.printer]}机 · ${p.mode}</b><span class="minor">${p.pages.length} 页 / ${p.sheets} 张纸</span></div>
  <p>${esc(p.load)}${esc(p.finish)}</p><details data-job="${p.index}"><summary>查看页序 &nbsp;${icon('chevron')}</summary><div></div></details></article>
  <button class="secondary" aria-label="下载第 ${p.index} 遍 PDF" data-pdf="${p.index}">${icon('download')}PDF</button></div>`).join('')+(end<plan.passes.length?`<button class="link blue" id="loadJobs" data-start="${end}">显示更多步骤（剩余 ${plan.passes.length-end} 遍）</button>`:''));
}
$('routes').onclick=e=>{
  const t=e.target.closest('button');if(!t)return;
  if(t.id==='loadJobs')moreJobs(+t.dataset.start);
  if(t.dataset.pdf)exportJobs(+t.dataset.pdf);
};
$('routes').addEventListener('toggle',e=>{
  const d=e.target;if(!d.open||!d.dataset.job)return;
  const p=plan.passes[+d.dataset.job-1],lines=[];
  for(let i=0;i<p.pages.length;i+=p.duplex?2:1)lines.push('第 '+p.pages[i].sheet+' 张　'+itemName(p.pages[i])+(p.duplex?' / '+itemName(p.pages[i+1]):''));
  d.querySelector('div').textContent=lines.join('　·　');
},true);
function manifest(){
  const s=plan.conf;
  const plain=['分印  /  打印顺序与装纸说明','源文件　'+file.name,
    `${scanned.length} 页　${plan.sheets} 张纸　${s.duplex?(s.binding==='long'?'双面长边':'双面短边'):'单面'}　${plan.passes.length} 遍　${plan.blanks} 个空白占位面`,
    '',...plan.warnings,'','黑白机设为黑白，彩色机启用彩色。文件已排好页序，请勿勾选逆序。每遍从第一页开始，仅打印一份。',
    '空白页负责传纸。首遍建议先用校准页测试。整叠翻面时，请勿逐张调整顺序。装纸时确认本遍页顶，短边翻转时正背面的页顶相反（纵向纸张）。',
    '本副本只用于打印。裁切区域外的原内容仍可能被提取，不能用作隐私遮盖或数字签名验证。',''];
  if(scanned.some(a=>a.visible))plain.push('原稿含可打印批注。请在两台机器上使用同一阅读器，选择“文档和标记”或等效选项，勿关闭批注打印。','');
  const csv=['步骤,纸组,打印机,方式,文件页码,成品纸号,纸面,原页码,印刷内容'];
  for(const p of plan.passes){
    plain.push(p.name,p.mode+'　'+p.pages.length+' 页　'+p.sheets+' 张纸　'+p.blanks+' 个空白面',p.load);
    if(p.finish)plain.push(p.finish);
    plain.push('');
    p.pages.forEach((t,i)=>csv.push([p.index,p.group,names[p.printer],p.mode,i+1,t.sheet,t.side==='front'?'正面':'背面',t.page||'',({blank:'空白占位',color:'彩色区',bw:'黑白区',full:'原页'})[t.part]].join(',')));
  }
  plain.push('原页归类（* 表示手动指定）');
  scanned.forEach(a=>plain.push(`${a.index}　${names[kind(a)]}${overrides[a.index]?' *':''}`));
  return {guide:plain.join('\r\n'),list:csv.join('\r\n')};
}
async function exportJobs(n){
  if(!plan||job||dirty)return;
  const jobs=n?[plan.passes[n-1]]:plan.passes;
  const o=busy('export','正在读取原始内容流…');$('source').scrollIntoView({block:'nearest'});
  try{
    if(file.size>=64*1024*1024)freeReader();
    const blob=await runJob({source:file,jobs,single:!!n,infos:scanned.map(a=>({rects:a.rects,annotations:a.annotations})),...(!n?manifest():{})},o);
    ensure(o);download(blob,stem()+'-'+(n?jobs[0].name:'分印包.zip'));toast('已生成 '+formatSize(blob)+' 的打印'+(n?'文件':'包'));
  }catch(e){if(job===o)warn('导出失败。'+e.message+' 可尝试减少每批张数并按步骤单独下载。')}
  finally{idle(o)}
}
$('exportAll').onclick=()=>exportJobs(0);
$('extract').onclick=async()=>{
  if(!plan||job||dirty||filter==='all')return;
  const group=list(),name=stem()+'-'+names[filter]+'-原页.pdf';
  const o=busy('export','正在提取原页…');
  try{
    if(file.size>=64*1024*1024)freeReader();
    const pages=group.map(a=>({page:a.index,part:'full'}));
    const blob=await runJob({source:file,jobs:[{name,pages}],single:true,infos:new Array(scanned.length)},o);
    ensure(o);download(blob,name);toast('已按原页序提取 '+group.length+' 页');
  }catch(e){if(job===o)warn('提取失败。'+e.message)}finally{idle(o)}
};
const reasons={isolated:'绿色框内的图文整块交给彩色机，框外由黑白机打印。框线不会印出。',empty:'未检测到可见内容，保留这一面的纸张位置。',achromatic:'未检测到超过阈值的颜色。浅色或细线可用更高精度复核。','no-gap':'彩色与其他内容之间缺少足够的安全留白，或全页均为彩色。',complex:'分区过于复杂，为避免错位，保留整页彩色。',resolution:'当前分析精度不足以确认安全间距。',layers:'此文档包含可选图层，仅按整页分配。',annots:'无法确认批注的完整打印范围或归属，保留整页彩色。'};
function annotationSummary(a,can){
  if(a.reason==='annots'||!(a.visible+a.ignored))return '';
  const colors=can?a.annotations.filter(v=>v.part==='color').length:0;
  const detail=can&&a.visible?'（黑白 '+(a.visible-colors)+'，彩色 '+colors+'）':'';
  return '<br>可见批注 '+a.visible+detail+
    (a.ignored?'<br>已忽略 '+a.ignored+' 个无打印痕迹的批注或链接':'')+
    (a.nativeMarks?'<br>其中 '+a.nativeMarks+' 个边框或图标由阅读器生成，请核对打印预览。':'');
}
const manualOptions=`<option value="">自动识别</option><option value="color">整页彩色</option><option value="bw">整页黑白</option>`;
async function inspect(n){
  if(!doc){
    if(job)return;
    const o=busy('preview','正在加载原页…');
    try{await loadPDF(file,o);ensure(o)}
    catch(e){if(o===job)warn('无法打开预览。'+e.message);return}
    finally{idle(o)}
  }
  const a=scanned[n-1],token=++renderId;
  preview=n;
  const can=kind(a)==='split',auto=a.kind==='split'&&!$('split').checked?'color':a.kind;
  modal('第 '+n+' 页 / 共 '+scanned.length+' 页',`<div class="viewer">
   <div class="paper"><span class="spinner"></span></div>
   <div><div class="row"><button class="square" id="priorPage" aria-label="前一页" ${n===1?'disabled':''}>${icon('prev')}</button>${chip(kind(a))}<button class="square" id="laterPage" aria-label="后一页" ${n===scanned.length?'disabled':''}>${icon('next')}</button></div>
   <p class="explain">${(a.widthPt*25.4/72).toFixed(1)} × ${(a.heightPt*25.4/72).toFixed(1)} mm<br>分析精度 ${a.dpi} dpi · 位图 ${a.images} 个<br>最大色差 ${a.maxChroma} / 255${annotationSummary(a,can)}</p>
   <p class="explain">${can?reasons.isolated:overrides[n]?'已手动指定。自动识别为'+names[auto]+'。':a.kind==='split'?'整块套印已关闭。':reasons[a.reason]||''}</p>
   ${can?'<label>预览内容<select id="viewPart"><option value="zones">套印边界</option><option value="color">彩色机印刷区</option><option value="bw">黑白机印刷区</option><option value="orig">原页</option></select></label><hr>':''}
   <label>指定打印方式<select id="override">${manualOptions}</select></label>
   <p class="explain">若将彩色页指定为黑白，请在驱动中选择黑白印刷。</p><button class="primary" id="applyPage">完成</button></div></div>`,true);
  $('override').value=overrides[n]||'';
  $('override').onchange=()=>{if($('override').value)overrides[n]=$('override').value;else delete overrides[n];refresh();inspect(n)};
  $('applyPage').onclick=close;
  $('priorPage').onclick=()=>inspect(n-1);$('laterPage').onclick=()=>inspect(n+1);
  const host=document.querySelector('.paper');
  try{
    const page=await doc.getPage(n);
    const {cv}=await paint(page,165,false);page.cleanup();
    if(token!==renderId||!$('modal').open)return;
    host.innerHTML='<div class="proof"></div>';const proof=host.firstChild;
    proof.append(cv);
    if(can){
      proof.insertAdjacentHTML('beforeend',zones(a));
      $('viewPart').onchange=()=>{
        const mode=$('viewPart').value;
        proof.className='proof '+mode;
        cv.style.clipPath=mode==='color'?'url(#inkMask)':'';
        all('.zone',proof).forEach(el=>el.hidden=mode==='orig'||mode==='color');
      };
      proof.insertAdjacentHTML('beforeend',`<svg width="0" height="0" style="position:absolute"><defs><clipPath clipPathUnits="objectBoundingBox" id="inkMask">${a.rects.map(q=>`<rect x="${q.x}" y="${q.y}" width="${q.w}" height="${q.h}"/>`).join('')}</clipPath></defs></svg>`);
      proof.style.backgroundColor='#fff';
    }
  }catch(e){host.textContent='预览失败。'+e.message}
}
$('modal').addEventListener('close',()=>{preview=0;renderId++;$('modalContent').replaceChildren()});
$('modal').addEventListener('keydown',e=>{if(!preview||e.target.tagName==='SELECT')return;
  if(e.key==='ArrowLeft'&&preview>1)inspect(preview-1);
  if(e.key==='ArrowRight'&&preview<scanned.length)inspect(preview+1);
});
$('batch').onclick=()=>{
  modal('批量指定打印方式',`<label>原文件页码<input type="text" id="range" placeholder="例如 1, 3-6, 12"></label><label class="field">打印方式<select id="batchType">${manualOptions}</select></label><p class="explain">选择自动识别可恢复原有判断。指定黑白页时请同时在驱动中选择黑白模式。</p><div id="badRange" role="alert" class="notice" hidden></div><div class="row action"><button id="autoAll" class="link">全部恢复自动</button><button class="primary push" id="applyBatch">应用</button></div>`);
  $('autoAll').onclick=()=>{overrides={};close();refresh()};
  $('applyBatch').onclick=()=>{
    const values=new Set();
    for(const part of $('range').value.trim().replace(/\s*[-–—~至]\s*/g,'-').split(/[,，、\s]+/)){
      const m=part.match(/^(\d+)(?:-(\d+))?$/),lo=m&&+m[1],hi=m&&+(m[2]||m[1]);
      if(!m||lo<1||hi>scanned.length||hi<lo){txt('badRange','请检查页码，范围应在 1 至 '+scanned.length+' 之间。');show('badRange');return}
      for(let i=lo;i<=hi;i++)values.add(i);
    }
    for(const i of values){if($('batchType').value)overrides[i]=$('batchType').value;else delete overrides[i]}
    close();refresh();
  };
};

const pathFields=[
 ['input','首面进纸时',{down:'朝下',up:'朝上'}],['output','首面出纸时',{down:'朝下',up:'朝上'}],
 ['feed','优先取纸',{top:'最上张',bottom:'最下张'}],['stack','新纸叠放在',{top:'纸叠上方',bottom:'纸叠下方'}],['head','页顶进纸时',{unknown:'按校准页',far:'朝纸盒内',near:'朝纸盒外'}]
];
function pathForm(extended=false){
  return '<div class="matrix"><b>走纸特性</b><b>黑白机</b><b>彩色机</b>'+pathFields.map(([key,title,choices])=>{
    const id=extended?'duplex'+key.charAt(0).toUpperCase()+key.slice(1):key;
    return '<span>'+title+'</span>'+['bw','color'].map(k=>`<select aria-label="${labels[k]+title+(extended?'双面':'单面')}" data-machine="${k}" data-pref="${id}">${extended?'<option value="">同单面</option>':''}${Object.entries(choices).map(([v,t])=>`<option value="${v}" ${v===paths[k][id]?'selected':''}>${t}</option>`).join('')}</select>`).join('');
  }).join('')+'</div>';
}
function pathPanel(){
  modal('设置进出纸方向',`<p>首面指每张纸在本遍 PDF 中的第一面。双面模式下，请观察每对页码中奇数页的朝向。设置仅在当前页面生效。</p>
  <h3>单面走纸</h3>${pathForm()}
  <details class="block"><summary>自动双面走纸（默认沿用单面）${icon('chevron')}</summary><br>${pathForm(true)}</details>
  <div class="row action"><button id="toCal" class="link blue">先校准机器</button><button id="savePath" class="primary push">保存方向</button></div>`);
  $('savePath').onclick=()=>{
    for(const el of all('select[data-pref]')){const {machine:k,pref:p}=el.dataset;if(el.value)paths[k][p]=el.value;else delete paths[k][p]}
    close();refresh();
  };
  $('toCal').onclick=calibrate;
}
function calibrate(){
  modal('走纸校准',`<p>每台机器各用两张纸试印。先用铅笔在纸叠朝上的一面标记 A（上张）、B（下张），并在靠近纸盒外侧的一边画箭头。</p>
    <div class="row"><button class="secondary" id="cal1">${icon('download')}单面校准 · 2 页</button><button class="secondary" id="cal2">${icon('download')}双面校准 · 4 页</button></div>
    <h3>识别本机的走纸方式</h3>
    <ol><li>按文件顺序、100% 实际大小打印。关闭驱动逆序、自动旋转和跳过空白页。自动双面机还需单独测试双面作业。</li>
    <li>第 1 页在 A 上表示先取最上张，在 B 上表示先取最下张。第 1 页与铅笔标记同面表示进纸首面朝上。</li>
    <li>观察出纸盘，记录第 1 页印刷面朝上还是朝下。若第 1 页所在纸张在纸叠底部，新纸就叠放在上方。</li>
    <li>若标有 TOP 的一边与铅笔箭头所在边相同，进纸时页顶朝外。跨机时对齐页顶，必要时将整叠在平面内转 180°。</li></ol>
    <div class="notice">套印前可把单面校准页的第 1 页在两机上同面各印一次，测量十字线的偏差。预留足够的水平和垂直空隙。若机器强制跳过空白页，不能按整叠占位方案传纸。</div>
    <div class="row action"><button id="toPaths" class="primary push">填写校准结果</button></div>`);
  $('toPaths').onclick=pathPanel;
  for(const k of ['cal1','cal2'])$(k).onclick=async e=>{
    const btn=e.currentTarget;btn.disabled=true;
    try{download(await runJob({sample:k==='cal1'?'single':'both'}),'FenYin-'+(k==='cal1'?'单面校准':'双面校准')+'.pdf')}
    catch(err){btn.textContent=err.message}finally{btn.disabled=false}
  };
}
$('pathSettings').onclick=pathPanel;$('cal').onclick=calibrate;
$('help').onclick=()=>{
  modal('使用说明',`<h3>1　先校准，再放入同规格纸张</h3>
  <p>在“走纸校准”中确认两机进出纸方向。黑白机和彩色机可各自支持或不支持自动双面。切换“成品模式”决定原稿每一页占一张纸还是两页共用一张纸。只需印一面时会自动改用单面作业。</p>
  <h3>2　复核颜色和套印区</h3>
  <p>识别依据是 PDF 在白底上的打印外观，涵盖文字、矢量与位图。绿色矩形整块印彩色，框外印黑白，框线不输出。程序会合并距离不足的区域，尽量保持位图完整。找不到充分留白时整页印彩色。通栏扫描图通常不分区。</p>
  <p>默认最小净空 6 mm，需大于两机最大相对定位偏差并保留余量。浅色、专色、叠印效果、细线和扫描噪声可能影响识别。点击缩略图复核，必要时选择整页彩色。调整留白、阈值、精度后需重新识别。</p>
  <h3>3　按编号逐份打印</h3>
  <p>解压打印包，核对说明与 CSV 页序表。每遍按标注的机器、颜色、单双面和翻边方式打印一份。两机均选择实际大小 100%、每面一页，关闭自动旋转、驱动逆序、跳过空白页和手动双面。请确认原页内容在可打印区域内。</p>
  <p>依照提示整叠转移，保持页顶方向。单面机印背面时可能需要整叠翻面。无须逐张重新排序。纸盒容量不足可在更多设置中限制每批张数。选择分组模式后各组从新纸开始，最后按组叠放。</p>
  <h3>适用范围</h3>
  <p>只在本机生成打印副本，不调用打印机或上传源文件。套印节约彩色机上的黑色内容用量，按彩色面计费的设备未必降低费用。限定原稿纸张尺寸和方向一致，确认纸张与设备支持重复进纸。需先用少量纸测试。</p>
  <p>无打印痕迹的批注和链接不占用留白。可见批注随所在区域整块打印一次。可选图层会限制套印。用于普通未加密 PDF，表单、签名、书签、附件和交互功能不保证保留。裁切不能用于隐私遮盖。超大文档建议按批次单独下载。</p>`);
};
$('licenses').onclick=async()=>{modal('开源许可','<pre style="white-space:pre-wrap;overflow-wrap:anywhere" id="notice"></pre>');const s=await(await inflate('licenses')).text();if($('notice'))txt('notice',s)};
$('config').onchange=e=>{
  if(e.target.id==='gap')$('gap').value=Math.max(2,Math.min(20,Math.round(+$('gap').value||6)));
  refresh();
};
for(const id of ['less','more'])$(id).onclick=()=>{$('gap').value=Math.min(20,Math.max(2,+$('gap').value+(id==='more'?1:-1)));refresh()};
$('rescan').onclick=()=>analyze(file,true);
$('reset').onclick=()=>{
  for(const i of all('#config input')){if(i.type==='number')i.value=i.defaultValue;else i.checked=i.defaultChecked}
  for(const el of all('#config select'))el.selectedIndex=Math.max(0,[...el.options].findIndex(q=>q.defaultSelected));
  paths=defaultPath();refresh();toast('打印设置已重置，手动归类保留');
};
$('remove').onclick=()=>{discard();file=null;overrides={};warn();refresh()};
$('drop').onclick=$('replace').onclick=()=>{if(!job)$('pdf').click()};
$('pdf').onchange=()=>{const source=$('pdf').files[0];$('pdf').value='';if(source)analyze(source)};
window.addEventListener('dragover',e=>{e.preventDefault();if(!job)$('drop').classList.add('active')});
window.addEventListener('dragleave',()=>$('drop').classList.remove('active'));
window.addEventListener('drop',e=>{
  e.preventDefault();$('drop').classList.remove('active');if(job||$('modal').open)return;
  const files=e.dataTransfer.files;if(files.length!==1||(!/\.pdf$/i.test(files[0].name)&&files[0].type!=='application/pdf')){toast('请一次拖入一个 PDF 文件');return}
  analyze(files[0]);
});
$('demo').onclick=async()=>{
  const o=busy('demo','正在创建示例…');
  try{
    const sample=await runJob({sample:'example'},o);ensure(o);idle(o);
    await analyze(new File([sample],'分印示例 · 版面与色彩.pdf',{type:'application/pdf'}));
  }catch(e){if(o===job){warn('无法打开示例。'+e.message);idle(o)}}
};
if(!globalThis.DecompressionStream||!Promise.withResolvers||!globalThis.Worker)warn('当前浏览器不支持此应用。请使用近期版本的桌面 Chrome 或 Edge。');
refresh();
})();
