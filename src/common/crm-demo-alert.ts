import { ConfigService } from '@nestjs/config';
import { fetch as undiciFetch } from 'undici';
import type { UserDocument } from '../schemas/user.schema';

/**
 * Уведомление менеджерам о новой демо-регистрации идёт через CRM:
 * POST /api/platform/sync/student с event='registered_demo' — на это событие
 * CRM шлёт в чат менеджеров «НОВАЯ РЕГИСТРАЦИЯ НА ДЕМО-ДОСТУП».
 *
 * Предметы ученик выбирает не на форме регистрации, а на втором шаге
 * (onboarding/demo-courses), поэтому само уведомление отправляется после
 * выбора курсов — с предметами. При регистрации CRM получает только карточку
 * ученика (event='registered_pending', без уведомления), а если курсы так
 * и не выбраны, уведомление уходит по таймеру из DemoLifecycleService.
 *
 * На dev-стенде (нет CRM_API_URL или CRM_API_KEY) ничего не отправляем,
 * чтобы алерты не уходили в боевой чат.
 */
export type CrmDemoEvent = 'registered_pending' | 'registered_demo' | 'demo_courses_selected';

export interface CrmDemoExtra {
  phone?: string;
  telegramId?: string;
  telegramUsername?: string;
  contactMethod?: string;
  courseTitles?: string[];
}

export async function sendCrmDemoSync(
  config: ConfigService,
  user: UserDocument,
  event: CrmDemoEvent,
  subjects: string[],
  extra: CrmDemoExtra = {},
): Promise<boolean> {
  const crmUrl = config.get<string>('CRM_API_URL');
  const crmKey = config.get<string>('CRM_API_KEY');
  if (!crmUrl || !crmKey) return false;

  const body = {
    platform_user_id: String(user._id),
    full_name: user.fullName,
    email: user.email,
    phone: user.phone || extra.phone || undefined,
    telegram_id: extra.telegramId || undefined,
    username: extra.telegramUsername || undefined,
    telegram_username: extra.telegramUsername || undefined,
    grade: String(user.studentProfile?.gradeLevel || 11),
    exam: user.studentProfile?.examType === 'OGE' ? 'ОГЭ' : 'ЕГЭ',
    subjects,
    course_titles: extra.courseTitles,
    // status='demo' вместе с новым учеником CRM тоже считает поводом для
    // уведомления, поэтому до выбора курсов отправляем нейтральный статус
    status: event === 'registered_pending' ? 'pending' : 'demo',
    is_demo: true,
    contact_method: extra.contactMethod || undefined,
    event,
  };

  const res = await undiciFetch(`${crmUrl.replace(/\/+$/, '')}/api/platform/sync/student`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-Key': crmKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  return res.ok;
}
