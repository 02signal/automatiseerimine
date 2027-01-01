import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const load = name => readFileSync(new URL('../src/' + name + '.astro', import.meta.url), 'utf8');
const inline = source => source.split('<script is:inline>')[1].split('</script>')[0];
const source = load('pages/index');
const program = inline(load('components/InquiryTiming')) + inline(source);
const unavailable = 'Ühenduse võtmine on hetkel ajutiselt suletud. Proovi varsti uuesti või helista +372 5818 0435.';

function view(firstReply, initial = { unrelated: 1 }) {
  let now = 1796000000000;
  let cleared = 0;
  const posts = [], events = [], historyUpdates = [], handlers = {};
  const history = {
    state: initial,
    replaceState(v) { this.state = v; historyUpdates.push(v); }
  };
  const button = {}, status = {}, verify = {}, next = {
    addEventListener(type, cb) { assert.equal(type, 'click'); this.press = cb; }
  };
  const window = { history, location: {}, automatiseerimineTrack(name, data) { events.push({ name, data }); } };
  const fields = {
    '[data-auto-lead-submit]': button,
    '[data-check-receipt]': verify,
    '[data-different-inquiry]': next,
    '[data-lead-field]': { value: 'PRIVATE' },
    '[data-lead-email]': { value: 'private@example.invalid' },
    '[data-lead-consent]': { checked: true },
    '[data-lead-offers]': { checked: false }
  };
  const form = {
    querySelector: key => fields[key] || null,
    addEventListener(key, cb) { handlers[key] = cb; },
    reset() { cleared++; }
  };
  const fetch = async (target, options) => {
    const post = JSON.parse(options.body);
    posts.push({ target, post, pending: history.state.automaatikaPending });
    const [code, body] = posts.length === 1 ? firstReply : [200, { ok: true }];
    if (!code) throw Error('lost response');
    return {
      ok: code >= 200 && code < 300, status: code,
      headers: new Headers({ 'x-form-time': String(now) }),
      async json() { if (body === undefined) throw SyntaxError('invalid JSON'); return body; }
    };
  };
  const document = { querySelector(q) {
    return q === '[data-auto-lead-form]' ? form : q === '[data-auto-lead-status]' ? status : null;
  } };
  runInNewContext(program, { document, Date: { now: () => now }, fetch, window });
  const press = async () => { now += 5000; await handlers.submit({ preventDefault() {} }); };
  const modify = value => { handlers.beforeinput(); fields['[data-lead-field]'].value = value; handlers.input(); };
  return { button, verify, next, history, status, posts, press, modify, window, fields,
    get successes() { return events.filter(e => e.name === 'lead_form_submit').length; },
    get cleared() { return cleared; },
    checkPrivacy() { assert.doesNotMatch(JSON.stringify({ events, historyUpdates, history }), /PRIVATE|example\.invalid|mailto:|1796000/i); }
  };
}

for (const [name, first] of Object.entries({
  offline: [0], gateway: [502, { message: 'problem' }], unavailable: [503, {}],
  unknown: [503, { message: 'unknown' }], badJSON: [200], noBody: [400],
  blank: [400, { message: ' ' }], wrongType: [200, { ok: 'true' }], otherStatus: [202, { ok: true }]
})) {
  test('uncertain ' + name + ' keeps the original request on hold even after an unrelated success', async () => {
    const ui = view(first);
    await ui.press();
    assert.equal(ui.posts[0].pending, true);
    assert.equal(ui.posts[0].target, '/api/subscribe');
    assert.equal(ui.posts[0].post.consentOffers, false);
    assert.ok(ui.button.disabled && !ui.verify.hidden && ui.next.hidden);
    assert.match(ui.status.textContent, /ei saanud kinnitada/);
    assert.equal(ui.window.location.href, undefined);
    await ui.press();
    assert.deepEqual([ui.posts.length, ui.cleared, ui.successes], [1, 0, 0]);
    ui.modify('OTHER');
    assert.ok(!ui.button.disabled && ui.verify.hidden);
    await ui.press();
    ui.modify('PRIVATE');
    await ui.press();
    assert.deepEqual([ui.posts.length, ui.cleared, ui.successes], [2, 1, 1]);
    assert.ok(ui.button.disabled && ui.history.state.automaatikaPending);
    ui.checkPrivacy();
  });
}

