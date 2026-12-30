// Run with: node --test tests/planner.test.cjs
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {plan} = require('../src/planner.js');

// Forward simulation of the printer mechanics. Each physical sheet starts
// unnumbered with two blank sides. No sorting or single-sheet turns are allowed.
function simulate(kinds, options) {
  const result = plan(kinds, options);
  const stride = options.duplex === false ? 1 : 2;
  const finished = [];
  let pile = [], group = 0, actions = 0, blanks = 0, feeds = 0, turns = 0;
  function turnOver() {
    pile.reverse();
    for (const sheet of pile) sheet.up = sheet.up === 'front' ? 'back' : 'front';
  }
  for (const pass of result.passes) {
    assert.equal(++actions, pass.index);
    assert.ok(pass.load.length > 0 && pass.mode.length > 0);
    const machine = options[pass.printer] || {};
    const input = (pass.duplex && machine.duplexInput) || machine.input || 'up';
    const output = (pass.duplex && machine.duplexOutput) || machine.output || 'down';
    const feed = (pass.duplex && machine.duplexFeed) || machine.feed || 'top';
    const stack = (pass.duplex && machine.duplexStack) || machine.stack || 'top';
    if (pass.duplex) {
      assert.notEqual(machine.duplex, false);
      assert.equal(stride, 2);
    }
    if (pass.group !== group) {
      assert.equal(pass.group, ++group);
      assert.equal(pile.length, 0);
      assert.equal(pass.flip, false);
      // The first job defines the front of unmarked paper.
      const up = pass.side === 'back' ?
        (input === 'up' ? 'back' : 'front') : (input === 'up' ? 'front' : 'back');
      pile = Array.from({length:pass.sheets}, () => ({up, front:[], back:[], id:null}));
    } else if (pass.flip) {
      turnOver();
      turns++;
    }
    if (pile[0].id !== null) {
      assert.equal(pile[0].id, pass.reverseIn ? pass.lastSheet : pass.firstSheet);
      assert.equal(pile[0].up, pass.frontUpIn ? 'front' : 'back');
    }
    assert.equal(pile.length, pass.sheets);
    assert.equal(pass.pages.length, pass.sheets * (pass.duplex ? 2 : 1));
    const outputPile = [];
    let cursor = 0, padding = 0;
    while (pile.length) {
      const sheet = feed === 'top' ? pile.shift() : pile.pop();
      const down = sheet.up === 'front' ? 'back' : 'front';
      const firstSide = input === 'up' ? sheet.up : down;
      const secondSide = firstSide === 'front' ? 'back' : 'front';
      for (const side of pass.duplex ? [firstSide, secondSide] : [firstSide]) {
        const item = pass.pages[cursor++];
        if (sheet.id === null) sheet.id = item.sheet;
        assert.equal(item.sheet, sheet.id);
        assert.equal(item.side, side);
        const page = (sheet.id - 1) * stride + 1 + Number(side === 'back');
        assert.equal(item.ref, page > kinds.length ? page - 1 : page);
        if (item.page !== null) {
          assert.equal(item.page, page);
          assert.equal(item.part, kinds[page - 1] === 'split' ? pass.printer : 'full');
          sheet[side].push(pass.printer);
        } else {
          assert.equal(item.part, 'blank');
          padding++;
        }
      }
      sheet.up = output === 'up' ? firstSide : secondSide;
      if (stack === 'top') outputPile.unshift(sheet);
      else outputPile.push(sheet);
      feeds++;
    }
    assert.equal(padding, pass.blanks);
    blanks += padding;
    pile = outputPile;
    if (pass.finish) {
      if (pass.finishFlip) turnOver();
      finished.push(...pile);
      pile = [];
    }
  }
  assert.equal(pile.length, 0);
  assert.equal(finished.length, Math.ceil(kinds.length / stride));
  assert.equal(result.sheets, finished.length);
  assert.equal(result.groups, group);
  assert.equal(result.blanks, blanks);
  assert.equal(result.paperFeeds, feeds);
  assert.equal(result.turns, turns);
  for (let i = 0; i < finished.length; i++) {
    const sheet = finished[i];
    assert.equal(sheet.id, i + 1);
    assert.equal(sheet.up, 'front');
    for (const side of ['front', 'back']) {
      const kind = side === 'front' ? kinds[i * stride] : stride === 2 ? kinds[i * stride + 1] : null;
      const expected = kind === 'split' ?
        (options.first === 'color' ? ['color','bw'] : ['bw','color']) :
        (!kind || kind === 'blank') ? [] : [kind];
      assert.deepEqual(sheet[side], expected);
    }
  }
  return result;
}

