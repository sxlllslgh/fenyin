'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {
  PDFDocument, PDFName, PDFRawStream, StandardFonts, degrees, rgb
} = require('pdf-lib');
const PrintExport = require('../src/export.js');
const N = PDFName.of;
const hasPoppler = spawnSync('pdftoppm', ['-v']).status === 0;

test('manual zones on a blank page preserve both feed slots with empty clipped streams',async()=>{
  const src=await PDFDocument.create();
  src.addPage([324,576]);
  const session=await PrintExport.open(await src.save());
  const bytes=await session.make({pages:[{page:1,part:'bw'},{page:1,part:'color'}]},
    [{rects:[{x:.2,y:.3,w:.45,h:.15}],annotations:[]}]);
  const out=await PDFDocument.load(bytes);
  assert.equal(out.getPageCount(),2);
  for(const page of out.getPages()){
    assert.deepEqual(page.getSize(),{width:324,height:576});
    assert.equal(page.node.Contents().size(),2);
    assert.equal(page.node.Annots(),undefined);
  }
});

// Relative to an offset 200 x 240 CropBox, unrotated and top-origin.
const crops = [{x:.1, y:.1, w:.25, h:.2}, {x:.55, y:.7, w:.35, h:.2}];
const turn = ({x,y,w,h}) => ({x:1-y-h,y:x,w:h,h:w});
const infos = [];
for (let i=0; i<4; i++) infos.push({rects:i === 0 ? crops : infos[i-1].rects.map(turn)});
const pass = part => ({pages:infos.map((_,i) => ({page:i+1,part}))});

async function fixture() {
  const doc = await PDFDocument.create();
  const f = await doc.embedFont(StandardFonts.Helvetica);
  const ctx = doc.context;
  const img = ctx.register(ctx.flateStream(Uint8Array.of(0,45,180,85,85,85,0,120,140,60,150,110), {
    Type:'XObject',Subtype:'Image',Width:2,Height:2,BitsPerComponent:8,ColorSpace:'DeviceRGB'
  }));
  for (let i=0; i<4; i++) {
    const page = doc.addPage([250,300]);
    page.setMediaBox(-30,-40,250,300);
    page.setCropBox(10,20,200,240);
    page.setRotation(degrees(i === 3 ? -90 : 90*i));
    page.node.set(N('UserUnit'),ctx.obj(1.5));
    page.drawRectangle({x:40,y:200,width:24,height:24,color:rgb(1,0,0)});
    page.drawText('Sample '+ i,{font:f,size:14,x:40,y:128});
    page.drawRectangle({x:42,y:112,width:117,height:4,color:rgb(0,0,0)});
    page.node.setXObject(N('Pic'),img);
    page.node.addContentStream(ctx.register(ctx.stream('q 42 0 0 26 134 52 cm /Pic Do Q\n')));
  }
  const pages = doc.getPages();
  pages[0].node.addAnnot(ctx.register(ctx.obj({Type:'Annot', Subtype:'Link', Rect:[10,20,30,45],
    Dest:[pages[3].ref,'Fit'], P:pages[0].ref, Border:[0,0,0], F:0})));
  return doc.save();
}

function render(bytes) {
  const r = spawnSync('pdftoppm',['-cropbox','-r','144','-'],{input:bytes,maxBuffer:20*1024*1024});
  assert.equal(r.status,0,r.stderr?.toString());
  assert.doesNotMatch(r.stderr.toString(),/Invalid|Illegal|Cannot|Unexpected|Unknown operator/i);
  let pos = 0;
  const pages = [];
  while (pos < r.stdout.length) {
    const header = /^P6\s+(\d+)\s+(\d+)\s+255\n/.exec(r.stdout.subarray(pos,pos+80).toString('latin1'));
    assert.ok(header,'invalid PPM header');
    pos += header[0].length;
    const len = Number(header[1])*Number(header[2])*3;
    pages.push(r.stdout.subarray(pos,pos+len));
    pos += len;
  }
  return pages;
}

