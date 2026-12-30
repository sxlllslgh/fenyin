'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { draw, move, resize, conflicts, equal } = require('../src/box-geometry.js');

const box = Object.freeze({ x: .2, y: .3, w: .5, h: .4 });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, a + ' != ' + b);

test('drawing handles all directions, clamped endpoints and click-only gestures', () => {
    for (const x of [.2, .7]) for (const y of [.3, .7]) {
        const start = Object.freeze({ x, y });
        const q = draw(start, { x: .9 - x, y: 1 - y });
        for (const key of Object.keys(box)) near(q[key], box[key]);
    }
    assert.deepEqual(draw({x:2,y:-1}, {x:-1,y:2}), {x:0,y:0,w:1,h:1});
    assert.deepEqual(draw(box, box), {x:.2,y:.3,w:0,h:0});
});

test('moving keeps the full rectangle on the page and preserves its size', () => {
    assert.deepEqual(move(box, -2, 2), {x:0,y:.6,w:.5,h:.4});
    assert.deepEqual(move(box, 1, -1), {x:.5,y:0,w:.5,h:.4});
    assert.notEqual(move(box, 0, 0), box);
    const full = {x:0,y:0,w:1,h:1};
    assert.deepEqual(move(full, .8, -.8), full);
});

test('all eight handles change only their own edges', () => {
    for (const handle of ['n','ne','e','se','s','sw','w','nw']) {
        const q = resize(box, handle, .06, -.07);
        near(q.x, handle.includes('w') ? .26 : .2);
        near(q.y, handle.includes('n') ? .23 : .3);
        near(q.x + q.w, handle.includes('e') ? .76 : .7);
        near(q.y + q.h, handle.includes('s') ? .63 : .7);
    }
});

test('minimum size and page limits preserve fixed edges, including near the page edge', () => {
    const small = resize(box, 'nw', 2, 2);
    near(small.w, .001);
    near(small.h, .001);
    near(small.x + small.w, .7);
    near(small.y + small.h, .7);
    assert.deepEqual(resize(box, 'se', -2, -2, .02, .04), {x:.2,y:.3,w:.02,h:.04});
    assert.deepEqual(resize(box, 'nw', -2, -2), {x:0,y:0,w:.7,h:.7});
    assert.deepEqual(resize(box, 'se', 2, 2), {x:.2,y:.3,w:.8,h:.7});
    const tiny = resize({x:.01,y:.98,w:.02,h:.015}, 'sw', 1, -1, .1, .1);
    near(tiny.x, 0);
    near(tiny.w, .03);
    near(tiny.y, .98);
    near(tiny.h, .02);
});

test('conflicts include contained and intersecting boxes once, except shared edges or corners', () => {
    const a = {x:.1,y:.1,w:.2,h:.2};
    const b = {...a,x:.3}, c = {...b,y:.3}, d = {...a,x:.9,w:0};
    assert.deepEqual(conflicts([a,b,c,d]), []);
    const nested = {x:.15,y:.15,w:.01,h:.01};
    assert.deepEqual(conflicts([a,b,c,{...a,x:.2},d,nested,a]), [0,1,3,5,6]);
    assert.deepEqual(conflicts([a,{...b,x:.3 - 1e-7}]), [0,1]);
});

test('comparison accepts floating point drift but detects added, removed and edited boxes', () => {
    assert.ok(equal([], []));
    assert.ok(equal([box], [{...box,x:.2 + 1e-13}]));
    assert.ok(!equal([box], [box,box]));
    for (const k of Object.keys(box)) assert.ok(!equal([box], [{...box,[k]:box[k] + 1e-5}]));
});
