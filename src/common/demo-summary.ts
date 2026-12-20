/** Итоги демо ученика: считаем из его попыток и прогресса, без отдельного хранилища. */

export interface DemoAttemptLite {
  percentage: number;
  /** 0 при попытке, где всё ждёт проверки преподавателем: в средний процент не идёт */
  maxScore?: number;
  manualCount?: number;
  spentTimeSeconds: number;
  createdAt?: Date | string;
}

export interface DemoSummary {
  testsDone: number;
  /** средний результат по тестам, % (null, если тестов не было) */
  avgPercent: number | null;
  bestPercent: number | null;
  /** тесты с результатом ниже порога: «пробелы» */
  weakTests: number;
  topicsMastered: number;
  minutesSpent: number;
  /** короткий вывод для ученика */
  headline: string;
  /** что сделать дальше */
  nextStep: string;
}

/** Ниже этого процента тест считаем пробелом. */
export const WEAK_PERCENT = 60;

export function buildDemoSummary(attempts: DemoAttemptLite[], topicsMastered: number): DemoSummary {
  const testsDone = attempts.length;
  const pcts = attempts.filter((a) => !(a.maxScore === 0 && (a.manualCount ?? 0) > 0)).map((a) => Math.max(0, Math.min(100, Number(a.percentage) || 0)));
  const avgPercent = pcts.length ? Math.round(pcts.reduce((s, p) => s + p, 0) / pcts.length) : null;
  const bestPercent = pcts.length ? Math.round(Math.max(...pcts)) : null;
  const weakTests = pcts.filter((p) => p < WEAK_PERCENT).length;
  const minutesSpent = Math.round(attempts.reduce((s, a) => s + (Number(a.spentTimeSeconds) || 0), 0) / 60);

  let headline: string;
  let nextStep: string;
  if (testsDone === 0 && topicsMastered === 0) {
    headline = 'Вы пока ничего не решали.';
    nextStep = 'Пройдите один короткий тест, и здесь появится ваша картина подготовки.';
  } else if (weakTests > 0) {
    headline = `Вы решили ${testsDone} ${plural(testsDone, 'тест', 'теста', 'тестов')}, в ${weakTests} из них есть пробелы.`;
    nextStep = 'Разобрать пробелы с проверкой домашних заданий проще всего на полном курсе.';
  } else {
    headline = `Вы решили ${testsDone} ${plural(testsDone, 'тест', 'теста', 'тестов')}, ${avgPercent === null ? 'ответы у преподавателя на проверке' : `средний результат ${avgPercent}%`}.`;
    nextStep = 'Хороший старт. На полном курсе можно закрепить его и дойти до цели.';
  }

  return { testsDone, avgPercent, bestPercent, weakTests, topicsMastered, minutesSpent, headline, nextStep };
}

function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m100 >= 11 && m100 <= 14) return many;
  if (m10 === 1) return one;
  if (m10 >= 2 && m10 <= 4) return few;
  return many;
}
