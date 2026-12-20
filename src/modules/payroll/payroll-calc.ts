import { frequenciesBy, sumBy } from '../../common/fp';

/** Статусы занятия в мини-приложении. В выплату идут только проведённые. */
export type LessonStatus = 'planned' | 'conducted' | 'trial_conducted' | 'cancelled' | 'rescheduled';

export const isCountable = (status: string): boolean => status === 'conducted' || status === 'trial_conducted';

export interface PayrollLine {
  lessonStatus: string;
  durationMinutes: number;
  payoutAmount: number;
  isPaid: boolean;
}

export interface PayrollSummary {
  /** К выплате за период: сумма проведённых занятий. */
  totalPayout: number;
  paidAmount: number;
  unpaidAmount: number;
  totalMinutes: number;
  totalHours: number;
  totalLessons: number;
  conducted: number;
  trial: number;
  cancelled: number;
  rescheduled: number;
  planned: number;
}

type StatusBucket = 'conducted' | 'trial' | 'cancelled' | 'rescheduled' | 'planned';

/** В какую графу итогов попадает занятие; всё незнакомое считается запланированным. */
const statusBucket = (status: string): StatusBucket =>
  status === 'conducted'
    ? 'conducted'
    : status === 'trial_conducted'
      ? 'trial'
      : status === 'cancelled' || status === 'rescheduled'
        ? status
        : 'planned';

const payout = (it: PayrollLine) => it.payoutAmount;

/**
 * Итоги по строкам ведомости — те же правила, что на экране «Зарплата» в мини-приложении.
 * Собранная функция №3: filter (в выплату) → filter (оплачено / нет) → sumBy, плюс frequenciesBy по статусам.
 */
export function summarize(items: PayrollLine[]): PayrollSummary {
  const countable = items.filter((it) => isCountable(it.lessonStatus));
  const totalMinutes = sumBy(countable, (it) => it.durationMinutes);
  const byStatus = frequenciesBy(items, (it) => statusBucket(it.lessonStatus));
  return {
    totalPayout: sumBy(countable, payout),
    paidAmount: sumBy(countable.filter((it) => it.isPaid), payout),
    unpaidAmount: sumBy(countable.filter((it) => !it.isPaid), payout),
    totalMinutes,
    totalHours: Math.round((totalMinutes / 60) * 10) / 10,
    totalLessons: items.length,
    conducted: byStatus.conducted ?? 0,
    trial: byStatus.trial ?? 0,
    cancelled: byStatus.cancelled ?? 0,
    rescheduled: byStatus.rescheduled ?? 0,
    planned: byStatus.planned ?? 0,
  };
}

export type PeriodKey = 'month' | 'p1_11_25' | 'p2_26_10' | 'full_cycle_26_25' | 'custom';

const pad = (n: number) => String(n).padStart(2, '0');
const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const isMonth = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}$/.test(s);

/**
 * Границы расчётного периода — как в мини-приложении: «11–25», «26–10»
 * и «Полный цикл (26..25)» либо весь месяц. Свои границы — только когда заданы обе.
 */
export function resolveRange(
  q: { period?: string; month?: string; from?: string; to?: string },
  today: string,
): { period: PeriodKey; month: string; from: string; to: string } {
  const isEndAfter26 = !q.month && today.slice(8, 10) >= '26';
  let month = isMonth(q.month) ? q.month : today.slice(0, 7);
  let [y, m] = month.split('-').map(Number);

  if (isEndAfter26 && (q.period === 'p2_26_10' || q.period === 'full_cycle_26_25')) {
    // В конце месяца после 26-го числа период 26..10 и 26..25 рассчитывается от 26-го текущего до 10/25-го следующего
    const nextY = m === 12 ? y + 1 : y;
    const nextM = m === 12 ? 1 : m + 1;
    if (q.period === 'p2_26_10') {
      return { period: 'p2_26_10', month: `${nextY}-${pad(nextM)}`, from: `${month}-26`, to: `${nextY}-${pad(nextM)}-10` };
    }
    if (q.period === 'full_cycle_26_25') {
      return { period: 'full_cycle_26_25', month: `${nextY}-${pad(nextM)}`, from: `${month}-26`, to: `${nextY}-${pad(nextM)}-25` };
    }
  }

  if (q.period === 'p1_11_25') return { period: 'p1_11_25', month, from: `${month}-11`, to: `${month}-25` };
  if (q.period === 'p2_26_10') {
    const py = m > 1 ? y : y - 1;
    const pm = m > 1 ? m - 1 : 12;
    return { period: 'p2_26_10', month, from: `${py}-${pad(pm)}-26`, to: `${month}-10` };
  }
  if (q.period === 'full_cycle_26_25') {
    const py = m > 1 ? y : y - 1;
    const pm = m > 1 ? m - 1 : 12;
    return { period: 'full_cycle_26_25', month, from: `${py}-${pad(pm)}-26`, to: `${month}-25` };
  }
  if (isDate(q.from) && isDate(q.to) && q.from <= q.to) {
    return { period: 'custom', month, from: q.from, to: q.to };
  }
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { period: 'month', month, from: `${month}-01`, to: `${month}-${pad(last)}` };
}


