import { buildPlatformFioUpdateForTgUser } from '../../common/tg-fio.helper';
import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { isRestrictedDemo } from '../../common/demo-access';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType } from '../../schemas/notification.schema';
import { TgUser, TgUserDocument } from '../../schemas/tg-user.schema';
import { msk } from '../../common/msk';
import { refMatch } from '../../common/ref-match';
import { diffLessons, type LessonEvent, type LessonSnap } from './lesson-changes';
import { TelegramLesson, TelegramLessonDocument } from '../../schemas/telegram-lesson.schema';
import { TelegramLink, TelegramLinkDocument } from '../../schemas/telegram-link.schema';
import {
  LinkRequestStatus,
  TelegramLinkRequest,
  TelegramLinkRequestDocument,
} from '../../schemas/telegram-link-request.schema';
import { User, UserDocument, UserRole } from '../../schemas/user.schema';
import { ALL_SUBJECTS } from '../../schemas/subject.enum';
import { TelegramApiService } from './telegram-api.service';
import { CreateTelegramLinkDto } from './dto/telegram-link.dto';

/** Ник в Telegram без «@» и регистра: люди пишут его и так, и так. */
const normalizeUsername = (value: string): string => value.trim().replace(/^@+/, '').toLowerCase();

/**
 * Демо-аккаунт живёт внутри четырёх выбранных курсов и ничего больше не
 * получает: ни расписания, ни домашних заданий, ни связи с Telegram. Это
 * граница платного доступа, а не техническое ограничение, поэтому проверка
 * стоит на сервере — спрятать раздел в интерфейсе недостаточно.
 */
const isDemoStudent = (user: Pick<UserDocument, 'role' | 'studentProfile'>): boolean =>
  user.role === UserRole.STUDENT && isRestrictedDemo(user.studentProfile);

/** Дата строкой YYYY-MM-DD — тот же формат, что в мини-приложении. */
const shiftDays = (days: number): string => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

export interface SyncReport {
  ok: boolean;
  startedAt: string;
  finishedAt: string;
  lessons: number;
  saved: number;
  removed: number;
  skippedNoLink: number;
  error?: string;
}

@Injectable()
export class IntegrationService implements OnModuleDestroy {
  private readonly logger = new Logger(IntegrationService.name);

  // Синхронизация идёт прямо сейчас. Два параллельных прогона удалили бы
  // записи друг друга: каждый считает лишним всё, что не пометил сам.
  private running = false;
  // Толчок пришёл во время прогона — повторим сразу после.
  private rerunRequested = false;
  private debounce: NodeJS.Timeout | null = null;
  private lastReport: SyncReport | null = null;
  // Отдельно от последнего прогона: связь с Railway рвётся окнами, и один
  // сорванный опрос при свежих данных — не повод показывать администратору
  // красный экран. Важно, когда расписание сходилось в последний раз.
  private lastSuccessAt: string | null = null;

  constructor(
    @InjectModel(TelegramLesson.name) private lessonModel: Model<TelegramLessonDocument>,
    @InjectModel(TelegramLink.name) private linkModel: Model<TelegramLinkDocument>,
    @InjectModel(TelegramLinkRequest.name)
    private requestModel: Model<TelegramLinkRequestDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(TgUser.name) private tgUserModel: Model<TgUserDocument>,
    private telegram: TelegramApiService,
    private notifications: NotificationsService,
  ) {}

  onModuleDestroy() {
    if (this.debounce) clearTimeout(this.debounce);
  }

  // ===== Синхронизация =====

  /**
   * Опрос по расписанию — страховка на случай потерянного толчка. Раз в
   * минуту: расписание меняет живой человек между занятиями, чаще незачем.
   */
  @Cron(CronExpression.EVERY_MINUTE)
  async scheduledSync() {
    if (!this.telegram.isConfigured) return;
    await this.sync();
  }

  /**
   * Реакция на толчок из мини-приложения. Собирает пачку правок в один
   * прогон: преподаватель, расставляя занятия подряд, шлёт толчок на
   * каждое, а синхронизировать имеет смысл уже итог.
   */
  requestSync() {
    if (this.debounce) return;
    this.debounce = setTimeout(() => {
      this.debounce = null;
      void this.sync();
    }, 2000);
  }

