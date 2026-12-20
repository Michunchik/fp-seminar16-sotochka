import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { msk } from '../../common/msk';
import { SchoolSettings, SchoolSettingsDocument } from '../../schemas/school-settings.schema';
import { TelegramLink, TelegramLinkDocument } from '../../schemas/telegram-link.schema';
import { TgSchedule, TgScheduleDocument } from '../../schemas/tg-schedule.schema';
import { TgUser, TgUserDocument } from '../../schemas/tg-user.schema';
import { UserDocument } from '../../schemas/user.schema';
import { calculateLessonPayout, lessonDuration, resolveRange, resolveRate, summarize } from './payroll-calc';

type RangeQuery = { period?: string; month?: string; from?: string; to?: string };

const RATE_KEYS = ['individual', 'group', 'intensive', 'curatorship', 'trial'];

const displayName = (u?: { fullName?: string; firstName?: string; lastName?: string; username?: string } | null) =>
  u?.fullName || [u?.firstName, u?.lastName].filter(Boolean).join(' ') || (u?.username ? `@${u.username}` : '');

/**
 * Ведомость и расчёт зарплаты.
 *
 * Данные не копируются: у мини-приложения и платформы одна база, занятия
 * (`schedules`), люди (`tgusers`) и ставки (`schoolsettings`) читаются на месте,
 * поэтому расхождения с Telegram-дневником быть не может — что преподаватель
 * отметил в боте, то сразу видно здесь. Платформа ничего не пишет: статусы,
 * ставки и «выплачено» правятся в Telegram. Сумму считаем по той же формуле,
 * что и мини-приложение, — оно записывает её в занятие лишь при открытии
 * экрана «Зарплата», так что сохранённой цифре доверять нельзя.
 *
 * Реквизиты выплаты видит только сам преподаватель и администратор.
 */
@Injectable()
export class PayrollService {
  constructor(
    @InjectModel(TgSchedule.name) private slotModel: Model<TgScheduleDocument>,
    @InjectModel(TgUser.name) private tgUserModel: Model<TgUserDocument>,
    @InjectModel(SchoolSettings.name) private settingsModel: Model<SchoolSettingsDocument>,
    @InjectModel(TelegramLink.name) private linkModel: Model<TelegramLinkDocument>,
  ) {}

  private today() {
    return msk(new Date()).date;
  }

  private async schoolRates(): Promise<Record<string, number>> {
    const s = await this.settingsModel.findOne({ key: 'global' }).lean().exec();
    return (s?.rates as Record<string, number>) ?? {};
  }

  /** Занятия преподавателя за период со сметой выплаты. */
  private async lines(teachers: TgUserDocument[] | { _id: Types.ObjectId; rates?: Record<string, number> }[], from: string, to: string) {
    const teacherIds = teachers.map((t) => t._id);
    const [school, slots] = await Promise.all([
      this.schoolRates(),
      this.slotModel
        .find({ teacherId: { $in: teacherIds }, status: 'lesson', deleted: false, date: { $gte: from, $lte: to } })
        .sort({ date: -1, startTime: -1 })
        .limit(5000)
        .lean()
        .exec(),
    ]);

    const rawStudentIds = [
      ...new Set(
        slots.flatMap((s: any) => [s.studentId, ...(s.studentIds || [])]).filter(Boolean).map(String),
      ),
    ];
    const students = rawStudentIds.length
      ? await this.tgUserModel.find({ _id: { $in: rawStudentIds.map((i) => new Types.ObjectId(i)) } }).select('fullName firstName lastName username').lean().exec()
      : [];
    const studentName = new Map(students.map((s) => [String(s._id), displayName(s)]));
    const ratesOf = new Map(teachers.map((t) => [String(t._id), (t.rates ?? {}) as Record<string, number>]));

    return slots.map((s: any) => {
      const duration = lessonDuration(s);
      const { rate, amount, bonus } = calculateLessonPayout(
        { ...s, durationMinutes: duration },
        ratesOf.get(String(s.teacherId)) ?? {},
        school,
      );

      let names = '';
      if (s.format === 'additional') {
        names = s.activityName || s.topic || 'Дополнительная деятельность';
      } else if (Array.isArray(s.studentIds) && s.studentIds.length > 0) {
        names = s.studentIds
          .map((id: any) => studentName.get(String(id)) || 'Ученик')
          .filter(Boolean)
          .join(', ');
      } else if (s.studentId) {
        names = studentName.get(String(s.studentId)) || 'Ученик';
      } else {
        names = 'Ученик не указан';
      }

      return {
        id: String(s._id),
        teacherTgId: String(s.teacherId),
        date: s.date,
        startTime: s.startTime,
        endTime: s.endTime,
        format: s.format || 'individual',
        subject: s.subject,
        topic: s.topic || '',
        activityName: s.activityName || '',
        quantity: s.quantity || 1,
        payrollComment: s.payrollComment || '',
        lessonStatus: s.lessonStatus || 'planned',
        durationMinutes: duration,
        rateApplied: rate,
        bonusApplied: bonus,
        payoutAmount: amount,
        isPaid: Boolean(s.isPaid),
        paidAt: s.paidAt ?? null,
        studentName: names,
      };
    });
  }

