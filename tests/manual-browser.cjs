'use strict';
// Run against the built file with Chrome offline. The fixture and all PDF
// comparisons stay in memory so the same test can run on either Pages build.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const { PDFDocument, PDFName } = require('pdf-lib');
const { chromium } = require('playwright');
const JSZip = require('jszip');
const N = PDFName.of;
const W = 400, H = 600;
const BW = '黑白', COLOR = '彩色', SPLIT = '套印';

async function fixture() {
    const doc = await PDFDocument.create(), ctx = doc.context;
    const font = await doc.embedFont('Helvetica');
    const expected = [];
    const image = ctx.register(ctx.flateStream(
        Uint8Array.of(234, 22, 47, 221, 120, 12, 43, 127, 203, 152, 50, 62),
        { Type: 'XObject', Subtype: 'Image', Width: 2, Height: 2,
            ColorSpace: 'DeviceRGB', BitsPerComponent: 8 }
    ));
    for (const n of [1, 2]) {
        const page = doc.addPage([W, H]);
        // Use top-left point coordinates here and in the browser interaction.
        function block(x, y, w, h) {
            page.drawRectangle({ x, y: H - y - h, width: w, height: h });
        }
        function stamp(name, x, y, w, h, owner, fill = '0.2 g') {
            const source = '% ' + name + '\n' + fill + ' 0 0 ' + w + ' ' + h + ' re f\n';
            const stream = ctx.register(ctx.stream(source, {
                Type: 'XObject', Subtype: 'Form', BBox: [0, 0, w, h], Resources: {}
            }));
            page.node.addAnnot(ctx.register(ctx.obj({
                Type: 'Annot', Subtype: 'Stamp', Rect: [x, H - y - h, x + w, H - y],
                Border: [0, 0, 0], F: 4, AP: { N: stream }
            })));
            expected.push([n, owner, source]);
        }
        page.drawText('Original report ' + n, { x: 38, y: H - 60, size: 16, font });
        stamp('header-' + n, 300, 42, 40, 22, BW);
        block(90, 200, 82, 24);
        // This stamp starts on the black printer and must change owner.
        stamp('body-' + n, 220, 198, 70, 28, COLOR);
        if (n === 1) {
            page.node.setXObject(N('Chart'), image);
            page.node.addContentStream(ctx.register(ctx.stream('q 176 0 0 100 100 120 cm /Chart Do Q\n')));
            stamp('red', 130, 407, 51, 25, COLOR, '1 0 0 rg');
        } else {
            block(104, 415, 156, 49);
            // The 9 pt gap between these marks is below the default 6 mm.
            block(52, 302, 55, 24);
            block(116, 302, 56, 24);
        }
    }
    return { bytes: Buffer.from(await doc.save()), expected };
}

function render(bytes, index) {
    const page = String(index + 1);
    const result = spawnSync('pdftoppm', ['-r', '144', '-f', page, '-l', page, '-singlefile', '-'], {
        input: bytes, maxBuffer: 8 * 1024 * 1024
    });
    assert.equal(result.status, 0, result.stderr.toString());
    const header = 'P6\n' + W * 2 + ' ' + H * 2 + '\n255\n';
    assert.equal(result.stdout.subarray(0, header.length).toString(), header);
    const raster = result.stdout.subarray(header.length);
    assert.equal(raster.length, 12 * W * H);
    return raster;
}

function compareInk(original, black, color, n) {
    for (let i = 0; i < original.length; i += 3) {
        const bw = black[i] + black[i + 1] + black[i + 2] < 765;
        const rgb = color[i] + color[i + 1] + color[i + 2] < 765;
        const layer = rgb ? color : black;
        if ((bw && rgb) || layer[i] !== original[i] || layer[i + 1] !== original[i + 1] ||
            layer[i + 2] !== original[i + 2]) assert.fail('Wrong print at page ' + n + ', pixel ' + i / 3);
    }
    // The edited frame has transferred a black vector block to the colour job.
    const offset = (210 * 2 * W * 2 + 120 * 2) * 3;
    assert.equal(black[offset], 255);
    assert.equal(color[offset], 0);
}

function compareRects(actual, expected, epsilon = 1.5) {
    assert.equal(actual.length, expected.length, 'Wrong number of frames');
    actual.forEach((box, i) => box.forEach((value, k) => {
        assert.ok(Math.abs(value - expected[i][k]) <= epsilon,
            'Frame ' + (i + 1) + ' differs: ' + box + ' vs ' + expected[i]);
    }));
}

