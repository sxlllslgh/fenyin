'use strict';
// Real print-intent rendering -> user-visible classifications -> generated ZIP.
// No fixture documents are read from disk. All test annotations have the Print flag.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { PDFDocument, PDFName, PDFString, degrees } = require('pdf-lib');
const { chromium } = require('playwright');
const JSZip = require('jszip');
const N = PDFName.of;
const dpi = process.env.HIRES ? 300 : 108;
const black = '黑白', color = '彩色', split = '套印';
const labels = [split, split, split, split, split, color, black, split,
  split, split, split, split, split, split, color, split];

async function fixture() {
  const doc = await PDFDocument.create(), ctx = doc.context;
  const font = await doc.embedFont('Helvetica');
  const expected = [], appearances = new Map();
  const image = ctx.register(ctx.flateStream(
    Uint8Array.of(36, 126, 222, 23, 159, 122, 232, 91, 38, 215, 84, 155),
    { Type: 'XObject', Subtype: 'Image', Width: 2, Height: 2, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 }
  ));
  for (let n = 1; n <= labels.length; n++) {
    const p = doc.addPage([360, 450]);
    p.drawText('Body text for page ' + n, { x: 32, y: 370, font, size: 15 });
    p.drawRectangle({ x: 32, y: 350, width: 286, height: 3 });
    if (![5, 7, 13, 14].includes(n)) {
      p.node.setXObject(N('Chart'), image);
      p.node.addContentStream(ctx.register(ctx.stream('q 240 0 0 150 60 44 cm /Chart Do Q\n')));
    }
    // The expected owner is defined by the physical block, not the AP colour.
    function add(id, subtype, rect, paint, owner, opacity = 1) {
      const [x, y, r, t] = rect, w = r - x, h = t - y;
      const fields = {
        Type: 'Annot', Subtype: subtype, Rect: rect, F: 4, Border: [0, 0, 0],
        NM: PDFString.of(id)
      };
      if (subtype === 'Link') fields.BS = { W: 0 };
      if (subtype === 'Widget') Object.assign(fields, {
        FT: 'Btn', Ff: 65536, T: PDFString.of('static-button'), P: p.ref
      });
      if (subtype === 'Highlight') {
        fields.QuadPoints = [x, t, r, t, x, y, r, y];
        fields.C = [1, 0.8, 0];
      }
      if (paint !== undefined) {
        const commands = typeof paint === 'object' ? paint.commands : paint + ' 0 0 ' + w + ' ' + h + ' re f';
        const stream = paint ? '% ' + id + '\nq /GS gs ' + commands + ' Q\n' : 'q Q\n';
        const resources = { ExtGState: { GS: { Type: 'ExtGState', ca: opacity, CA: opacity } } };
        if (paint.image) resources.XObject = { Seal: paint.image };
        fields.AP = { N: ctx.register(ctx.stream(stream, {
          Type: 'XObject', Subtype: 'Form', BBox: [0, 0, w, h],
          Resources: resources
        })) };
        if (owner) {
          expected.push([n, owner, id]);
          appearances.set(id, stream);
        }
      }
      const ref = ctx.register(ctx.obj(fields));
      p.node.addAnnot(ref);
      if (subtype === 'Widget') doc.catalog.set(N('AcroForm'), ctx.obj({ Fields: [ref] }));
    }
    if (n === 1) {
      add('whole-page-link', 'Link', [0, 0, 360, 450]);
      add('text-link', 'Link', [32, 367, 178, 390]);
    } else if (n === 2) {
      add('empty', 'Stamp', [0, 0, 360, 450], '');
      add('transparent', 'Stamp', [8, 8, 350, 440], '0 1 0 rg', null, 0);
    } else if (n === 3) {
      add('heading-mark', 'Stamp', [226, 370, 286, 389], '0 g', black);
      add('chart-highlight', 'Highlight', [90, 75, 198, 94], '1 0.8 0 rg', color, 0.55);
    } else if (n === 4) {
      add('chart-black', 'Stamp', [120, 98, 169, 124], '0 g', color);
      add('chart-red', 'Stamp', [172, 98, 225, 124], '1 0 0 rg', color);
      add('body-gray', 'Stamp', [75, 325, 274, 333], '0.35 g', black);
    } else if (n === 5) {
      // No coloured page content. The visible stamp alone creates the colour area.
      add('isolated-red', 'Stamp', [90, 47, 227, 130], '0.9 0 0.1 rg', color);
    } else if (n === 6) {
      // Actual ink spans both blocks. A rectangle-only cut would be unsafe.
      add('bridge', 'Stamp', [72, 94, 82, 393], '0.15 g', color);
    } else if (n === 7) {
      add('gray-only', 'Stamp', [36, 315, 121, 330], '0.2 g', black);
      add('widget', 'Widget', [142, 311, 186, 328], '0.55 g', black);
    } else if (n === 8) {
      // A zero-width link border is not sufficient reason to discard a real AP.
      add('link-ink', 'Link', [90, 123, 166, 156], '1 0 0 rg', color);
    } else if (n === 9) {
      // The declared footprint spans both blocks, but the painted mark does not.
      add('sparse-vector', 'Stamp', [0, 0, 360, 450], { commands: '0 g 229 365 52 22 re f' }, black);
    } else if (n === 10) {
      p.setCropBox(16, 22, 320, 396);
      p.setRotation(degrees(90));
      add('rotated-body', 'Stamp', [200, 367, 267, 383], '0 g', black);
      // Across a 4 pt gap from the image, narrower than the 6 mm guard band.
      add('rotated-color', 'Stamp', [95, 198, 171, 215], '0.05 0.7 0.3 rg', color);
    } else if (n <= 12) {
      // A full-page soft-masked image. Only a small heading patch has opacity on
      // page 11, while the seemingly coloured bitmap on page 12 is fully clear.
      const alpha = new Uint8Array(360 * 450);
      if (n === 11) {
        for (let y = 65; y < 86; y++) alpha.fill(210, 360 * y + 215, 360 * y + 292);
      }
      const imageSpec = { Type: 'XObject', Subtype: 'Image', Width: 360, Height: 450,
        ColorSpace: 'DeviceGray', BitsPerComponent: 8 };
      const mask = ctx.register(ctx.flateStream(alpha, imageSpec));
      const pixels = new Uint8Array(alpha.length * 3);
      if (n === 12) for (let i = 0; i < pixels.length; i += 3) pixels[i] = 255;
      const seal = ctx.register(ctx.flateStream(pixels, { ...imageSpec, ColorSpace: 'DeviceRGB', SMask: mask }));
      add(n === 11 ? 'sparse-bitmap' : 'clear-bitmap', 'Stamp', [0, 0, 360, 450],
        { commands: '360 0 0 450 0 0 cm /Seal Do', image: seal }, n === 11 ? black : null);
    } else if (n === 13 || n === 14) {
      // Colour comes only from native borders with no saved appearance.
      p.node.addAnnot(ctx.register(ctx.obj({ Type: 'Annot', F: 4, Subtype: 'Link',
        Rect: [71, 49, 211, 122], C: [1, 0, 0], ...(n === 13 ? { BS: { W: 2, S: 'U' } } : {}) })));
      p.node.addAnnot(ctx.register(ctx.obj({ Type: 'Annot', F: 4, Subtype: 'Link',
        Rect: [44, 342, 245, 352], Border: [0, 0, 1], C: [0, 0, 0] })));
    } else if (n === 15) {
      // Both renderers regenerate this full-page highlight from /QuadPoints,
      // despite its empty saved stream. It really does cover both blocks.
      const ap = ctx.register(ctx.stream('q Q\n', { Type: 'XObject', Subtype: 'Form',
        BBox: [0, 0, 360, 450], Resources: {} }));
      p.node.addAnnot(ctx.register(ctx.obj({ Type: 'Annot', F: 4, Subtype: 'Highlight',
        Rect: [0, 0, 360, 450], C: [1, 0.8, 0], QuadPoints: [0, 450, 360, 450, 0, 0, 360, 0], AP: { N: ap } })));
    } else {
      // A direct dictionary has no stable object id. Its original /Rect differs
      // from the icon bounds calculated by the reader.
      p.node.addAnnot(ctx.obj({ Type: 'Annot', F: 4, Subtype: 'Text', C: [1, 0.1, 0],
        Rect: [120, 90, 168, 124], Contents: PDFString.of('Chart note') }));
    }
  }
  return { bytes: Buffer.from(await doc.save()), expected, appearances };
}

