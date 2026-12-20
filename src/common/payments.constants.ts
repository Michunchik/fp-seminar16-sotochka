/**
 * Идентификаторы тарифов, единая тарифная сетка (синхронизирована с price-calculator.tsx
 * и лендингом) и чистые функции расчёта стоимости + позиций чека 54-ФЗ.
 */
export const TARIFF_IDS = ['self', 'group', 'personal', 'intensive'] as const;
export type TariffId = (typeof TARIFF_IDS)[number];

export const TARIFF_META: Record<TariffId, { name: string; shortName: string }> = {
  self: { name: 'Самостоятельное', shortName: 'Самостоятельное' },
  group: { name: 'Групповое', shortName: 'Групповое' },
  personal: { name: 'Индивидуальное', shortName: 'Индивидуальное' },
  intensive: { name: 'Интенсив', shortName: 'Интенсив' },
};

/** Тарифная сетка: цена за 1 предмет в месяц (в рублях). */
export const TARIFF_RATES = {
  self: { 0: 2999, 1: 3990, 2: 3999, 3: 4690 } as Record<number, number>,
  group: { 1: 5350, 2: 10650, 3: 15990 } as Record<number, number>,
  personal: {
    60: { 1: 7990, 2: 15990, 3: 23990 },
    90: { 1: 11990, 2: 23990, 3: 35990 },
    120: { 1: 15990, 2: 31990, 3: 47990 },
  } as Record<number, Record<number, number>>,
  intensive: {
    60: { 1: 11990, 2: 23990, 3: 35990 },
    90: { 1: 17990, 2: 35990, 3: 53990 },
    120: { 1: 23990, 2: 47990, 3: 71990 },
  } as Record<number, Record<number, number>>,
};

export type TariffRatesMatrix = typeof TARIFF_RATES;

export function mergeTariffRates(raw?: Record<string, any> | null): TariffRatesMatrix {
  const base: TariffRatesMatrix = {
    self: { ...TARIFF_RATES.self },
    group: { ...TARIFF_RATES.group },
    personal: {
      60: { ...TARIFF_RATES.personal[60] },
      90: { ...TARIFF_RATES.personal[90] },
      120: { ...TARIFF_RATES.personal[120] },
    },
    intensive: {
      60: { ...TARIFF_RATES.intensive[60] },
      90: { ...TARIFF_RATES.intensive[90] },
      120: { ...TARIFF_RATES.intensive[120] },
    },
  };
  if (!raw || typeof raw !== 'object') return base;

  if (raw.self && typeof raw.self === 'object') {
    for (const c of [0, 1, 2, 3]) {
      const v = raw.self[c] ?? raw.self[String(c)];
      if (v !== undefined && v !== null && Number.isFinite(Number(v))) {
        base.self[c] = Math.max(0, Math.round(Number(v)));
      }
    }
  }
  if (raw.group && typeof raw.group === 'object') {
    for (const pw of [1, 2, 3]) {
      const v = raw.group[pw] ?? raw.group[String(pw)];
      if (v !== undefined && v !== null && Number.isFinite(Number(v))) {
        base.group[pw] = Math.max(0, Math.round(Number(v)));
      }
    }
  }
  const rawPersonal = raw.personal || raw.individual;
  if (rawPersonal && typeof rawPersonal === 'object') {
    for (const dur of [60, 90, 120]) {
      const row = rawPersonal[dur] ?? rawPersonal[String(dur)];
      if (row && typeof row === 'object') {
        for (const pw of [1, 2, 3]) {
          const v = row[pw] ?? row[String(pw)];
          if (v !== undefined && v !== null && Number.isFinite(Number(v))) {
            base.personal[dur][pw] = Math.max(0, Math.round(Number(v)));
          }
        }
      }
    }
  }
  if (raw.intensive && typeof raw.intensive === 'object') {
    for (const dur of [60, 90, 120]) {
      const row = raw.intensive[dur] ?? raw.intensive[String(dur)];
      if (row && typeof row === 'object') {
        for (const pw of [1, 2, 3]) {
          const v = row[pw] ?? row[String(pw)];
          if (v !== undefined && v !== null && Number.isFinite(Number(v))) {
            base.intensive[dur][pw] = Math.max(0, Math.round(Number(v)));
          }
        }
      }
    }
  }
  return base;
}

export const MAX_TARIFF_DISCOUNT = 50;

export function monthlyRatePerSubject(
  tariffId: TariffId,
  callsPerMonth = 2,
  lessonsPerWeek = 1,
  durationMinutes = 60,
  ratesOverride?: TariffRatesMatrix,
): number {
  const rates = ratesOverride ?? TARIFF_RATES;
  if (tariffId === 'self') return rates.self[callsPerMonth] ?? rates.self[2];
  if (tariffId === 'group') return rates.group[lessonsPerWeek] ?? rates.group[1];
  const byDuration = rates[tariffId][durationMinutes] ?? rates[tariffId][60];
  return byDuration[lessonsPerWeek] ?? byDuration[1];
}

