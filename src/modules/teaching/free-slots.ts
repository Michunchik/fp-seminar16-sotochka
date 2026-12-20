/**
 * Вычисления для публичного слепка свободных окон (GET /public/schedule/free-slots).
 * Только расчёты: ни базы, ни кеша, ни времени «сейчас» — всё приходит аргументами.
 */
import { addDays, mondayOf, weekdayOf } from '../../common/week';
import { groupBy, iterateWhile, mapValues, pluck, uniq } from '../../common/fp';
import type { PublicFreeSlot, WeekSlot } from './teaching.service';

const WEEKDAY_NAMES = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];

export interface PublicTeacher {
  id: string;
  name: string;
  username: string | null;
  subjects: string[];
}

/** Понедельники всех недель, которые задевает диапазон [from, to]. */
export const weekStartsBetween = (from: string, to: string): string[] =>
  iterateWhile(mondayOf(from), (monday) => addDays(monday, 7), (monday) => monday <= mondayOf(to));

const isFreeWithin = (from: string, to: string) => (s: WeekSlot) => s.status === 'free' && s.date >= from && s.date <= to;

const toPublicSlot = (teacher: PublicTeacher) => (s: WeekSlot): PublicFreeSlot => ({
  date: s.date,
  weekday: weekdayOf(s.date),
  weekdayName: WEEKDAY_NAMES[weekdayOf(s.date)] ?? '',
  startTime: s.startTime,
  endTime: s.endTime,
  teacherId: teacher.id,
  teacherName: teacher.name,
  teacherUsername: teacher.username,
  subjects: teacher.subjects,
});

/**
 * Собранная функция №1: свободные окна одного преподавателя в публичном виде.
 * недели → concat в один список → filter (свободно и в диапазоне) → map (публичная карточка)
 */
export const freeSlotsOfTeacher = (
  teacher: PublicTeacher,
  weeks: readonly WeekSlot[][],
  from: string,
  to: string,
): PublicFreeSlot[] => weeks.flat().filter(isFreeWithin(from, to)).map(toPublicSlot(teacher));

export interface SubjectSummary {
  subject: string;
  freeSlotsCount: number;
  dates: string[];
  teachersCount: number;
}

/**
 * Собранная функция №2: сводка свободных окон по предметам.
 * окна → concatMap (окно на каждый его предмет) → groupBy (предмет) → mapValues (сводка группы)
 */
export function summarizeBySubject(slots: readonly PublicFreeSlot[]): Record<string, SubjectSummary> {
  const slotPerSubject = slots.flatMap((slot) => slot.subjects.map((subject) => ({ subject, slot })));
  const groups = groupBy(slotPerSubject, (pair) => pair.subject);
  return mapValues(groups, (pairs, subject) => {
    const subjectSlots = pluck(pairs, 'slot');
    return {
      subject,
      freeSlotsCount: subjectSlots.length,
      dates: uniq(pluck(subjectSlots, 'date')).sort(),
      teachersCount: uniq(pluck(subjectSlots, 'teacherId')).length,
    };
  });
}
