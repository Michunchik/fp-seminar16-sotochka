import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  cleanTheme,
  computeContentHash,
  computeShingleSignature,
  exactShingleJaccard,
  normalizeConditionForHash,
  sanitizeExamTaskType,
  smartEnrichMerge,
} from '../src/modules/bank/bank-dedup.util';

test('cleanTheme strips soft hyphens and normalizes spaces', () => {
  assert.equal(cleanTheme('VIII – на\u00adча\u00adло XXI   века'), 'VIII – начало XXI века');
  assert.equal(cleanTheme(null), '');
});

test('sanitizeExamTaskType rejects FIPI 6-hex/long IDs and preserves real KIM numbers', () => {
  assert.deepEqual(sanitizeExamTaskType('226148', 'ФИПИ'), {
    examTaskType: null,
    extractedSourceId: '226148',
  });
  assert.deepEqual(sanitizeExamTaskType('586441', 'ФИПИ'), {
    examTaskType: null,
    extractedSourceId: '586441',
  });
  assert.deepEqual(sanitizeExamTaskType('Undefined', 'ФИПИ'), {
    examTaskType: null,
    extractedSourceId: null,
  });
  assert.deepEqual(sanitizeExamTaskType('051640', 'ФИПИ'), {
    examTaskType: null,
    extractedSourceId: '051640',
  });
  assert.deepEqual(sanitizeExamTaskType('14', 'Решу ЕГЭ'), {
    examTaskType: '14',
    extractedSourceId: null,
  });
  assert.deepEqual(sanitizeExamTaskType('Д8 C1', 'Решу ЕГЭ'), {
    examTaskType: 'Д8 C1',
    extractedSourceId: null,
  });
});

test('computeContentHash matches cross-source equivalent conditions', () => {
  const fipiCond = 'Задача 1. Найдите корень уравнения \\(2x + 4 = 10\\).';
  const sdamgiaCond = '**1.** <p>Найдите корень уравнения $2x + 4 = 10$</p>';
  assert.equal(normalizeConditionForHash(fipiCond), normalizeConditionForHash(sdamgiaCond));
  assert.equal(computeContentHash(fipiCond, []), computeContentHash(sdamgiaCond, []));
});

test('shingle Jaccard detects near-duplicates >= 0.85 and separates distinct tasks', () => {
  const a = 'Найдите значение выражения пять умножить на корень из двух плюс три умножить на корень из восьми.';
  const b = 'Найдите значение выражения пять умножить на корень из двух плюс три умножить на корень из восьми!';
  const c = 'Решите квадратное уравнение и укажите меньший из его корней в ответе.';
  assert.ok(exactShingleJaccard(a, b) >= 0.85);
  assert.ok(exactShingleJaccard(a, c) < 0.2);
  assert.equal(computeShingleSignature(a).length, 32);
});

test('smartEnrichMerge never overwrites verified answers or solutions with empty data and upgrades unverified', () => {
  const existing = {
    _id: 'ФИПИ:abc',
    guid: 'abc',
    source: 'ФИПИ',
    sources: ['ФИПИ'],
    condition: 'Условие',
    answer: '',
    answers: [],
    solution: null,
    verified_answer: false,
    answer_verified: false,
    exam_task_type: null,
    theme: 'Без темы',
    condition_images: [],
    solution_images: [],
    answer_files: [],
    topic_ids: [],
  };

  const incoming = {
    guid: 'sdam-123',
    source: 'Решу ЕГЭ',
    source_id: '123',
    condition: 'Условие',
    answer: '42',
    answers: [['42']],
    solution: 'Подробное решение',
    verified_answer: true,
    exam_task_type: '5',
    theme: '5.1 Уравнения',
    condition_images: ['https://example.com/a.png'],
    topic_ids: ['ЕГЭ:Математика:5.1'],
  };

  const { mergedFields, changedFields, conflicts } = smartEnrichMerge(existing, incoming);
  assert.equal(conflicts.length, 0);
  assert.equal(mergedFields.answer, '42');
  assert.equal(mergedFields.verified_answer, true);
  assert.equal(mergedFields.solution, 'Подробное решение');
  assert.equal(mergedFields.exam_task_type, '5');
  assert.equal(mergedFields.theme, '5.1 Уравнения');
  assert.deepEqual(mergedFields.sources, ['ФИПИ', 'Решу ЕГЭ']);
  assert.ok(changedFields.includes('answer'));
  assert.ok(changedFields.includes('solution'));

  // Повторный импорт "сырой" пустой задачи не должен ничего стереть
  const enriched = { ...existing, ...mergedFields };
  const rawRes = smartEnrichMerge(enriched, {
    guid: 'abc',
    source: 'ФИПИ',
    condition: 'Условие',
    answer: '',
    answers: [],
    solution: null,
    verified_answer: false,
    exam_task_type: null,
  });
  assert.equal(rawRes.changedFields.length, 0);
  assert.equal(rawRes.mergedFields.solution, undefined);
  assert.equal(rawRes.mergedFields.verified_answer, undefined);
});

test('smartEnrichMerge reports answer conflict when both are verified and differ', () => {
  const { mergedFields, conflicts } = smartEnrichMerge(
    { answer: '10', answers: [['10']], verified_answer: true, source: 'ФИПИ' },
    { answer: '12', answers: [['12']], verified_answer: true, source: 'Решу ЕГЭ', guid: 'g2' },
  );
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].field, 'answer');
  assert.equal(mergedFields.answer, undefined);
});
