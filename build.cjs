'use strict';
const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib');
process.chdir(__dirname);
const read=p=>fs.readFileSync(p,'utf8'), pack=s=>zlib.gzipSync(Buffer.from(s),{level:9}).toString('base64');
const pre='vendor/dependencies.json';
const dir=process.argv.includes('--pages')?'_site':'docs';
fs.mkdirSync("vendor",{recursive:true});fs.mkdirSync(dir,{recursive:true});
if (!fs.existsSync(pre) || process.argv.includes('--repack')) {
  const pdf=path.dirname(require.resolve('pdfjs-dist/package.json')),lib=path.dirname(require.resolve('pdf-lib/package.json'));
  if (require(pdf+'/package.json').version!=='5.6.205'||require(lib+'/package.json').version!=='1.17.1')throw Error('Check pinned dependencies.');
  const licenses=['PDF.js 5.6.205 / Mozilla Foundation\n'+read(pdf+'/LICENSE'),'pdf-lib 1.17.1\n'+read(lib+'/LICENSE.md')], assets={};
  for(const dir of ['wasm','standard_fonts','cmaps','iccs']){
    for (const file of fs.readdirSync(pdf+'/'+dir).sort()){
      const p=dir+'/'+file;
      if(file.startsWith('LICENSE'))licenses.push(p+'\n'+read(pdf+'/'+p));
      else if(!file.endsWith('.js')) assets[p]=fs.readFileSync(pdf+'/'+p).toString('base64');
    }
  }
  // Scoped asset loader in the dedicated PDF.js worker. No network fallback.
  const wrapper='const localCache='+JSON.stringify(assets)+';\n'+String.raw`
  function localData(url) {
    const key=String(url).replace(/^offline:\/*/,'');
    if(!Object.hasOwn(localCache,key)) throw new Error('Missing embedded PDF resource '+key);
    return Uint8Array.from(atob(localCache[key]),v=>v.charCodeAt(0));
  }
  const fetch=async url=>new Response(localData(url));
  const XMLHttpRequest=class {
    open(method,url) {this.url=url}
    send() {this.response=localData(this.url).buffer; this.status=200}
  };
`;
  // Adapt the entry point to classic Worker syntax for file:// opaque origins.
  const reader=read(pdf+'/build/pdf.worker.min.mjs').replaceAll('import.meta.url','self.location.href').replace('export{WorkerMessageHandler};','');
  fs.writeFileSync(pre,JSON.stringify({viewer:pack(read(pdf+'/build/pdf.min.mjs')),reader:pack("'use strict';\n"+wrapper+'\n'+reader),writer:pack(read(lib+'/dist/pdf-lib.min.js')),licenses:pack(licenses.join('\n\n-----------------------\n\n'))}));
}
const src=file=>read('src/'+file).replaceAll('\r\n','\n');
const vendor=JSON.parse(read(pre)),code=names=>names.map(src).join('\n;\n');
const deps={...vendor,ink:pack(code(['neutral-ink.js','annotation-metadata.js'])),scan:pack(code(['regions.js','manual.js','scan-worker.js'])),jobs:pack(code(['export.js','samples.js','archive.js','jobs-worker.js']))};
let html=src('index.html');
for(const [name,value] of Object.entries({
  STYLES:src('style.css')+'\n'+src('editor.css'), ICONS:src('icons.svg'),
  APP:code(['planner.js','annotations.js','box-geometry.js','editor.js','main.js'])
})){
  const tag='/*'+name+'*/';
  if(html.split(tag).length!==2)throw Error('Expected one template marker: '+tag);
  html=html.replace(tag,()=>value);
}
// Reconstruct exactly the built file offline. Never serialize a live document,
// which could include preview URLs, filenames or browser extension injections.
const shell=html.split('/*ASSETS*/');
if(shell.length!==2)throw Error('Missing or repeated ASSETS marker');
deps.shell=pack(JSON.stringify(shell));
html=shell[0]+JSON.stringify(deps)+shell[1];
fs.writeFileSync(path.join(dir,'index.html'),html);
if(dir==='docs'){
  fs.writeFileSync('docs/.nojekyll','');
  fs.writeFileSync('THIRD_PARTY_LICENSES.txt',zlib.gunzipSync(Buffer.from(vendor.licenses,'base64')));
}
console.log('Built '+dir+'/index.html ('+(Buffer.byteLength(html)/1048576).toFixed(2)+' MiB)');
