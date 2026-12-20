import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { gradeShortAnswer, isUnorderedTask } from '../src/modules/bank/answer-grading';

const bio = (answer: string, points: number, condition = '', answers?: string[][]) => ({
  answer,
  answers: answers ?? [[answer]],
  points,
  subject: 'Биология',
  condition,
});

test('верный ответ - полный балл', () => {
  assert.deepEqual(gradeShortAnswer('12312', bio('12312', 2)), { correct: true, earned: 2, points: 2 });
});

test('соответствие на 2 балла: одна ошибка - 1 балл, две - 0', () => {
  const t = bio('12312', 2, 'Установите соответствие между признаками и органоидами');
  assert.equal(gradeShortAnswer('12322', t).earned, 1);
  assert.equal(gradeShortAnswer('12322', t).correct, false);
  assert.equal(gradeShortAnswer('22322', t).earned, 0);
});

test('задание на 3 балла: одна ошибка 2, две 1, три 0', () => {
  const t = bio('123456', 3);
  assert.equal(gradeShortAnswer('123455', t).earned, 2);
  assert.equal(gradeShortAnswer('123355', t).earned, 1);
  assert.equal(gradeShortAnswer('122355', t).earned, 0);
});

test('пропущенная цифра в последовательности - одна ошибка', () => {
  assert.equal(gradeShortAnswer('12345', bio('123456', 2, 'Установите последовательность')).earned, 1);
});

test('«выберите три верных»: порядок цифр не важен', () => {
  const t = bio('135', 2, 'Выберите три верных ответа из шести');
  assert.equal(isUnorderedTask(t), true);
  assert.equal(gradeShortAnswer('531', t).correct, true);
  assert.equal(gradeShortAnswer('536', t).earned, 1);
  assert.equal(gradeShortAnswer('13', t).earned, 1);
  assert.equal(gradeShortAnswer('1356', t).earned, 1);
  assert.equal(gradeShortAnswer('246', t).earned, 0);
});

test('варианты из answers засчитываются в итог', () => {
  const t = { answer: '35', answers: [['35', '53']], points: 1, subject: 'Химия' };
  assert.equal(gradeShortAnswer('53', t).correct, true);
  // перестановка в вариантах - признак задания без порядка
  assert.equal(gradeShortAnswer('53', { ...t, answers: [['35']], condition: '' }).correct, false);
});

test('задание на 1 балл - частичного балла нет', () => {
  assert.equal(gradeShortAnswer('12', bio('13', 1)).earned, 0);
});

test('числовые предметы и слова - без частичного балла', () => {
  assert.equal(gradeShortAnswer('1251', { answer: '1250', points: 2, subject: 'Математика' }).earned, 0);
  assert.equal(gradeShortAnswer('митоз', bio('мейоз', 2)).earned, 0);
});

test('числовое равенство и нормализация как раньше', () => {
  assert.equal(gradeShortAnswer('0,5', { answer: '0.50', points: 1, subject: 'Химия' }).correct, true);
  assert.equal(gradeShortAnswer(' 12 3 ', bio('123', 2)).correct, true);
  assert.equal(gradeShortAnswer('', bio('123', 2)).earned, 0);
});

test('Русский язык №8 на 5 баллов: минус балл за неверную позицию', () => {
  const t = { answer: '53172', points: 5, subject: 'Русский язык', condition: 'Установите соответствие' };
  assert.equal(gradeShortAnswer('53171', t).earned, 4);
  assert.equal(gradeShortAnswer('13171', t).earned, 3);
});
