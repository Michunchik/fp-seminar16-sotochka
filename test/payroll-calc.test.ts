import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { calculateLessonPayout, isCountable, lessonDuration, resolveRate, resolveRange, summarize } from '../src/modules/payroll/payroll-calc';

const line = (over: Partial<Parameters<typeof summarize>[0][number]> = {}) => ({
  lessonStatus: 'conducted',
  durationMinutes: 60,
  payoutAmount: 800,
  isPaid: false,
  ...over,
});

test('в выплату идут только проведённые и пробные', () => {
  assert.equal(isCountable('conducted'), true);
  assert.equal(isCountable('trial_conducted'), true);
  for (const s of ['planned', 'cancelled', 'rescheduled']) assert.equal(isCountable(s), false);
});

test('итоги: сумма, часы, счётчики, оплачено и нет', () => {
  const s = summarize([
    line(),
    line({ durationMinutes: 90, payoutAmount: 1200, isPaid: true }),
    line({ lessonStatus: 'trial_conducted', payoutAmount: 300 }),
    line({ lessonStatus: 'cancelled', payoutAmount: 0 }),
    line({ lessonStatus: 'rescheduled', payoutAmount: 0 }),
    line({ lessonStatus: 'planned', payoutAmount: 800 }),
  ]);
  assert.equal(s.totalPayout, 2300);
  assert.equal(s.paidAmount, 1200);
  assert.equal(s.unpaidAmount, 1100);
  assert.equal(s.totalMinutes, 210);
  assert.equal(s.totalHours, 3.5);
  assert.deepEqual([s.conducted, s.trial, s.cancelled, s.rescheduled, s.planned, s.totalLessons], [2, 1, 1, 1, 1, 6]);
});

test('запланированное занятие не попадает в выплату, даже с суммой', () => {
  assert.equal(summarize([line({ lessonStatus: 'planned', payoutAmount: 999 })]).totalPayout, 0);
});

test('пустая ведомость — нули', () => {
  const s = summarize([]);
  assert.deepEqual([s.totalPayout, s.totalHours, s.totalLessons], [0, 0, 0]);
});

test('периоды как в мини-приложении', () => {
  const t = '2026-09-20';
  assert.deepEqual(resolveRange({ period: 'p1_11_25', month: '2026-09' }, t), { period: 'p1_11_25', month: '2026-09', from: '2026-09-11', to: '2026-09-25' });
  assert.deepEqual(resolveRange({ period: 'p2_26_10', month: '2026-09' }, t), { period: 'p2_26_10', month: '2026-09', from: '2026-08-26', to: '2026-09-10' });
  // январь: «26–10» начинается в декабре прошлого года
  assert.equal(resolveRange({ period: 'p2_26_10', month: '2026-01' }, t).from, '2025-12-26');
});

test('весь месяц по умолчанию, включая февраль високосного года', () => {
  assert.deepEqual(resolveRange({}, '2026-09-20'), { period: 'month', month: '2026-09', from: '2026-09-01', to: '2026-09-30' });
  assert.equal(resolveRange({ month: '2028-02' }, '2026-09-20').to, '2028-02-29');
  assert.equal(resolveRange({ month: '2027-02' }, '2026-09-20').to, '2027-02-28');
});

test('свои границы — только когда заданы обе и по порядку; мусор игнорируется', () => {
  assert.equal(resolveRange({ from: '2026-09-01', to: '2026-09-07' }, '2026-09-20').period, 'custom');
  assert.equal(resolveRange({ from: '2026-09-07', to: '2026-09-01' }, '2026-09-20').period, 'month');
  assert.equal(resolveRange({ from: '2026-09-01' }, '2026-09-20').period, 'month');
  assert.equal(resolveRange({ month: 'абв' }, '2026-09-20').month, '2026-09');
});

// ---- формула выплаты (значения сверены с расчётом мини-приложения) ----

const T = { individual: 800, trial: 0 };
const S = { individual: 600, group: 1200, trial: 300 };

test('ставка: своя → общая → по умолчанию', () => {
  assert.equal(resolveRate('individual', T, S), 800);
  assert.equal(resolveRate('group', T, S), 1200);
  assert.equal(resolveRate('intensive', T, S), 900);
  assert.equal(resolveRate('curatorship', {}, {}), 400);
  assert.equal(resolveRate('неизвестный', {}, {}), 600);
  // нулевая и нечисловая ставка не считаются заданными
  assert.equal(resolveRate('individual', { individual: 0 }, { individual: 700 }), 700);
});

test('выплата: 60 мин по 800, 90 мин по 800, часть часа округляется', () => {
  const l = { lessonStatus: 'conducted', format: 'individual' };
  assert.equal(calculateLessonPayout({ ...l, startTime: '16:00', endTime: '17:00' }, T, S).amount, 800);
  assert.equal(calculateLessonPayout({ ...l, startTime: '16:00', endTime: '17:30' }, T, S).amount, 1200);
  assert.equal(calculateLessonPayout({ ...l, durationMinutes: 45 }, T, S).amount, 600);
});

test('пробное — фиксированная ставка только при trial_conducted или format trial; обычный урок с темой пробника оплачивается по ставке', () => {
  assert.equal(calculateLessonPayout({ lessonStatus: 'trial_conducted', durationMinutes: 90 }, T, S).amount, 300);
  assert.equal(calculateLessonPayout({ lessonStatus: 'conducted', format: 'trial', durationMinutes: 60 }, T, S).amount, 300);
  // Ликвидация бага: обычный урок с темой "пробник" оплачивается по часовой ставке (800 руб/час)
  assert.equal(calculateLessonPayout({ lessonStatus: 'conducted', format: 'individual', topic: 'Разбор заданий пробника ЕГЭ', durationMinutes: 60 }, T, S).amount, 800);
  assert.equal(calculateLessonPayout({ lessonStatus: 'conducted', format: 'individual', comment: 'пробный вариант', durationMinutes: 90 }, T, S).amount, 1200);
});

test('дополнительная деятельность и премия за урок', () => {
  // Премия
  assert.equal(calculateLessonPayout({ lessonStatus: 'conducted', format: 'individual', durationMinutes: 60, bonusApplied: 100 }, T, S).amount, 900);
  // Дополнительная деятельность
  assert.equal(calculateLessonPayout({ lessonStatus: 'conducted', format: 'additional', rateApplied: 500, quantity: 2 }, T, S).amount, 1000);
});

test('отменённое и перенесённое — ноль', () => {
  for (const lessonStatus of ['cancelled', 'rescheduled']) {
    assert.equal(calculateLessonPayout({ lessonStatus, durationMinutes: 60 }, T, S).amount, 0);
  }
});

test('длительность: явная, из времени (минимум 15), по умолчанию 60', () => {
  assert.equal(lessonDuration({ durationMinutes: 45 }), 45);
  assert.equal(lessonDuration({ startTime: '10:00', endTime: '11:15' }), 75);
  assert.equal(lessonDuration({ startTime: '10:00', endTime: '10:05' }), 15);
  assert.equal(lessonDuration({}), 60);
  // опечатка в дневнике: 6 млн минут не превращаются в 100 000 часов
  assert.equal(lessonDuration({ durationMinutes: 6_000_000 }), 300);
  assert.equal(lessonDuration({ durationMinutes: 5 }), 15);
  assert.equal(lessonDuration({ startTime: '00:08', endTime: '10:29' }), 300);
});

test('формат групповой берёт групповую ставку', () => {
  assert.equal(calculateLessonPayout({ lessonStatus: 'conducted', format: 'group', durationMinutes: 60 }, T, S).amount, 1200);
});
