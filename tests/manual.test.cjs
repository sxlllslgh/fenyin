'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validate } = require('../src/manual.js');
const { analyze } = require('../src/regions.js');

function page(width = 100, height = 100, channels = 3, sx = 1, sy = 1) {
    const data = new Uint8ClampedArray(width * height * channels).fill(255);
    const widthPt = width * 72 / (25.4 * sx), heightPt = height * 72 / (25.4 * sy);
    function dot(x, y, rgb = [0, 0, 0]) {
        data.set(rgb, (y * width + x) * channels);
        return this;
    }
    return { width, height, widthPt, heightPt, channels, data, dot };
}
const red = [242, 21, 32];
const box = (x, y, w, h) => ({ x, y, w, h });
const left = [box(0, 0, .5, 1)];

test('manual boxes preserve the exact physical gap without requiring a centered edge', () => {
    const pg = page().dot(49, 18, red).dot(56, 18);
    const check = (w, gapMm = 6) => validate(pg, [box(0, 0, w, 1)], { gapMm });
    for (const w of [.50, .503, .535, .56]) {
        const r = check(w);
        assert.ok(r.ok && r.insideInk && r.outsideInk && !r.outsideColor);
    }
    for (const r of [check(.5, 6.01), check(.499), check(.5601)]) {
        assert.ok(!r.ok && r.unsafe && r.error);
    }
    assert.ok(validate(page(100, 100, 3, 2, 3).dot(49, 1).dot(61, 20), left).ok);
    assert.ok(validate(page(100, 100, 3, 2, 3).dot(49, 1).dot(61, 19), left).unsafe);
    assert.ok(validate(page(100, 100, 3, 2, 3).dot(49, 1).dot(62, 18), left).ok);
});

test('same-printer neighbours can touch even across a fractional shared edge', () => {
    const pg = page().dot(21, 40).dot(22, 39).dot(24, 41).dot(30, 44);
    const boxes = [box(.1, .2, .116, .4), box(.216, .2, .3, .201), box(.216, .401, .3, .199)];
    const result = validate(pg, boxes);
    assert.ok(result.ok && result.insideInk && !result.outsideInk);
    assert.ok(validate(pg, boxes.slice(0, 2)).unsafe);
    assert.ok(validate(pg, [box(.21, .401, .30, .3)]).unsafe);
});

test('reject overlap, invalid geometry and malformed analysis inputs', () => {
    const pg = page();
    for (const rects of [[], null, [null], [box(.5, .5, .5, .50001)], [box(.5, .5, Infinity, .1)],
        [box(0, 0, .3, 0)], [box(0, -.01, .5, .5)], [...left, box(.49999, .05, .2, .1)]]) {
        const r = validate(pg, rects);
        assert.ok(!r.ok && !r.unsafe && r.error);
    }
    assert.ok(!validate(pg, left, { gapMm: -1 }).ok);
    assert.ok(!validate({ ...pg, channels: 4 }, left).ok);
    assert.ok(!validate({ ...pg, widthPt: NaN }, left).ok);
    assert.ok(validate(page().dot(70, 4), left).ok);
    assert.ok(!validate(page().dot(70, 4), left).insideInk);
    assert.ok(!validate(pg, left).outsideInk);
});

test('outside colour and image warnings use visible ink without changing source bytes', () => {
    const pg = page(100, 100, 4).dot(8, 24, [32, 51, 81, 255]).dot(50, 0, [255, 0, 0, 0])
        .dot(89, 24, [10, 10, 20, 128]);
    const copy = pg.data.slice();
    const opts = { chroma: 5, protectedRects: [box(-.001, -.001, 1.002, 1.002)] };
    const r = validate(pg, left, opts);
    assert.ok(r.ok && r.warning && r.outsideColor);
    assert.ok(!validate(pg, left, { chroma: 6 }).outsideColor);
    assert.ok(!validate(pg, left, { protectedRects: [box(.88, .15, .15, .2)] }).warning);
    assert.deepEqual(pg.data, copy);
    pg.dot(49, 0, [254, 254, 254, 255]);
    assert.ok(validate(pg, left, opts).ok);
    pg.dot(50, 0, [254, 254, 254, 255]);
    assert.ok(validate(pg, left, opts).unsafe);
});

