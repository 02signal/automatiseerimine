import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import handler, { spamReason } from '../api/subscribe.js';
const timing = readFileSync(new URL('../src/components/InquiryTiming.astro', import.meta.url), 'utf8')
  .split('<script is:inline>')[1].split('</script>')[0];

const realFetch = globalThis.fetch;
const realLog = console.log;
let calls, logs;

beforeEach(() => {
  // Vercel's build env carries the real secret; tests must not inherit it
  // (withSecret sets it explicitly where needed).
  delete process.env.TURNSTILE_SECRET_KEY;
  calls = [];
  logs = [];
  process.env.AMOS_TOPIC_CAPTURE_URL = 'https://ingress.example/capture';
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200 }; };
  console.log = (...a) => logs.push(a.join(' '));
});
afterEach(() => { globalThis.fetch = realFetch; console.log = realLog; });

function run(body) {
  const res = { headers: new Headers(), setHeader(k,v) { this.headers.set(k,v); }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  return handler({ method: 'POST', body }, res).then(() => res);
}
const base = () => ({
  kind: 'b2b_inquiry', email: 'a@example.com', topic: 'automatiseerimine',
  source_site: 'funnel_automatiseerimine', website: '', form_ts: Date.now() - 10_000,
});

test('normal request is forwarded', async () => {
  const res = await run(base());
  assert.equal(calls.length, 1);
  assert.deepEqual([res.code, res.body], [200, { ok: true }]);
});

test('honeypot filled: not forwarded, same reply', async () => {
  const res = await run({ ...base(), website: 'http://x.example' });
  assert.equal(calls.length, 0);
  assert.deepEqual([res.code, res.body], [200, { ok: true }]);
  assert.deepEqual(logs, ['subscribe: dropped reason=honeypot site=funnel_automatiseerimine']);
});

test('too fast: not forwarded, same reply', async () => {
  const res = await run({ ...base(), form_ts: Date.now() - 500 });
  assert.equal(calls.length, 0);
  assert.deepEqual([res.code, res.body], [200, { ok: true }]);
  assert.match(logs[0], /reason=too_fast/);
});

test('form open over 24 h: visible 400, not forwarded, no personal data in log', async () => {
  const res = await run({ ...base(), email: 'secret.person@example.com', form_ts: Date.now() - 25 * 3600_000 });
  assert.equal(calls.length, 0);
  assert.equal(res.code, 400);
  assert.deepEqual(res.body, {
    code: 'form_stale',
    message: 'Vorm oli liiga kaua lahti. Vajutage uuesti „Saada“, teie andmed on alles.',
  });
  assert.equal(logs.length, 1);
  assert.match(logs[0], /reason=stale_visible/);
  assert.doesNotMatch(logs[0], /secret|example\.com/i);
});

test('form_ts in the future (visitor clock far ahead): still a silent drop', async () => {
  const res = await run({ ...base(), form_ts: Date.now() + 3600_000 });
  assert.deepEqual([res.code, res.body], [200, { ok: true }]);
  assert.equal(calls.length, 0);
  assert.match(logs[0], /reason=stale/);
});

test('second press after a stale reply works (fresh timestamp)', async () => {
  const first = await run({ ...base(), form_ts: Date.now() - 25 * 3600_000 });
  assert.equal(first.code, 400);
  const second = await run({ ...base(), form_ts: Date.now() - 10_000 });
  assert.deepEqual([second.code, second.body], [200, { ok: true }]);
  assert.equal(calls.length, 1);
});

test('honeypot and under-3-seconds rules stay silent drops', async () => {
  for (const b of [{ ...base(), website: 'x' }, { ...base(), form_ts: Date.now() - 500 }]) {
    const res = await run(b);
    assert.deepEqual([res.code, res.body], [200, { ok: true }]);
  }
  assert.equal(calls.length, 0);
});

test('missing or non-numeric form_ts: not forwarded', async () => {
  const a = base(); delete a.form_ts;
  for (const b of [a, { ...base(), form_ts: 'abc' }]) await run(b);
  assert.equal(calls.length, 0);
  assert.ok(logs.every((l) => /reason=no_ts/.test(l)));
});

test('log line carries no personal data', async () => {
  await run({ ...base(), website: 'x', email: 'secret.person@example.com', company_name: 'Acme Secret' });
  assert.doesNotMatch(logs.join('\n'), /secret|example\.com|Acme/i);
});

test('invalid email still gets 400 for real-looking requests', async () => {
  const res = await run({ ...base(), email: 'nope' });
  assert.equal(res.code, 400);
});

test('spamReason unit', () => {
  const now = 1_000_000_000_000;
  assert.equal(spamReason({ website: '', form_ts: now - 3000 }, now), null);
  assert.equal(spamReason({ website: '', form_ts: now - 2999 }, now), 'too_fast');
});

// --- Cloudflare Turnstile ---
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
function mockFetch(siteverify) {
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    if (url === SITEVERIFY) return siteverify();
    return { ok: true, status: 200 };
  };
}
const verifyCalls = () => calls.filter((c) => c.url === SITEVERIFY);
const withSecret = async (fn) => {
  process.env.TURNSTILE_SECRET_KEY = 'test-secret';
  try { await fn(); } finally { delete process.env.TURNSTILE_SECRET_KEY; }
};

