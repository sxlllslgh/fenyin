/* Plain JS, no dependencies. One PDF job consumes its entire stack exactly once.
 * Arrays are in PDF stream order. Sheet numbers and source page numbers are 1-based.
 * Input/output directions always describe the FIRST PDF face on each physical sheet.
 * A physical stack turn simultaneously changes which face is up and reverses the
 * top-to-bottom order. No modelled operation ever reverses sheets one by one.
 */
;(function (root, make) {
  'use strict';
  const api = make();
  root.PrintPlanner = api;
  if (typeof module === 'object' && module && module.exports) module.exports = api;
})(globalThis, function () {
  'use strict';
  const NAMES = {bw: '黑白机', color: '彩色机'};
  const MASK = new Map([['bw', 1], ['color', 4], ['split', 5], ['blank', 0]]);
  const FACES = ['up', 'down'];
  const ENDS = ['top', 'bottom'];
  const defaultPaperPath = Object.freeze({input:'up', output:'down', feed:'top', stack:'bottom'});
  function valid(value, fallback, values, field) {
    if (value === undefined) return fallback;
    if (!values.includes(value)) throw new TypeError('无效的打印选项 ' + field);
    return value;
  }
  function bool(value, fallback, field) {
    return valid(value, fallback, [true, false], field);
  }
  function machine(raw = {}) {
    const input = valid(raw.input, defaultPaperPath.input, FACES, 'input');
    const output = valid(raw.output, defaultPaperPath.output, FACES, 'output');
    const feed = valid(raw.feed, defaultPaperPath.feed, ENDS, 'feed');
    const stack = valid(raw.stack, defaultPaperPath.stack, ENDS, 'stack');
    return {
      duplex: bool(raw.duplex, true, 'duplex'),
      single: {input, output, feed, stack},
      both: {
        input: valid(raw.duplexInput, input, FACES, 'duplexInput'),
        output: valid(raw.duplexOutput, output, FACES, 'duplexOutput'),
        feed: valid(raw.duplexFeed, feed, ENDS, 'duplexFeed'),
        stack: valid(raw.duplexStack, stack, ENDS, 'duplexStack')
      }
    };
  }

  // Bit positions, from low to high: BW front/back, color front/back.
  // All-white sheets stay attached to a neighboring run, even in segment mode.
  function runs(kinds, stride, segment) {
    const out = [];
    let first = 1, mask = 0, sheet = 0;
    for (let i = 0; i < kinds.length; i += stride) {
      sheet++;
      const a = MASK.get(kinds[i]);
      const b = stride === 2 && i + 1 < kinds.length ? MASK.get(kinds[i + 1]) : 0;
      if (a === undefined || b === undefined) {
        throw new TypeError('无法识别第 ' + (i + (a === undefined ? 1 : 2)) + ' 页的类型');
      }
      const need = a | (b << 1);
      if (segment && mask && need && mask !== need) {
        out.push({first, last:sheet - 1, mask});
        first = sheet;
        mask = 0;
      }
      mask |= need;
    }
    if (sheet) out.push({first, last:sheet, mask});
    return out;
  }

  // Each machine is used in one uninterrupted block. A back-only job is
  // single-sided even on a duplex machine, avoiding an entire pass of blanks.
  function choices(printer, mask, config) {
    const need = printer === 'bw' ? mask & 3 : mask >> 2;
    if (!need) return [[]];
    function job(side) {
      const duplex = side === 'both';
      const {input, output, feed, stack} = config[duplex ? 'both' : 'single'];
      const back = side === 'back';
      return {
        printer, side, duplex, input, output, feed, stack,
        frontUpIn: (input === 'up') !== back,
        frontUpOut: (output === 'up') !== back
      };
    }
    if (need === 3 && config.duplex) return [[job('both')]];
    if (need === 3) return [[job('front'), job('back')], [job('back'), job('front')]];
    return [[job(need === 1 ? 'front' : 'back')]];
  }

  function route(mask, printers, config) {
    const [first, second] = printers;
    // An all-white document is still a stack of the requested length.
    if (!mask) mask = first === 'bw' ? 1 : 4;
    const a = choices(first, mask, config[first]);
    const b = choices(second, mask, config[second]);
    let best, bestCost = Infinity;
    for (const left of a) for (const right of b) {
      const jobs = left.concat(right).map(j => ({...j}));
      let turns = 0, reverses = 0;
      for (let i = 0; i < jobs.length; i++) {
        const j = jobs[i];
        j.flip = i > 0 && jobs[i - 1].frontUpOut !== j.frontUpIn;
        if (j.flip) turns++;
      }
      // Solve the order backwards. The final, face-up stack must be ascending.
      // Reversing a duplex job changes sheet order, never its two face slots.
      const finishFlip = !jobs[jobs.length - 1].frontUpOut;
      let reverseOut = finishFlip;
      for (let i = jobs.length - 1; i >= 0; i--) {
        const j = jobs[i];
        j.reverse = reverseOut !== (j.stack === 'top');
        const reverseIn = j.reverse !== (j.feed === 'bottom');
        j.reverseIn = reverseIn;
        reverseOut = reverseIn !== j.flip;
        if (j.reverse) reverses++;
      }
      // Prefer fewer turns between machines, then a face-up finish, then
      // fewer reversed jobs. Stable ties favor printing the front first.
      const cost = turns * 100 + Number(finishFlip) * 10 + reverses;
      if (cost < bestCost) {
        best = {jobs, finishFlip};
        bestCost = cost;
      }
    }
    return best;
  }

  function slot(kinds, stride, printer, sheet, side) {
    const front = (sheet - 1) * stride + 1;
    const n = front + Number(side === 'back');
    const kind = kinds[n - 1];
    const part = kind === 'split' ? printer : kind === printer ? 'full' : 'blank';
    return {
      page: part === 'blank' ? null : n,
      ref: n <= kinds.length ? n : front,
      sheet, side, part
    };
  }

  function plan(kinds, options = {}) {
    if (!Array.isArray(kinds)) throw new TypeError('应传入按源页码排列的页面类型数组');
    const stride = bool(options.duplex, true, 'duplex') ? 2 : 1;
    const first = valid(options.first, 'bw', ['bw', 'color'], 'first');
    const edge = valid(options.binding, 'long', ['long', 'short'], 'binding') === 'long' ? '长边' : '短边';
    const printers = [first, first === 'bw' ? 'color' : 'bw'];
    const config = {bw:machine(options.bw), color:machine(options.color)};
    const groups = runs(kinds, stride, bool(options.segment, false, 'segment'));
    const passes = [], warnings = [];
    let blanks = 0, paperFeeds = 0, turns = 0;
    for (let g = 0; g < groups.length; g++) {
      const {first:lo, last:hi, mask} = groups[g];
      const {jobs, finishFlip} = route(mask, printers, config);
      const sheets = hi - lo + 1;
      const label = groups.length > 1 ? '第 ' + (g + 1) + ' 组' : '';
      for (let k = 0; k < jobs.length; k++) {
        const j = jobs[k];
        const pages = [];
        let padding = 0;
        for (let t = 0; t < sheets; t++) {
          const sheet = j.reverse ? hi - t : lo + t;
          if (j.side !== 'back') pages.push(slot(kinds, stride, j.printer, sheet, 'front'));
          if (j.side !== 'front') pages.push(slot(kinds, stride, j.printer, sheet, 'back'));
        }
        for (const item of pages) if (!item.page) padding++;
        const mode = j.duplex ? '自动双面（' + edge + '翻转）'
          : '单面（印成品' + (j.side === 'back' ? '反' : '正') + '面）';
        const top = j.reverseIn ? hi : lo;
        const orientation = '成品正面朝' + (j.frontUpIn ? '上' : '下') + '，第 ' + top + ' 张在最上方。';
        let load;
        if (!k) {
          load = (label ? label + '，' : '') + '将 ' + sheets + ' 张新纸装入' + NAMES[j.printer] + '。';
        } else {
          const action = j.flip ? '整叠沿' + edge + '翻面' : '整叠保持朝向，不翻面';
          load = '取上一遍全部出纸，' + action + '，放入' + NAMES[j.printer] + '。' + orientation
            + '按纸盒标识对齐本遍页顶。';
        }
        const isLast = k === jobs.length - 1;
        let finish = '';
        if (isLast) {
          finish = (finishFlip ? '出纸后整叠沿' + edge + '翻面' : '出纸后保持朝向')
            + '，成品正面朝上，第 ' + lo + ' 张在最上方。';
          if (g) finish += '放在前面已完成的纸叠下方。';
        }
        passes.push({
          ...j, index:passes.length + 1, group:g + 1, sheets, firstSheet:lo, lastSheet:hi,
          mode, load, pages, blanks:padding, finish, finishFlip:isLast && finishFlip
        });
        blanks += padding;
        paperFeeds += sheets;
        turns += Number(j.flip);
      }
    }
    const finish = groups.length > 1
      ? '每组按末遍提示整理，按组号从小到大、从上到下叠放。'
      : passes.length ? passes[passes.length - 1].finish : '';
    if (passes.length) {
      warnings.push('按文件顺序、实际大小 100% 打印，每面一页。关闭逆序、缩放、自动旋转和驱动手动双面。');
      if (blanks) warnings.push('必须关闭“跳过空白页”。空白占位用于同步走纸，请勿删除。');
      if (paperFeeds > Math.ceil(kinds.length / stride)) {
        warnings.push('先用两张纸试印，核对打印面、出纸顺序和页顶方向。换机前确认纸张可重复进机，待墨迹干透。');
      }
      if (groups.length > 1) warnings.push('分组模式下，每组从新纸开始，只在同一组内传递纸叠。');
    }
    return {sheets:Math.ceil(kinds.length / stride), groups:groups.length, passes, finish, blanks,
      paperFeeds, turns, warnings};
  }

  return Object.freeze({plan, defaultPaperPath});
});