test('fractional UserUnit, offset boxes, shared image bytes, no navigation page tree leakage',async () => {
  const src = await fixture(), before = Buffer.from(src);
  const session = await PrintExport.open(src);
  assert.equal(session.count,4);
  const source = await PDFDocument.load(src);
  const dst = await PDFDocument.load(await session.make({...pass('color'),duplex:true,binding:'short'}, infos));
  assert.equal(dst.getPageCount(),4);
  assert.equal(dst.catalog.ViewerPreferences().get(N('Duplex')).toString(),'/DuplexFlipShortEdge');
  const images = d => d.context.enumerateIndirectObjects().map(([,v])=>v)
    .filter(v => v instanceof PDFRawStream && v.dict.get(N('Subtype'))===N('Image'));
  assert.equal(images(dst).length,1);
  assert.deepEqual(images(dst)[0].getContents(),images(source)[0].getContents());
  dst.getPages().forEach((p,i)=>{
    const s = source.getPage(i);
    assert.deepEqual(p.getMediaBox(),s.getMediaBox());
    assert.deepEqual(p.getCropBox(),s.getCropBox());
    assert.deepEqual(p.getRotation(),s.getRotation());
    assert.equal(p.node.lookup(N('UserUnit')).asNumber(),1.5);
    const a = p.node.Contents(), b = s.node.Contents();
    assert.equal(a.size(),b.size()+2);
    for(let j=0;j<b.size();j++)
      assert.deepEqual(a.lookup(j+1).getContents(),b.lookup(j).getContents());
  });
  const partial = await session.make({pages:[{page:null,ref:3,part:'blank'},{page:1,part:'full'}]},infos);
  const small = await PDFDocument.load(partial);
  assert.equal(small.getPageCount(),2);
  assert.equal(small.getPage(0).node.Contents(),undefined);
  assert.equal(small.getPage(0).getRotation().angle,180);
  assert.equal(small.getPage(1).node.Annots(),undefined);
  assert.equal(small.context.enumerateIndirectObjects().filter(([,v])=>v.get?.(N('Type'))===N('Page')).length,2);
  assert.ok(before.equals(src));
});

test('Poppler pixel comparison at 144 dpi, four orientations, two color blocks and their complement',
  {skip: !hasPoppler && 'pdftoppm unavailable'}, async () => {
    const src = await fixture(), expected = render(src);
    const session = await PrintExport.open(src);
    const full = render(await session.make(pass('full'), infos));
    const bw = render(await session.make(pass('bw'), infos));
    const color = render(await session.make(pass('color'), infos));
    assert.equal(expected.length,4);
    expected.forEach((page,i) => {
      assert.ok(page.equals(full[i]));
      assert.equal(bw[i].length,page.length);
      assert.equal(color[i].length,page.length);
      let bwInk=0, colorInk=0;
      for (let j=0;j<page.length;j++) {
        if (bw[i][j] !== 255) bwInk++;
        if (color[i][j] !== 255) colorInk++;
        if (bw[i][j] !== 255 && color[i][j] !== 255) assert.fail('overlap');
        if (Math.min(bw[i][j],color[i][j]) !== page[j]) assert.fail('missing ink');
        if (!(j%3) && (bw[i][j] !== bw[i][j+1] || bw[i][j] !== bw[i][j+2])) assert.fail('misrouted color');
      }
      assert.ok(bwInk>200 && colorInk>200);
    });
  });

test('printable form appearance is preserved on full pages and an unassigned widget blocks a split', async () => {
  const doc = await PDFDocument.create();
  const p = doc.addPage([240,180]);
  const field = doc.getForm().createTextField('sample');
  field.setText('B2');
  field.addToPage(p,{x:10,y:50,width:124,height:30});
  const src=await doc.save(), session=await PrintExport.open(src);
  await assert.rejects(session.make({pages:[{page:1,part:'bw'}]},infos),/批注/);
  const out = await session.make({pages:[{page:1,part:'full'}]},infos);
  const anns=(await PDFDocument.load(out)).getPage(0).node.Annots();
  assert.equal(anns.lookup(0).get(N('Subtype')).toString(),'/Stamp');
  if (hasPoppler) assert.ok(render(src)[0].equals(render(out)[0]));
});

const onePage = part => ({pages:[{page:1,part}]});
const routed = annotations => [{rects:[{x:0,y:0,w:1,h:.5}],annotations}];
const refId = ref => ref.objectNumber + 'R' + (ref.generationNumber || '');

