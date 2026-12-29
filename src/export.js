/* Printing derivatives only. Use inside a dedicated Worker, after pdf-lib 1.17.1.
 * The source document stays immutable. Clipping controls printing, NOT redaction. */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory(require('pdf-lib'));
  else root.PrintExport = factory(root.PDFLib);
})(globalThis, function (lib) {
  'use strict';
  const {
    PDFDocument, PDFName, PDFNumber, PDFArray, PDFDict, PDFRef, PDFRawStream,
    PDFPageLeaf, PDFPageTree, PDFCatalog, PDFInvalidObject, PDFNull
  } = lib;
  const N = PDFName.of;
  const geometry = ['MediaBox', 'CropBox', 'Rotate', 'BleedBox', 'TrimBox', 'ArtBox', 'UserUnit'];
  const inherited = new Set(['MediaBox', 'CropBox', 'Rotate', 'Resources']);

  // One mapping per output PDF. Preserve references shared across pages. Unlike
  // copyPages, this keeps the raw stream bytes read-only, without an extra copy,
  // and does not walk back from annotations to the source's entire page tree.
  function mapper(src, dst) {
    const refs = new Map();
    function copy(obj) {
      if (obj instanceof PDFRef) {
        if (refs.has(obj)) return refs.get(obj);
        const value = src.lookup(obj);
        if (value == null || value instanceof PDFPageLeaf || value instanceof PDFPageTree ||
            value instanceof PDFCatalog) return PDFNull;
        const ref = dst.nextRef();
        refs.set(obj, ref);
        dst.assign(ref, copy(value));
        return ref;
      }
      if (obj instanceof PDFRawStream) {
        const dict = dst.obj({});
        for (const [k, v] of obj.dict.entries()) {
          if (k !== N('Length')) dict.set(k, copy(v)); // writer supplies exact length
        }
        return PDFRawStream.of(dict, obj.getContents());
      }
      if (obj instanceof PDFDict) {
        const out = dst.obj({});
        for (const [k, v] of obj.entries()) out.set(k, copy(v));
        return out;
      }
      if (obj instanceof PDFArray) return dst.obj(obj.asArray().map(copy));
      if (obj instanceof PDFInvalidObject) throw new Error('源文件含无法解析的打印资源。');
      return obj; // immutable scalar
    }
    return copy;
  }

  function bounds(box) {
    const { x, y, width: w, height: h } = box.asRectangle();
    return [Math.min(x, x+w), Math.min(y, y+h), Math.max(x, x+w), Math.max(y, y+h)];
  }

  // PDF.js uses the intersection of MediaBox and CropBox, then rotates around
  // the centre. Normalised coordinates cancel both viewport scale and UserUnit.
  function clipPath(page, rects, part) {
    if (!Array.isArray(rects) || !rects.length) throw new Error('没有有效的套印区域。');
    let [l, b, r, t] = bounds(page.MediaBox());
    const crop = page.CropBox();
    if (crop) {
      const [x0,y0,x1,y1] = bounds(crop);
      l = Math.max(l, x0); b = Math.max(b, y0);
      r = Math.min(r, x1); t = Math.min(t, y1);
    }
    const W = r-l, H = t-b;
    if (!(W > 0 && H > 0)) throw new Error('页面裁切框无效。');
    const rotation = ((page.Rotate()?.asNumber() || 0) % 360 + 360) % 360;
    const point = (u, v) => {
      switch (rotation) {
        case 0:   return [l + W*u, t - H*v];
        case 90:  return [l + W*v, b + H*u];
        case 180: return [r - W*u, b + H*v];
        case 270: return [r - W*v, t - H*u];
        default: throw new Error('旋转角度不是 90° 的整数倍。');
      }
    };
    const re = (...nums) => nums.map(n => PDFNumber.of(n).toString()).join(' ') + ' re\n';
    let s = 'q\n' + (part === 'bw' ? re(l,b,W,H) : '');
    const eps = 1e-10;
    for (let i = 0; i < rects.length; i++) {
      const {x, y, w, h} = rects[i];
      if (![x,y,w,h].every(Number.isFinite) || x < -eps || y < -eps || w <= 0 || h <= 0 ||
          x+w > 1+eps || y+h > 1+eps) throw new Error('套印区域超出页面范围。');
      for (let j = 0; j < i; j++) {
        const a = rects[j];
        if (x < a.x+a.w-eps && x+w > a.x+eps && y < a.y+a.h-eps && y+h > a.y+eps)
          throw new Error('检测到套印区域相交，请改用整页彩色。');
      }
      const [x0,y0] = point(x, y), [x1,y1] = point(x+w, y+h);
      s += re(Math.min(x0,x1), Math.min(y0,y1), Math.abs(x0-x1), Math.abs(y0-y1));
    }
    // Identical disjoint rectangles on both passes. The enclosing page rectangle
    // reverses the even-odd rule for the monochrome pass, leaving exact holes.
    return s + 'W* n\n';
  }

  function copyAnnotations(page, target, copy, split) {
    const anns = page.Annots();
    if (!anns?.size()) return;
    const ctx = target.context;
    const out = ctx.obj([]);
    for (let i = 0; i < anns.size(); i++) {
      const a = anns.lookup(i);
      if (!(a instanceof PDFDict)) continue;
      const flags = a.lookup(N('F'))?.asNumber() || 0;
      if (!(flags & 4) || (flags & 3)) continue; // print bit, neither hidden nor invisible
      const type = a.lookup(N('Subtype'));
      if (type === N('Popup')) continue;
      const rect = a.lookup(N('Rect'))?.asRectangle();
      if (!rect?.width || !rect.height) continue;
      if (split) throw new Error('有可打印批注或表单，请改用整页打印。');
      // Widgets without a saved appearance need a form engine. Never guess a
      // font or substitute the widget's plain-text value. Printed copies retain
      // the normal appearance as a non-interactive stamp, not a signed form.
      const widget = type === N('Widget');
      const d = ctx.obj({});
      if (widget) {
        let normal = a.lookup(N('AP'))?.get(N('N'));
        const appearances = page.context.lookup(normal);
        if (appearances instanceof PDFDict) {
          const state = a.lookup(N('AS'));
          normal = state && appearances.get(state);
        }
        if (!(page.context.lookup(normal) instanceof PDFRawStream))
          throw new Error('表单缺少可直接打印的静态外观。请先另存为含完整外观的 PDF。');
        d.set(N('Subtype'), N('Stamp'));
        d.set(N('AP'), ctx.obj({N: copy(normal)}));
      }
      for (const [key, value] of a.entries()) {
        if (widget && !['Type','Rect','F','OC','CA'].includes(key.decodeText())) continue;
        if (['P','Parent','Popup','Kids','IRT','A','AA','PA','Dest','JS','FS','StructParent'].includes(key.decodeText())) continue;
        d.set(key, copy(value));
      }
      out.push(ctx.register(d));
    }
    if (out.size()) target.set(N('Annots'), out);
  }

  async function open(bytes) {
    let src;
    try {
      src = await PDFDocument.load(bytes, { updateMetadata:false, parseSpeed:1500 });
    } catch (err) {
      if (/encrypt|password/i.test(String(err))) throw new Error('请提供已解除加密的 PDF。');
      throw err;
    }
    const form = src.catalog.AcroForm();
    if (form?.has(N('XFA')) || form?.lookup(N('NeedAppearances'))?.toString() === 'true')
      throw new Error('此 PDF 需动态生成表单外观，请先另存为含静态外观的 PDF。');
    const pages = src.getPages();
    async function make(pass, infos, progress) {
      const items = pass.pages;
      if (!items?.length) throw new Error('打印任务没有页面。');
      const doc = await PDFDocument.create({ updateMetadata:false });
      const ctx = doc.context, copy = mapper(src.context, ctx);
      const tree = doc.catalog.Pages(), parent = doc.catalog.get(N('Pages'));
      for (const name of ['OCProperties', 'OutputIntents', 'Version']) {
        const val = src.catalog.get(N(name));
        if (val) doc.catalog.set(N(name), copy(val));
      }
      const duplex = !pass.duplex ? 'Simplex' : pass.binding === 'short' ? 'DuplexFlipShortEdge' :
        pass.binding === 'long' ? 'DuplexFlipLongEdge' : undefined;
      doc.catalog.set(N('ViewerPreferences'), ctx.obj({PrintScaling:'None', Duplex:duplex}));
      let suffix;
      for (let i = 0; i < items.length; i++) {
        const {page, ref, part} = items[i];
        const blank = part === 'blank';
        const index = blank ? ref : page;
        if (!Number.isInteger(index) || !pages[index-1] || !['bw','color','blank','full'].includes(part) ||
            (blank && page != null)) throw new Error('打印计划的第 ' + (i+1) + ' 项无效。');
        const original = pages[index-1].node;
        const target = PDFPageLeaf.withContextAndParent(ctx, parent);
        try {
          for (const key of blank ? geometry : [...geometry,'Resources','Group','OutputIntents']) {
            const val = inherited.has(key) ? original.getInheritableAttribute(N(key)) : original.get(N(key));
            if (val) target.set(N(key), copy(val));
          }
          if (!blank) {
            const split = part !== 'full';
            copyAnnotations(original, target, copy, split);
            const contents = original.get(N('Contents'));
            if (!split) {
              if (contents) target.set(N('Contents'), copy(contents));
            } else {
              const path = clipPath(original, infos?.[index-1]?.rects, part);
              const start = ctx.register(ctx.stream(path));
              suffix ||= ctx.register(ctx.stream('\nQ\n'));
              const resolved = original.Contents();
              const body = resolved instanceof PDFArray ? resolved.asArray() : [contents];
              if (!body.length || !body.every(v => src.context.lookup(v) instanceof PDFRawStream))
                throw new Error('缺少有效的原始内容流，无法套印。');
              target.set(N('Contents'), ctx.obj([start, ...body.map(copy), suffix]));
            }
          }
          // pushLeafNode appends in O(1), avoiding an O(n²) page-tree traversal.
          tree.pushLeafNode(ctx.register(target));
        } catch (e) {
          throw new Error('原文件第 ' + index + ' 页：' + e.message);
        }
        if (progress && (i === 0 || (i+1) % 10 === 0 || i+1 === items.length)) progress(i+1, items.length);
      }
      return doc.save({ addDefaultPage:false, updateFieldAppearances:false, objectsPerTick:1500 });
    }
    return { count: pages.length, make };
  }
  return { open };
});
