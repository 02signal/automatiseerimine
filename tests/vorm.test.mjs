import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const timing = readFileSync(new URL('../src/components/InquiryTiming.astro', import.meta.url), 'utf8')
  .split('<script is:inline>')[1].split('</script>')[0];

const read = (page) => readFileSync(new URL(`../src/pages/${page}.astro`, import.meta.url), 'utf8');
const FORM_PAGES = ["index"];
const PHONE_PAGES = [];

test('phone field: optional, one fixed label, no nudging text', () => {
  for (const page of PHONE_PAGES) {
    const src = read(page);
    assert.ok(src.includes('<label for="phone">Telefon, ainult kui soovite kõnet</label>'), page);
    const input = src.match(/<input id="phone"[^>]*>/)[0];
    assert.doesNotMatch(input, /\brequired\b/, page);
    assert.doesNotMatch(src, /soovitame: vastame kiiremini|Telefon \(valikuline\)/, page);
  }
});

test('algusaja määrab ainult tegelik kellaaeg', () => {
  for (const page of FORM_PAGES) {
    const src = read(page);
    assert.match(src, /<InquiryTiming \/>/, page);
    assert.match(timing, /let formLoadedAt = Date\.now\(\);/, page);
    const resets = timing.match(/^\s+formLoadedAt = .*$/gm) ?? [];
    assert.ok(resets.length > 0, page);
    for (const line of resets) assert.equal(line.trim(), 'formLoadedAt = Date.now();', page);
    assert.match(timing, /start: serverStart \?\? formLoadedAt/, page);
    assert.match(src, /form_ts: request\.start,/, page);
  }
});

for (const page of FORM_PAGES) {
  for (const mode of ['server', 'brauser', 'kella muutus']) test(page + ', ' + mode + ': aegunud päring vajab uut vajutust vähemalt 3 s hiljem', async () => {
    const loadedAt = 1700000000000;
    let now = loadedAt, submit, resets = 0;
    const posts = [], events = [], button = { disabled: false }, status = {};
    const fetch = async (url, opts) => {
      assert.equal(url, '/api/subscribe');
      posts.push(JSON.parse(opts.body));
      if (mode === 'server' && posts.length === 1) {
        now += 80; // The new interval starts when the expiry response arrives.
        return { status: 400, ok: false, json: async () => ({ code: 'form_stale', message: 'Old instruction' }) };
      }
      return { status: 200, ok: true, headers: new Headers({'x-form-time':String(now)}), json: async () => ({ ok: true }) };
    };
    const script = read(page).split('<script is:inline>')[1].split('</script>')[0];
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
      fetch,
    });
    const press = () => submit({ preventDefault() {} });
    now += mode === 'server' ? 3500 : mode === 'kella muutus' ? -60000 : 21 * 60 * 60 * 1000;
    await press();
    const restartedAt = now, attempts = mode === 'server' ? 1 : 0;
    assert.match(status.textContent, /Vorm aegus.*saatmata.*kolm sekundit.*vajutage uuesti/);
    if (attempts) assert.equal(posts[0].form_ts, loadedAt);
    for (const elapsed of [0, 2999]) {
      now = restartedAt + elapsed;
      await press();
      assert.match(status.textContent, /saatmata.*vajutage uuesti/);
      assert.deepEqual([posts.length, resets, button.disabled], [attempts, 0, false]);
      assert.equal(events.filter(e => e === 'lead_form_submit_attempt').length, attempts);
      assert.ok(!events.includes('lead_form_submit'));
    }
    now = restartedAt + 3000;
    assert.equal(posts.length, attempts);
    await press();
    assert.equal(posts.length, attempts + 1);
    assert.equal(posts.at(-1).form_ts, restartedAt);
    assert.equal(events.filter(e => e === 'lead_form_submit').length, 1);
    assert.equal(resets, 1);
  });
}
