/**
 * Функциональные инструменты (занятие 15 курса ФП).
 *
 * Базовые map / filter / reduce / flat (concat) / flatMap (concatMap) берём
 * из стандартной библиотеки, здесь только то, чего в ней нет.
 * Ни один инструмент не меняет переданный массив или объект: результат
 * всегда новый. Циклы и накопители спрятаны внутри инструментов, чтобы
 * их не было в коде, который ими пользуется.
 */

/** Разложить элементы по группам: ключ группы считает keyOf. Порядок внутри группы сохраняется. */
export function groupBy<T, K extends string>(xs: readonly T[], keyOf: (x: T) => K): Record<K, T[]> {
  return xs.reduce(
    (groups, x) => {
      const key = keyOf(x);
      (groups[key] ??= []).push(x); // groups — свой накопитель, не аргумент
      return groups;
    },
    {} as Record<K, T[]>,
  );
}

/** Сколько элементов попало в каждую группу. */
export function frequenciesBy<T, K extends string>(xs: readonly T[], keyOf: (x: T) => K): Partial<Record<K, number>> {
  return xs.reduce(
    (counts, x) => {
      const key = keyOf(x);
      counts[key] = (counts[key] ?? 0) + 1;
      return counts;
    },
    {} as Partial<Record<K, number>>,
  );
}

/** Значения одного поля каждого элемента. */
export const pluck = <T, F extends keyof T>(xs: readonly T[], field: F): T[F][] => xs.map((x) => x[field]);

/** Без повторов, в порядке первого появления. */
export const uniq = <T>(xs: readonly T[]): T[] => [...new Set(xs)];

/** map по значениям объекта: ключи те же, значения пересчитаны. */
export function mapValues<V, R>(obj: Readonly<Record<string, V>>, f: (value: V, key: string) => R): Record<string, R> {
  return Object.fromEntries(Object.entries(obj).map(([key, value]) => [key, f(value, key)]));
}

// ---------------------------------------------------------------------------
// Свои обобщённые инструменты (в занятии 15 их нет)
// ---------------------------------------------------------------------------

/**
 * Сумма того, что считает amountOf, по всем элементам.
 * Родня maxKey: тот же «проход с ключевой функцией», только свёртка — сложение.
 * Заменяет повторяющийся `xs.reduce((s, x) => s + x.поле, 0)`.
 */
export const sumBy = <T>(xs: readonly T[], amountOf: (x: T) => number): number =>
  xs.reduce((total, x) => total + amountOf(x), 0);

/**
 * Последовательность seed, next(seed), next(next(seed)), … пока keepGoing истинно.
 * Обобщение range: range(a, b) = iterateWhile(a, (n) => n + 1, (n) => n < b),
 * но шаг — любая функция, поэтому работает и с датами, и со строками.
 * Цикл живёт здесь, чтобы его не было в вызывающем коде.
 */
export function iterateWhile<T>(seed: T, next: (x: T) => T, keepGoing: (x: T) => boolean): T[] {
  const out: T[] = [];
  for (let x = seed; keepGoing(x); x = next(x)) out.push(x);
  return out;
}
