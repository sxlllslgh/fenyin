/* PDF.js 5.6.205 print observer. No drawing instructions are filtered out.
 * Read only the clipped patch for one appearance at a time, never an extra
 * full page render per annotation. The writer uses the original PDF objects. */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.PrintAnnotations = api;
})(globalThis, function () {
    'use strict';

    function patch(rect, viewport, width, height) {
        if (!rect || rect.length !== 4 || !Array.from(rect).every(Number.isFinite)) return null;
        const [x, y, r, b] = viewport.convertToViewportRectangle(rect);
        const sx = width / viewport.width, sy = height / viewport.height;
        const left = Math.max(0, Math.floor(Math.min(x, r) * sx));
        const top = Math.max(0, Math.floor(Math.min(y, b) * sy));
        const right = Math.min(width, Math.ceil(Math.max(x, r) * sx));
        const bottom = Math.min(height, Math.ceil(Math.max(y, b) * sy));
        if (![left, top, right, bottom].every(Number.isFinite)) return null;
        return { left, top, w: right - left, h: bottom - top };
    }

    // Compare the composite on white paper. White paint which erases underlying
    // text counts as a change. Transparent pixels with arbitrary RGB do not.
    function changedBox(ctx, area, before, width, height) {
        const { left, top, w, h } = area;
        let l = w, t = h, r = 0, b = 0;
        const rows = Math.max(1, Math.floor(262144 / w));
        for (let y = 0; y < h; y += rows) {
            const after = ctx.getImageData(left, top + y, w, Math.min(rows, h - y)).data;
            const old = new Uint32Array(before.buffer, before.byteOffset + y * w * 4, after.length / 4);
            const now = new Uint32Array(after.buffer, after.byteOffset, after.length / 4);
            for (let i = 0; i < now.length; i++) {
                if (old[i] === now[i]) continue;
                const p = i * 4, q = y * w * 4 + p;
                if (after[p+3] !== 255 || before[q+3] !== 255) {
                    let different = false;
                    for (let k = 0; k < 3; k++) {
                        if ((255 - after[p+k]) * after[p+3] !== (255 - before[q+k]) * before[q+3]) {
                            different = true;
                            break;
                        }
                    }
                    if (!different) continue;
                }
                const x = i % w, row = y + Math.floor(i / w);
                l = Math.min(l, x); r = Math.max(r, x + 1);
                t = Math.min(t, row); b = Math.max(b, row + 1);
            }
        }
        if (!r) return null;
        return { x: (left + l) / width, y: (top + t) / height, w: (r - l) / width, h: (b - t) / height };
    }

    // Some print engines generate a border or a standard icon even without
    // a saved AP. Account for it only if no appearance operators ran. Never
    // synthesize a replacement image or alter the PDF in the writer.
    function nativeMark(item, row, viewport, width, height) {
        const { subtype, borderStyle: style = {}, color, rect } = item;
        if (!rect || !(rect[2] > rect[0] && rect[3] > rect[1]) || style.transparent) return;
        let bounds = rect, delta;
        if (['Link', 'Square', 'Circle'].includes(subtype)) {
            const line = style.printWidth ?? style.width;
            if (!(line > 0) || !color) return;
            const [x, y, r, t] = rect, pad = line / 2;
            bounds = [x - pad, y - pad, r + pad, (style.underline && subtype === 'Link' ? y : t) + pad];
            delta = Math.max(...color) - Math.min(...color);
        } else if (['Text', 'Stamp', 'FileAttachment', 'Sound'].includes(subtype) && item.name !== 'NoIcon') {
            // Standard viewer icons have implementation-dependent colours.
            delta = 255;
        } else return;
        const area = patch(bounds, viewport, width, height);
        if (!area || area.w <= 0 || area.h <= 0) return;
        row.box = { x: area.left / width, y: area.top / height, w: area.w / width, h: area.h / height };
        row.visible = true;
        row.nativeChroma = delta;
    }

    function observe(items, viewport, canvas, ops) {
        const { width, height } = canvas;
        const byId = new Map(), results = [], measured = new Set();
        let pending = null, active = null, failed = false;
        for (const item of items) {
            const { id, subtype } = item;
            const row = { id, rect: item.borderStyle?.sourceRect || item.rect, subtype, visible: false, box: null };
            if (byId.has(id)) failed = true;
            byId.set(id, row);
            results.push(row);
        }

        function start(gfx) {
            const [id, rect] = pending;
            pending = null;
            const row = byId.get(id);
            const area = patch(rect, viewport, width, height);
            if (!row || !area || gfx.ctx.canvas !== canvas) {
                failed = true;
                return;
            }
            measured.add(id);
            const { left, top, w, h } = area;
            const before = w > 0 && h > 0 ? gfx.ctx.getImageData(left, top, w, h).data : null;
            const tracker = gfx.imagesTracker;
            active = { row, area, before, ctx: gfx.ctx, tracker };
            // AP bitmaps belong to their measured annotation. Recording their
            // declared extents a second time would block empty transparent APs.
            if (tracker) gfx.imagesTracker = { record() {}, take: () => tracker.take() };
        }
        function end(gfx) {
            if (!active) { failed = true; return; }
            const { row, area, before, ctx, tracker } = active;
            gfx.imagesTracker = tracker;
            active = null;
            if (ctx !== gfx.ctx) { failed = true; return; }
            row.box = before && changedBox(ctx, area, before, width, height);
            row.visible = !!row.box;
        }

        // beginAnnotation restores any transparency buffer onto the page canvas.
        // Snapshot immediately AFTER it, before the first appearance operator.
        // The pinned renderer exposes the streaming list on InternalRenderTask.
        function filter(task, index) {
            const internal = task?._internalRenderTask;
            const list = internal?.operatorList, gfx = internal?.gfx;
            if (!list || !gfx) { failed = true; return true; }
            if (pending) start(gfx);
            const op = list.fnArray[index];
            if (op === ops.beginAnnotation) pending = list.argsArray[index];
            if (op === ops.endAnnotation) end(gfx);
            return true;
        }

        function finish() {
            for (const [index, item] of items.entries()) {
                if (measured.has(item.id)) continue;
                if (item.hasAppearance) failed = true;
                else nativeMark(item, results[index], viewport, width, height);
            }
            return { annotations: results, uncertain: !!(failed || pending || active) };
        }
        return { filter, finish };
    }
    return Object.freeze({ observe });
});
