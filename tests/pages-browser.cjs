'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const { chromium } = require('playwright');
const { PDFDocument } = require('pdf-lib');
const JSZip = require('jszip');

async function test() {
  const html = fs.readFileSync(process.argv[2] || path.resolve(__dirname, '../docs/index.html'));
  const prefix = '/different-repo-name/';
  const errors = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === prefix) {
      return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
    }
    if (req.method === 'GET' && req.url === '/favicon.ico') return res.writeHead(204).end();
    errors.push(req.method + ' ' + req.url);
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let browser;
  try {
    const url = 'http://127.0.0.1:' + server.address().port + prefix;
    const channel = process.env.BROWSER || (fs.existsSync(chromium.executablePath()) ? undefined : 'chrome');
    browser = await chromium.launch({ channel, headless: true });
    const ctx = await browser.newContext({ acceptDownloads: true, serviceWorkers: 'block' });
    ctx.on('weberror', e => errors.push(e.error().message));
    ctx.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 250)); });
    let virtual = false;
    await ctx.route(/^https?:/, route => {
      const r = route.request();
      if (r.method() === 'GET' && r.url() === url && r.isNavigationRequest()) {
        return virtual ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }) : route.continue();
      }
      errors.push('Unexpected network request: ' + r.method() + ' ' + r.url());
      return route.abort();
    });
    await ctx.routeWebSocket(/.*/, ws => { errors.push('Unexpected WebSocket'); ws.close(); });
    let page = await ctx.newPage();
    let response;
    try { response = await page.goto(url); }
    catch (err) {
      if (!err.message.includes('ERR_NETWORK_ACCESS_DENIED')) throw err;
      // Some sandboxes also disable loopback. Keep the identical HTTP origin
      // and path by supplying only the initial response through Playwright.
      console.log('Loopback denied. Serving the project document via Playwright route.fulfill.');
      virtual = true;
      await page.close();
      page = await ctx.newPage();
      response = await page.goto(url);
    }
    assert.equal(response.status(), 200);
    const ready = async () => {
      await page.waitForSelector('#review:visible, #warning:visible');
      assert.equal(await page.innerText('#warning'), '');
    };
    await page.click('#demo');
    await ready();
    assert.deepEqual(await page.locator('#grid .chip').allTextContents(),
      ['彩色', '黑白', '套印', '彩色', '黑白', '套印', '黑白', '空白']);
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#exportAll')]);
    const zip = await JSZip.loadAsync(fs.readFileSync(await download.path()), { checkCRC32: true });
    const files = zip.file(/\.pdf$/i);
    assert.equal(files.length, 3);
    assert.equal(zip.file(/\.csv$/i).length, 1);
    assert.equal(zip.file(/\.txt$/i).length, 1);
    const pdfs = await Promise.all(files.map(f => f.async('nodebuffer')));
    const docs = await Promise.all(pdfs.map(bytes => PDFDocument.load(bytes)));
    assert.equal(docs.reduce((n, doc) => n + doc.getPageCount(), 0), 16);
    // Exercise the actual file-input path as well as the built-in demo.
    await page.click('#remove');
    await page.setInputFiles('#pdf', { name: 'local.pdf', mimeType: 'application/pdf', buffer: pdfs[0] });
    await ready();
    assert.equal(await page.locator('#grid .chip').count(), docs[0].getPageCount());
    await ctx.setOffline(true);
    const [offline] = await Promise.all([page.waitForEvent('download'), page.click('#offline')]);
    assert.equal(offline.suggestedFilename(), 'FenYin.html');
    assert.ok(fs.readFileSync(await offline.path()).equals(html));
    assert.deepEqual(errors, []);
    console.log('Pages OK: project subpath, preview, ZIP, local PDF import, offline copy and no extra requests.');
  } finally {
    try { await browser?.close(); } finally { server.close(); server.closeAllConnections(); }
  }
}
test().catch(e => { console.error(e); process.exitCode = 1; });
