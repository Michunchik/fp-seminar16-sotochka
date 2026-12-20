/**
 * Официальная продолжительность экзаменов 2026 (расписание Минпросвещения и Рособрнадзора), в минутах.
 * Та же таблица лежит в apps/web/lib/exam-durations.ts — менять обе вместе.
 * Английский: письменная часть (устная отдельно: ЕГЭ 17 мин, ОГЭ 15 мин).
 * Математика ЕГЭ: профильный уровень (база — 180 мин).
 */
const EXAM_DURATIONS_MIN: Record<string, Record<string, number>> = {
  ЕГЭ: {
    'Русский язык': 210,
    Математика: 235,
    Обществознание: 210,
    История: 210,
    Биология: 235,
    Химия: 210,
    Физика: 235,
    Информатика: 235,
    Литература: 235,
    'Английский язык': 190,
  },
  ОГЭ: {
    'Русский язык': 235,
    Математика: 235,
    Обществознание: 180,
    История: 180,
    Биология: 150,
    Химия: 180,
    Физика: 180,
    Информатика: 150,
    Литература: 235,
    'Английский язык': 120,
  },
};

export const DEFAULT_EXAM_DURATION_MIN = 235;

export function examDurationMinutes(examType: string | undefined, subject: string | undefined): number {
  const exam = examType === 'OGE' ? 'ОГЭ' : examType === 'EGE' ? 'ЕГЭ' : examType;
  return (exam && subject && EXAM_DURATIONS_MIN[exam]?.[subject]) || DEFAULT_EXAM_DURATION_MIN;
}
