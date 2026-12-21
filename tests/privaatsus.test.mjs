// The privacy page must load only the cookieless Umami script, never GA4.
// The dist/ checks need a built site (npm run build); the source check always runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const built = fs.existsSync(path.join(DIST, 'privaatsus', 'index.html'));

test('privacy page source passes umamiOnly to Analytics', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'privaatsus.astro'), 'utf8');
  assert.match(src, /<Analytics\s+umamiOnly\s*\/>/);
});

test('built privacy page contains no GA4', { skip: !built && 'dist/ missing - run npm run build first' }, () => {
  const html = fs.readFileSync(path.join(DIST, 'privaatsus', 'index.html'), 'utf8');
  assert.ok(!html.includes('googletagmanager'), 'googletagmanager found');
  // track() guards on typeof window.gtag, so only the GA4 bootstrap is checked.
  assert.ok(!/function gtag\(|gtag\("config"/.test(html), 'GA4 bootstrap found');
});

test('other pages still load GA4 when a GA id is set at build', { skip: !process.env.PUBLIC_GA_MEASUREMENT_ID && 'no GA id at build' }, () => {
  const html = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8');
  assert.ok(html.includes('googletagmanager'));
  assert.match(html, /function gtag\(/);
});