test('turnstile: no secret -> passes through, siteverify not called', async () => {
  delete process.env.TURNSTILE_SECRET_KEY;
  const res = await run(base());
  assert.equal(verifyCalls().length, 0);
  assert.equal(calls.length, 1);
  assert.deepEqual([res.code, res.body], [200, { ok: true }]);
});

test('turnstile: secret + missing token -> visible 400 (never silent drop), no forward', () => withSecret(async () => {
  mockFetch(() => { throw new Error('must not be called'); });
  const res = await run(base());
  assert.equal(calls.length, 0);
  assert.equal(res.code, 400);
  assert.notEqual(res.body.ok, true);
  assert.match(res.body.message, /Robotikontroll ei laadinud/);
  assert.deepEqual(logs, ['subscribe: rejected reason=turnstile_missing site=funnel_automatiseerimine']);
}));

test('turnstile: siteverify success -> forwarded', () => withSecret(async () => {
  mockFetch(async () => ({ ok: true, json: async () => ({ success: true }) }));
  const res = await run({ ...base(), cf_turnstile_response: 'tok' });
  assert.equal(verifyCalls().length, 1);
  const sent = new URLSearchParams(verifyCalls()[0].init.body);
  assert.equal(sent.get('secret'), 'test-secret');
  assert.equal(sent.get('response'), 'tok');
  assert.equal(calls.length, 2); // siteverify + ingress
  assert.deepEqual([res.code, res.body], [200, { ok: true }]);
  assert.deepEqual(logs, []);
}));

test('turnstile: invalid-input-response -> phase 1: forwarded (no drop), codes logged', () => withSecret(async () => {
  mockFetch(async () => ({ ok: true, json: async () => ({ success: false, 'error-codes': ['invalid-input-response'] }) }));
  const res = await run({ ...base(), cf_turnstile_response: 'bad' });
  assert.equal(calls.length, 2); // siteverify + ingress
  assert.deepEqual([res.code, res.body], [200, { ok: true }]);
  assert.deepEqual(logs, ['subscribe: turnstile error-codes=invalid-input-response', 'subscribe: turnstile=unverified site=funnel_automatiseerimine']);
}));

test('turnstile: timeout-or-duplicate -> forwarded (may be a real person)', () => withSecret(async () => {
  mockFetch(async () => ({ ok: true, json: async () => ({ success: false, 'error-codes': ['timeout-or-duplicate'] }) }));
  const res = await run({ ...base(), cf_turnstile_response: 'old' });
  assert.equal(calls.length, 2);
  assert.deepEqual(logs, ['subscribe: turnstile error-codes=timeout-or-duplicate', 'subscribe: turnstile=unverified site=funnel_automatiseerimine']);
}));