  private card(t: TgUserDocument | null, school: Record<string, number>) {
    return {
      name: displayName(t),
      payoutPhone: t?.payoutPhone ?? '',
      payoutBank: t?.payoutBank ?? '',
      // действующие ставки: свои → общие → по умолчанию
      rates: Object.fromEntries(RATE_KEYS.map((k) => [k, resolveRate(k, t?.rates ?? {}, school)])),
    };
  }

  /** Своя ведомость преподавателя; без привязки к Telegram показать нечего. */
  async forTeacher(user: UserDocument, q: RangeQuery) {
    const range = resolveRange(q, this.today());
    const link = await this.linkModel.findOne({ platformUserId: user._id }).lean().exec();
    if (!link || !Types.ObjectId.isValid(link.telegramUserId)) return { linked: false as const, range };

    const teacher = await this.tgUserModel.findById(link.telegramUserId).lean().exec();
    if (!teacher) return { linked: false as const, range };

    const [items, school] = await Promise.all([this.lines([teacher as never], range.from, range.to), this.schoolRates()]);
    const shown = items.map(({ teacherTgId: _t, ...rest }) => rest);
    return { linked: true as const, range, summary: summarize(shown), teacher: this.card(teacher as never, school), items: shown };
  }

  /** Сводка для администратора: строка на преподавателя и общий итог. */
  async adminOverview(q: RangeQuery) {
    const range = resolveRange(q, this.today());
    const teachers = await this.tgUserModel.find({ role: 'teacher' }).select('fullName firstName lastName username rates').lean().exec();
    const items = await this.lines(teachers as never, range.from, range.to);

    const by = new Map<string, typeof items>();
    items.forEach((i) => by.set(i.teacherTgId, [...(by.get(i.teacherTgId) ?? []), i]));

    const ids = [...by.keys()];
    const links = ids.length ? await this.linkModel.find({ telegramUserId: { $in: ids } }).select('telegramUserId platformUserId').lean().exec() : [];
    const platformOf = new Map(links.map((l) => [l.telegramUserId, String(l.platformUserId)]));
    const nameOf = new Map(teachers.map((t) => [String(t._id), displayName(t)]));

    const rows = ids
      .map((id) => ({
        telegramUserId: id,
        platformUserId: platformOf.get(id) ?? null,
        name: nameOf.get(id) || 'Без имени',
        summary: summarize(by.get(id)!),
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ru'));

    return { range, totals: summarize(items), teachers: rows };
  }

  async adminTeacher(telegramUserId: string, q: RangeQuery) {
    if (!Types.ObjectId.isValid(telegramUserId)) throw new NotFoundException('Преподаватель не найден');
    const teacher = await this.tgUserModel.findOne({ _id: telegramUserId, role: 'teacher' }).lean().exec();
    if (!teacher) throw new NotFoundException('Преподаватель не найден');
    const range = resolveRange(q, this.today());
    const [items, school] = await Promise.all([this.lines([teacher as never], range.from, range.to), this.schoolRates()]);
    const shown = items.map(({ teacherTgId: _t, ...rest }) => rest);
    return { range, summary: summarize(shown), teacher: this.card(teacher as never, school), items: shown };
  }
}
