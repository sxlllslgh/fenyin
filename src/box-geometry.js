/* All coordinates are fractions of the visible, rotated page. */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.PrintBoxes = api;
})(globalThis, function () {
    'use strict';

    const eps = 1e-10; // Match the tolerance used for PDF clipping paths.
    const clamp = (v, max = 1) => Math.max(0, Math.min(max, v));

    function draw(start, point) {
        const x = clamp(start.x), y = clamp(start.y);
        const u = clamp(point.x), v = clamp(point.y);
        return { x: Math.min(x, u), y: Math.min(y, v), w: Math.abs(u - x), h: Math.abs(v - y) };
    }

    function move({ x, y, w, h }, dx, dy) {
        return { x: clamp(x + dx, 1 - w), y: clamp(y + dy, 1 - h), w, h };
    }

    // Distances are relative to the drag start. Clamp the moving edge only,
    // even when the fixed edge leaves less room than the requested minimum.
    function resize(rect, handle, dx, dy, minW = .001, minH = .001) {
        let { x, y, w, h } = rect;
        if (handle.includes('w')) {
            const right = x + w;
            x = clamp(x + dx, right - minW);
            w = right - x;
        } else if (handle.includes('e')) {
            w = Math.min(1 - x, Math.max(minW, w + dx));
        }
        if (handle.includes('n')) {
            const bottom = y + h;
            y = clamp(y + dy, bottom - minH);
            h = bottom - y;
        } else if (handle.includes('s')) {
            h = Math.min(1 - y, Math.max(minH, h + dy));
        }
        return { x, y, w, h };
    }

    function conflicts(rects) {
        const hits = new Set();
        for (let i = 0; i < rects.length; i++) {
            const a = rects[i];
            for (let j = 0; j < i; j++) {
                const b = rects[j];
                if (Math.min(a.x + a.w, b.x + b.w) <= Math.max(a.x, b.x) + eps ||
                    Math.min(a.y + a.h, b.y + b.h) <= Math.max(a.y, b.y) + eps) continue;
                hits.add(i);
                hits.add(j);
            }
        }
        return [...hits].sort((a, b) => a - b);
    }

    function equal(a, b) {
        return a.length === b.length && a.every((q, i) =>
            ['x', 'y', 'w', 'h'].every(k => Math.abs(q[k] - b[i][k]) <= eps));
    }

    return Object.freeze({ draw, move, resize, conflicts, equal });
});