test('turnstile: invalid-input-secret (our config) -> fail open, forwarded', () => withSecret(async () => {
  mockFetch(async () => ({ ok: true, json: async () => ({ success: false, 'error-codes': ['invalid-input-secret'] }) }));
  const res = await run({ ...base(), cf_turnstile_response: 'tok' });
  assert.equal(calls.length, 2); // siteverify + ingress
  assert.deepEqual([res.code, res.body], [200, { ok: true }]);
  assert.deepEqual(logs, ['subscribe: turnstile error-codes=invalid-input-secret', 'subscribe: turnstile=unverified site=funnel_automatiseerimine']);
}));

test('turnstile: success=false without error-codes -> fail open', () => withSecret(async () => {
  mockFetch(async () => ({ ok: true, json: async () => ({ success: false }) }));
  const res = await run({ ...base(), cf_turnstile_response: 'tok' });
  assert.equal(calls.length, 2);
  assert.deepEqual(logs, ['subscribe: turnstile error-codes=none', 'subscribe: turnstile=unverified site=funnel_automatiseerimine']);
}));

test('turnstile: secret with surrounding whitespace is trimmed', async () => {
  process.env.TURNSTILE_SECRET_KEY = '  test-secret\n';
  try {
    mockFetch(async () => ({ ok: true, json: async () => ({ success: true }) }));
    await run({ ...base(), cf_turnstile_response: 'tok' });
    assert.equal(new URLSearchParams(verifyCalls()[0].init.body).get('secret'), 'test-secret');
  } finally { delete process.env.TURNSTILE_SECRET_KEY; }
});

test('turnstile: fetch throws -> fail open, logged as unverified', () => withSecret(async () => {
  mockFetch(() => { throw new Error('network down'); });
  const res = await run({ ...base(), cf_turnstile_response: 'tok' });
  assert.equal(calls.length, 2); // siteverify attempt + ingress
  assert.deepEqual([res.code, res.body], [200, { ok: true }]);
  assert.deepEqual(logs, ['subscribe: turnstile=unverified site=funnel_automatiseerimine']);
}));

test('turnstile: honeypot is checked first (no siteverify call)', () => withSecret(async () => {
  mockFetch(() => { throw new Error('must not be called'); });
  await run({ ...base(), website: 'x', cf_turnstile_response: 'tok' });
  assert.equal(calls.length, 0);
  assert.match(logs[0], /reason=honeypot/);
}));

test('kiire päring jääb vormi, 3 s järel saadab ainult uus vajutus', async () => {
  const page = readFileSync(new URL('../src/pages/index.astro', import.meta.url), 'utf8');
  const script = page.split('<script is:inline>')[1].split('</script>')[0];
  const loadedAt = Date.now() - 10_000;
  let now = loadedAt, submit, resets = 0;
  const events = [], posts = [], status = {}, button = { disabled: false };
  const fields = {
    '[data-lead-email]': { value: 'test@example.invalid' },
    '[data-lead-consent]': { checked: true },
    '[data-auto-lead-submit]': button,
  };
  const form = {
    addEventListener(type, fn) { if (type === 'submit') submit = fn; },
    querySelector: q => fields[q] ?? null,
    reset() { resets++; },
  };
  runInNewContext(timing + script, {
    document: { querySelector: q => q === '[data-auto-lead-form]' ? form : q === '[data-auto-lead-status]' ? status : null },
    Date: { now: () => now },
    window: { automatiseerimineTrack: e => events.push(e) },
    fetch: async (url, opts) => {
      const body = JSON.parse(opts.body);
      posts.push({ url, body });
      const res = await run(body);
      return { ok: res.code === 200, status: res.code, headers: res.headers, json: async () => res.body };
    },
  });
  for (const ms of [0, 2999]) {
    now = loadedAt + ms;
    await submit({ preventDefault() {} });
    assert.match(status.textContent, /saatmata.*vajutage uuesti/);
    assert.deepEqual([posts.length, calls.length, resets, button.disabled], [0, 0, 0, false]);
    assert.deepEqual(events, []);
  }
  now = loadedAt + 3000;
  await submit({ preventDefault() {} });
  assert.deepEqual([posts.length, calls.length, resets], [1, 1, 1]);
  assert.equal(posts[0].body.form_ts, loadedAt);
  assert.equal(posts[0].body.consentOffers, false);
  assert.deepEqual(events, ['lead_form_submit_attempt', 'lead_form_submit']);
});