  /** Последний результат — его показывает экран привязок. */
  getStatus() {
    return {
      configured: this.telegram.isConfigured,
      running: this.running,
      lastSync: this.lastReport,
      lastSuccessAt: this.lastSuccessAt,
    };
  }

  async sync(): Promise<SyncReport> {
    if (this.running) {
      this.rerunRequested = true;
      return this.lastReport ?? { ok: false, startedAt: '', finishedAt: '', lessons: 0, saved: 0, removed: 0, skippedNoLink: 0, error: 'Синхронизация уже идёт' };
    }

    this.running = true;
    const startedAt = new Date();

    try {
      const report = await this.runSync(startedAt);
      this.lastReport = report;
      this.lastSuccessAt = report.finishedAt;
      return report;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Синхронизация не удалась: ${message}`);
      this.lastReport = {
        ok: false,
        startedAt: startedAt.toISOString(),
        finishedAt: new Date().toISOString(),
        lessons: 0,
        saved: 0,
        removed: 0,
        skippedNoLink: 0,
        error: message,
      };
      return this.lastReport;
    } finally {
      this.running = false;
      if (this.rerunRequested) {
        this.rerunRequested = false;
        this.requestSync();
      }
    }
  }

  private async runSync(startedAt: Date): Promise<SyncReport> {
    // Окно: месяц назад — чтобы прошедшая домашка не пропадала из кабинета,
    // и четыре месяца вперёд, дальше расписание всё равно не ставят.
    const from = shiftDays(-30);
    const to = shiftDays(120);

    const [payload, links] = await Promise.all([
      this.telegram.getLessons(from, to),
      this.linkModel.find().lean().exec(),
    ]);

    const platformIdByTelegram = new Map(
      links.map((l) => [l.telegramUserId, String(l.platformUserId)]),
    );

    // Прежнее состояние окна — до записи: по нему видно, что изменилось.
    const before = await this.lessonModel
      .find({ date: { $gte: from, $lte: to } })
      .select('externalId studentId date startTime endTime subject homeworkText')
      .lean()
      .exec();
    const prevSnaps: LessonSnap[] = before.map((l) => ({
      externalId: l.externalId,
      studentId: l.studentId ? String(l.studentId) : null,
      date: l.date,
      startTime: l.startTime,
      endTime: l.endTime,
      subject: l.subject,
      homeworkText: l.homeworkText ?? '',
    }));
    const nextSnaps: LessonSnap[] = [];

    let skippedNoLink = 0;
    const operations = [];

    for (const lesson of payload.lessons) {
      const studentPlatformId = platformIdByTelegram.get(lesson.student.id);
      const teacherPlatformId = platformIdByTelegram.get(lesson.teacher.id);

      // Занятие сохраняем в любом случае, даже когда ученик ещё не
      // сопоставлен с аккаунтом платформы: администратору нужна полная
      // неделя преподавателя, а не та её часть, что успели привязать.
      // В кабинет такое занятие не попадёт — там выборка идёт по studentId.
      if (!studentPlatformId) skippedNoLink += 1;

      nextSnaps.push({
        externalId: lesson.id,
        studentId: studentPlatformId ?? null,
        date: lesson.date,
        startTime: lesson.startTime,
        endTime: lesson.endTime,
        subject: lesson.subject,
        homeworkText: lesson.homework.text ?? '',
      });

      operations.push({
        updateOne: {
          filter: { externalId: lesson.id },
          update: {
            $set: {
              studentId: studentPlatformId ? new Types.ObjectId(studentPlatformId) : null,
              telegramStudentId: lesson.student.id,
              studentName: lesson.student.name,
              teacherId: teacherPlatformId ? new Types.ObjectId(teacherPlatformId) : null,
              telegramTeacherId: lesson.teacher.id,
              teacherName: lesson.teacher.name,
              date: lesson.date,
              startTime: lesson.startTime,
              endTime: lesson.endTime,
              subject: lesson.subject,
              topic: lesson.topic,
              comment: lesson.comment,
              homeworkText: lesson.homework.text,
              homeworkUpdatedAt: lesson.homework.updatedAt ? new Date(lesson.homework.updatedAt) : null,
              syncedAt: startedAt,
            },
          },
          upsert: true,
        },
      });
    }

    if (operations.length > 0) {
      await this.lessonModel.bulkWrite(operations, { ordered: false });
    }

    // Всё, что не пришло в этом срезе, в мини-приложении отменено. Метка
    // прогона надёжнее списка «живых» id: разовое окно при удалении
    // исчезает из базы бесследно, и по добавлениям отмену не увидеть.
    const { deletedCount } = await this.lessonModel.deleteMany({
      date: { $gte: from, $lte: to },
      syncedAt: { $lt: startedAt },
    });

    // Уведомления ученикам об изменениях — после записи, чтобы сбой колокольчика
    // не мешал самой синхронизации (notify не бросает).
    this.notifyLessonChanges(diffLessons(prevSnaps, nextSnaps, msk(new Date()).date));

    const report: SyncReport = {
      ok: true,
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      lessons: payload.lessons.length,
      saved: operations.length,
      removed: deletedCount ?? 0,
      skippedNoLink,
    };

    this.logger.log(
      `Расписание из Telegram: получено ${report.lessons}, сохранено ${report.saved}, ` +
        `убрано ${report.removed}, из них без привязки ученика ${report.skippedNoLink}`,
    );
    return report;
  }

  private notifyLessonChanges(events: LessonEvent[]) {
    const day = (d: string) =>
      new Date(`${d}T12:00:00Z`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' });
    const what = (l: LessonSnap) => `${l.subject ?? 'Занятие'}, ${day(l.date)}, ${l.startTime}`;

    for (const e of events) {
      // groupKey по занятию: несколько правок до прочтения — одна строка с последним текстом
      const key = `lesson:${e.lesson.externalId}:${e.kind}`;
      if (e.kind === 'new') {
        void this.notifications.notify(e.studentId, {
          type: NotificationType.LESSON_CHANGED,
          title: 'Новое занятие в расписании',
          body: what(e.lesson),
          link: '/diary',
          groupKey: key,
        });
      } else if (e.kind === 'moved') {
        void this.notifications.notify(e.studentId, {
          type: NotificationType.LESSON_CHANGED,
          title: 'Занятие перенесено',
          body: `Было: ${day(e.before.date)}, ${e.before.startTime}. Стало: ${day(e.lesson.date)}, ${e.lesson.startTime}`,
          link: '/diary',
          groupKey: key,
        });
      } else if (e.kind === 'cancelled') {
        void this.notifications.notify(e.studentId, {
          type: NotificationType.LESSON_CHANGED,
          title: 'Занятие отменено',
          body: what(e.lesson),
          link: '/diary',
          groupKey: key,
        });
      } else {
        const text = e.lesson.homeworkText.trim().replace(/\s+/g, ' ');
        void this.notifications.notify(e.studentId, {
          type: NotificationType.DIARY_HOMEWORK,
          title: 'Домашнее задание от преподавателя',
          body: `${e.lesson.subject ?? 'Занятие'}: ${text.length > 140 ? `${text.slice(0, 140)}…` : text}`,
          link: '/diary',
          groupKey: key,
        });
      }
    }
  }

  // ===== Привязки =====

  /** Люди из мини-приложения рядом со своими привязками — для экрана админа. */
  async getDirectory() {
    const [remote, links] = await Promise.all([
      this.telegram.getUsers(),
      this.linkModel.find().populate('platformUserId', 'fullName email role').lean().exec(),
    ]);

    const linkByTelegramId = new Map(links.map((l) => [l.telegramUserId, l]));
    const decorate = <T extends { id: string }>(person: T) => {
      const link = linkByTelegramId.get(person.id);
      const platformUser = link?.platformUserId as unknown as
        | { _id: Types.ObjectId; fullName: string; email: string }
        | undefined;
      return {
        ...person,
        link: link
          ? {
              id: String(link._id),
              platformUserId: String(platformUser?._id ?? link.platformUserId),
              platformName: platformUser?.fullName ?? '',
              platformEmail: platformUser?.email ?? '',
            }
          : null,
      };
    };

    return {
      teachers: remote.teachers.map(decorate),
      students: remote.students.map(decorate),
    };
  }

  listLinks() {
    return this.linkModel
      .find()
      .populate('platformUserId', 'fullName email role')
      .sort({ createdAt: -1 })
      .lean()
      .exec();
  }

  // ===== Своя привязка: раздел «Синхронизация с Telegram» в профиле =====

  /** Состояние своей привязки: связан, заявка на рассмотрении или ничего. */
  async getMyTelegram(user: UserDocument) {
    if (isDemoStudent(user) && (!user.studentProfile?.teacherIds || user.studentProfile.teacherIds.length === 0)) {
      return { state: 'unavailable' as const, reason: 'demo' as const };
    }

    const link = await this.linkModel.findOne({ platformUserId: user._id }).lean().exec();

    // Для ученика собираем информацию о назначенном учителе
    let teacherInfo: {
      id: string;
      fullName: string;
      telegramUserId: string | null;
      subjects: string[];
      subjectIndices: number[];
    } | null = null;

    if (user.role === UserRole.STUDENT && user.studentProfile?.teacherIds?.length) {
      const teacher = await this.userModel.findById(user.studentProfile.teacherIds[0]).lean().exec();
      if (teacher) {
        const teacherLink = await this.linkModel.findOne({ platformUserId: teacher._id }).lean().exec();
        const teacherSubjects = (teacher.teacherProfile?.subjects || []) as string[];
        const studentSubjects = (user.studentProfile.interestedSubjects || []) as string[];
        const relevantSubjects = studentSubjects.filter((s) => teacherSubjects.includes(s));
        const finalSubjects = relevantSubjects.length > 0 ? relevantSubjects : teacherSubjects;
        const subjectIndices = finalSubjects
          .map((s) => ALL_SUBJECTS.indexOf(s as any))
          .filter((i) => i !== -1);

        teacherInfo = {
          id: String(teacher._id),
          fullName: teacher.fullName,
          telegramUserId: teacherLink?.telegramUserId || null,
          subjects: finalSubjects,
          subjectIndices: subjectIndices.length > 0 ? subjectIndices : [0],
        };
      }
    }

    if (link) {
      return {
        state: 'linked' as const,
        telegramName: link.telegramName,
        telegramId: link.telegramId,
        telegramUserId: link.telegramUserId,
        teacher: teacherInfo,
      };
    }

    const pending = await this.requestModel
      .findOne({ platformUserId: user._id, status: LinkRequestStatus.PENDING })
      .lean()
      .exec();

    return pending
      ? {
          state: 'pending' as const,
          username: pending.username,
          telegramName: pending.telegramName,
          teacher: teacherInfo,
        }
      : {
          state: 'none' as const,
          teacher: teacherInfo,
        };
  }

  /**
   * Заявка на привязку своего аккаунта по нику.
   *
   * Заявка, а не сразу привязка: названный ник ничего не подтверждает, а за
   * привязкой стоит чужое расписание и оценки. Подтверждает тот, кто знает
   * человека лично — преподаватель для своего ученика или администратор.
   */
  async requestMyTelegram(user: UserDocument, rawUsername: string) {
    if (isDemoStudent(user)) {
      throw new BadRequestException('Связь с Telegram доступна на полном доступе');
    }

    const existing = await this.linkModel.findOne({ platformUserId: user._id }).lean().exec();
    if (existing) throw new BadRequestException('Ваш аккаунт уже связан с Telegram');

    const username = normalizeUsername(rawUsername);
    if (!/^[a-z0-9_]{4,32}$/.test(username)) {
      throw new BadRequestException('Ник в Telegram — 4–32 символа: латиница, цифры и подчёркивание');
    }

    const { teachers, students } = await this.telegram.getUsers();
    const person = [...teachers, ...students].find(
      (p) => p.username && normalizeUsername(p.username) === username,
    );
    if (!person) {
      throw new NotFoundException(
        'В расписании нет никого с таким ником. Проверьте написание или откройте мини-приложение — оно заводит человека при первом входе.',
      );
    }

    const takenBySomeone = await this.linkModel.findOne({ telegramUserId: person.id }).lean().exec();
    if (takenBySomeone) {
      throw new BadRequestException('Этот аккаунт Telegram уже связан с другим пользователем');
    }

    // Повторную заявку не плодим: человек мог ошибиться в нике и прийти снова.
    await this.requestModel.deleteMany({
      platformUserId: user._id,
      status: LinkRequestStatus.PENDING,
    });

    const created = await this.requestModel.create({
      platformUserId: user._id,
      username,
      telegramUserId: person.id,
      telegramName: person.name,
      status: LinkRequestStatus.PENDING,
    });

    return { state: 'pending' as const, username, telegramName: created.telegramName };
  }

  async cancelMyTelegramRequest(user: UserDocument) {
    await this.requestModel.deleteMany({
      platformUserId: user._id,
      status: LinkRequestStatus.PENDING,
    });
    return { state: 'none' as const };
  }

  // ===== Заявки: подтверждает администратор =====

  listLinkRequests() {
    return this.requestModel
      .find({ status: LinkRequestStatus.PENDING })
      .populate('platformUserId', 'fullName email role')
      .sort({ createdAt: 1 })
      .lean()
      .exec();
  }

  async resolveLinkRequest(id: string, approve: boolean, adminId: string) {
    const request = await this.requestModel.findById(id).exec();
    if (!request || request.status !== LinkRequestStatus.PENDING) {
      throw new NotFoundException('Заявка не найдена');
    }

    if (!approve) {
      request.status = LinkRequestStatus.REJECTED;
      request.resolvedBy = new Types.ObjectId(adminId);
      request.resolvedAt = new Date();
      await request.save();
      return { approved: false };
    }

    const user = await this.userModel.findById(request.platformUserId).lean().exec();
    if (!user) throw new NotFoundException('Пользователь платформы не найден');

    await this.createLink(
      {
        platformUserId: String(request.platformUserId),
        telegramUserId: request.telegramUserId,
        telegramName: request.telegramName,
        role: user.role,
      },
      adminId,
    );

    request.status = LinkRequestStatus.APPROVED;
    request.resolvedBy = new Types.ObjectId(adminId);
    request.resolvedAt = new Date();
    await request.save();

    return { approved: true };
  }

  // ===== Ученики преподавателя =====

  /**
   * Ученик мини-приложения по нику, Telegram ID или внутреннему id.
   * Ищем среди учеников, а не всех подряд: привязать чужого преподавателя —
   * это открыть расписание всех его учеников разом.
   */
  private async locateStudent(raw: string) {
    const value = raw.trim();
    const needle = normalizeUsername(value);
    const { students } = await this.telegram.getUsers();

    const student = students.find(
      (s) =>
        s.id === value ||
        (s.telegramId && s.telegramId === value) ||
        (s.username && normalizeUsername(s.username) === needle),
    );

    if (!student) {
      throw new NotFoundException(
        'Такого ученика нет в мини-приложении. Проверьте ник или попросите его открыть мини-приложение — оно заводит человека при первом входе.',
      );
    }
    return student;
  }

  /**
   * Ученики, привязанные к преподавателю: закреплённые за ним администратором
   * (studentProfile.teacherIds) и ведомые им в Telegram с уже связанным
   * аккаунтом на платформе. Единый ответ на вопрос «чей это ученик» для
   * выдачи ДЗ и просмотра прогресса — те же два источника, что в форме ДЗ.
   * Если мини-приложение недоступно, остаются закреплённые администратором.
   */
  async boundStudentIds(teacher: UserDocument): Promise<Set<string>> {
    const [assigned, myLink] = await Promise.all([
      this.userModel
        .find({ role: UserRole.STUDENT, 'studentProfile.teacherIds': refMatch(teacher._id.toString()) })
        .select('_id')
        .lean()
        .exec(),
      this.linkModel.findOne({ platformUserId: teacher._id }).lean().exec(),
    ]);
    const ids = new Set<string>(assigned.map((s) => String(s._id)));

    // Ученики из Telegram — прямо из общей базы (tgusers.links), а не запросом к
    // мини-приложению: база одна, а запрос наружу висел бы до таймаута и тормозил
    // чат и дневник при любой заминке на стороне Railway.
    if (myLink && Types.ObjectId.isValid(myLink.telegramUserId)) {
      const tgStudents = await this.tgUserModel
        .find({ role: 'student', 'links.teacherId': new Types.ObjectId(myLink.telegramUserId) })
        .select('_id')
        .lean()
        .exec();
      if (tgStudents.length > 0) {
        const links = await this.linkModel
          .find({ telegramUserId: { $in: tgStudents.map((t) => String(t._id)) }, role: UserRole.STUDENT })
          .select('platformUserId')
          .lean()
          .exec();
        links.forEach((l) => ids.add(String(l.platformUserId)));
      }
    }
    return ids;
  }

  /**
   * Ученики, которых этот преподаватель ведёт в Telegram, вместе с их
   * аккаунтом на платформе, если он есть.
   *
   * Отправная точка — привязка самого преподавателя: без неё мы не знаем,
   * какой он в мини-приложении, и «мои ученики» определить не из чего.
   */
  async myTelegramStudents(teacher: UserDocument) {
    const myLink = await this.linkModel.findOne({ platformUserId: teacher._id }).lean().exec();
    if (!myLink) return { linked: false as const, students: [] };

    const [{ students }, links] = await Promise.all([
      this.telegram.getUsers(),
      this.linkModel
        .find({ role: UserRole.STUDENT })
        .populate('platformUserId', 'fullName email studentProfile')
        .lean()
        .exec(),
    ]);

    const linkByTelegramId = new Map(links.map((l) => [l.telegramUserId, l]));

    const mine = students
      .filter((s) => s.links?.some((l) => String(l.teacherId) === myLink.telegramUserId))
      .map((s) => {
        const link = linkByTelegramId.get(s.id);
        const account = link?.platformUserId as unknown as
          | { _id: Types.ObjectId; fullName: string; email: string; studentProfile?: { isDemo?: boolean; fullAccessCourseIds?: unknown[] } }
          | undefined;

        return {
          telegramUserId: s.id,
          telegramId: s.telegramId,
          username: s.username,
          name: s.name,
          subjects: (s.links ?? [])
            .filter((l) => String(l.teacherId) === myLink.telegramUserId)
            .map((l) => l.subject),
          platformUserId: account ? String(account._id) : null,
          platformName: account?.fullName ?? null,
          platformEmail: account?.email ?? null,
          // Демо-аккаунту домашние задания не выдаются — преподаватель должен
          // видеть причину, а не молча отсутствующего в списке ученика.
          isDemo: isRestrictedDemo(account?.studentProfile),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'ru'));

    return { linked: true as const, students: mine, telegramUserId: myLink.telegramUserId };
  }

  /**
   * Поиск человека из Telegram по нику — преподавателю, перед привязкой.
   *
   * Нужен, чтобы он видел, кого нашли, до того как связывать: ники похожи,
   * а ошибка привязки показывает человеку чужое расписание.
   */
  async findTelegramStudent(needleRaw: string) {
    const student = await this.locateStudent(needleRaw);
    const link = await this.linkModel.findOne({ telegramUserId: student.id }).lean().exec();

    return {
      telegramUserId: student.id,
      telegramId: student.telegramId,
      username: student.username,
      name: student.name,
      teachers: (student.links ?? []).map((l) => l.teacherName).filter(Boolean),
      alreadyLinked: Boolean(link),
    };
  }

  /**
   * Преподаватель связывает ученика с аккаунтом платформы.
   *
   * Право у преподавателя, потому что он единственный, кто знает, кто из его
   * учеников за каким адресом: он переписывается с ним в Telegram и видит
   * ник своими глазами. Это и есть то подтверждение, которого не даёт ник,
   * названный самим человеком в профиле.
   *
   * Привязать можно только ученика — не преподавателя: список, в котором
   * ищем, приходит из мини-приложения уже разделённым по ролям. Кто именно
   * завёл привязку, остаётся в linkedBy, и администратор видит все связи
   * на своём экране.
   */
  async linkStudentByTelegramId(teacher: UserDocument, telegramId: string, platformUserId: string) {
    const student = await this.locateStudent(telegramId);
    const account = await this.userModel.findById(platformUserId).lean().exec();
    if (!account) throw new NotFoundException('Аккаунт на платформе не найден');
    if (account.role !== UserRole.STUDENT) {
      throw new BadRequestException('Связать можно только с аккаунтом ученика');
    }
    if (isDemoStudent(account)) {
      throw new BadRequestException('У этого аккаунта демо-доступ — связь с Telegram недоступна');
    }

    await this.createLink(
      {
        platformUserId,
        telegramUserId: student.id,
        telegramId: student.telegramId ?? undefined,
        telegramName: student.name,
        role: UserRole.STUDENT,
      },
      teacher._id.toString(),
    );

    // Заявку этого же человека, если она висела, закрываем — вопрос решён.
    await this.requestModel.updateMany(
      { platformUserId: new Types.ObjectId(platformUserId), status: LinkRequestStatus.PENDING },
      { $set: { status: LinkRequestStatus.APPROVED, resolvedBy: teacher._id, resolvedAt: new Date() } },
    );

    return { linked: true };
  }

  async createLink(dto: CreateTelegramLinkDto, adminId: string) {
    const user = await this.userModel.findById(dto.platformUserId).lean().exec();
    if (!user) throw new NotFoundException('Пользователь платформы не найден');

    // Роль должна совпадать: ученик в Telegram, привязанный к учителю на
    // платформе, тихо ломал бы выборку занятий в обе стороны.
    if (user.role !== dto.role) {
      throw new BadRequestException(
        `На платформе это ${user.role}, а привязать пытаемся как ${dto.role}`,
      );
    }

    // Привязка одна на человека с каждой стороны — upsert по платформенному
    // пользователю плюс уникальный индекс по telegramUserId в схеме.
    const existingByTelegram = await this.linkModel
      .findOne({ telegramUserId: dto.telegramUserId })
      .lean()
      .exec();
    if (existingByTelegram && String(existingByTelegram.platformUserId) !== dto.platformUserId) {
      throw new BadRequestException('Этот человек из Telegram уже привязан к другому аккаунту');
    }

    const link = await this.linkModel
      .findOneAndUpdate(
        { platformUserId: new Types.ObjectId(dto.platformUserId) },
        {
          $set: {
            telegramUserId: dto.telegramUserId,
            telegramId: dto.telegramId ?? null,
            telegramName: dto.telegramName ?? '',
            role: dto.role,
            linkedBy: new Types.ObjectId(adminId),
          },
        },
        { upsert: true, new: true },
      )
      .exec();

    // Синхронизируем platformUserId, роль и предметы между users и tgusers при привязке
    try {
      const pUser = await this.userModel.findById(dto.platformUserId).exec();
      const tgColl = this.userModel.db.collection('tgusers');
      const tgFilter = Types.ObjectId.isValid(dto.telegramUserId)
        ? { _id: new Types.ObjectId(dto.telegramUserId) }
        : { _id: dto.telegramUserId as any };
      const tgUser = await tgColl.findOne(tgFilter);
      if (pUser && tgUser) {
        // ФИО с Платформы — в карточку Дневника/CRM (ручное ФИО и ник Telegram не затираем)
        const fioUpd = buildPlatformFioUpdateForTgUser(tgUser, {
          fullName: pUser.fullName,
          email: pUser.email,
          phone: pUser.phone,
        });
        const pSubjects = (pUser.teacherProfile?.subjects ?? []) as string[];
        const tgSubjects = Array.isArray(tgUser.subjects) ? (tgUser.subjects as string[]) : [];
        if (pUser.role === UserRole.TEACHER) {
          const merged = pSubjects.length > 0 ? pSubjects : tgSubjects;
          if (pSubjects.length === 0 && merged.length > 0) {
            pUser.teacherProfile = { subjects: merged as any };
            await pUser.save();
          }
          if (tgUser.role !== 'superadmin') {
            await tgColl.updateOne(tgFilter, {
              $set: {
                role: 'teacher',
                subjects: merged,
                platformUserId: pUser._id.toString(),
                updatedAt: new Date(),
                ...fioUpd,
              },
            });
          }
        } else {
          await tgColl.updateOne(tgFilter, {
            $set: { platformUserId: pUser._id.toString(), updatedAt: new Date(), ...fioUpd },
          });
        }
      }
    } catch (e: any) {
      this.logger.warn(`createLink subject sync warning: ${e?.message}`);
    }

    // Привязали ученика — его занятия должны появиться сразу, не через минуту.
    this.requestSync();
    void this.notifications.notify(dto.platformUserId, {
      type: NotificationType.TELEGRAM_LINKED,
      title: 'Telegram-дневник подключён',
      body: 'Расписание и домашние задания из Telegram теперь видны на платформе.',
      link: '/schedule',
    });
    return link;
  }

  async removeLink(id: string) {
    const link = await this.linkModel.findByIdAndDelete(id).exec();
    if (!link) throw new NotFoundException('Привязка не найдена');

    // Занятия остаются: они принадлежат расписанию школы, а не привязке.
    // Снимается только ссылка на аккаунт платформы — из кабинета занятие
    // пропадает, на экране администратора остаётся.
    const field = link.role === UserRole.STUDENT ? 'studentId' : 'teacherId';
    await this.lessonModel
      .updateMany({ [field]: refMatch(String(link.platformUserId)) }, { $set: { [field]: null } })
      .exec();

    return { deleted: true };
  }

  // ===== Чтение занятий =====

  /**
   * Неделя конкретного человека из Telegram — для экрана администратора.
   *
   * Ищем по идентификатору из мини-приложения, а не по привязке: она может
   * быть ещё не сделана, а расписание посмотреть нужно как раз до неё —
   * чтобы понять, кого с кем сопоставлять.
   */
  findLessonsForPerson(kind: 'student' | 'teacher', telegramId: string, from?: string, to?: string) {
    const filter: Record<string, unknown> =
      kind === 'student' ? { telegramStudentId: telegramId } : { telegramTeacherId: telegramId };

    if (from || to) {
      filter.date = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
    }

    return this.lessonModel.find(filter).sort({ date: 1, startTime: 1 }).lean().exec();
  }

  /**
   * Занятия человека из Telegram — свои и только свои.
   *
   * Ученику отбираем по нему как по ученику, преподавателю — как по
   * преподавателю. Связь идёт через привязку: пока её нет, занятие лежит
   * в базе без ссылки на аккаунт и в кабинет не попадает.
   */
  findLessonsForMe(role: 'student' | 'teacher', userId: string, from?: string, to?: string) {
    const filter: Record<string, unknown> =
      role === 'student' ? { studentId: refMatch(userId) } : { teacherId: refMatch(userId) };

    if (from || to) {
      filter.date = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
    }

    return this.lessonModel.find(filter).sort({ date: 1, startTime: 1 }).lean().exec();
  }

  /** Занятия ученика из Telegram. Только свои: чужие расписания не наше дело. */
  findLessonsForStudent(studentId: string, from?: string, to?: string) {
    const filter: Record<string, unknown> = { studentId: refMatch(studentId) };
    if (from || to) {
      filter.date = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
    }

    return this.lessonModel.find(filter).sort({ date: 1, startTime: 1 }).lean().exec();
  }

  /**
   * Домашние задания ученика — свежие сверху. Показываем месяц назад и всё
   * впереди: старое домашнее задание уже не сделать, а список замусорит.
   */
  findHomeworkForStudent(studentId: string) {
    return this.lessonModel
      .find({
        studentId: refMatch(studentId),
        homeworkText: { $nin: ['', null] },
        date: { $gte: shiftDays(-30) },
      })
      .sort({ date: -1, startTime: -1 })
      .lean()
      .exec();
  }
}
