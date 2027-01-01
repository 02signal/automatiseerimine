import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');
const page = read('dist/index.html');
const code = read('src/pages/index.astro');

test('Example answers cannot silently become a five-yes assessment',()=>{
  const questions=page.match(/<select[^>]*data-auto-question[^>]*>\s*<option value="">/g);
  assert.equal(questions?.length,5);
  const numbers=page.match(/<input[^>]*data-auto-number[^>]*>/g);
  assert.equal(numbers.length,3);
  for(const item of numbers) assert.doesNotMatch(item,/\svalue=/);
  assert.doesNotMatch(page,/<div[^>]*data-auto-lead[\s=][^>]*hidden/);
});
test('Editing resets the old result and aggregate statistics omit money and hours',()=>{
  assert.match(code,/const edited = [\s\S]*?lastQuizOutcome = null/);
  assert.doesNotMatch(code,/monthly_hours:|monthly_cost:|payback_months_(low|high):/);
  assert.match(code,/rawHours \* hourlyCost/);
});
