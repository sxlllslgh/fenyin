'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze } = require('../src/regions.js');
const { observe } = require('../src/annotations.js');
const BLACK = [0,0,0], RED = [247,23,54];

function page(width = 100, height = 120, channels = 3, xScale = 1, yScale = 1) {
  const data = new Uint8ClampedArray(width * height * channels).fill(255);
  const widthPt = width * 72 / (25.4 * xScale);
  const heightPt = height * 72 / (25.4 * yScale);
  function draw(x, y, w, h, rgb = BLACK) {
    for (let row = y; row < y+h; row++) {
      for (let col = x; col < x+w; col++) data.set(rgb, (row*width+col)*channels);
    }
    return this;
  }
  return { width, height, widthPt, heightPt, data, draw };
}

function membership(pg, rects, x, y) {
  const u = (x+0.5) / pg.width, v = (y+0.5) / pg.height;
  return rects.filter(r => u >= r.x && u < r.x + r.w && v >= r.y && v < r.y + r.h).length;
}

test('blank, neutral, subtle chroma, and alpha composited over white', () => {
  const pg = page(80, 100, 4);
  assert.equal(analyze(pg).kind, 'blank');
  pg.draw(0, 0, 10, 10, [...RED, 0]);
  assert.equal(analyze(pg).kind, 'blank');
  pg.draw(1, 1, 1, 1, [80,80,80,255]);
  assert.equal(analyze(pg).kind, 'mono');
  pg.draw(2, 1, 1, 1, [0,0,9,255]);
  assert.equal(analyze(pg).kind, 'mono');
  assert.equal(analyze(pg, { chroma: 9 }).kind, 'color');
  pg.draw(2, 1, 1, 1, [253,254,254,255]);
  const info = analyze(pg, { chroma: 1 });
  assert.equal(info.colorPixels, 1);
  assert.equal(info.inkPixels, 2);
});

test('horizontal, vertical and nested layouts; no cuts inside figure labels', () => {
  const pg = page().draw(2,3,96,5).draw(2,105,96,5).draw(3,20,20,75)
    .draw(40,20,42,22,RED).draw(40,44,42,3).draw(40,55,42,4).draw(55,75,43,20,RED);
  const r = analyze(pg);
  assert.equal(r.kind, 'split');
  assert.equal(r.rects.length, 2);
  assert.equal(r.monoInkPixels, 96*10+20*75+42*4);
  assert.equal(membership(pg,r.rects,41,44), 1);
  assert.equal(membership(pg,r.rects,41,55), 0);
  assert.equal(analyze(pg, { split: false }).kind, 'color');
  assert.equal(analyze(pg, { maxRects: 1 }).reason, 'complex');
  const framed = page().draw(5,5,90,4).draw(5,95,90,4).draw(5,9,4,86)
    .draw(91,9,4,86).draw(24,33,40,40,RED);
  assert.equal(analyze(framed).kind, 'split');
});

test('white guard band applies in physical units along both axes', () => {
  const pg = page(100,120,3,2,3).draw(0,0,20,20,RED).draw(32,2,30,8);
  assert.equal(analyze(pg).kind, 'split');
  assert.equal(analyze(pg, { gapMm: 6.1 }).kind, 'color');
  pg.draw(25,2,1,5,[254,254,254]);
  assert.equal(analyze(pg).kind, 'color');
  const vertical = page(100,120,3,2,3).draw(1,1,20,20,RED).draw(2,38,2,8);
  assert.equal(analyze(vertical).kind, 'color');
  assert.equal(analyze(vertical, { gapMm: 5 }).kind, 'split');
  assert.equal(analyze(vertical, { gapMm: 1 }).reason, 'resolution');
});

test('a PDF image remains whole even with a white gutter between its panels', () => {
  const pg = page().draw(12,20,20,30,RED).draw(62,20,20,30);
  assert.equal(analyze(pg).kind, 'split');
  const protectedRects = [{x:0.1,y:0.1,w:0.8,h:0.4}];
  assert.equal(analyze(pg, { protectedRects }).kind, 'color');
  pg.draw(10,90,80,10);
  const r = analyze(pg, { protectedRects });
  assert.equal(r.kind, 'split');
  assert.equal(r.monoInkPixels, 800);
  assert.equal(membership(pg, r.rects, 71, 22), 1);
  const chart = page().draw(12,20,10,30,RED).draw(30,20,10,30,RED)
    .draw(47,20,10,30,RED).draw(5,88,80,12);
  assert.equal(analyze(chart).rects.length, 1);
});

test('A4 report with one chart, body, footnotes and a page-sized link still splits', () => {
  const pg = page(630,891,3,3,3);
  for (let y=84; y<211; y+=30) pg.draw(93,y,442,14);
  for (let y=548; y<=800; y+=23) pg.draw(98,y,435,13);
  pg.draw(205,242,205,11,RED).draw(117,274,410,178,RED).draw(140,475,339,12);
  const r = analyze(pg, { gapMm:6, protectedRects:[{x:.18,y:.268,w:.66,h:.285}],
    annotations:[{id:'8R',visible:false,subtype:'Link',rect:[0,0,595.28,841.89]}] });
  assert.equal(r.kind,'split');
  assert.equal(r.annotations[0].part,'ignore');
  assert.equal(membership(pg,r.rects,312,347),1);
  for (const y of [90,210,553,785]) assert.equal(membership(pg,r.rects,210,y),0);
});

