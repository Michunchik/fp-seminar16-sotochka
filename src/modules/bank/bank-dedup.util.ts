import { createHash } from 'crypto';

/**
 * Очищает название темы от мягких переносов (\xad), управляющих символов и лишних пробелов.
 */
export function cleanTheme(theme: unknown): string {
  if (typeof theme !== 'string') return '';
  return theme
    .replace(/\u00ad/g, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Валидирует и очищает номер задания (exam_task_type).
 * В старых выгрузках ФИПИ в exam_task_type иногда попадали 6-символьные hex-ID
 * (например, "226148", "586441", "051640", "404345"). Такие значения нельзя
 * сохранять как номера ЕГЭ/ОГЭ — они переносятся в extractedSourceId, а номер
 * возвращается как null.
 */
export function sanitizeExamTaskType(
  raw: unknown,
  source?: string,
): { examTaskType: string | null; extractedSourceId: string | null } {
  if (raw === null || raw === undefined) {
    return { examTaskType: null, extractedSourceId: null };
  }
  const s = String(raw).trim();
  if (!s) return { examTaskType: null, extractedSourceId: null };

  const low = s.toLowerCase();
  if (low === 'undefined' || low === 'null' || low === 'none' || low === 'не указано') {
    return { examTaskType: null, extractedSourceId: null };
  }

  // Явные 5+ hex/цифровые ID ФИПИ или длинные числа (>= 3 цифр) не являются номерами КИМ
  if (/^[0-9a-f]{5,}$/i.test(s) || /^\d{3,}$/.test(s)) {
    return { examTaskType: null, extractedSourceId: s };
  }

  // Чистые номера заданий ЕГЭ/ОГЭ: 1..34, 1а, Д8, Д8 C1, C1..C6, С1..С6
  if (/^(?:Д\d{1,2}(?:\s+[СC]\d{1,2})?|[СC]\d{1,2}|\d{1,2}[а-яА-Яa-zA-Z]?)$/i.test(s)) {
    const numOnly = s.match(/^(\d+)$/);
    if (numOnly) {
      const n = Number(numOnly[1]);
      if (n >= 1 && n <= 40) {
        return { examTaskType: String(n), extractedSourceId: null };
      }
      return { examTaskType: null, extractedSourceId: s };
    }
    return { examTaskType: s, extractedSourceId: null };
  }

  // Для ФИПИ всё остальное, не похожее на 1..40, сбрасываем в null
  if (source && source.toLowerCase().includes('фипи')) {
    return { examTaskType: null, extractedSourceId: s.length >= 5 ? s : null };
  }

  // Короткие составные значения из других источников (например, "21-24")
  if (s.length <= 16 && /\d/.test(s)) {
    return { examTaskType: s, extractedSourceId: null };
  }

  return { examTaskType: null, extractedSourceId: null };
}

/**
 * Каноническая нормализация текста условия для кросс-источниковой дедупликации.
 * Нивелирует различия между ФИПИ, Решу ЕГЭ и Стомат:
 *  - мягкие переносы, неразрывные пробелы, регистр
 *  - ведущие префиксы ("Задача 1.", "**1.**", "№ 12.")
 *  - скобочные делимитеры \(..\), \[..\] -> $..$, $$..$$
 *  - пробелы внутри формул и вокруг пунктуации
 *  - HTML-обёртки без потери текстового содержимого
 */
export function normalizeConditionForHash(condition: unknown): string {
  if (typeof condition !== 'string' || !condition.trim()) return '';
  let text = condition
    .replace(/\u00ad/g, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00a0/g, ' ')
    .trim();

  // Удаляем обёртку общего текста, если нужно сохранить смысл, просто убираем теги
  text = text.replace(/<br\s*\/?>/gi, ' ');
  text = text.replace(/<[^>]+>/g, ' ');

  // Снимаем ведущие префиксы вида "Задача 1.", "**1.**", "№ 3)"
  text = text.replace(/^(?:\*{0,2}(?:задача|задание|№)?\s*\d+[.):]\*{0,2}\s*)+/i, '');

  // Унифицируем LaTeX-делимитеры
  text = text.replace(/\\\[([\s\S]*?)\\\]/g, (_, inner) => ` $$${inner}$$ `);
  text = text.replace(/\\\(([\s\S]*?)\\\)/g, (_, inner) => ` $${inner}$ `);

  // Убираем декоративные markdown-символы
  text = text.replace(/[*_`~]/g, '');
  text = text.toLowerCase();
  // Десятичная запятая/точка в числах -> точка
  text = text.replace(/(\d),(\d)/g, '$1.$2');
  text = text.replace(/[−–—]/g, '-');
  text = text.replace(/\s+/g, ' ').trim();
  // Убираем хвостовые точки/пробелы
  text = text.replace(/[.]+$/, '').trim();
  return text;
}

function normalizeImageSignature(img: unknown): string {
  const raw = typeof img === 'string' ? img : ((img as any)?.url || (img as any)?.src || '');
  if (!raw || typeof raw !== 'string') return '';
  const s = raw.trim();
  if (!s) return '';
  if (s.startsWith('data:image')) {
    return 'data:' + createHash('sha1').update(s).digest('hex').slice(0, 16);
  }
  try {
    const u = new URL(s);
    return (u.pathname + u.search).toLowerCase();
  } catch {
    return s.toLowerCase();
  }
}

/**
 * Вычисляет SHA-256 content_hash по нормализованному условию и сигнатурам чертежей.
 */
export function computeContentHash(condition: unknown, conditionImages?: unknown[]): string {
  const normCond = normalizeConditionForHash(condition);
  const imgSigs = Array.isArray(conditionImages)
    ? conditionImages.map(normalizeImageSignature).filter(Boolean).sort()
    : [];
  const payload = `${normCond}||imgs:${imgSigs.join('|')}`;
  return createHash('sha256').update(payload).digest('hex');
}

const MINHASH_SEEDS: ReadonlyArray<[number, number]> = Array.from({ length: 32 }, (_, i) => [
  (2654435761 + i * 1013904223) >>> 0,
  (1664525 + i * 22695477) >>> 0,
]);

function fnv1a32(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * Разбивает нормализованное условие на токены и строит множество 3-словных шинглов.
 */
export function buildShingleSet(condition: unknown): Set<string> {
  const norm = normalizeConditionForHash(condition);
  if (!norm) return new Set();
  const tokens = norm.match(/[\p{L}\p{N}]+/gu) || [];
  if (tokens.length === 0) return new Set();
  if (tokens.length < 3) {
    return new Set([tokens.join(' ')]);
  }
  const shingles = new Set<string>();
  for (let i = 0; i <= tokens.length - 3; i++) {
    shingles.add(`${tokens[i]} ${tokens[i + 1]} ${tokens[i + 2]}`);
  }
  return shingles;
}

/**
 * 32-элементная MinHash-сигнатура условия задачи для O(N) поиска похожих (>= 85%).
 */
export function computeShingleSignature(condition: unknown): number[] {
  const shingles = buildShingleSet(condition);
  if (shingles.size === 0) return [];
  const hashes = Array.from(shingles, fnv1a32);
  const sig = new Array<number>(MINHASH_SEEDS.length);
  for (let i = 0; i < MINHASH_SEEDS.length; i++) {
    const [a, b] = MINHASH_SEEDS[i];
    let minVal = 0xffffffff;
    for (let j = 0; j < hashes.length; j++) {
      const v = (Math.imul(a, hashes[j]) + b) >>> 0;
      if (v < minVal) minVal = v;
    }
    sig[i] = minVal;
  }
  return sig;
}

export function estimateSignatureSimilarity(sigA: number[], sigB: number[]): number {
  if (!sigA?.length || !sigB?.length || sigA.length !== sigB.length) return 0;
  let same = 0;
  for (let i = 0; i < sigA.length; i++) {
    if (sigA[i] === sigB[i]) same++;
  }
  return same / sigA.length;
}

export function exactShingleJaccard(condA: unknown, condB: unknown): number {
  const a = buildShingleSet(condA);
  const b = buildShingleSet(condB);
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  for (const item of smaller) {
    if (larger.has(item)) intersection++;
  }
  const union = a.size + b.size - intersection;
  return union > 0 ? intersection / union : 0;
}

function normalizeAnswerCompare(ans: unknown): string {
  if (typeof ans !== 'string') return '';
  return ans.trim().toLowerCase().replace(/\s+/g, '').replace(/,/g, '.').replace(/\.+$/, '');
}

function mergeStringLists(a?: unknown[], b?: unknown[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const list of [a || [], b || []]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function isPlaceholderTheme(theme?: string | null): boolean {
  if (!theme) return true;
  const low = theme.trim().toLowerCase();
  return !low || low === 'без темы' || low === 'общая тема' || low === 'undefined';
}

export interface MergeConflict {
  field: string;
  existing: any;
  incoming: any;
}

/**
 * Неразрушающее слияние Smart Enrich:
 * - никогда не затирает существующие решения/ответы/картинки/номера ЕГЭ пустыми значениями
 * - никогда не понижает verified_answer=true до false
 * - апгрейдит непроверенную задачу при появлении подтверждённого ответа или решения
 * - объединяет sources, external_ids, topic_ids и медиа без дублей
 */
export function smartEnrichMerge(
  existing: Record<string, any>,
  incoming: Record<string, any>,
): {
  mergedFields: Record<string, any>;
  changedFields: string[];
  conflicts: MergeConflict[];
} {
  const mergedFields: Record<string, any> = {};
  const changedFields: string[] = [];
  const conflicts: MergeConflict[] = [];

  const existingVerified = Boolean(existing.verified_answer ?? existing.answer_verified);
  const incomingVerified = Boolean(incoming.verified_answer ?? incoming.answer_verified);

  const existingAns = String(existing.answer || existing.answers?.[0]?.[0] || '').trim();
  const incomingAns = String(incoming.answer || incoming.answers?.[0]?.[0] || '').trim();

  // 1. Ответ и верификация
  if (incomingAns && !existingAns) {
    mergedFields.answer = incomingAns;
    mergedFields.answers = incoming.answers?.length ? incoming.answers : [[incomingAns]];
    changedFields.push('answer');
  } else if (incomingAns && existingAns) {
    const normEx = normalizeAnswerCompare(existingAns);
    const normIn = normalizeAnswerCompare(incomingAns);
    if (normEx !== normIn) {
      if (!existingVerified && incomingVerified) {
        mergedFields.answer = incomingAns;
        mergedFields.answers = incoming.answers?.length ? incoming.answers : [[incomingAns]];
        changedFields.push('answer');
      } else {
        conflicts.push({ field: 'answer', existing: existingAns, incoming: incomingAns });
      }
    }
  }

  if (!existingVerified && incomingVerified && (incomingAns || existingAns)) {
    mergedFields.verified_answer = true;
    mergedFields.answer_verified = true;
    changedFields.push('verified_answer');
  }

  // 2. Решение
  const existingSol = String(existing.solution || '').trim();
  const incomingSol = String(incoming.solution || '').trim();
  if (!existingSol && incomingSol) {
    mergedFields.solution = incoming.solution;
    changedFields.push('solution');
  }

  // 3. Номер задания (exam_task_type)
  const existingExamTask = existing.exam_task_type ? String(existing.exam_task_type).trim() : '';
  const incomingExamTask = incoming.exam_task_type ? String(incoming.exam_task_type).trim() : '';
  if (!existingExamTask && incomingExamTask) {
    mergedFields.exam_task_type = incomingExamTask;
    changedFields.push('exam_task_type');
  }

  // 4. Тема
  if (isPlaceholderTheme(existing.theme) && !isPlaceholderTheme(incoming.theme)) {
    mergedFields.theme = incoming.theme;
    changedFields.push('theme');
  }

  // 5. Детализация ответа
  if (!existing.is_detailed_answer && incoming.is_detailed_answer && !existingAns) {
    mergedFields.is_detailed_answer = true;
    mergedFields.answer_type = incoming.answer_type || 'Развернутый ответ';
    changedFields.push('answer_type');
  }

  // 6. Массивы медиа и тем
  const nextCondImgs = mergeStringLists(existing.condition_images, incoming.condition_images);
  if (nextCondImgs.length > (existing.condition_images?.length || 0)) {
    mergedFields.condition_images = nextCondImgs;
    changedFields.push('condition_images');
  }

  const nextSolImgs = mergeStringLists(existing.solution_images, incoming.solution_images);
  if (nextSolImgs.length > (existing.solution_images?.length || 0)) {
    mergedFields.solution_images = nextSolImgs;
    changedFields.push('solution_images');
  }

  const nextFiles = mergeStringLists(existing.answer_files, incoming.answer_files);
  if (nextFiles.length > (existing.answer_files?.length || 0)) {
    mergedFields.answer_files = nextFiles;
    changedFields.push('answer_files');
  }

  const nextTopics = mergeStringLists(existing.topic_ids, incoming.topic_ids);
  if (nextTopics.length > (existing.topic_ids?.length || 0)) {
    mergedFields.topic_ids = nextTopics;
    changedFields.push('topic_ids');
  }

  // 7. Происхождение (sources и external_ids)
  const existingSources = mergeStringLists(
    existing.sources,
    existing.source ? [existing.source] : [],
  );
  const nextSources = mergeStringLists(
    existingSources,
    incoming.source ? [incoming.source, ...(incoming.sources || [])] : incoming.sources,
  );
  if (nextSources.length > (existing.sources?.length || 0)) {
    mergedFields.sources = nextSources;
    if (!existing.sources?.length) {
      // первичное заполнение массива sources не считаем изменением контента, если источник тот же
      if (nextSources.length > 1) changedFields.push('sources');
    } else {
      changedFields.push('sources');
    }
  }

  const existingExt: Array<{ source: string; id: string; guid: string }> = Array.isArray(existing.external_ids)
    ? [...existing.external_ids]
    : [];
  const extKeys = new Set(existingExt.map((e) => `${e.source}:${e.guid}:${e.id}`));
  let extAdded = false;
  const incomingCandidates: Array<{ source: string; id: string; guid: string }> = [
    ...(Array.isArray(incoming.external_ids) ? incoming.external_ids : []),
  ];
  if (incoming.source || incoming.guid || incoming.source_id) {
    incomingCandidates.push({
      source: String(incoming.source || ''),
      id: String(incoming.source_id || incoming.id || ''),
      guid: String(incoming.guid || ''),
    });
  }
  for (const cand of incomingCandidates) {
    if (!cand.guid && !cand.id) continue;
    const k = `${cand.source}:${cand.guid}:${cand.id}`;
    if (!extKeys.has(k)) {
      extKeys.add(k);
      existingExt.push(cand);
      extAdded = true;
    }
  }
  if (extAdded) {
    mergedFields.external_ids = existingExt;
  }

  if (!existing.source_id && incoming.source_id) {
    mergedFields.source_id = incoming.source_id;
  }
  if (!existing.content_hash && incoming.content_hash) {
    mergedFields.content_hash = incoming.content_hash;
  }
  if ((!existing.shingle_hashes || existing.shingle_hashes.length === 0) && incoming.shingle_hashes?.length) {
    mergedFields.shingle_hashes = incoming.shingle_hashes;
  }

  return { mergedFields, changedFields, conflicts };
}
