'use strict';
// No package installation is necessary for the Pages build or these checks.
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const zlib=require('node:zlib');
const test=require('node:test');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..',process.env.SITE_DIR||'docs');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const assets=JSON.parse(html.match(/<script id="bundle" type="application\/json">([^<]+)<\/script>/)[1]);
function source(name){
  return zlib.gunzipSync(Buffer.from(assets[name],'base64')).toString('utf8');
}
test('Pages root is self-contained and has no PDF or source tree',()=>{
  assert.deepEqual(fs.readdirSync(root).filter(f=>f!=='.nojekyll'),['index.html']);
  assert.doesNotMatch(html,/\/\*(?:STYLES|APP|ASSETS|ICONS)\*\//);
  assert.doesNotMatch(html,/<(?:script|img|link)\b[^>]*\s(?:href|src)=["'](?:https?:|\/)/i);
  assert.match(html,/connect-src 'none'/);
  assert.match(html,/<button id="offline"/);
  const [head,tail]=JSON.parse(source('shell'));
  assert.ok(head+JSON.stringify(assets)+tail===html,'offline download should match published HTML');
  assert.match(source('viewer'),/5\.6\.205/);
  assert.match(source('reader'),/UniGB-UCS2-H\.bcmap/);
  assert.match(source('reader'),/qcms_bg\.wasm/);
  assert.match(source('licenses'),/pdf-lib 1\.17\.1/);
  new vm.Script(source('reader')+'\n;\n'+source('ink'));
  new vm.Script(source('scan'));
  new vm.Script(html.match(/<script>\s*([\s\S]*?)<\/script>/)[1]);
});
test('editor worker reuses one page, identifies stale frames on rescan and honors the new gap',()=>{
  let reply;
  const ctx=vm.createContext({onmessage:null,postMessage:msg=>reply=msg});
  vm.runInContext(source('scan'),ctx);
  const data=new Uint8Array(100*100*3).fill(255);
  data.set([255,0,0],3*3010);
  data.set([0,0,0],3*3020);
  const raster={data,width:100,height:100,widthPt:100*72/25.4,heightPt:100*72/25.4};
  const rects=[{x:0,y:0,w:.15,h:.7}],opts={gapMm:6,annotations:[]};
  ctx.onmessage({data:{edit:true,raster,opts,rects,revision:1}});
  assert.equal(reply.result.ok,true);
  assert.equal(reply.result.outsideColor,false);
  ctx.onmessage({data:{edit:true,rects:[{x:.15,y:0,w:.8,h:1}],revision:2}});
  assert.equal(reply.revision,2);
  assert.equal(reply.result.outsideColor,true);
  for(const gapMm of [12,6]){
    ctx.onmessage({data:{raster,opts:{...opts,gapMm,savedRects:rects}}});
    assert.equal(reply.result.custom.ok,gapMm===6);
    assert.deepEqual(reply.result.custom.rects,rects);
  }
});
test('embedded PDF worker generates and reopens a reordered calibration document',async()=>{
  const ctx=vm.createContext({setTimeout,clearTimeout,console,performance,TextEncoder,TextDecoder,Blob,atob,btoa,
    onmessage:null,postMessage:()=>{}});
  vm.runInContext(source('writer')+'\n;\n'+source('jobs'),ctx);
  const data=await vm.runInContext('(async()=>{'+
    'const sample=await samplePDF("single");const session=await PrintExport.open(sample);'+
    'const result=await session.make({pages:[{page:2,part:"full"},{ref:2,page:null,part:"blank"},{page:1,part:"full"}]},[]);'+
    'const doc=await PDFLib.PDFDocument.load(result);'+
    'return [session.count,doc.getPageCount(),!!doc.getPage(0).node.Contents(),!!doc.getPage(1).node.Contents()];'+
  '})()',ctx);
  assert.deepEqual([...data],[2,3,true,false]);
});
