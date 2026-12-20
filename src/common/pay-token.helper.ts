import { timingSafeEqual } from 'crypto';
import type { Connection } from 'mongoose';

export interface PaidAccessTokenDoc {
  _id: string;
  shortId: string;
  sig: string;
  orderId: string;
  amountRub?: number;
  subjects?: string[];
  examType?: string;
  examLabel?: string;
  formatCode?: string;
  formatLabel?: string;
  billingMode?: 'lessons' | 'days' | 'days_and_calls' | string;
  periodDays?: number;
  callsPerMonth?: number;
  expiresAt?: string;
  needsTariffReview?: boolean;
  email?: string;
  clientId?: string;
  clientName?: string;
  clientUsername?: string;
  studentId?: string;
  studentName?: string;
  studentUsername?: string;
  studentTgId?: string;
  isSelfStudent?: boolean;
  phone?: string;
  teacherId?: string;
  teacherPlatformId?: string;
  teacherTgUserId?: string;
  teacherTelegramId?: string;
  teacherName?: string;
  lessonsAdded?: number;
  platformRedeemedBy?: string;
  platformRedeemedAt?: Date;
  diaryRedeemedBy?: string;
  diaryRedeemedTgId?: string;
  diaryRedeemedAt?: Date;
}

export interface TeacherInviteTokenDoc {
  _id: string;
  shortId: string;
  sig: string;
  tgUserId: string;
  telegramId?: string;
  username?: string;
  fullName?: string;
  phone?: string;
  email?: string;
  subjects?: string[];
  redeemedBy?: string | null;
  redeemedAt?: Date | null;
  createdAt?: Date;
}

/**
 * Проверка подписанного токена приглашения преподавателя (`teacher_invite_tokens`).
 */
export async function verifyTeacherInviteToken(
  db: Connection,
  rawToken: string,
): Promise<TeacherInviteTokenDoc | null> {
  const cleaned = String(rawToken || '').trim();
  const dotIdx = cleaned.indexOf('.');
  if (dotIdx <= 0 || dotIdx >= cleaned.length - 1) return null;

  const shortId = cleaned.slice(0, dotIdx).trim();
  const sig = cleaned.slice(dotIdx + 1).trim();
  if (!shortId || !sig || sig.includes('.')) return null;

  const col = db.collection('teacher_invite_tokens');
  const doc = (await col.findOne({ _id: shortId as any })) as TeacherInviteTokenDoc | null;
  if (!doc || !doc.sig) return null;

  const expectedBuf = Buffer.from(String(doc.sig), 'utf8');
  const actualBuf = Buffer.from(sig, 'utf8');
  if (expectedBuf.length !== actualBuf.length) return null;
  if (!timingSafeEqual(expectedBuf, actualBuf)) return null;

  return doc;
}

/**
 * Безопасная проверка подписи и загрузка документа из коллекции `paid_access_tokens`.
 * Используется при регистрации (/auth/register), предпросмотре (/auth/pay-token/:token)
 * и активации уже авторизованным пользователем (/users/redeem-pay-token).
 */
export async function verifyPaidAccessToken(
  db: Connection,
  rawToken: string,
): Promise<PaidAccessTokenDoc | null> {
  const cleaned = String(rawToken || '').trim();
  const dotIdx = cleaned.indexOf('.');
  if (dotIdx <= 0 || dotIdx >= cleaned.length - 1) return null;

  const shortId = cleaned.slice(0, dotIdx).trim();
  const sig = cleaned.slice(dotIdx + 1).trim();
  if (!shortId || !sig || sig.includes('.')) return null;

  const col = db.collection('paid_access_tokens');
  const doc = (await col.findOne({ _id: shortId as any })) as PaidAccessTokenDoc | null;
  if (!doc || !doc.sig) return null;

  const expectedBuf = Buffer.from(String(doc.sig), 'utf8');
  const actualBuf = Buffer.from(sig, 'utf8');
  if (expectedBuf.length !== actualBuf.length) return null;
  if (!timingSafeEqual(expectedBuf, actualBuf)) return null;

  return doc;
}

export function buildDiaryPaidDeepLink(shortId: string): string {
  const botUsername = (process.env.DIARY_BOT_USERNAME || 'sotochka_onlineschool_bot').trim().replace(/^@/, '');
  return `https://t.me/${botUsername}?start=pay_${shortId}`;
}
