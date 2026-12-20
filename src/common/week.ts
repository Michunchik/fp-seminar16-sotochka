/**
 * Даты расписания живут строками `YYYY-MM-DD` — так их хранит мини-приложение,
 * и база у нас общая. Занятие принадлежит календарному дню школы, а не моменту
 * времени: `Date` на границе суток сдвинул бы его на день.
 */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const isDate = (v: unknown): v is string =>
  typeof v === 'string' && DATE_RE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

export const isTime = (v: unknown): v is string => typeof v === 'string' && TIME_RE.test(v);

export const toMinutes = (time: string): number => {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
};

const toUTC = (date: string) => new Date(`${date}T00:00:00Z`);
const fromUTC = (d: Date) => d.toISOString().slice(0, 10);

/** Понедельник недели, в которую попадает дата. */
export function mondayOf(date: string): string {
  const d = toUTC(date);
  // getUTCDay: 0 — воскресенье, поэтому сдвигаем на «понедельник первый».
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return fromUTC(d);
}

export function addDays(date: string, days: number): string {
  const d = toUTC(date);
  d.setUTCDate(d.getUTCDate() + days);
  return fromUTC(d);
}

/** Семь дат недели, начиная с понедельника. */
export const weekDates = (monday: string): string[] =>
  Array.from({ length: 7 }, (_, i) => addDays(monday, i));

export const todayISO = (): string => fromUTC(new Date());

/** 0 — понедельник … 6 — воскресенье. Тот же порядок, что в шаблонах. */
export const weekdayOf = (date: string): number => (toUTC(date).getUTCDay() + 6) % 7;

/** Пересекаются ли два отрезка времени в пределах одного дня. */
export const overlaps = (
  a: { startTime: string; endTime: string },
  b: { startTime: string; endTime: string },
): boolean =>
  toMinutes(a.startTime) < toMinutes(b.endTime) && toMinutes(a.endTime) > toMinutes(b.startTime);
