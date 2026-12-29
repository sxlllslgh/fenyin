'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze } = require('../src/regions.js');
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
