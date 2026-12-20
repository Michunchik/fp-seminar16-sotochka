import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { addDays, mondayOf, weekdayOf } from '../src/common/week';
import { freeSlotsOfTeacher, weekStartsBetween } from '../src/modules/teaching/free-slots';
import type { WeekSlot } from '../src/modules/teaching/teaching.service';

const teacher = { id: 't1', name: 'Анна', username: 'anna', subjects: ['math', 'physics'] };

const slot = (date: string, status: WeekSlot['status'], startTime = '10:00'): WeekSlot =>
  ({ date, status, startTime, endTime: '11:00' }) as WeekSlot;

// --- Код «до», дословно из teaching.service, как эталон поведения ---------
const WEEKDAY_NAMES = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];
function legacyMondays(from: string, to: string) {
  const mondays: string[] = [];
  let curMonday = mondayOf(from);
  const endMonday = mondayOf(to);
  while (curMonday <= endMonday) {
    mondays.push(curMonday);
    curMonday = addDays(curMonday, 7);
  }
  return mondays;
}
function legacySlots(t: typeof teacher, weeks: WeekSlot[][], from: string, to: string) {
  const allSlots: unknown[] = [];
  for (const weekSlots of weeks) {
    for (const s of weekSlots) {
      if (s.status === 'free' && s.date >= from && s.date <= to) {
        const wd = weekdayOf(s.date);
        allSlots.push({
          date: s.date, weekday: wd, weekdayName: WEEKDAY_NAMES[wd] ?? '', startTime: s.startTime, endTime: s.endTime,
          teacherId: t.id, teacherName: t.name, teacherUsername: t.username, subjects: t.subjects,
        });
      }
    }
  }
  return allSlots;
}
// ---------------------------------------------------------------------------

test('weekStartsBetween совпадает со старым while-циклом', () => {
  for (const [from, to] of [['2026-12-01', '2026-12-31'], ['2026-12-07', '2026-12-07'], ['2026-12-20', '2027-02-17']]) {
    assert.deepEqual(weekStartsBetween(from, to), legacyMondays(from, to));
  }
});

test('freeSlotsOfTeacher: только свободные и в диапазоне, как раньше', () => {
  const weeks = [
    [slot('2026-11-30', 'free'), slot('2026-12-01', 'free'), slot('2026-12-02', 'busy' as never)],
    [slot('2026-12-08', 'free', '09:00'), slot('2026-12-12', 'free'), slot('2026-12-13', 'free')],
  ];
  const got = freeSlotsOfTeacher(teacher, weeks, '2026-12-01', '2026-12-12');
  assert.deepEqual(got, legacySlots(teacher, weeks, '2026-12-01', '2026-12-12'));
  assert.deepEqual(got.map((s) => s.date), ['2026-12-01', '2026-12-08', '2026-12-12']);
  assert.equal(got[0].weekdayName, 'Вторник');
});