test('measure only printed changes, including white paint masking black and excluding clear pixels', () => {
  const canvas = {width:100,height:120};
  const viewport = {...canvas,convertToViewportRectangle:rect=>rect};
  const rect = [0,0,100,120];
  const ops = {beginAnnotation:1,endAnnotation:2};
  const meta = {id:'5R',rect,subtype:'Stamp',hasAppearance:true};
  const obs = observe([meta],viewport,canvas,ops);
  const tracker = {record(){},take(){}};
  const raster = page(100,120,4).draw(30,40,8,5,[0,0,0,255]);
  const ctx = {canvas,getImageData(){return {data:raster.data.slice()}}};
  const gfx = {ctx,imagesTracker:tracker};
  const operatorList = {fnArray:[1,99,2],argsArray:[[meta.id,rect]]};
  const task = {_internalRenderTask:{operatorList,gfx}};
  assert.ok(obs.filter(task,0));
  assert.ok(obs.filter(task,1));
  raster.draw(30,40,8,5,[255,255,255,255]).draw(88,104,5,5,[255,0,0,0]);
  assert.ok(obs.filter(task,2));
  assert.equal(gfx.imagesTracker,tracker);
  const result = obs.finish();
  assert.equal(result.uncertain,false);
  assert.deepEqual(result.annotations[0].box,{x:.3,y:40/120,w:.08,h:5/120});
  assert.equal(observe([meta],viewport,canvas,ops).finish().uncertain,true);
});

test('a generated link underline supplies the only colour on the page, an empty link supplies none', () => {
  const pg = page(), canvas = {width:pg.width,height:pg.height};
  const viewport = {...canvas,convertToViewportRectangle:rect=>rect};
  const link = {subtype:'Link',rect:[10,85,40,110],color:[255,0,0]};
  const items = [{...link,id:'8R',borderStyle:{printWidth:2,underline:true}},
    {...link,id:'4R',borderStyle:{printWidth:0}},
    {...link,id:'9R',borderStyle:{printWidth:3,transparent:true}}];
  const {annotations} = observe(items,viewport,canvas,{}).finish();
  assert.equal(annotations[0].box.h,2/pg.height);
  assert.equal(analyze(pg,{annotations:annotations.slice(1)}).kind,'blank');
  const r = analyze(pg.draw(5,10,75,3),{annotations});
  assert.equal(r.kind,'split');
  assert.deepEqual(r.annotations.map(a=>a.part),['color','ignore','ignore']);
});

test('annotation ownership uses measured appearance, preserves order and ignores invisible links', () => {
  const pg = page(100,100).draw(5,5,20,10,RED).draw(65,70,15,8);
  const annotations = [
    { id:'11R', subtype:'Link', rect:[0,0,500,500], visible:false },
    { id:'12R', subtype:'Link', rect:[0,0,500,500], visible:true, box:{x:.65,y:.70,w:.15,h:.08} },
    { id:'13R', subtype:'Stamp', rect:[30,410,120,450], visible:true, box:{x:.05,y:.05,w:.20,h:.10}, state:'On' },
    { id:'14R', subtype:'Link', visible:false, box:{x:0,y:0,w:1,h:1} }
  ];
  const before = structuredClone(annotations);
  const r = analyze(pg, { annotations });
  assert.equal(r.kind, 'split');
  assert.deepEqual(r.annotations, ['ignore','bw','color','ignore'].map((part,i) => ({ ...before[i], part })));
  assert.deepEqual(annotations, before);
  assert.equal(r.monoInkPixels, 120);
  assert.deepEqual(analyze(pg, { annotations:[] }).annotations, []);
});

test('one annotation bridges distinct color blocks, then joins a protected image without cutting either', () => {
  const pg = page(100,100).draw(7,10,10,10,RED).draw(42,10,10,10,RED).draw(78,10,10,10);
  assert.equal(analyze(pg).rects.length, 2);
  const annotations = [{ id:'21R', visible:true, box:{x:.07,y:.1,w:.45,h:.1} }];
  const r = analyze(pg, { annotations });
  assert.equal(r.kind, 'split');
  assert.equal(r.rects.length, 1);
  assert.equal(r.annotations[0].part, 'color');
  assert.equal(membership(pg, r.rects, 31, 13), 1);
  const protectedRects = [{ x:.5,y:.08,w:.40,h:.16 }];
  const whole = analyze(pg, { annotations, protectedRects });
  assert.equal(whole.kind, 'color');
  assert.equal(whole.annotations, undefined);
  pg.draw(2,84,80,5);
  const joined = analyze(pg, { annotations, protectedRects });
  assert.equal(joined.kind, 'split');
  assert.equal(joined.monoInkPixels, 400);
  assert.equal(joined.annotations[0].part, 'color');
  assert.equal(membership(pg, joined.rects, 82, 13), 1);
});

