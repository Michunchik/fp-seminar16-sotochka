import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Model } from 'mongoose';
import { User, UserDocument, UserRole } from '../../schemas/user.schema';
import { NotificationType } from '../../schemas/notification.schema';
import { NotificationsService } from '../notifications/notifications.service';
import { MailService } from '../mail/mail.service';
import { sendCrmDemoSync } from '../../common/crm-demo-alert';

const HOUR_MS = 60 * 60 * 1000;

type Stage = 'day1' | 'ending' | 'expired' | 'expired_d3';

interface Reminder {
  title: string;
  body: string;
  cta: string;
}

const REMINDERS: Record<Stage, Reminder> = {
  day1: {
    title: 'Как проходит демо?',
    body: 'Попробуйте решить тест по теме: сразу видно, где пробелы. Если нужна помощь с выбором курса, нажмите «Продолжить», менеджер подскажет.',
    cta: 'Открыть кабинет',
  },
  ending: {
    title: 'Завтра демо-доступ закончится',
    body: 'Чтобы не потерять прогресс и продолжить подготовку, нажмите «Продолжить»: менеджер подберёт курс и тариф.',
    cta: 'Продолжить подготовку',
  },
  expired: {
    title: 'Демо-доступ закончился',
    body: 'Ваши результаты сохранены. Напишите менеджеру в Telegram (кнопка в кабинете): он подберёт курс и тариф и поможет вернуться к занятиям.',
    cta: 'Продолжить подготовку',
  },
  expired_d3: {
    title: 'Мы сохранили ваш прогресс',
    body: 'Прошло несколько дней после демо. Если вы ещё готовитесь к экзамену, напишите менеджеру в Telegram (кнопка в кабинете): подберём курс под ваш уровень.',
    cta: 'Написать менеджеру',
  },
};

/**
 * Напоминания демо-ученикам в нужные моменты: через сутки после регистрации,
 * за день до конца, после окончания и через 3 дня после. Уходят в колокольчик
 * кабинета и на почту (если почта настроена). Каждое напоминание отправляется
 * один раз: этап сначала «занимается» атомарной записью в профиль, потом уходит.
 * Тем, кто уже оплатил, отказался или нажал «Продолжить», напоминаний нет.
 */
@Injectable()
export class DemoLifecycleService {
  private readonly logger = new Logger(DemoLifecycleService.name);

  constructor(
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    private notifications: NotificationsService,
    private mail: MailService,
    private config: ConfigService,
  ) {}

  /** Какой этап наступил (самый поздний из подходящих), либо null. */
  static pickStage(registeredAt: Date, expiresAt: Date, now = Date.now()): Stage | null {
    const sinceExpiry = now - expiresAt.getTime();
    if (sinceExpiry >= 3 * 24 * HOUR_MS) return 'expired_d3';
    if (sinceExpiry >= 0) return 'expired';
    if (expiresAt.getTime() - now <= 24 * HOUR_MS) return 'ending';
    if (now - registeredAt.getTime() >= 24 * HOUR_MS) return 'day1';
    return null;
  }

  /**
   * Подстраховка к алерту о демо-регистрации: если ученик за 30 минут так и
   * не выбрал демо-курсы, менеджеры всё равно получают уведомление (без
   * предметов). Флаг снимается атомарно до отправки — уведомление уходит
   * один раз, даже если курсы выберут в ту же секунду. Смотрим только
   * регистрации за последние 3 дня, чтобы не будить старые записи.
   */
  @Cron(CronExpression.EVERY_10_MINUTES)
  async flushPendingDemoAlerts(): Promise<void> {
    const now = Date.now();
    const pending = await this.userModel
      .find({
        role: UserRole.STUDENT,
        'studentProfile.crmDemoAlertPending': true,
        createdAt: { $lte: new Date(now - 30 * 60 * 1000), $gte: new Date(now - 3 * 24 * HOUR_MS) },
      })
      .limit(50)
      .exec();
    for (const user of pending) {
      const claimed = await this.userModel.updateOne(
        { _id: user._id, 'studentProfile.crmDemoAlertPending': true },
        { $set: { 'studentProfile.crmDemoAlertPending': false } },
      );
      if (claimed.modifiedCount !== 1) continue;
      try {
        const subjects = (user.studentProfile?.interestedSubjects ?? []).map(String);
        await sendCrmDemoSync(this.config, user, 'registered_demo', subjects);
      } catch (e) {
        this.logger.warn(`CRM demo alert (timer) warning for ${user._id}: ${e instanceof Error ? e.message : e}`);
      }
    }
  }

  @Cron(CronExpression.EVERY_HOUR)
  async run(): Promise<void> {
    const students = await this.userModel
      .find({
        role: UserRole.STUDENT,
        isActive: true,
        'studentProfile.isDemo': true,
        'studentProfile.demoExpiresAt': { $ne: null },
        'studentProfile.leadStatus': { $in: ['demo', 'requested'] },
      })
      .limit(2000)
      .exec();

    for (const user of students) {
      try {
        await this.remind(user);
      } catch (err) {
        this.logger.warn(`Напоминание демо не отправлено (${user._id}): ${(err as Error).message}`);
      }
    }
  }

  private async remind(user: UserDocument): Promise<void> {
    const p = user.studentProfile;
    if (!p?.demoExpiresAt) return;
    const createdAt = (user as unknown as { createdAt?: Date }).createdAt;
    if (!createdAt) return;

    const stage = DemoLifecycleService.pickStage(createdAt, p.demoExpiresAt);
    if (!stage) return;
    // тем, кто уже оставил заявку, нужен менеджер, а не рассылка; исключение: «через сутки» им тоже не нужно
    if (p.continueRequestedAt) return;

    // занимаем этап атомарно: параллельный запуск или рестарт не продублирует письмо
    const claimed = await this.userModel
      .updateOne(
        { _id: user._id, 'studentProfile.demoReminders': { $ne: stage } },
        { $addToSet: { 'studentProfile.demoReminders': stage } },
      )
      .exec();
    if (!claimed.modifiedCount) return;

    const r = REMINDERS[stage];
    const base = this.config.get<string>('APP_PUBLIC_URL') || this.config.get<string>('FRONTEND_URL') || '';
    const link = '/dashboard/student';

    await this.notifications.notify(user._id, {
      type: NotificationType.SYSTEM,
      title: r.title,
      body: r.body,
      link,
      groupKey: `demo-${stage}`,
    });

    if (user.email) {
      const name = user.fullName?.split(' ')[0] || 'Здравствуйте';
      await this.mail.sendMessage(
        user.email,
        `${r.title} — Соточка`,
        `${name}, ${r.body[0].toLowerCase()}${r.body.slice(1)}`,
        base ? `${base}${link}` : undefined,
        r.cta,
      );
    }
  }
}
