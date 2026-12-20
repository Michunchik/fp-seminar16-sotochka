/**
 * Единое ФИО человека между Платформой (users.fullName), Дневником и CRM (tgusers).
 *
 * Приоритет источников: ручная правка менеджером/админом/преподавателем в Дневнике/CRM
 * (`fioManual`) > Platform users.fullName (`fioSource: 'platform'`) > метаданные Telegram.
 * Метаданные Telegram (@username, имя в TG) живут отдельно и ФИО не затирают.
 */

export function splitFio(full: string | null | undefined): {
  lastName: string;
  firstName: string;
  patronymic: string;
} {
  const parts = String(full || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return { lastName: '', firstName: '', patronymic: '' };
  if (parts.length === 1) return { lastName: '', firstName: parts[0], patronymic: '' };
  if (parts.length === 2) return { lastName: parts[0], firstName: parts[1], patronymic: '' };
  return { lastName: parts[0], firstName: parts[1], patronymic: parts.slice(2).join(' ') };
}

function isNumericTgId(v: unknown): boolean {
  return /^\d+$/.test(String(v ?? '').trim());
}

function countWords(s: string): number {
  return s.split(/\s+/).filter(Boolean).length;
}

/** ФИО, которое сейчас считается «настоящим» в записи tgusers (не ник из Telegram). */
export function storedRealFullName(tg: Record<string, any> | null | undefined): string {
  if (!tg) return '';
  const full = String(tg.fullName || '').trim();
  if (full && !full.startsWith('@')) return full;
  if (tg.fioManual || tg.fioSource === 'manual' || tg.fioSource === 'platform') {
    const sep = [tg.lastName, tg.firstName, tg.patronymic]
      .map((x) => String(x || '').trim())
      .filter(Boolean)
      .join(' ');
    if (sep && !sep.startsWith('@')) return sep;
  }
  // Старые записи, созданные из Telegram: lastName/firstName — это имя в TG, а не ФИО.
  if (!full && isNumericTgId(tg.telegramId)) return '';
  return '';
}

/** Ручное/более полное ФИО в Дневнике/CRM важнее, чем то, что пришло с Платформы. */
export function hasMoreCompleteManualFio(
  tg: Record<string, any> | null | undefined,
  platformFullName: string,
): boolean {
  if (!tg) return false;
  if (tg.fioManual === true || tg.fioSource === 'manual') return true;
  const stored = storedRealFullName(tg);
  if (!stored) return false;
  const plat = String(platformFullName || '').trim();
  if (!plat) return true;
  return countWords(stored) >= 3 && countWords(stored) > countWords(plat);
}

/**
 * $set для tgusers: подтягивает ФИО (а также email/телефон) с Платформы,
 * не трогая ручное ФИО и метаданные Telegram. Пустой объект — менять нечего.
 */
export function buildPlatformFioUpdateForTgUser(
  tg: Record<string, any> | null | undefined,
  platformUser:
    | { fullName?: string | null; email?: string | null; phone?: string | null }
    | null
    | undefined,
): Record<string, unknown> {
  const upd: Record<string, unknown> = {};
  if (!tg || !platformUser) return upd;

  const email = String(platformUser.email || '').trim().toLowerCase();
  const phone = String(platformUser.phone || '').trim();
  if (email && !String(tg.email || '').trim()) upd.email = email;
  if (phone && !String(tg.phone || '').trim()) upd.phone = phone;

  const full = String(platformUser.fullName || '').trim();
  if (!full || full.startsWith('@') || full.toLowerCase() === email) return upd;
  if (hasMoreCompleteManualFio(tg, full)) return upd;

  // Имя из Telegram, записанное в lastName/firstName старой записью, сохраняем отдельно.
  if (!String(tg.fullName || '').trim() && !tg.fioManual && isNumericTgId(tg.telegramId)) {
    const legacy = [tg.firstName, tg.lastName]
      .map((x) => String(x || '').trim())
      .filter(Boolean)
      .join(' ');
    if (legacy && !tg.tgDisplayName) {
      upd.tgDisplayName = legacy;
      if (tg.firstName && !tg.tgFirstName) upd.tgFirstName = String(tg.firstName).trim();
      if (tg.lastName && !tg.tgLastName) upd.tgLastName = String(tg.lastName).trim();
    }
  }

  const { lastName, firstName, patronymic } = splitFio(full);
  if (String(tg.fullName || '').trim() !== full) upd.fullName = full.slice(0, 120);
  if (String(tg.lastName || '').trim() !== lastName) upd.lastName = lastName;
  if (String(tg.firstName || '').trim() !== firstName) upd.firstName = firstName;
  if (String(tg.patronymic || '').trim() !== patronymic) upd.patronymic = patronymic;
  if (tg.fioSource !== 'platform') upd.fioSource = 'platform';
  return upd;
}
