/* Display-space analysis only. The raster never becomes a printed page. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PrintRegions = api;
})(globalThis, function () {
  'use strict';

  const defaults = Object.freeze({ gapMm: 6, chroma: 10, split: true, maxRects: 16 });
  const clamp = (n, high) => Math.min(high, Math.max(0, n));

  // Round outwards once. Both protection and ownership use these same pixel
  // bounds, so a fractional overlap can never turn into an apparent white gap.
  function pixelBounds({ x, y, w, h }, width, height) {
    return {
      x0: clamp(Math.floor(x * width), width),
      y0: clamp(Math.floor(y * height), height),
      x1: clamp(Math.ceil((x + w) * width), width),
      y1: clamp(Math.ceil((y + h) * height), height)
    };
  }

  // Only the presence of ink is approximated by tiles. Each occupied tile retains
  // its exact outer pixel bounds. The approximation can join ink, never erase it.
  function analyze({ data, width, height, widthPt, heightPt, channels }, options = {}) {
    const { gapMm, chroma, split, maxRects } = { ...defaults, ...options };
    if (![width, height].every(v => Number.isSafeInteger(v) && v > 0) ||
        ![widthPt, heightPt, gapMm].every(v => Number.isFinite(v) && v > 0) ||
        !Number.isFinite(chroma) || chroma < 1 || chroma > 255 ||
        !Number.isInteger(maxRects) || maxRects < 1 || maxRects > 128) {
      throw new RangeError('Invalid page dimensions or separation options');
    }
    channels = channels ?? data.length / (width * height);
    if ((channels !== 3 && channels !== 4) || data.length !== width * height * channels ||
        data.BYTES_PER_ELEMENT !== 1) {
      throw new TypeError('Expected a packed RGB or RGBA byte raster');
    }

    const gapPx = (px, pt) => Math.ceil(gapMm * px * 72 / (pt * 25.4) - 1e-7);
    const gx = gapPx(width, widthPt), gy = gapPx(height, heightPt);
    const enoughResolution = Math.min(gx, gy) >= 4;
    const partition = split && enoughResolution;
    let tw = partition ? Math.min(width, Math.floor(gx / 2)) : width;
    let th = partition ? Math.min(height, Math.floor(gy / 2)) : height;
    // Bound scratch memory even for posters, extreme aspect ratios and scans.
    while (Math.ceil(width / tw) * Math.ceil(height / th) > 384000) {
      tw *= 2;
      th *= 2;
    }
    const cols = Math.ceil(width / tw), rows = Math.ceil(height / th);
    const n = cols * rows;
    const left = new Uint32Array(n), right = new Uint32Array(n);
    const top = new Uint32Array(n), bottom = new Uint32Array(n);
    const counts = new Uint32Array(n), seed = new Uint8Array(n);
    let inkPixels = 0, colorPixels = 0, maxChroma = 0;

    for (let by = 0, id = 0; by < height; by += th) {
      const ey = Math.min(by + th, height);
      for (let bx = 0; bx < width; bx += tw, id++) {
        const ex = Math.min(bx + tw, width);
        let l = ex, r = 0, t = ey, b = 0, count = 0, colored = 0;
        for (let y = by; y < ey; y++) {
          let p = (y * width + bx) * channels;
          for (let x = bx; x < ex; x++, p += channels) {
            let red = data[p], green = data[p + 1], blue = data[p + 2];
            if (red + green + blue === 765) continue;
            if (channels === 4 && data[p + 3] !== 255) {
              const a = data[p + 3] / 255;
              red = 255 - Math.round((255 - red) * a);
              green = 255 - Math.round((255 - green) * a);
              blue = 255 - Math.round((255 - blue) * a);
              if (red + green + blue === 765) continue;
            }
            const delta = Math.max(red, green, blue) - Math.min(red, green, blue);
            if (delta >= chroma) colored++;
            if (delta > maxChroma) maxChroma = delta;
            // Even 254/254/254 blocks a cut. Chroma only controls classification.
            count++;
            if (x < l) l = x;
            if (x >= r) r = x + 1;
            if (y < t) t = y;
            b = y + 1;
          }
        }
        if (count) {
          left[id] = l; right[id] = r; top[id] = t; bottom[id] = b;
          counts[id] = count;
          if (colored) seed[id] = 1;
          inkPixels += count;
          colorPixels += colored;
        }
      }
    }

    // Viewer-generated borders and icons may have no PDF.js canvas operators.
    // Count one marker per such object for classification. protect() below
    // binds its entire area to the same owner, without painting fake pixels.
    if (Array.isArray(options.annotations)) for (const a of options.annotations) {
      if (!a?.visible || !a.box || !Number.isFinite(a.nativeChroma)) continue;
      const { x0, y0, x1, y1 } = pixelBounds(a.box, width, height);
      if (!(x0 < x1 && y0 < y1)) continue;
      const k = Math.floor(y0 / th) * cols + Math.floor(x0 / tw);
      maxChroma = Math.max(maxChroma, a.nativeChroma);
      counts[k]++;
      inkPixels++;
      if (a.nativeChroma >= chroma) { seed[k] = 1; colorPixels++; }
    }

    function result(kind, reason, rects = [], monoInkPixels = 0) {
      return { kind, reason, rects, monoInkPixels, inkPixels, colorPixels, maxChroma };
    }
    if (!inkPixels) return result('blank', 'empty');
    if (!colorPixels) return result('mono', 'achromatic', [], inkPixels);
    if (!split) return result('color', 'disabled');
    if (!enoughResolution) return result('color', 'resolution');
    if (colorPixels === inkPixels) return result('color', 'no-gap');

    // A known PDF image or drawing can be protected as one indivisible object,
    // including any white internal gutters. Virtual ink is never counted as print.
    let budget = 12000000;
    function protect({ x0, y0, x1, y1 }) {
      if (x1 <= x0 || y1 <= y0) return true;
      for (let j = Math.floor(y0 / th); j * th < y1; j++) {
        for (let i = Math.floor(x0 / tw); i * tw < x1; i++) {
          if (--budget < 0) return false;
          const k = j * cols + i;
          left[k] = Math.min(right[k] ? left[k] : width, Math.max(i * tw, x0));
          top[k] = Math.min(right[k] ? top[k] : height, Math.max(j * th, y0));
          right[k] = Math.max(right[k], Math.min((i + 1) * tw, x1));
          bottom[k] = Math.max(bottom[k], Math.min((j + 1) * th, y1));
        }
      }
      return true;
    }
    for (const rect of options.protectedRects || []) {
      const { x, y, w, h } = rect;
      if (![x, y, w, h].every(Number.isFinite) || w < 0 || h < 0) {
        throw new RangeError('Invalid protected rectangle');
      }
      if (w && h && !protect(pixelBounds(rect, width, height))) return result('color', 'complex');
    }

    // A PDF annotation paints independently of page-content clipping. Keep its
    // entire measured appearance together, including white space between marks.
    // Its raw PDF /Rect may cover unrelated content (especially for links).
    const annotations = options.annotations ?? [], areas = [];
    if (!Array.isArray(annotations)) return result('color', 'annots');
    for (const a of annotations) {
      if (a?.visible === false) {
        areas.push(null);
        continue;
      }
      if (a?.visible !== true || !a.box) return result('color', 'annots');
      const { x, y, w, h } = a.box;
      const eps = 1e-10;
      if (![x,y,w,h].every(Number.isFinite) || w <= 0 || h <= 0 ||
          x < -eps || y < -eps || x + w > 1 + eps || y + h > 1 + eps) {
        return result('color', 'annots');
      }
      const area = pixelBounds(a.box, width, height);
      if (area.x1 <= area.x0 || area.y1 <= area.y0) return result('color', 'annots');
      if (!protect(area)) return result('color', 'complex');
      areas.push(area);
    }

    // Grow each chromatic seed to a whole rectangular block. If any ink comes
    // within the requested white moat on BOTH axes, include all of that tile.
    // Repeat after expansion, so labels, chart borders and annotations stay with
    // the figure even when they are achromatic. No guillotine-cut assumption.
    const boxes = [];
    for (let s = 0; s < n; s++) {
      if (!seed[s]) continue;
      let l = left[s], t = top[s], r = right[s], b = bottom[s];
      let inside;
      for (;;) {
        const l0 = l, t0 = t, r0 = r, b0 = b;
        for (let u = boxes.length - 1; u >= 0; u--) {
          const q = boxes[u];
          const ox = Math.min(r, q.r) - Math.max(l, q.l);
          const oy = Math.min(b, q.b) - Math.max(t, q.t);
          // Join aligned, nearby color patches into one block (e.g. a bar chart).
          if ((ox > -gx && oy > -gy) ||
              (ox >= Math.min(r - l, q.r - q.l) / 2 && oy > -2 * gy) ||
              (oy >= Math.min(b - t, q.b - q.t) / 2 && ox > -2 * gx)) {
            l = Math.min(l, q.l); t = Math.min(t, q.t);
            r = Math.max(r, q.r); b = Math.max(b, q.b);
            boxes.splice(u, 1);
          }
        }
        const i0 = Math.max(0, Math.floor((l - gx) / tw));
        const i1 = Math.min(cols, Math.ceil((r + gx) / tw));
        const j0 = Math.max(0, Math.floor((t - gy) / th));
        const j1 = Math.min(rows, Math.ceil((b + gy) / th));
        budget -= (i1 - i0) * (j1 - j0);
        if (budget < 0) return result('color', 'complex');
        inside = 0;
        for (let j = j0; j < j1; j++) {
          const end = j * cols + i1;
          for (let k = j * cols + i0; k < end; k++) {
            if (!right[k] || right[k] + gx <= l || left[k] >= r + gx ||
                bottom[k] + gy <= t || top[k] >= b + gy) continue;
            l = Math.min(l, left[k]); t = Math.min(t, top[k]);
            r = Math.max(r, right[k]); b = Math.max(b, bottom[k]);
            seed[k] = 0;
            inside += counts[k];
          }
        }
        // On the fixed-point pass all tiles outside this rectangle are at
        // least one full gap away on at least one axis. Only this pass counts.
        if (l === l0 && t === t0 && r === r0 && b === b0) break;
      }
      boxes.push({ l, t, r, b, inside });
      if (boxes.length > maxRects) return result('color', 'complex');
    }
    const mono = inkPixels - boxes.reduce((sum, q) => sum + q.inside, 0);
    if (mono <= 0 || !boxes.length) return result('color', 'no-gap');
    const rects = boxes.map(({ l, t, r, b }) => {
      // Place the clipping edge in clear space. Leave a half pixel between
      // different color rectangles so even-odd clipping cannot cancel a sliver.
      const px = (gx - 0.5) / 2, py = (gy - 0.5) / 2;
      const x0 = l < gx ? 0 : l - px, y0 = t < gy ? 0 : t - py;
      const x1 = r + gx > width ? width : r + px;
      const y1 = b + gy > height ? height : b + py;
      return { x: x0 / width, y: y0 / height, w: (x1 - x0) / width, h: (y1 - y0) / height };
    });
    const out = result('split', 'isolated', rects, mono);
    if (options.annotations == null) return out;

    // Test the final unpadded block bounds. A color annotation must fit inside
    // one block; a monochrome annotation must clear every block by a full gap.
    // This is stricter than testing the center against the padded clipping path.
    out.annotations = [];
    const owners = new Map();
    for (let i = 0; i < annotations.length; i++) {
      const a = annotations[i], area = areas[i];
      let part = 'ignore';
      if (area) {
        part = 'bw';
        const { x0, y0, x1, y1 } = area;
        for (const { l, t, r, b } of boxes) {
          if (x1 + gx <= l || x0 >= r + gx || y1 + gy <= t || y0 >= b + gy) continue;
          if (part === 'color' || x0 < l || x1 > r || y0 < t || y1 > b) return result('color', 'annots');
          part = 'color';
        }
      }
      // Match export.js. Indirect references must be unique; direct objects
      // with the same signature are indistinguishable across PDF parsers.
      if (/^\d+R\d*$/.test(a.id)) {
        if (owners.has(a.id)) return result('color', 'annots');
        owners.set(a.id, part);
      } else if (a.subtype && a.rect?.length === 4) {
        const [x, y, r, t] = Array.from(a.rect);
        if (![x,y,r,t].every(Number.isFinite)) return result('color', 'annots');
        const key = a.subtype + ':' + [Math.min(x,r), Math.min(y,t), Math.max(x,r), Math.max(y,t)]
          .map(n => Math.round(n * 1e5)).join(',');
        if (owners.has(key) && owners.get(key) !== part) return result('color', 'annots');
        owners.set(key, part);
      }
      out.annotations.push({ ...a, part });
    }
    return out;
  }

  return Object.freeze({ defaults, analyze });
});