test('reassign measured appearances, ignore invisible links and reject ambiguous annotation owners', () => {
    const pg = page().dot(10, 10, red).dot(81, 21);
    const rect = [0, 0, 500, 500];
    const inMark = { id: '51R', subtype: 'Stamp', rect, visible: true, box: box(.09, .1, .12, .06), part: 'bw' };
    const outMark = { ...inMark, id: '52R3', box: box(.80, .2, .08, .11), part: 'color' };
    const hidden = { id: '77R', subtype: 'Link', rect, visible: false };
    const annotations = [inMark, outMark, hidden], before = structuredClone(annotations);
    const r = validate(pg, left, { annotations });
    assert.ok(r.ok);
    assert.deepEqual(r.annotations.map(a => a.part), ['color', 'bw', 'ignore']);
    assert.deepEqual(annotations, before);
    const split = validate(pg, [box(0, 0, .19, 1)], { annotations });
    assert.ok(!split.ok && !split.unsafe && /批注/.test(split.error));
    const one = { ...inMark, id: 'annot_1' }, two = { ...outMark, id: 'annot_2', rect: [500, 500, 0, 0] };
    for (const items of [[inMark, inMark], [one, two], [{ ...inMark, box: undefined }],
        [{ ...outMark, box: box(.2, .2, .81, .4) }], [null]]) {
        assert.ok(!validate(pg, left, { annotations: items }).ok);
    }
    assert.ok(validate(pg, left, { annotations: [one, { ...two, subtype: 'Link' }] }).ok);
});

test('native border or icon affects gap checks even without any raster ink', () => {
    const mark = { id: '22R', subtype: 'Link', visible: true, nativeChroma: 21, box: box(.56, .1, .12, .02) };
    const other = { ...mark, id: '25R', nativeChroma: 0, box: box(.46, .1, .04, .02) };
    const r = validate(page(), left, { annotations: [mark, other] });
    assert.ok(r.ok && r.insideInk && r.outsideInk && r.outsideColor);
    assert.ok(validate(page().dot(49, 12), left, { annotations: [mark] }).ok);
    assert.ok(validate(page().dot(49, 17), left, {
        annotations: [{ ...mark, box: box(.55, .1, .12, .02) }]
    }).unsafe);
    assert.ok(validate(page().dot(49, 18), left, {
        annotations: [{ ...mark, box: box(.55, .1, .12, .02) }]
    }).ok);
});

test('500 deterministic layouts agree with a pairwise physical-distance check and accept the automatic solution', () => {
    let state = 543;
    const random = n => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 8) % n;
    let safe = 0, automatic = 0;
    for (let trial = 0; trial < 500; trial++) {
        const sx = 1 + random(2), sy = 1 + random(2), gapMm = 4 + random(4);
        const pg = page(60, 80, 3, sx, sy);
        const boxes = [box(0, .1, .5, .45), box(.60, .60, .3, .4)];
        const inside = [], outside = [];
        const count = 3 + random(18);
        for (let n = 0; n < count; n++) {
            const x = random(60), y = random(80);
            const color = (x < 30 && y >= 8 && y < 44) || (x >= 36 && x < 54 && y >= 48);
            pg.dot(x, y, color ? red : undefined);
            (color ? inside : outside).push([x, y]);
        }
        const expected = !inside.some(([x, y]) => outside.some(([u, v]) =>
            Math.abs(x - u) <= gapMm * sx && Math.abs(y - v) <= gapMm * sy));
        const r = validate(pg, boxes, { gapMm });
        assert.equal(r.ok, expected, 'manual layout ' + trial);
        assert.equal(r.outsideColor, false);
        if (expected) safe++;
        const auto = analyze(pg, { gapMm });
        if (auto.kind !== 'split') continue;
        automatic++;
        assert.ok(validate(pg, auto.rects, { gapMm }).ok, 'automatic layout ' + trial);
    }
    assert.ok(safe > 50 && safe < 450 && automatic > 100);
});
