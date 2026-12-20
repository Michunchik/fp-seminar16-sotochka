import { createHash } from 'crypto';

export function normalizeAnswerText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, '').replace(/,/g, '.').replace(/\.+$/, '');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function notDeletedFilter(): Record<string, any> {
  return { $or: [{ deletedAt: null }, { deletedAt: { $exists: false } }] };
}

/**
 * Безопасно добавляет условие к mongo-запросу, не перезаписывая существующий $or.
 */
export function andFilter(match: Record<string, any>, condition: Record<string, any>): Record<string, any> {
  if (match.$and) {
    match.$and.push(condition);
  } else if (match.$or) {
    match.$and = [{ $or: match.$or }, condition];
    delete match.$or;
  } else {
    Object.assign(match, condition);
  }
  return match;
}

/**
 * Натуральная сортировка номеров заданий: «2» раньше «10».
 */
export function naturalSortBank(a: string, b: string): number {
  const matchA = (a || '').match(/^(\d+(?:\.\d+)*)/);
  const matchB = (b || '').match(/^(\d+(?:\.\d+)*)/);
  if (matchA && matchB) {
    const partsA = matchA[1].split('.').map(Number);
    const partsB = matchB[1].split('.').map(Number);
    for (let i = 0; i < Math.max(partsA.length, partsB.length); i++) {
      const numA = partsA[i] ?? -1;
      const numB = partsB[i] ?? -1;
      if (numA !== numB) return numA - numB;
    }
  }
  return (a || '').localeCompare(b || '', 'ru', { numeric: true });
}

/**
 * Интеллектуальный склейщик и нормализатор составных, OCR и LaTeX-ответов.
 */
export function formatCompositeAnswer(
  answersRaw: any,
  singleAnswerRaw?: any,
): { answer: string; answers: any[][] } {
  let answersList: any[][] = [];
  let answerStr = '';

  if (Array.isArray(answersRaw) && answersRaw.length > 0) {
    const flatStrings: string[] = answersRaw.map((group: any) =>
      Array.isArray(group) ? group.map((s: any) => String(s ?? '')).join('') : String(group ?? ''),
    );

    const hasEscapeChunks = flatStrings.some(
      (s) => s.trim() === '\\' || s.trim() === '\\\\' || s.includes('$'),
    );
    const isMultiPart = flatStrings.some((s) => /^[а-яa-z]\)/i.test(s.trim()));

    if ((hasEscapeChunks || isMultiPart) && flatStrings.length > 1) {
      const tokens: string[] = [];
      for (const str of flatStrings) {
        const trimmed = str.trim();
        if (!trimmed) continue;
        if (trimmed === '\\' || trimmed === '\\\\') {
          if (tokens.length > 0) {
            const last = tokens[tokens.length - 1];
            if (
              !last.endsWith(';') &&
              !last.endsWith(';\n') &&
              !last.endsWith('\n') &&
              !last.endsWith(' ')
            ) {
              tokens.push('; ');
            }
          }
        } else {
          tokens.push(trimmed);
        }
      }

      const combined = tokens
        .join('')
        .replace(/\s*;\s*;\s*/g, '; ')
        .replace(/;\s*(\$\n\n|\n\n)/g, '$1')
        .replace(/\$\s*\$/g, ' ')
        .trim();

      answerStr = combined;
      answersList = [[combined]];
    } else {
      answersList = answersRaw.map((ansGroup: any) =>
        Array.isArray(ansGroup)
          ? ansGroup.map((a: any) => String(a).trim())
          : [String(ansGroup).trim()],
      );
      answerStr =
        singleAnswerRaw !== undefined &&
        singleAnswerRaw !== null &&
        String(singleAnswerRaw).trim()
          ? String(singleAnswerRaw).trim()
          : answersList[0]?.[0] ?? '';
    }
  } else if (singleAnswerRaw !== undefined && singleAnswerRaw !== null) {
    answerStr = String(singleAnswerRaw).trim();
    answersList = answerStr ? [[answerStr]] : [];
  }

  return { answer: answerStr, answers: answersList };
}