function render(input) {
  const res = spawnSync('pdftoppm', ['-r', String(dpi), '-cropbox', '-'], { input, maxBuffer: 192 * 1024 * 1024 });
  assert.equal(res.status, 0, res.stderr.toString());
  const pages = [];
  let offset = 0;
  while (offset < res.stdout.length) {
    const match = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(res.stdout.subarray(offset, offset + 80).toString('latin1'));
    assert.ok(match, 'Invalid PPM from Poppler');
    offset += match[0].length;
    const limit = offset + 3 * Number(match[1]) * Number(match[2]);
    pages.push(res.stdout.subarray(offset, limit));
    offset = limit;
  }
  return pages;
}

async function verify(bundle, source) {
  const zip = await JSZip.loadAsync(bundle, { checkCRC32: true });
  const csv = await zip.file(/\.csv$/)[0].async('string');
  const slots = csv.trim().split(/\r?\n/).slice(1).map(line => line.split(','));
  const owners = [], layers = labels.map(() => []);
  const poppler = spawnSync('pdftoppm', ['-v']).status === 0;
  for (const file of zip.file(/\.pdf$/)) {
    const bytes = await file.async('nodebuffer');
    const doc = await PDFDocument.load(bytes);
    const raster = poppler ? render(bytes) : null;
    const step = parseInt(file.name, 10);
    doc.getPages().forEach((page, i) => {
      const row = slots.find(a => +a[0] === step && +a[4] === i + 1);
      assert.ok(row, 'Missing print slot for ' + file.name + ', page ' + (i + 1));
      const n = +row[7], printer = row[2];
      assert.ok(file.name.includes(printer));
      if (n === 10) {
        assert.equal(page.getRotation().angle, 90);
        assert.deepEqual(page.getCropBox(), { x: 16, y: 22, width: 320, height: 396 });
      }
      if (n && raster) layers[n - 1].push(raster[i]);
      const annots = page.node.Annots();
      for (let j = 0; j < (annots?.size() || 0); j++) {
        const a = annots.lookup(j), ap = a.lookup(N('AP'))?.lookup(N('N'));
        if (labels[n - 1] === split) {
          assert.ok(![1, 2, 12].includes(n), 'An invisible object survived in the split output');
          if (n === 13 || n === 14) {
            assert.equal(printer, a.lookup(N('C')).lookup(0).asNumber() ? color : black);
          }
          if (n === 16) assert.equal(printer, color);
        }
        if (!ap) continue;
        const raw = Buffer.from(ap.getContents()).toString('latin1');
        const id = /^% ([\w-]+)/.exec(raw)?.[1];
        if (!id || id === 'transparent' || id === 'clear-bitmap') continue; // Invisible objects may be omitted.
        assert.equal(raw, source.appearances.get(id), 'Altered source AP for ' + id);
        assert.equal(a.lookup(N('F')).asNumber() & 7, 4, 'AP must remain printable');
        if (id === 'widget') assert.equal(a.lookup(N('Subtype')).toString(), '/Stamp');
        owners.push([n, printer, id]);
      }
    });
  }
  console.log('Visible AP owners:', owners);
  assert.deepEqual(owners.sort(), source.expected.sort(), 'An AP was lost, duplicated or routed to the wrong printer');
  if (!poppler) return console.log('Poppler unavailable; skipped pixel comparison');
  render(source.bytes).forEach((original, i) => {
    const [a, b] = layers[i];
    assert.equal(layers[i].length, labels[i] === split ? 2 : 1);
    assert.equal(a.length, original.length);
    if (b) assert.equal(b.length, original.length);
    for (let j = 0; j < original.length; j += 3) {
      const inkA = a[j] + a[j + 1] + a[j + 2] < 765;
      const inkB = b && b[j] + b[j + 1] + b[j + 2] < 765;
      const combined = inkB ? b : a;
      if ((inkA && inkB) || combined[j] !== original[j] ||
          combined[j + 1] !== original[j + 1] || combined[j + 2] !== original[j + 2]) {
        assert.fail('Missing or overlapping ink on source page ' + (i + 1) + ', pixel ' + (j / 3));
      }
    }
  });
  console.log('Poppler reassembly exactly matches all original pages at ' + dpi + ' dpi.');
}

