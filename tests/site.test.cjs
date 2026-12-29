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