// ===== Расчёт выплаты — та же формула, что на экране «Зарплата» в мини-приложении =====
//
// База общая, но мини-приложение пересчитывает и записывает сумму в занятие
// только когда преподаватель открывает свой экран. Платформа читает занятия
// как есть и считает сама по этим же правилам, поэтому свежепроведённый урок
// сразу показывается с верной суммой, а не с нулём или устаревшей ставкой.
// Если формулу поменяют там — её надо поменять и здесь: тесты фиксируют текущую.

export type Rates = Record<string, number | undefined>;

const DEFAULT_RATES: Record<string, number> = {
  individual: 600,
  group: 1200,
  intensive: 900,
  curatorship: 400,
  trial: 300,
};

/** Ставка: своя у преподавателя → общая школы → значение по умолчанию. */
export function resolveRate(key: string, teacher: Rates = {}, school: Rates = {}): number {
  const t = Number(teacher[key]);
  if (!Number.isNaN(t) && t > 0) return t;
  const g = Number(school[key]);
  if (!Number.isNaN(g) && g > 0) return g;
  return DEFAULT_RATES[key] ?? (key === 'trial' ? 300 : 600);
}

const toMinutes = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

export interface PayableLesson {
  lessonStatus?: string;
  format?: string;
  durationMinutes?: number;
  startTime?: string;
  endTime?: string;
  topic?: string;
  comment?: string;
  rateApplied?: number;
  payoutAmount?: number;
  bonusApplied?: number;
  quantity?: number;
}

/** Границы длительности занятия: опечатка в дневнике (6 млн минут) не должна давать миллионы в ведомости. */
export const MIN_LESSON_MINUTES = 15;
export const MAX_LESSON_MINUTES = 300;

const clampDuration = (m: number): number => Math.min(MAX_LESSON_MINUTES, Math.max(MIN_LESSON_MINUTES, m));

export function lessonDuration(l: PayableLesson): number {
  const stored = Number(l.durationMinutes);
  if (Number.isFinite(stored) && stored > 0) return clampDuration(stored);
  return l.startTime && l.endTime ? clampDuration(toMinutes(l.endTime) - toMinutes(l.startTime)) : 60;
}

/** Ставка и сумма за занятие. Отменённое и перенесённое — ноль; пробное — фиксированная ставка. */
export function calculateLessonPayout(
  lesson: PayableLesson,
  teacherRates: Rates = {},
  schoolRates: Rates = {},
): { rate: number; amount: number; bonus: number } {
  const status = lesson.lessonStatus || 'planned';
  if (status === 'cancelled' || status === 'rescheduled') return { rate: 0, amount: 0, bonus: 0 };

  const format = lesson.format || 'individual';

  // Дополнительная деятельность
  if (format === 'additional') {
    if (lesson.payoutAmount !== undefined && lesson.payoutAmount !== null && Number(lesson.payoutAmount) > 0) {
      const r = Number(lesson.rateApplied || lesson.payoutAmount);
      return { rate: r, amount: Number(lesson.payoutAmount), bonus: 0 };
    }
    const rate = Number(lesson.rateApplied || 0);
    const qty = Number(lesson.quantity || 1);
    return { rate, amount: rate * qty, bonus: 0 };
  }

  // Только статус trial_conducted или формат trial считаются вводным пробным
  const isTrial = status === 'trial_conducted' || format === 'trial';

  if (isTrial) {
    const trial = resolveRate('trial', teacherRates, schoolRates);
    return { rate: trial, amount: trial, bonus: 0 };
  }

  const bonus = Number(lesson.bonusApplied !== undefined && lesson.bonusApplied !== null ? lesson.bonusApplied : (teacherRates.lessonBonus ?? 0));
  const hourly = resolveRate(format, teacherRates, schoolRates);
  const base = Math.round((lessonDuration(lesson) / 60) * hourly);
  return { rate: hourly, amount: base + bonus, bonus };
}
