/**
 * Проверка краткого ответа с частичным баллом по правилам ФИПИ.
 *
 * Раньше ответ засчитывался только целиком: за задание на 2 балла с одной
 * ошибкой ученик получал 0, хотя на экзамене получил бы 1. Теперь для заданий
 * с ответом-последовательностью цифр (соответствия, последовательности,
 * «выберите три верных») каждая ошибка снимает один балл: 2 балла — одна
 * ошибка даёт 1; 3 балла — одна ошибка 2, две ошибки 1; «Русский язык» №8
 * на 5 баллов — минус балл за каждую неверную позицию.
 *
 * Ещё два правила, которых не было на сервере:
 *  - засчитываются все варианты из answers (плеер их уже принимал, а итоговый
 *    балл считался только по первому, и ответ «53» при эталоне «35/53»
 *    получал 0 в итоге при «верно» на мгновенной проверке);
 *  - в заданиях «выберите N верных» порядок цифр не важен, как и на экзамене.
 *
 * Числовые ответы (математика, физика, информатика, расчётные задачи) частичного
 * балла не получают: «1251» при эталоне «1250» — это неверный ответ, а не
 * «одна ошибка».
 *
 * Копия логики живёт в apps/web/lib/answer-grading.ts (мгновенная проверка в
 * плеере) — правки вносить в оба файла.
 */

export interface GradableTask {
  answer?: string | null;
  answers?: unknown;
  points?: number | null;
  subject?: string | null;
  condition?: string | null;
}

export interface GradeResult {
  /** Ответ полностью верный. */
  correct: boolean;
  /** Сколько баллов заработано (0..points). */
  earned: number;
  /** Максимум за задание. */
  points: number;
}

const NO_PARTIAL_SUBJECTS = new Set(['Математика', 'Физика', 'Информатика']);

export function normalizeAnswer(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/,/g, '.')
    .replace(/\.+$/, '');
}

/** Эталон и все допустимые варианты ответа, нормализованные, без повторов. */
export function expectedVariants(task: GradableTask): string[] {
  const out: string[] = [];
  const push = (v: unknown) => {
    const n = normalizeAnswer(v);
    if (n && !out.includes(n)) out.push(n);
  };
  push(task.answer);
  if (Array.isArray(task.answers)) {
    for (const group of task.answers) {
      if (Array.isArray(group)) group.forEach(push);
      else push(group);
    }
  }
  return out;
}

const sortChars = (s: string) => s.split('').sort().join('');

const UNORDERED_HINT =
  /в\s+любом\s+порядке|верн(ых|ые)\s+(ответ|утвержд|сужд|характерист|признак|положен|высказыв)|выбер(ите|и)\s+(два|две|три|четыре|пять)|выпишите\s+(два|две|три)|выпада(ют|ющих)/i;
const ORDERED_HINT = /последовательност|соответстви/i;

/** Задание вида «выберите N верных»: порядок цифр в ответе не важен. */
export function isUnorderedTask(task: GradableTask, variants = expectedVariants(task)): boolean {
  const digitVariants = variants.filter((v) => /^\d{2,}$/.test(v));
  for (let i = 0; i < digitVariants.length; i++) {
    for (let j = i + 1; j < digitVariants.length; j++) {
      const a = digitVariants[i];
      const b = digitVariants[j];
      if (a !== b && a.length === b.length && sortChars(a) === sortChars(b)) return true;
    }
  }
  const text = String(task.condition ?? '').replace(/<[^>]+>/g, ' ');
  if (!text) return false;
  return UNORDERED_HINT.test(text) && !ORDERED_HINT.test(text);
}

function levenshtein(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

/** Число ошибок в ответе-последовательности относительно эталона. */
function countErrors(given: string, expected: string, unordered: boolean): number {
  if (unordered) {
    const left = expected.split('');
    let extra = 0;
    for (const ch of given) {
      const k = left.indexOf(ch);
      if (k >= 0) left.splice(k, 1);
      else extra++;
    }
    // Неверная цифра вместо верной — одна ошибка, а не две.
    return Math.max(left.length, extra);
  }
  if (given.length === expected.length) {
    let diff = 0;
    for (let i = 0; i < given.length; i++) if (given[i] !== expected[i]) diff++;
    return diff;
  }
  return levenshtein(given, expected);
}

export function gradeShortAnswer(givenRaw: unknown, task: GradableTask): GradeResult {
  const points = Math.max(1, Number(task.points) || 1);
  const given = normalizeAnswer(givenRaw);
  const variants = expectedVariants(task);
  if (!given || variants.length === 0) return { correct: false, earned: 0, points };

  if (variants.includes(given)) return { correct: true, earned: points, points };

  const givenNum = Number(given);
  const primaryNum = Number(variants[0]);
  if (given !== '' && Number.isFinite(givenNum) && Number.isFinite(primaryNum) && Math.abs(givenNum - primaryNum) < 1e-9) {
    return { correct: true, earned: points, points };
  }

  const unordered = isUnorderedTask(task, variants);
  if (unordered && /^\d{2,}$/.test(given)) {
    const g = sortChars(given);
    if (variants.some((v) => /^\d{2,}$/.test(v) && sortChars(v) === g)) {
      return { correct: true, earned: points, points };
    }
  }

  if (points < 2 || NO_PARTIAL_SUBJECTS.has(String(task.subject ?? '')) || !/^\d+$/.test(given)) {
    return { correct: false, earned: 0, points };
  }

  const digitVariants = variants.filter((v) => /^\d{2,}$/.test(v));
  if (digitVariants.length === 0) return { correct: false, earned: 0, points };

  const errors = Math.min(...digitVariants.map((v) => countErrors(given, v, unordered)));
  const earned = Math.max(0, Math.min(points - 1, points - errors));
  return { correct: false, earned, points };
}
