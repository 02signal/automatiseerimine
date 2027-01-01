import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
const program = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)]
  .map(match => match[1]).find(code => code.includes('data-auto-calculate'));

function estimate(minutes = '', net = '', cost = '', perWeek = '1', perTask = '6', rate = '120') {
  const events = [], fields = {}, panel = { open: false };
  let click, edit, output, focused;
  const tool = { addEventListener(name, fn) { if (name === 'input') edit = fn; } };
  const button = { addEventListener(name, fn) { if (name === 'click') click = fn; } };
  const result = { set textContent(text) { output = text; }, set innerHTML(text) { output = text; } };
  function field(key, value) {
    fields[key] = { value, valueAsNumber: value ? Number(value) : NaN,
      validity: { valid: !value || Number(value) >= 0 }, closest: () => panel,
      focus() { focused = key; }, reportValidity() {} };
  }
  for (const [k,v] of Object.entries({ weeklyCount: perWeek, minutesPerTask: perTask, hourlyCost: rate }))
    field(`[data-auto-number="${k}"]`, v);
  for (const [k,v] of Object.entries({ minutes, net, cost })) field(`[data-savings="${k}"]`, v);
  const document = {
    querySelector(selector) {
      if (selector === '[data-automation-tool]') return tool;
      if (selector === '[data-auto-calculate]') return button;
      if (selector === '[data-auto-result]') return result;
      return fields[selector] || null;
    },
    querySelectorAll: () => Array.from({length: 5}, () => ({ value: '2' }))
  };
  const window = { automatiseerimineTrack(name, data) { events.push([name, data]); } };
  const context = { document, window };
  runInNewContext(program, context);
  click();
  return { output, focused, panel, events, context, change() {
    edit({target:{matches: pattern => pattern.includes('[data-savings]')}});
    return output;
  }};
}

test('Time, money and payback remain distinct without an estimate or with a real zero', () => {
  const fields = html.match(/<input[^>]*data-savings="[^"]+"[^>]*>/g);
  assert.equal(fields?.length, 3);
  assert.doesNotMatch(fields[2], /placeholder="[^"]*\d/);
  for (const item of fields) assert.doesNotMatch(item, /\s(?:value|name|required)\b/);
  const unknown = estimate();
  assert.match(unknown.output, /26 minutit/);
  assert.match(unknown.output, /51,96 €/);
  assert.match(unknown.output, /Rahaline sääst on teadmata/);
  const zero = estimate('0','0','900');
  assert.match(zero.output, /aega ei vabane/);
  assert.match(zero.output, /Rahaline sääst on 0 €/);
  const noCost = estimate('3','100','0');
  assert.match(noCost.output, /Ühekordset kulu ei ole/);
  const noPrice = estimate('3','100');
  assert.match(noPrice.output, /lisage ühekordne kogukulu/);
  for (const {output} of [unknown,zero,noCost,noPrice])
    assert.doesNotMatch(output, /NaN|Infinity|\d+ kuuga|0[–-]0/);
});

test('Time value is not added to net savings. Round up in cents and keep financial answers local', () => {
  const a = estimate('3','100','900.01');
  assert.match(a.output, /13 minutit/);
  assert.match(a.output, /25,98 €/);
  assert.match(a.output, /900,01 € kulu 10 kuuga/);
  assert.match(estimate('3','100','900').output, /900 € kulu 9 kuuga/);
  assert.match(estimate('6','0.10','0.30').output, /3 kuuga/);
  assert.equal(a.events.filter(([name]) => name === 'tool_completed').length,1);
  assert.equal(JSON.stringify(a.events), JSON.stringify(estimate().events));
  assert.equal(runInNewContext('JSON.stringify(lastQuizOutcome)', a.context),
    runInNewContext('JSON.stringify(lastQuizOutcome)', estimate().context));
  assert.doesNotMatch(runInNewContext('JSON.stringify(lastQuizOutcome)', a.context), /tasuvus_/);
  assert.doesNotMatch(a.change(), /900,01|10 kuuga/);
  assert.equal(runInNewContext('lastQuizOutcome', a.context),null);
});

test('More time than the task takes or an invalid amount cannot create a result', () => {
  for (const [minutes,net,key] of [['7','100','minutes'],['5','-1','net']]) {
    const bad = estimate(minutes,net,'900');
    assert.equal(bad.panel.open,true);
    assert.equal(bad.focused, `[data-savings="${key}"]`);
    assert.equal(bad.events.length,0);
    assert.doesNotMatch(bad.output, /kuuga/);
  }
});

test('A higher hourly rate never reduces the payback period or justifies a purchase', () => {
  for (const [rate, value] of [['20', '173,2'], ['120', '1039,2']]) {
    const run = net => estimate('6', net, '900', '20', '15', rate).output;
    const paid = run('100');
    assert.match(paid, /8 tundi 40 minutit/);
    assert.ok(paid.replace(/\s/g, '').includes(value + '€'));
    assert.match(paid, /900 € kulu 9 kuuga/);
    assert.match(run('0'), /jätke ost ootele/);
    assert.match(run(''), /Rahaline sääst on teadmata/);
    for (const net of ['0', '']) assert.doesNotMatch(run(net), /kuuga/);
  }
});

test('Explain a first trial and keep extra revenue separate from lower costs', () => {
  for (const hint of ['viit viimast hinnapäringut', 'kes juhti asendab', 'mitu pakkumist jõudis tähtajaks',
    'Lisamüük kasvatab käivet', 'seadistus, väljaõpe', 'Näitesummad ei ole hinnapakkumine'])
    assert.ok(html.includes(hint), hint);
});
