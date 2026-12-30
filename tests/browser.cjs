'use strict';
const assert=require('node:assert/strict'),{chromium}=require('playwright'),{PDFDocument,rgb,PDFName}=require('pdf-lib'),Zip=require('jszip');
const fs=require('node:fs'),path=require('node:path'),{pathToFileURL}=require('node:url');
process.chdir(path.join(__dirname,'..'));
fs.mkdirSync('work',{recursive:true});
async function make(){
  const d=await PDFDocument.create();
  const font=await d.embedFont('Helvetica');
  // A non-compressed stream exercises range loading. Visible page data follows.
  const bytes=new Uint8Array(1200000);bytes.fill(32);
  for(let i=0;i<53;i++){
    const p=d.addPage([420,580]);
    if(!i)p.node.addContentStream(d.context.register(d.context.stream(bytes)));
    p.drawText('Body '+(i+1),{font,x:30,y:521,size:17});
    if(i%3===0)p.drawRectangle({x:50,y:32,width:210,height:170,color:rgb(.9,.05,.1)});
    if(i%3===1)p.drawRectangle({x:0,y:0,width:420,height:580,color:rgb(.1,.67,.9)});
  }
  fs.writeFileSync('work/fixture.pdf',await d.save());
}
(async()=>{
 await make();
 const b=await chromium.launch({headless:true, channel:process.env.BROWSER||'chrome'});
 try{
  const p=await b.newPage({viewport:{width:1366,height:880},acceptDownloads:true,offline:true});
  p.setDefaultTimeout(20000);
  const issues=[];
  p.on('console',m=>{if(m.type()==='error')issues.push(m.text().slice(0,300))});
  p.on('pageerror',e=>issues.push(e.message));
  p.on('request',r=>{if(/^https?:/.test(r.url()))issues.push('Unexpected request')});
  const click=s=>p.click(s),select=(s,v)=>p.selectOption(s,v),wait=async()=>{
    await p.waitForFunction(()=>!document.querySelector('#review').hidden||!document.querySelector('#warning').hidden,null,{timeout:75000});
    assert.equal(await p.innerText('#warning'),'');
  };
  const dl=async s=>{
    const pending=p.waitForEvent('download',{timeout:30000});await click(s);const obj=await pending;
    return fs.readFileSync(await obj.path());
  };
  await p.goto(pathToFileURL(path.resolve('docs/index.html')).href);
  await click('#cal');
  for(const n of [1,2]){
    const d=await PDFDocument.load(await dl('#cal'+n));
    assert.equal(d.getPageCount(),n*2);
  }
  const pathDefaults={input:'up',output:'down',feed:'top',stack:'top',
    duplexInput:'',duplexOutput:'',duplexFeed:'',duplexStack:''};
  const checkPaths=async(changes={})=>{
    for(const machine of ['bw','color']){
      const values=await p.locator('select[data-machine='+machine+']').evaluateAll(els=>
        Object.fromEntries(els.map(el=>[el.dataset.pref,el.value])));
      for(const [key,value] of Object.entries({...pathDefaults,...changes[machine]}))
        assert.equal(values[key],value,machine+' '+key);
    }
  };
  await click('#toPaths');await checkPaths();
  await select('[data-machine=color][data-pref=input]','down');
  await select('[data-machine=bw][data-pref=stack]','bottom');
  await click('#modal details summary');await select('[data-machine=color][data-pref=duplexStack]','bottom');
  await click('#savePath');await click('#pathSettings');
  await checkPaths({color:{input:'down',duplexStack:'bottom'},bw:{stack:'bottom'}});
  await click('#close');await click('#reset');await click('#pathSettings');await checkPaths();await click('#savePath');
  await click('#demo');await wait();
  const cards=()=>p.locator('#grid .chip').allTextContents();
  assert.deepEqual(await cards(),['彩色','黑白','套印','彩色','黑白','套印','黑白','空白']);
  await click('[data-page="6"]');await p.waitForSelector('.proof .zone');
  assert.match(await p.innerText('.viewer'),/位图 1 个/);
  for(const mode of ['color','bw','orig','zones'])await select('#viewPart',mode);
  await select('#override','color');await click('#applyPage');
  assert.equal((await cards())[5],'彩色');
  await click('#batch');await click('#autoAll');
  assert.equal((await cards())[5],'套印');
  await click('[data-key="bw"]');assert.equal((await PDFDocument.load(await dl('#extract'))).getPageCount(),3);await click('[data-key="all"]');
  for(const [a,c,count] of [[0,0,4],[1,0,3],[0,1,3],[1,1,2]]){
    await p.locator('#bw').setChecked(!!a);await p.locator('#color').setChecked(!!c);
    assert.equal(await p.locator('.route').count(),count);
    const zip=await Zip.loadAsync(await dl('#exportAll'),{checkCRC32:true});
    const pdfs=zip.file(/\.pdf$/);
    assert.equal(pdfs.length,count);
    let pages=0;
    for(const z of pdfs){
      const d=await PDFDocument.load(await z.async('uint8array'));
      pages+=d.getPageCount();
      assert.equal(d.catalog.lookup(PDFName.of('ViewerPreferences')).lookup(PDFName.of('PrintScaling')).toString(),'/None');
    }
    assert.equal(pages,16);assert.equal(zip.file(/\.csv$/).length,1);assert.equal(zip.file(/\.txt$/).length,1);
    console.log('OK duplex '+a+'/'+c+'; '+count+' jobs');
  }
  await click('#mode label:first-child span');assert.equal(await p.locator('.route').count(),2);
  await click('#split');assert.equal((await cards())[2],'彩色');
  await click('#reset');await click('#more');assert(await p.isDisabled('#exportAll'));
  await click('#rescan');await wait();
  await p.setViewportSize({width:390,height:844});
  assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(process.env.SHOTS)await p.screenshot({path:'work/mobile.png',fullPage:true});
  await p.setViewportSize({width:1290,height:850});
  await click('#remove');
  await p.setInputFiles('#pdf','work/fixture.pdf');await p.waitForSelector('#stop');await click('#stop');
  await p.waitForSelector('#drop');
  await p.setInputFiles('#pdf','work/fixture.pdf');await wait();
  console.log('Range fixture',await p.innerText('#stats'));
  assert.match(await p.innerText('#stats'),/53 页/);
  await click('.adv summary');await select('#limit','25');
  assert.equal(await p.locator('.route').count(),6);
  const bundle=await Zip.loadAsync(await dl('#exportAll'),{checkCRC32:true});
  const csv=await bundle.file(/\.csv$/)[0].async('string');
  assert.match(csv,/,27,正面,53,原页/);
  assert.equal((await PDFDocument.load(await dl('[data-pdf="1"]'))).getPageCount(),50);
  if(process.env.STRESS){
    const large=await PDFDocument.create(),ctx=large.context;
    for(let i=0;i<72;i++){
      const page=large.addPage([420,580]),a=new Uint8Array(1024*1024);
      for(let j=0;j<a.length;j++)a[j]=(i+j+(j>>12))&255;
      const img=ctx.register(ctx.stream(a,{Type:'XObject',Subtype:'Image',Width:1024,Height:1024,ColorSpace:'DeviceGray',BitsPerComponent:8}));
      page.node.setXObject(PDFName.of('Im0'),img);
      page.node.addContentStream(ctx.register(ctx.stream('q 360 0 0 360 30 30 cm /Im0 Do Q\n')));
      page.drawText('Test '+(i+1),{x:32,y:495,size:18,color:i%2?rgb(0,0,0):rgb(.3,.25,.9)});
    }
    fs.writeFileSync('work/large.pdf',await large.save());
    await click('#remove');await p.setInputFiles('#pdf','work/large.pdf');await wait();
    assert.match(await p.innerText('#stats'),/72 页/);
    await click('[data-page="1"]');await p.waitForSelector('.proof .zone');await click('#close');
    const out=await dl('[data-pdf="1"]');assert.equal((await PDFDocument.load(out)).getPageCount(),50);
    console.log('Large image fixture',await p.innerText('#stats'),Math.round(out.length/1048576)+' MiB first job');
  }
  await click('#remove');
  const mixed=await PDFDocument.create(),ctx=mixed.context;
  const pure=mixed.addPage([400,600]);
  pure.node.addContentStream(ctx.register(ctx.stream('0 0 0 1 k 40 40 100 70 re f\n0 0 0 0.4 k 60 400 80 60 re f\n')));
  const scan=mixed.addPage([400,600]),data=new Uint8Array(400*600*3).fill(255);
  for(let j=0;j<40;j++)for(let k=0;k<100;k++){
    data.fill(0,((j+50)*400+k+60)*3,((j+50)*400+k+60)*3+3);
    data.fill(0,((j+340)*400+k+60)*3+1,((j+340)*400+k+60)*3+3);
  }
  const pic=ctx.register(ctx.flateStream(data,{Type:'XObject',Subtype:'Image',Width:400,Height:600,ColorSpace:'DeviceRGB',BitsPerComponent:8}));
  scan.node.setXObject(PDFName.of('LargeScan'),pic);
  scan.node.addContentStream(ctx.register(ctx.stream('q 400 0 0 600 0 0 cm /LargeScan Do Q\n')));
  await p.setInputFiles('#pdf',{name:'sample.pdf',mimeType:'application/pdf',buffer:Buffer.from(await mixed.save())});
  await wait();assert.deepEqual(await cards(),['黑白','彩色']);
  await click('#scanPhoto');await click('#rescan');await wait();assert.deepEqual(await cards(),['黑白','套印']);
  await click('#remove');await p.setInputFiles('#pdf',{name:'bad.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-notvalid')});
  await p.waitForSelector('#warning');assert(await p.isDisabled('#exportAll'));
  console.log('Complete. Issues',issues);assert.deepEqual(issues,[]);
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
