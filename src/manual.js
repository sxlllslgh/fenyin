/* Validate user-drawn print masks in display space. The raster is read-only.
 * The original, unrounded rectangles are passed to the vector PDF writer. */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.PrintManual = api;
})(globalThis, function () {
    'use strict';

    const eps = 1e-10;
    const clamp = n => Math.min(1, Math.max(0, n));
    const fail = error => ({ ok: false, error });
    function bounds(rect, crop = false) {
        if (!rect) return null;
        const { x, y, w, h } = rect;
        if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return null;
        if (!crop && (x < -eps || y < -eps || x + w > 1 + eps || y + h > 1 + eps)) return null;
        const l = clamp(x), t = clamp(y), r = clamp(x + w), b = clamp(y + h);
        return l < r && t < b ? { l, t, r, b } : null;
    }
    const overlaps = (a, b) => a.l < b.r - eps && b.l < a.r - eps && a.t < b.b - eps && b.t < a.b - eps;
    function owner(area, boxes) {
        for (const box of boxes) {
            if (area.l >= box.l - eps && area.r <= box.r + eps &&
                area.t >= box.t - eps && area.b <= box.b + eps) return 'color';
            if (overlaps(area, box)) return null;
        }
        return 'bw';
    }

    // Keep export.js's matching rules for direct dictionaries. The PDF renderer
    // and the writer do not necessarily enumerate annotations in the same order.
    function route(items, boxes, result, chroma) {
        const ids = new Set(), direct = new Map();
        const unknown = '无法确认批注的打印范围或归属，请改用整页打印。';
        if (!Array.isArray(items)) return unknown;
        for (const a of items) {
            if (typeof a?.visible !== 'boolean') return unknown;
            let part = 'ignore';
            if (a.visible) {
                const area = bounds(a.box);
                if (!area) return unknown;
                part = owner(area, boxes);
                if (!part) return '框线穿过可见批注，请调整套印框，完整包含或避开该批注。';
                if (part === 'color') result.insideInk = true;
                else {
                    result.outsideInk = true;
                    if (a.nativeChroma >= chroma) result.outsideColor = true;
                }
            }
            if (a.id != null) {
                if (ids.has(a.id)) return unknown;
                ids.add(a.id);
            }
            if (!/^\d+R\d*$/.test(a.id)) {
                if (!a.subtype || a.rect?.length !== 4) return unknown;
                const [x, y, r, t] = a.rect;
                if (![x, y, r, t].every(Number.isFinite)) return unknown;
                const key = a.subtype + ':' + [Math.min(x, r), Math.min(y, t), Math.max(x, r), Math.max(y, t)]
                    .map(n => Math.round(n * 1e5)).join(',');
                if (direct.has(key) && direct.get(key) !== part) return unknown;
                direct.set(key, part);
            }
            result.annotations.push({ ...a, part });
        }
        return null;
    }

    // Native viewer icons and link borders can be absent from the page raster.
    // Sweep the measured area of these objects as virtual ink on the owning pass.
    function nativeEvents(items, width, height) {
        const events = new Map();
        function add(y, l, r, color, delta) {
            if (!events.has(y)) events.set(y, []);
            events.get(y).push({ l, r, color, delta });
        }
        for (const a of items) {
            if (!a.visible || !Number.isFinite(a.nativeChroma)) continue;
            const { l, t, r, b } = bounds(a.box);
            const left = Math.floor(l * width + eps), right = Math.ceil(r * width - eps);
            const color = a.part === 'color';
            add(Math.floor(t * height + eps), left, right, color, 1);
            add(Math.ceil(b * height - eps), left, right, color, -1);
        }
        return events;
    }

    // A pair of difference-array updates represents the exact fractional
    // coverage of one horizontal span. Adjacent boxes sharing a side add up
    // to full coverage, even if the common side falls inside a pixel.
    function edge(diff, x, amount) {
        const i = Math.floor(x), tail = (x - i) * amount;
        diff[i] += amount - tail;
        diff[i + 1] += tail;
    }

    function validate(raster, rects, opts = {}) {
        const { data, width, height, widthPt, heightPt } = raster;
        const { gapMm = 6, chroma = 10, annotations = [], protectedRects = [] } = opts;
        const channels = raster.channels ?? data?.length / (width * height);
        if (![width, height].every(v => Number.isSafeInteger(v) && v > 0) ||
            ![widthPt, heightPt, gapMm].every(v => Number.isFinite(v) && v > 0) ||
            !Number.isFinite(chroma) || chroma < 1 || chroma > 255 ||
            ![3, 4].includes(channels) || data?.length !== width * height * channels ||
            data.BYTES_PER_ELEMENT !== 1) return fail('页面分析数据无效，请重新识别。');
        if (!Array.isArray(rects) || !rects.length) return fail('请先添加套印框。');

        const boxes = [];
        for (const rect of rects) {
            const box = bounds(rect);
            if (!box) return fail('套印框必须有宽度和高度，且不能超出页面。');
            if (boxes.some(other => overlaps(box, other))) return fail('套印框不能重叠，请调整位置或大小。');
            boxes.push(box);
        }
        const result = { ok: true, annotations: [], insideInk: false, outsideInk: false, outsideColor: false };
        const error = route(annotations, boxes, result, chroma);
        if (error) return fail(error);
        for (const rect of protectedRects) {
            const area = bounds(rect, true);
            if (area && !owner(area, boxes)) {
                result.warning = '套印框穿过位图范围，请放大检查分界处的留白。';
                break;
            }
        }

        const spans = boxes.map(q => ({ l: q.l * width, r: q.r * width, t: q.t * height, b: q.b * height }));
        const gap = (px, pt) => Math.max(1, Math.min(px, Math.ceil(gapMm * px * 72 / (pt * 25.4) - 1e-7)));
        const gx = gap(width, widthPt), gy = gap(height, heightPt);
        const mask = new Float64Array(width + 2);
        const lastIn = new Int32Array(width), lastOut = new Int32Array(width);
        const events = nativeEvents(result.annotations, width, height);
        const nativeIn = new Int32Array(width + 1), nativeOut = new Int32Array(width + 1);
        let cut = false, close = false;
        for (let y = 0; y < height; y++) {
            mask.fill(0);
            for (const q of spans) {
                const weight = Math.min(y + 1, q.b) - Math.max(y, q.t);
                if (weight <= 0) continue;
                edge(mask, q.l, weight);
                edge(mask, q.r, -weight);
            }
            for (const event of events.get(y) || []) {
                const target = event.color ? nativeIn : nativeOut;
                target[event.l] += event.delta;
                target[event.r] -= event.delta;
            }
            let coverage = 0, inMark = 0, outMark = 0;
            let nearIn = -gx - 1, nearOut = -gx - 1;
            const first = Math.max(1, y + 1 - gy);
            for (let x = 0, p = y * width * channels; x < width; x++, p += channels) {
                coverage += mask[x];
                inMark += nativeIn[x];
                outMark += nativeOut[x];
                if (inMark) lastIn[x] = y + 1;
                if (outMark) lastOut[x] = y + 1;
                let r = data[p], g = data[p + 1], b = data[p + 2];
                if (r + g + b !== 765 && channels === 4 && data[p + 3] !== 255) {
                    const a = data[p + 3] / 255;
                    r = 255 - Math.round((255 - r) * a);
                    g = 255 - Math.round((255 - g) * a);
                    b = 255 - Math.round((255 - b) * a);
                }
                if (r + g + b !== 765) {
                    if (coverage >= 1 - 1e-7) {
                        lastIn[x] = y + 1;
                        result.insideInk = true;
                    } else if (coverage <= 1e-7) {
                        lastOut[x] = y + 1;
                        result.outsideInk = true;
                        if (Math.max(r, g, b) - Math.min(r, g, b) >= chroma) result.outsideColor = true;
                    } else cut = true;
                }
                // An inclusive gx by gy window containing both owners proves
                // a violation. Keep the latest occupied row per column and the
                // rightmost active column per owner. Only O(width) scratch space.
                if (lastIn[x] >= first) nearIn = x;
                if (lastOut[x] >= first) nearOut = x;
                if (nearIn >= x - gx && nearOut >= x - gx) close = true;
            }
        }
        if (cut || close) {
            result.ok = false;
            result.unsafe = true;
            result.error = cut ? '套印框边缘穿过印迹，请将框线移到留白处。' :
                '两遍印迹间的留白不足 ' + gapMm + ' mm，请将相邻内容放在同一侧。';
        }
        return result;
    }
    return Object.freeze({ validate });
});
