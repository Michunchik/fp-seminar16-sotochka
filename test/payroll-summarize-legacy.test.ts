import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { isCountable, PayrollLine, summarize } from '../src/modules/payroll/payroll-calc';

// Код «до», дословно из payroll-calc, как эталон поведения
function legacySummarize(items: PayrollLine[]) {
  const s = { totalPayout: 0, paidAmount: 0, unpaidAmount: 0, totalMinutes: 0, totalHours: 0, totalLessons: items.length,
    conducted: 0, trial: 0, cancelled: 0, rescheduled: 0, planned: 0 };
  for (const it of items) {
    if (isCountable(it.lessonStatus)) {
      s.totalPayout += it.payoutAmount;
      s.totalMinutes += it.durationMinutes;
      if (it.isPaid) s.paidAmount += it.payoutAmount;
      else s.unpaidAmount += it.payoutAmount;
    }
    if (it.lessonStatus === 'conducted') s.conducted += 1;
    else if (it.lessonStatus === 'trial_conducted') s.trial += 1;
    else if (it.lessonStatus === 'cancelled') s.cancelled += 1;
    else if (it.lessonStatus === 'rescheduled') s.rescheduled += 1;
    else s.planned += 1;
  }
  s.totalHours = Math.round((s.totalMinutes / 60) * 10) / 10;
  return s;
}

test('summarize совпадает со старым циклом на 500 случайных ведомостях', () => {
  const statuses = ['planned', 'conducted', 'trial_conducted', 'cancelled', 'rescheduled', 'что-то новое'];
  let seed = 42;
  const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n;
  for (let run = 0; run < 500; run++) {
    const items = Array.from({ length: rnd(30) }, () => ({
      lessonStatus: statuses[rnd(statuses.length)],
      durationMinutes: 30 + rnd(4) * 15,
      payoutAmount: rnd(2000),
      isPaid: rnd(2) === 1,
    }));
    const frozen = Object.freeze(items.map((i) => Object.freeze({ ...i })));
    assert.deepEqual(summarize(frozen as PayrollLine[]), legacySummarize(items));
  }
});