// This page has no /Contents. All marks are in normal appearance streams. Two
// co-located stamps have different IDs, one with an intentionally empty AP.
async function annotatedPage() {
  const doc = await PDFDocument.create(), ctx = doc.context;
  const page = doc.addPage([300,360]);
  const annotations = [];
  function add(rect, ops, part, flags=4) {
    const ap = ctx.register(ctx.flateStream(ops,{
      Type:'XObject',Subtype:'Form',BBox:[0,0,32,32],Resources:{}
    }));
    const ref = ctx.register(ctx.obj({Type:'Annot',Subtype:'Stamp',F:flags,AP:{N:ap},Rect:rect}));
    page.node.addAnnot(ref);
    if (part) annotations.push({id:refId(ref),rect,subtype:'Stamp',part});
  }
  const color = [25,244,57,276];
  add(color,'q Q\n','ignore');
  add(color,'1 0 0 rg 2 2 28 28 re f\n','color');
  add([24,90,56,122],'0 g 4 4 24 24 re f\n','bw');
  add([20,182,52,214],'0 1 0 rg 0 0 32 32 re f\n',null,6); // hidden
  add([92,180,124,212],'1 0 1 rg 0 0 32 32 re f\n',null,32); // non-printing, no view
  const link = {Type:'Annot',Subtype:'Link',Rect:[60,100,172,228],F:4,Border:[0,0,0]};
  page.node.addAnnot(ctx.register(ctx.obj(link))); // silent even without a route
  const field = doc.getForm().createTextField('name');
  field.setText('Sample');
  field.addToPage(page,{x:87,y:42,width:136,height:27});
  const anns = page.node.Annots(), idx = anns.size()-1;
  const rect = anns.lookup(idx).lookup(N('Rect')).asArray().map(x=>x.asNumber());
  annotations.push({id:refId(anns.get(idx)),rect,subtype:'Widget',part:'bw'});
  return {src:await doc.save(), annotations:annotations.reverse()};
}

test('route print appearances by object ID, preserve bytes, stamp a widget and omit blank links',async()=>{
  const {src,annotations}=await annotatedPage();
  const session=await PrintExport.open(src);
  const bw=await session.make(onePage('bw'),routed(annotations));
  const color=await session.make(onePage('color'),routed(annotations));
  const annots=async bytes=>(await PDFDocument.load(bytes)).getPage(0).node.Annots();
  const original=await annots(src), mono=await annots(bw), ink=await annots(color);
  assert.equal(mono.size(),2);
  assert.equal(ink.size(),1);
  const appearance=(array,i)=>array.lookup(i).lookup(N('AP')).lookup(N('N')).getContents();
  assert.deepEqual(appearance(ink,0),appearance(original,1));
  assert.deepEqual(appearance(mono,0),appearance(original,2));
  assert.deepEqual(appearance(mono,1),appearance(original,original.size()-1));
  assert.equal(mono.lookup(1).get(N('Subtype')),N('Stamp'));
});

test('Poppler print appearance comparison: annotation-only page with stamps and a static form on separate passes',
  {skip: !hasPoppler && 'pdftoppm unavailable'},async()=>{
    const {src,annotations}=await annotatedPage();
    const expected=render(src)[0];
    const session=await PrintExport.open(src);
    const ink=async part=>render(await session.make(onePage(part),routed(annotations)))[0];
    assert.ok(expected.equals(await ink('full')));
    const bw=await ink('bw'),color=await ink('color');
    assert.ok(bw.some(x=>x===0) && color.some(x=>x===0));
    for(let i=0;i<expected.length;i++) {
      if (bw[i] !== 255 && color[i] !== 255) assert.fail('annotation printed twice');
      if (Math.min(bw[i],color[i]) !== expected[i]) assert.fail('annotation rendering changed');
      if (!(i%3) && (bw[i]!==bw[i+1] || bw[i]!==bw[i+2])) assert.fail('color sent to monochrome');
    }
  });

test('unmatched, stale, conflicting and extra routes cannot silently discard or duplicate visible annotations',async()=>{
  const {src,annotations}=await annotatedPage(), session=await PrintExport.open(src);
  const reject=arr=>assert.rejects(session.make(onePage('color'),routed(arr)),/批注.*整页/);
  await reject(annotations.filter(x=>x.part!=='bw'));
  await reject(annotations.map(x=>x.part==='color'?{...x,id:'500R'}:x));
  await reject(annotations.map(x=>x.part==='color'?{...x,subtype:'Link'}:x));
  await reject([...annotations,{...annotations[0],part:'color'}]);
  await reject([...annotations,{...annotations[0],id:'505R'}]);
});

