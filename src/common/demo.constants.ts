/** Срок демо-доступа. Единственное место, где он задан. */
export const DEMO_DURATION_DAYS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Дата окончания демо, если оно начинается сейчас. */
export function demoExpiryFromNow(days: number = DEMO_DURATION_DAYS): Date {
  return new Date(Date.now() + days * DAY_MS);
}

/** Сколько целых суток осталось до даты (минимум 0). null — срока нет. */
export function daysUntil(date: Date | string | null | undefined): number | null {
  if (!date) return null;
  const ms = new Date(date).getTime() - Date.now();
  return Math.max(0, Math.ceil(ms / DAY_MS));
}

/**
 * Предметы, которые пока нельзя выбирать в демо: курсы не готовы.
 * Когда курс будет готов, предмет убрать из списка.
 */
export const DEMO_EXCLUDED_SUBJECTS: string[] = ['Физика', 'Информатика'];