async function verify(bundle, fixture, frames) {
    const zip = await JSZip.loadAsync(bundle, { checkCRC32: true });
    const jobs = zip.file(/\.pdf$/);
    assert.equal(jobs.length, 2);
    const csv = await zip.file(/\.csv$/)[0].async('string');
    const slots = csv.trim().split(/\r?\n/).slice(1).map(line => line.split(','));
    const poppler = spawnSync('pdftoppm', ['-v']).status === 0;
    const source = await PDFDocument.load(fixture.bytes);
    const layers = [{}, {}], stamps = [];
    function contents(page) {
        const body = page.node.Contents();
        return body.asArray().map((_, i) => Buffer.from(body.lookup(i).getContents()));
    }
    for (const file of jobs) {
        const bytes = await file.async('nodebuffer');
        const doc = await PDFDocument.load(bytes);
        assert.equal(doc.getPageCount(), 2);
        doc.getPages().forEach((page, index) => {
            const row = slots.find(r => +r[0] === parseInt(file.name, 10) && +r[4] === index + 1);
            const n = +row[7], owner = row[2];
            assert.equal(row[8], owner === BW ? '黑白区' : '彩色区');
            const output = contents(page);
            assert.deepEqual(output.slice(1, -1), contents(source.getPage(n - 1)), 'Original streams changed');
            const clips = output[0].toString().split('\n').filter(line => line.endsWith(' re'))
                .map(line => line.split(' ').slice(0, 4).map(Number));
            if (owner === BW) assert.deepEqual(clips.shift(), [0, 0, W, H]);
            compareRects(clips.map(([x, y, w, h]) => [x, H - y - h, w, h]).sort((a, b) => a[1] - b[1]), frames[n - 1]);
            const annots = page.node.Annots();
            for (let i = 0; i < (annots?.size() || 0); i++) {
                const normal = annots.lookup(i).lookup(N('AP')).lookup(N('N'));
                stamps.push([n, owner, Buffer.from(normal.getContents()).toString()]);
            }
            if (poppler) layers[n - 1][owner] = render(bytes, index);
        });
    }
    assert.deepEqual(stamps.sort(), fixture.expected.sort(), 'Missing, duplicated or misplaced annotation');
    if (!poppler) return console.log('Poppler missing; skipped optional pixel comparison');
    layers.forEach((layer, i) => compareInk(render(fixture.bytes, i), layer[BW], layer[COLOR], i + 1));
    console.log('Both edited pages match their originals pixel for pixel at 144 dpi, without overlap.');
}