/** Сколько месяцев осталось до конца учебного года (май включительно). */
export function monthsUntilExams(now: Date = new Date()): number {
  const endYear = now.getMonth() + 1 <= 5 ? now.getFullYear() : now.getFullYear() + 1;
  const end = new Date(endYear, 4, 31);
  const months = (end.getTime() - now.getTime()) / (1000 * 60 * 60 * 24 * 30.5);
  return Math.max(1, Math.round(months));
}

export function calcPeriodDays(period: 'month' | 'year', now: Date = new Date()): number {
  if (period === 'month') return 30;
  return monthsUntilExams(now) * 30;
}

export interface TariffPriceCalculation {
  monthlyPerSubject: number;
  months: number;
  periodDays: number;
  baseRub: number;
  discountPercent: number;
  totalRub: number;
  totalKopecks: number;
}

export function calculateTariffPrice(params: {
  tariffId: TariffId;
  subjectsCount: number;
  callsPerMonth?: number;
  lessonsPerWeek?: number;
  durationMinutes?: number;
  period?: 'month' | 'year';
  now?: Date;
  ratesOverride?: TariffRatesMatrix;
}): TariffPriceCalculation {
  const count = Math.max(1, params.subjectsCount);
  const period = params.period === 'year' ? 'year' : 'month';
  const now = params.now ?? new Date();
  const months = period === 'year' ? monthsUntilExams(now) : 1;
  const periodDays = calcPeriodDays(period, now);

  const monthlyPerSubject = monthlyRatePerSubject(
    params.tariffId,
    params.callsPerMonth ?? 2,
    params.lessonsPerWeek ?? 1,
    params.durationMinutes ?? 60,
    params.ratesOverride,
  );

  const subjectDiscount = (count - 1) * 5;
  const yearDiscount = period === 'year' ? 10 : 0;
  const discountPercent = Math.min(MAX_TARIFF_DISCOUNT, subjectDiscount + yearDiscount);

  const baseRub = Math.round(monthlyPerSubject * count * months);
  const totalRub = Math.round(baseRub * (1 - discountPercent / 100));
  const totalKopecks = totalRub * 100;

  return {
    monthlyPerSubject,
    months,
    periodDays,
    baseRub,
    discountPercent,
    totalRub,
    totalKopecks,
  };
}

export interface TBankReceiptItem {
  Name: string;
  Price: number;
  Quantity: number;
  Amount: number;
  Tax: 'none';
  PaymentMethod: 'full_prepayment';
  PaymentObject: 'service';
}

/**
 * Формирует позиции чека 54-ФЗ по каждому предмету с точным сведением копеек:
 * сумма Items[].Amount строго равна totalKopecks.
 */
export function buildReceiptItems(
  subjects: string[],
  tariffName: string,
  totalKopecks: number,
  periodLabel: string,
): TBankReceiptItem[] {
  const list = subjects.length > 0 ? subjects : ['Обучение'];
  const count = list.length;
  const perItem = Math.floor(totalKopecks / count);

  const items: TBankReceiptItem[] = list.map((subj, idx) => {
    const isLast = idx === count - 1;
    const itemAmount = isLast ? totalKopecks - perItem * (count - 1) : perItem;
    const name = `${subj} — ${tariffName} (${periodLabel})`.slice(0, 128);
    return {
      Name: name,
      Price: itemAmount,
      Quantity: 1,
      Amount: itemAmount,
      Tax: 'none',
      PaymentMethod: 'full_prepayment',
      PaymentObject: 'service',
    };
  });

  return items;
}

/** Откуда нажали «Оплатить»: нужно, чтобы видеть, какое место работает лучше. */
export const PAY_SOURCES = ['banner', 'summary', 'tariffs', 'locked', 'diary', 'my_tariff', 'other'] as const;
export type PaySource = (typeof PAY_SOURCES)[number];

export function isTariffId(v: unknown): v is TariffId {
  return typeof v === 'string' && (TARIFF_IDS as readonly string[]).includes(v);
}

export function isPaySource(v: unknown): v is PaySource {
  return typeof v === 'string' && (PAY_SOURCES as readonly string[]).includes(v);
}

/** Строка для заметки менеджера: «13.11 05:40 нажал «Оплатить»: тариф group, место: banner». */
export function payIntentNote(tariff: TariffId | null, source: PaySource, now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${pad(now.getDate())}.${pad(now.getMonth() + 1)} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  return `${stamp} нажал «Оплатить»: ${tariff ? `тариф ${tariff}` : 'тариф не выбран'}, место: ${source}`;
}

/** Не даём заметке расти бесконечно: оставляем последние строки. */
export function appendNote(current: string, line: string, maxLines = 12): string {
  const lines = [...(current ? current.split('\n') : []), line];
  return lines.slice(-maxLines).join('\n');
}