test('annotation edges respect a full physical guard band even at fractional pixel positions', () => {
  const pg = page(128,128).draw(0,0,16,16,RED).draw(22,0,12,16).draw(64,100,64,28);
  const at = x => analyze(pg, { annotations: [
    { id:'4R', visible:true, box:{ x:x/128, y:0, w:(34-x)/128, h:16/128 } },
    { id:'5R', visible:true, box:{ x:.5, y:100/128, w:.5, h:28/128 } }
  ]});
  const exact = at(22);
  assert.equal(exact.kind, 'split');
  assert.deepEqual(exact.annotations.map(a => a.part), ['bw','bw']);
  const near = at(21.9999);
  assert.equal(near.kind, 'split');
  assert.deepEqual(near.annotations.map(a => a.part), ['color','bw']);
  assert.equal(near.monoInkPixels, 64*28);
});

test('missing or contradictory appearance information prevents splitting, never silently drops ink', () => {
  const pg = page(100,100).draw(0,0,10,10,RED).draw(65,70,15,8);
  const common = {id:'9R', visible:true};
  const a = { ...common, box:{x:0,y:0,w:.1,h:.1} };
  const b = { ...common, box:{x:.65,y:.7,w:.15,h:.08} };
  for (const annotations of [[a,b], [a,a], [common], [{...a, visible:undefined}],
    [{...common,box:{x:.65,y:.7,w:0,h:.08}}], [{...common,box:{x:.65,y:.7,w:.7,h:.08}}],
    [{...common,box:{x:NaN,y:.7,w:.15,h:.08}}]]) {
    const r = analyze(pg, { annotations });
    assert.equal(r.kind, 'color');
    assert.equal(r.reason, 'annots');
    assert.equal(r.annotations, undefined);
    assert.deepEqual(r.rects, []);
  }
});

test('indistinguishable direct annotations must share a print pass', () => {
  const pg = page(100,100).draw(0,0,10,10,RED).draw(65,70,15,8);
  const a = { id:'annot_1', subtype:'Stamp', rect:[0,0,400,500], visible:true, box:{x:0,y:0,w:.1,h:.1} };
  const b = { ...a, id:'annot_2', rect:[400.000001,500,0,0] };
  const conflict = { ...b, box:{x:.65,y:.7,w:.15,h:.08} };
  assert.equal(analyze(pg, {annotations:[a,b]}).kind, 'split');
  assert.equal(analyze(pg, {annotations:[a,conflict]}).reason, 'annots');
  assert.equal(analyze(pg, {annotations:[a,{...conflict,subtype:'Link'}]}).kind, 'split');
});

test('reject malformed dimensions, channels and thresholds', () => {
  assert.throws(() => analyze({ ...page(), widthPt: 0 }), RangeError);
  assert.throws(() => analyze({ ...page(), channels: 4 }), TypeError);
  assert.throws(() => analyze(page(), { chroma: 0 }), RangeError);
  assert.throws(() => analyze(page(), { gapMm: -1 }), RangeError);
});

test('500 deterministic random layouts: clips disjoint, all color covered, no risky pairs', () => {
  let rng = 234789;
  function rnd(n) {
    rng = (Math.imul(1664525, rng) + 1013904223) >>> 0;
    return Math.floor(rng / 4294967296 * n);
  }
  let splits = 0;
  for (let trial = 0; trial < 500; trial++) {
    const width = 72, height = 84;
    const pg = page(width, height), gap = 4 + rnd(6);
    const count = 3 + rnd(16);
    for (let k = 0; k < count; k++) {
      const w = 1 + rnd(17), h = 1 + rnd(17);
      pg.draw(rnd(width-w+1),rnd(height-h+1),w,h,rnd(3) === 0 ? RED : BLACK);
    }
    const r = analyze(pg, { gapMm: gap });
    if (r.kind !== 'split') continue;
    splits++;
    const colored = [], mono = [];
    for (let i = 0; i < r.rects.length; i++) {
      const a = r.rects[i];
      assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.w <= 1+1e-10 && a.y + a.h <= 1+1e-10);
      for (const b of r.rects.slice(i+1)) {
        assert.ok(a.x+a.w <= b.x || b.x+b.w <= a.x || a.y+a.h <= b.y || b.y+b.h <= a.y);
      }
    }
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = (y*width+x)*3;
        if (pg.data[p] === 255) continue;
        const active = membership(pg, r.rects, x, y);
        if (pg.data[p] !== pg.data[p+1]) assert.equal(active, 1);
        (active ? colored : mono).push([x,y]);
      }
    }
    assert.equal(mono.length, r.monoInkPixels);
    assert.equal(mono.length+colored.length, r.inkPixels);
    assert.ok(mono.length > 0 && colored.length > 0);
    for (const [x,y] of colored) {
      for (const [u,v] of mono) {
        if (Math.abs(x-u) <= gap && Math.abs(y-v) <= gap)
          assert.fail('Insufficient guard band at trial ' + trial);
      }
    }
  }
  assert.ok(splits > 200);
});