test('server reports the same single sample for every POST without changing silent replies', async t => {
  const ms = 1796000000000;
  let ticks = 0;
  t.mock.method(Date, 'now', () => ms + ticks++);
  const valid = { ...base(), form_ts: ms - 3000, checkedAt: 1 };
  let first;
  for (const patch of [{}, { website: 'filled' }, { form_ts: undefined }, { form_ts: ms - 2999 }, { form_ts: ms + 360000 }]) {
    ticks = 0;
    const r = await run({ ...valid, ...patch });
    assert.equal(ticks, 1);
    assert.equal(r.headers.get('x-form-time'), String(ms));
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const result = [r.code, r.body, Object.fromEntries(r.headers)];
    first ??= result;
    assert.deepEqual(result, first);
  }
  assert.equal(calls.length, 1);
  const sent = JSON.parse(calls[0].init.body);
  for (const k of ['checkedAt', 'x-form-time', 'form_ts']) assert(!Object.hasOwn(sent, k));
  ticks = 0;
  const bad = await run('{');
  assert.equal(bad.code, 400);
  assert.equal(bad.headers.get('x-form-time'), String(ms));
});

function clockForm(t, page, offset, header) {
  const epoch = 1796000000000;
  let now = epoch, resets = 0;
  t.mock.method(Date, 'now', () => now);
  const source = readFileSync(new URL(`../src/pages/${page}.astro`, import.meta.url), 'utf8');
  const handlers = {}, button = {}, status = {}, events = [], requests = [];
  const track = (name, data) => events.push({ name, data });
  const window = { location: {}, performance: { now: () => now - epoch }, automatiseerimineTrack: track };
  const fetch = async (url, opts) => {
    assert.equal(url, '/api/subscribe');
    const body = JSON.parse(opts.body);
    requests.push(body);
    const res = await run(body);
    if (requests.length === 1 && header !== undefined) {
      if (header === null) res.headers.delete('x-form-time');
      else res.headers.set('x-form-time', header);
    }
    now += 720; // the wait starts after the reply, even with a slow request
    return { status:res.code, ok:res.code === 200, headers:res.headers, json:async () => res.body };
  };
  const clock = class extends Date { static now() { return now + offset; } };
  const script = source.split('<script is:inline>')[1].split('</script>')[0];
  const fields = {
    '[data-lead-email]': { value: 'test@example.invalid' },
    '[data-lead-field]': { value: 'ABC' },
    '[data-lead-consent]': { checked: true },
    '[data-lead-offers]': { checked: false },
    '[data-auto-lead-submit]': button,
  };
  const form = {
    addEventListener(type, fn) { handlers[type] = fn; },
    querySelector: q => fields[q] ?? null,
    reset() { resets++; },
  };
  runInNewContext(timing + script, {
    document: { querySelector: q => q === '[data-auto-lead-form]' ? form : q === '[data-auto-lead-status]' ? status : null },
    window, Date:clock, fetch,
  });
  const edit = text => { fields['[data-lead-field]'].value = text; handlers.input(); };
  const toggle = () => { fields['[data-lead-offers]'].checked = true; handlers.change(); };

  const email = value => { fields['[data-lead-email]'].value = value; handlers.input(); };
  return { button, status, events, requests, edit, toggle, email, get resets() { return resets; },
    advance: ms => { now += ms; }, press: () => handlers.submit({preventDefault(){}}),
    successes: () => events.filter(e => e.name === 'lead_form_submit').length };
}