test('all input/output directions, feed and stack orders, duplex capabilities, first printers, and target sides', () => {
  const kinds = ['bw','color','split','split','color','bw','blank','blank','color','bw','split'];
  const configs = Array.from({length:32}, (_, n) => ({
    input: n & 1 ? 'down' : 'up', output: n & 2 ? 'down' : 'up',
    feed: n & 4 ? 'top' : 'bottom', stack: n & 8 ? 'top' : 'bottom',
    duplex:Boolean(n & 16)
  }));
  for (const bw of configs) for (const color of configs) {
    for (const first of ['color','bw']) for (const duplex of [true,false]) {
      const result = simulate(kinds, {bw, color, first, duplex});
      assert.equal(result.passes.length, duplex ? 4 - Number(bw.duplex) - Number(color.duplex) : 2);
    }
  }
});

test('all 4^5 page assignments, with and without segmentation, and mode-specific printer mechanics', () => {
  const labels = ['bw','color','blank','split'];
  for (let n = 0; n < 1024; n++) {
    const kinds = Array.from({length:5}, (_, i) => labels[(n >> (i * 2)) & 3]);
    const options = {first:'color', binding:'short',
      color:{duplex:true, duplexInput:'up', duplexOutput:'up', duplexStack:'bottom', duplexFeed:'bottom'},
      bw:{duplex:false, output:'up', stack:'bottom'}};
    const whole = simulate(kinds, options);
    const groups = simulate(kinds, {...options,segment:true});
    assert.ok(groups.blanks <= whole.blanks);
    assert.ok(groups.paperFeeds <= whole.paperFeeds);
  }
});

test('default top stacking keeps nine source pages paired across all three passes', () => {
  const pages = ['bw','bw','bw','split','split','split','split','bw','split'];
  const job = simulate(pages, {bw:{duplex:false}, color:{duplex:true}});
  assert.deepEqual(job.passes.map(p => [p.printer,p.side]), [
    ['bw','front'], ['bw','back'], ['color','both']
  ]);
  for (const p of job.passes) {
    assert.deepEqual([p.input,p.output,p.feed,p.stack], ['up','down','top','top']);
    assert.equal(p.flip, false);
  }
  assert.deepEqual(job.passes.map(p => p.pages.map(slot => slot.page)), [
    [1,3,5,7,9],
    [null,8,6,4,2],
    [null,null,null,4,5,6,7,null,9,null]
  ]);
  // Printed folios start at 2. The last sheet out of pass one is fed first.
  const [front,back] = job.passes.map(p => p.pages.map(slot => slot.page && slot.page + 1));
  assert.deepEqual(front.reverse().map((n,i) => [n,back[i]]), [
    [10,null],[8,9],[6,7],[4,5],[2,3]
  ]);
});

test('both machines can still override stacking and inherit it for duplex', () => {
  const pages = ['bw','bw','bw','split','split','split','split','bw','split'];
  const job = simulate(pages, {bw:{duplex:false,stack:'bottom'}, color:{duplex:true,stack:'bottom'}});
  assert.deepEqual(job.passes.map(p => p.pages.map(slot => slot.page)), [
    [9,7,5,3,1],
    [null,8,6,4,2],
    [9,null,7,null,5,6,null,4,null,null]
  ]);
});

test('one-sided demand avoids unnecessary duplex blanks and machine switches', () => {
  const result = simulate(['bw','color','bw','color','bw'], {});
  assert.deepEqual(result.passes.map(j => j.side), ['front','back']);
  assert.equal(result.blanks, 1);
  assert.equal(result.passes[1].pages.find(p => p.sheet === 3).ref, 5);
  assert.equal(simulate(['bw','bw','bw','bw'], {}).passes.length, 1);
  assert.equal(simulate(['blank','color','blank','color'], {}).passes[0].side, 'back');
});

test('every source sheet survives, including leading, trailing, and all-blank sheets', () => {
  for (const segment of [false,true]) for (const duplex of [false,true]) {
    const result = simulate(Array(11).fill('blank'), {segment,duplex,first:'color'});
    assert.equal(result.passes.length, 1);
    assert.equal(result.passes[0].printer, 'color');
    assert.equal(result.blanks, result.sheets);
    simulate(['blank','blank','bw','bw','blank','blank','color','blank','blank'], {segment,duplex});
    simulate([], {segment,duplex});
  }
});

test('bad inputs fail explicitly', () => {
  assert.throws(() => plan(['bw', 'gray']), /第 2 页/);
  assert.throws(() => plan(['bw'], {bw:{input:'left'}}), /input/);
  assert.throws(() => plan(['color'], {duplex:'simplex'}), /duplex/);
});