async function run() {
    const source = await fixture();
    const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', headless: true });
    try {
        const touch = !!process.env.TOUCH;
        const page = await browser.newPage({
            viewport: touch ? {width:390, height:844} : {width:1440, height:1000},
            hasTouch:touch, isMobile:touch, offline:true, acceptDownloads:true
        });
        const device = touch ? await page.context().newCDPSession(page) : null;
        async function gesture([x,y], [tx,ty]) {
            if (!touch) {
                await page.mouse.move(x,y);
                await page.mouse.down();
                await page.mouse.move(tx,ty,{steps:10});
                await page.mouse.up();
                return;
            }
            const send = (type,touchPoints) => device.send('Input.dispatchTouchEvent',{type,touchPoints});
            await send('touchStart',[{x,y}]);
            for (let i=1;i<=8;i++) await send('touchMove',[{x:x+(tx-x)*i/8,y:y+(ty-y)*i/8}]);
            await send('touchEnd',[]);
        }
        page.setDefaultTimeout(15000);
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        const click = selector => page.click(selector);
        const canvas = page.locator('.proof canvas');
        const zones = page.locator('.proof .zone');
        const cards = () => page.locator('#grid .chip').allTextContents();
        async function boxes() {
            const paper = await canvas.boundingBox();
            return zones.evaluateAll((nodes, [p, w, h]) => nodes.map(node => {
                const b = node.getBoundingClientRect();
                return [(b.x - p.x) / p.width * w, (b.y - p.y) / p.height * h,
                    b.width / p.width * w, b.height / p.height * h];
            }).sort((a, b) => a[1] - b[1]), [paper, W, H]);
        }
        async function drag(from, to) {
            await canvas.scrollIntoViewIfNeeded();
            const paper = await canvas.boundingBox();
            const point = ([x, y]) => [paper.x + paper.width * x / W, paper.y + paper.height * y / H];
            await gesture(point(from),point(to));
        }
        async function draw(from, to) {
            await click('#addBox');
            await drag(from, to);
        }
        async function view(control, n) {
            await click(control);
            await page.waitForFunction(n => document.querySelector('#modalTitle').textContent.includes('第 ' + n + ' 页'), n);
            await canvas.waitFor();
        }
        async function rejectInvalid(pattern) {
            if (await page.isEnabled('#applyPage')) await click('#applyPage');
            await page.waitForSelector('#boxStatus.error:visible');
            assert.ok(await page.locator('#modal').isVisible(), 'An invalid frame was accepted');
            assert.match(await page.innerText('#boxStatus'), pattern);
        }
        await page.goto(pathToFileURL(path.resolve(process.argv[2] || path.join(__dirname, '../docs/index.html'))).href);
        await click('#mode label:first-child span');
        await page.setInputFiles('#pdf', { name: 'manual.pdf', mimeType: 'application/pdf', buffer: source.bytes });
        await page.waitForSelector('#review:visible, #warning:visible');
        assert.equal(await page.innerText('#warning'), '');
        assert.deepEqual(await cards(), [SPLIT, BW]);
        await view('[data-page="1"]', 1);
        const [auto] = await boxes();
        assert.equal(await zones.count(), 1);
        await click('#zoomIn');
        assert.equal(await page.innerText('#fitPage'), '150%');
        compareRects(await boxes(), [auto]);
        await click('#fitPage');
        await zones.first().click();
        const left = Number(await page.inputValue('#box-x'));
        await page.keyboard.press('Shift+ArrowRight');
        assert.equal(Number(await page.inputValue('#box-x')), left + 1);
        await page.keyboard.press('Control+z');
        compareRects(await boxes(), [auto]);
        await page.fill('#box-x', String(left - 2));
        await page.press('#box-x', 'Enter');
        assert.equal(Number(await page.inputValue('#box-x')), left - 2);
        await click('#undoBoxes');
        compareRects(await boxes(), [auto]);
        await click('#redoBoxes');
        assert.equal(Number(await page.inputValue('#box-x')), left - 2);
        await click('#undoBoxes');
        const [x, y, w, h] = auto;
        await drag([x + w / 2, y + h / 2], [x + w / 2 - 5, y + h / 2 - 5]);
        compareRects(await boxes(), [[x - 5, y - 5, w, h]]);
        const handle = zones.first().locator('[data-handle="se"]');
        await handle.waitFor();
        const grip = await handle.boundingBox();
        const paper = await canvas.boundingBox();
        const gx = grip.x + grip.width / 2, gy = grip.y + grip.height / 2;
        await gesture([gx,gy],[gx + 20 * paper.width / W, gy + 18 * paper.height / H]);
        compareRects(await boxes(), [[x - 5, y - 5, w + 20, h + 18]], 2.5);
        await draw([54, 154], [326, 263]);
        const first = await boxes();
        assert.equal(first.length, 2);
        compareRects(first.slice(0, 1), [[54, 154, 272, 109]]);
        await click('#removeBox');
        assert.equal(await zones.count(), 1);
        await click('#undoBoxes');
        compareRects(await boxes(), first);
        for (const mode of ['color', 'bw', 'orig', 'zones']) await page.selectOption('#viewPart', mode);
        compareRects(await boxes(), first);

        await view('#laterPage', 2);
        assert.equal(await zones.count(), 0, 'Page 1 edits leaked into page 2');
        await draw([40, 150], [252, 262]);
        await rejectInvalid(/批注/);
        await click('#resetBoxes');
        assert.equal(await zones.count(), 0);
        await draw([28, 284], [111, 344]);
        await rejectInvalid(/留白不足|不足.*mm/);
        await click('#resetBoxes');
        await draw([318, 270], [62, 171]);
        const second = await boxes();
        compareRects(second, [[62, 171, 256, 99]]);
        await view('#priorPage', 1);
        compareRects(await boxes(), first);
        await draw([330, 290], [200, 210]);
        await rejectInvalid(/重叠|相交|交叉/);
        await click('#resetBoxes');
        compareRects(await boxes(), [auto]);
        await click('#close');
        await page.waitForSelector('#modal', { state: 'hidden' });
        assert.deepEqual(await cards(), [SPLIT, SPLIT]);
        await view('[data-page="1"]', 1);
        compareRects(await boxes(), first);
        await view('#laterPage', 2);
        compareRects(await boxes(), second);
        await zones.first().click();
        await click('#removeBox');
        assert.equal(await zones.count(), 0);
        assert.match(await page.innerText('#modal'), /整页黑白/);
        await click('#undoBoxes');
        compareRects(await boxes(), second);
        await click('#applyPage');
        await page.waitForSelector('#modal', { state: 'hidden' });
        await click('#split');
        assert.deepEqual(await cards(), [COLOR, COLOR]);
        await click('#split');
        assert.deepEqual(await cards(), [SPLIT, SPLIT]);
        await click('#more');
        await click('#rescan');
        await page.waitForSelector('#review:visible, #warning:visible');
        assert.equal(await page.innerText('#warning'), '');
        assert.deepEqual(await cards(), [SPLIT, SPLIT]);
        assert.equal(await page.locator('[data-page="1"] .zone').count(), 2);
        assert.equal(await page.locator('[data-page="2"] .zone').count(), 1);
        const [download] = await Promise.all([
            Promise.race([page.waitForEvent('download'), page.waitForSelector('#warning:visible')
                .then(async () => assert.fail(await page.innerText('#warning')))]),
            click('#exportAll')
        ]);
        await verify(fs.readFileSync(await download.path()), source, [first, second]);
        await click('#batch');
        await click('#autoAll');
        assert.deepEqual(await cards(), [SPLIT, BW]);
        assert.equal(await page.locator('[data-page="1"] .zone').count(), 1);
        assert.deepEqual(errors, []);
        console.log('Manual frame editing, page isolation, validation, cancellation and PDF export passed.');
    } finally {
        await browser.close();
    }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