for (const page of ['index']) {
  for (const offset of [500, 4000, 360000, -86400000]) {
    test(page + ' clock offset ' + offset + ' requires another press after three seconds', async t => {
      const ui = clockForm(t, page, offset);
      ui.advance(3000);
      await ui.press();
      assert.equal(calls.length, 0);
      assert.equal(ui.resets, 0);
      assert.equal(ui.successes(), 0);
      assert.match(ui.status.textContent, /saatmata/);
      assert.equal(ui.events.at(-1).data.reason, offset < 0 ? 'stale' : 'time_retry');
      ui.advance(2999);
      await ui.press();
      assert.equal(ui.requests.length, 1);
      ui.advance(1);
      assert.equal(ui.requests.length, 1);
      await Promise.all([ui.press(), ui.press()]);
      assert.equal(ui.requests.length, 2);
      assert.equal(ui.requests[1].form_ts, 1796000003000);
      assert.deepEqual(ui.requests[1], { ...ui.requests[0], form_ts:1796000003000 });
      assert.equal(calls.length, 1);
      assert.equal(ui.resets, 1);
      assert.equal(ui.successes(), 1);
      assert.doesNotMatch(JSON.stringify(ui.events), /ABC|example|1796000/);
    });
  }

  test(page + ' blocks unresolved A again after B succeeds, even when email case changes', async t => {
    const ui = clockForm(t, page, 0, null);
    ui.advance(6000);
    await ui.press();
    assert.equal(ui.button.disabled, true);
    ui.edit('NEXT');
    await ui.press();
    assert.equal(ui.successes(), 1);
    ui.advance(5000);
    ui.edit('ABC');
    assert.equal(ui.button.disabled, true);
    await ui.press();
    ui.email('TEST@EXAMPLE.INVALID');
    assert.equal(ui.button.disabled, true);
    await ui.press();
    assert.equal(ui.requests.length, 2);
    assert.equal(calls.length, 2);
    assert.equal(ui.successes(), 1);
    assert.match(ui.status.textContent, /ei saanud kinnitada/);
    ui.email('different@example.invalid');
    assert.equal(ui.button.disabled, false);
    await ui.press();
    assert.equal(ui.successes(), 2);
  });

  for (const header of [null, '', 'not-a-number', '1e12', '0', '12345678901234', '1796090000000']) {
    test(page + ' ambiguous clock ' + JSON.stringify(header) + ' prevents duplicates but allows a different question', async t => {
      const ui = clockForm(t, page, 0, header);
      ui.advance(6000);
      await ui.press();
      assert.equal(calls.length, 1);
      assert.equal(ui.resets, 0);
      assert.match(ui.status.textContent, /ei saanud kinnitada/);
      assert.equal(ui.events.at(-1).data.reason, 'time_unknown');
      ui.advance(10000);
      ui.toggle();
      ui.edit(' A  BC ');
      assert.equal(ui.button.disabled, true);
      await ui.press();
      ui.edit('NEXT');
      assert.equal(ui.button.disabled, false);
      ui.edit('ABC');
      assert.equal(ui.button.disabled, true);
      await ui.press();
      assert.equal(ui.requests.length, 1);
      assert.equal(ui.successes(), 0);
      ui.edit('NEXT');
      await ui.press();
      assert.equal(calls.length, 2);
      assert.equal(ui.resets, 1);
      assert.equal(ui.successes(), 1);
      assert.match(JSON.parse(calls[1].init.body).request_summary, /NEXT/);
    });
  }
}