async function run() {
  const source = await fixture();
  const browser = await chromium.launch({ headless: true, channel: process.env.BROWSER || 'chrome' });
  try {
    const page = await browser.newPage({ offline: true, acceptDownloads: true });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(pathToFileURL(path.resolve(process.argv[2] || path.join(__dirname, '../docs/index.html'))).href);
    await page.click('#mode label:first-child span');
    if (process.env.HIRES) {
      await page.click('.adv summary');
      await page.selectOption('#dpi', '300');
    }
    await page.setInputFiles('#pdf', { name: 'annotations.pdf', mimeType: 'application/pdf', buffer: source.bytes });
    await page.waitForSelector('#review:visible, #warning:visible');
    assert.equal(await page.innerText('#warning'), '');
    await page.click('[data-page="1"]');
    assert.match(await page.innerText('.viewer'), /已忽略 2 个无打印痕迹的批注或链接/);
    await page.click('#applyPage');
    await page.click('[data-page="4"]');
    assert.match(await page.innerText('.viewer'), /可见批注 3（黑白 1，彩色 2）/);
    await page.click('#applyPage');
    const actual = await page.locator('#grid .chip').allTextContents();
    while (await page.isEnabled('#next')) {
      await page.click('#next');
      actual.push(...await page.locator('#grid .chip').allTextContents());
    }
    console.log('Classifications:', actual);
    const [download] = await Promise.all([
      Promise.race([
        page.waitForEvent('download'),
        page.waitForSelector('#warning:visible').then(async () => assert.fail(await page.innerText('#warning')))
      ]),
      page.click('#exportAll')
    ]);
    await verify(fs.readFileSync(await download.path()), source);
    assert.deepEqual(actual, labels, 'Wrong classification for annotated pages');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
}
run().catch(err => { console.error(err); process.exitCode = 1; });