for (const [status, message] of [[400, 'Vigane päring.'], [429, 'Busy'], [503, unavailable]]) {
  test('known rejection ' + status + ' enables a manual retry only', async () => {
    const ui = view([status, { message }]);
    await ui.press();
    assert.ok(!ui.button.disabled && ui.verify.hidden);
    assert.equal(ui.history.state.automaatikaPending, undefined);
    assert.deepEqual([ui.posts.length, ui.cleared, ui.successes], [1, 0, 0]);
    assert.equal(ui.window.location.href, undefined);
    await ui.press();
    assert.deepEqual([ui.posts.length, ui.cleared, ui.successes], [2, 1, 1]);
    assert.equal(ui.history.state.unrelated, 1);
    ui.checkPrivacy();
  });
}

test('returning from a link requires an explicit new question before enabling the form', async () => {
  const ui = view([200, { ok: true }], { unrelated: 1, automaatikaPending: true });
  assert.ok(ui.button.disabled && !ui.verify.hidden && !ui.next.hidden);
  await ui.press();
  ui.modify('OTHER');
  await ui.press();
  assert.equal(ui.posts.length, 0);
  ui.next.press();
  assert.ok(!ui.button.disabled && ui.verify.hidden && ui.next.hidden);
  assert.equal(ui.posts.length, 0);
  await ui.press();
  assert.equal(ui.successes, 1);
  assert.equal(ui.history.state.automaatikaPending, true);
  assert.equal(ui.history.state.unrelated, 1);
  ui.checkPrivacy();
});

test('new-question button alone does not release a restored request', async () => {
  const ui = view([200, { ok: true }], { automaatikaPending: true });
  ui.next.press();
  assert.ok(ui.button.disabled && !ui.verify.hidden && ui.next.hidden);
  assert.match(ui.status.textContent, /Muutke.*kirjeldust/);
  await ui.press();
  ui.modify(' Pr i VAte ');
  await ui.press();
  assert.equal(ui.posts.length, 0);
  ui.modify('OTHER');
  await ui.press();
  assert.equal(ui.successes, 1);
  ui.modify('PRIVATE');
  await ui.press();
  assert.equal(ui.posts.length, 1);
  ui.checkPrivacy();
});

test('returning to blank fields permits a new request', async () => {
  const ui = view([200, { ok: true }], { automaatikaPending: true });
  ui.fields['[data-lead-field]'].value = '';
  ui.fields['[data-lead-email]'].value = '';
  ui.next.press();
  assert.ok(!ui.button.disabled && ui.verify.hidden);
  assert.equal(ui.history.state.automaatikaPending, undefined);
  ui.fields['[data-lead-email]'].value = 'private@example.invalid';
  await ui.press();
  assert.equal(ui.successes, 1);
  ui.checkPrivacy();
});

test('privacy and receipt links are explicit and use no personal data', () => {
  const links = [...source.matchAll(/<a href="\/privaatsus\/"[^>]*>[^<]+<\/a>/g)].map(m => m[0]);
  assert.equal(links.length, 2);
  assert.ok(links.every(link => link.includes('target="_blank" rel="noopener noreferrer"') && link.includes('avaneb uuel vahelehel')));
  const href = source.match(/href="(mailto:[^"]+)" data-track-event="email_click" data-track-label="check_receipt"/)[1];
  assert.deepEqual([...new URL(href).searchParams.keys()], ['subject']);
  assert.doesNotMatch(program, /location\.href\s*=|localStorage|sessionStorage/);
});
