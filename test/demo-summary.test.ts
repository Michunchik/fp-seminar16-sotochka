import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { buildDemoSummary } from '../src/common/demo-summary';

test('пустое демо: нет тестов, подсказка пройти тест', () => {
  const s = buildDemoSummary([], 0);
  assert.equal(s.testsDone, 0);
  assert.equal(s.avgPercent, null);
  assert.match(s.headline, /ничего не решали/);
});

test('считает среднее, лучшее, пробелы и минуты', () => {
  const s = buildDemoSummary(
    [
      { percentage: 80, spentTimeSeconds: 600 },
      { percentage: 40, spentTimeSeconds: 300 },
    ],
    2,
  );
  assert.equal(s.avgPercent, 60);
  assert.equal(s.bestPercent, 80);
  assert.equal(s.weakTests, 1);
  assert.equal(s.minutesSpent, 15);
  assert.equal(s.topicsMastered, 2);
  assert.match(s.headline, /2 теста/);
  assert.match(s.headline, /пробелы/);
});

test('без пробелов: хвалим и склоняем «тестов»', () => {
  const s = buildDemoSummary(Array.from({ length: 5 }, () => ({ percentage: 90, spentTimeSeconds: 60 })), 0);
  assert.equal(s.weakTests, 0);
  assert.match(s.headline, /5 тестов/);
});

test('проценты вне 0..100 обрезаются', () => {
  const s = buildDemoSummary([{ percentage: 250, spentTimeSeconds: 0 }, { percentage: -5, spentTimeSeconds: 0 }], 0);
  assert.equal(s.bestPercent, 100);
  assert.equal(s.avgPercent, 50);
});

test('попытки «на проверке» (maxScore 0) не тянут средний процент вниз', () => {
  const s = buildDemoSummary(
    [
      { percentage: 80, maxScore: 10, manualCount: 0, spentTimeSeconds: 60 },
      { percentage: 0, maxScore: 0, manualCount: 5, spentTimeSeconds: 60 },
    ],
    0,
  );
  assert.equal(s.testsDone, 2);
  assert.equal(s.avgPercent, 80);
  assert.equal(s.weakTests, 0);
});

test('только развёрнутые ответы: процента нет, в заголовке не «null%»', () => {
  const s = buildDemoSummary([{ percentage: 0, maxScore: 0, manualCount: 5, spentTimeSeconds: 60 }], 0);
  assert.equal(s.avgPercent, null);
  assert.ok(!s.headline.includes('null'));
});