test('direct annotation dictionaries match by subtype and normalized rectangle, never list order',async()=>{
  const doc=await PDFDocument.create(), ctx=doc.context, p=doc.addPage([300,360]);
  p.drawRectangle({x:16,y:16,width:20,height:20});
  const rect=[60,220,124,265];
  const ops=['0 0 1 rg 0 0 12 12 re f','1 0 0 rg 18 18 12 12 re f'];
  for(const content of ops) {
    const ap=ctx.register(ctx.stream(content,{Type:'XObject',Subtype:'Form',BBox:[0,0,32,32],Resources:{}}));
    p.node.addAnnot(ctx.obj({Type:'Annot',Subtype:'Stamp',F:4,AP:{N:ap},Rect:rect}));
  }
  const session=await PrintExport.open(await doc.save());
  const a={id:'annot_1',subtype:'Stamp',part:'color',rect:[124,265,60,220]};
  const b={...a,id:'annot_2',rect};
  const split=async routes=>PDFDocument.load(await session.make(onePage('color'),routed(routes)));
  assert.equal((await split([b,a])).getPage(0).node.Annots().size(),2);
  await assert.rejects(split([a,{...b,part:'bw'}]),/批注.*整页/);
  await assert.rejects(split([a]),/批注.*整页/);
  await assert.rejects(split([a,{...b,rect:[61,220,124,265]}]),/批注.*整页/);
});

test('a missing indirect link cannot steal the route of a co-located direct link',async()=>{
  const doc=await PDFDocument.create(),ctx=doc.context,p=doc.addPage([300,360]);
  p.drawRectangle({x:25,y:25,width:40,height:6});
  const rect=[30,222,60,252];
  const link={Type:'Annot',Subtype:'Link',Rect:rect,Border:[0,0,0],F:4};
  const ap=ctx.register(ctx.stream('1 0 0 rg 0 0 30 30 re f',{
    Type:'XObject',Subtype:'Form',BBox:[0,0,30,30],Resources:{}
  }));
  const ref=ctx.register(ctx.obj({...link,AP:{N:ap}}));
  p.node.addAnnot(ref);
  p.node.addAnnot(ctx.obj(link));
  const session=await PrintExport.open(await doc.save());
  const direct={id:'annot_p0_1',subtype:'Link',rect,part:'ignore'};
  const visible={id:refId(ref),subtype:'Link',rect,part:'color'};
  await assert.rejects(session.make(onePage('color'),routed([direct])),/批注.*整页/);
  const result=await PDFDocument.load(await session.make(onePage('color'),routed([direct,visible])));
  const anns=result.getPage(0).node.Annots();
  assert.equal(anns.size(),1);
  assert.ok(anns.lookup(0).lookup(N('AP')).lookup(N('N')) instanceof PDFRawStream);
});

test('invalid pages and overlapping clips fail closed',async()=>{
  const session=await PrintExport.open(await fixture());
  await assert.rejects(session.make({pages:[{part:'full',page:8}]}),/无效/);
  await assert.rejects(session.make(pass('bw'),[{rects:[crops[0],crops[0]]}]),/相交/);
  await assert.rejects(session.make(pass('color'),[]),/套印区域/);
});

test('single-stream content, inherited attributes, invisible annotation and many placeholders',async()=>{
  const doc = await PDFDocument.create();
  const page = doc.addPage([400,600]);
  const ctx = doc.context;
  const tree = doc.catalog.Pages();
  tree.set(N('MediaBox'),ctx.obj([0,0,400,600]));
  tree.set(N('Rotate'),ctx.obj(90));
  tree.set(N('Resources'),ctx.obj({ProcSet:['PDF']}));
  page.node.delete(N('Resources'));
  page.node.delete(N('MediaBox'));
  page.node.set(N('Contents'),ctx.register(ctx.stream('1 0 0 rg 50 50 200 200 re f\n')));
  page.node.addAnnot(ctx.register(ctx.obj({Type:'Annot',Subtype:'Text',Rect:[1,2,30,40],F:5})));
  const session = await PrintExport.open(await doc.save());
  const items=Array.from({length:1000},(_,i)=>i%2?{part:'blank',page:null,ref:1}:{part:'color',page:1});
  const bytes = await session.make({pages:items},[{rects:[{x:0,y:0,w:.6,h:.8}]}]);
  const out = await PDFDocument.load(bytes);
  assert.equal(out.getPageCount(),items.length);
  assert.equal(out.getPage(0).node.Contents().size(),3);
  assert.equal(out.getPage(0).node.Resources().lookup(N('ProcSet')).size(),1);
  assert.equal(out.getPage(999).getRotation().angle,90);
  assert.deepEqual(out.getPage(999).getSize(),{width:400,height:600});
  assert.equal(out.getPage(999).node.Contents(),undefined);
});
