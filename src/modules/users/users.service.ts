import { refMatch } from '../../common/ref-match';
import { daysUntil, demoExpiryFromNow } from '../../common/demo.constants';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ALL_SUBJECTS, Subject } from '../../schemas/subject.enum';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import * as bcrypt from 'bcrypt';
import { fetch as undiciFetch } from 'undici';
import { sendCrmDemoSync } from '../../common/crm-demo-alert';
import { ExamType, User, UserDocument, UserRole } from '../../schemas/user.schema';
import { Course, CourseDocument } from '../../schemas/course.schema';
import { Topic, TopicDocument } from '../../schemas/topic.schema';
import { Lesson, LessonDocument } from '../../schemas/lesson.schema';
import { TelegramLink, TelegramLinkDocument } from '../../schemas/telegram-link.schema';
import { appendNote, payIntentNote, type PaySource, type TariffId } from '../../common/payments.constants';
import { DEMO_EXCLUDED_SUBJECTS } from '../../common/demo.constants';
import { buildDemoSummary } from '../../common/demo-summary';
import { buildPlatformFioUpdateForTgUser } from '../../common/tg-fio.helper';
import { TestAttempt, TestAttemptDocument } from '../../schemas/test-attempt.schema';
import { TopicProgress, TopicProgressDocument, TopicProgressStatus } from '../../schemas/topic-progress.schema';
import { NotificationType } from '../../schemas/notification.schema';
import { NotificationsService } from '../notifications/notifications.service';
import { TelegramApiService } from '../integration/telegram-api.service';
import { LeadsService } from '../leads/leads.service';
import { randomInt } from 'crypto';
import { RegisterDto, UpdateMeDto } from '../auth/dto/register.dto';
import { CreateUserDto } from './dto/create-user.dto';
import { AcceptInviteDto } from './dto/accept-invite.dto';

const SALT_ROUNDS = 10;

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(Course.name) private courseModel: Model<CourseDocument>,
    @InjectModel(TelegramLink.name) private telegramLinkModel: Model<TelegramLinkDocument>,
    @InjectModel(TestAttempt.name) private attemptModel: Model<TestAttemptDocument>,
    @InjectModel(TopicProgress.name) private progressModel: Model<TopicProgressDocument>,
    @InjectModel(Topic.name) private topicModel: Model<TopicDocument>,
    @InjectModel(Lesson.name) private lessonModel: Model<LessonDocument>,
    private config: ConfigService,
    private notificationsService: NotificationsService,
    private leads: LeadsService,
    @Optional() private telegramApi?: TelegramApiService,
  ) {}


  async findByEmail(email: string, withPassword = false): Promise<UserDocument | null> {
    const query = this.userModel.findOne({ email: email.toLowerCase().trim() });
    if (withPassword) query.select('+passwordHash');
    return query.exec();
  }

  /**
   * Пользователь со всем, что нужно для решения о входе: хэш пароля и счётчики
   * блокировки. Все эти поля скрыты от обычной выдачи (`select: false`), и
   * без явного запроса счётчики приходили бы нулями — каждая попытка
   * выглядела бы первой, и запирать учётку было бы нечему.
   */
  async findForLogin(email: string): Promise<UserDocument | null> {
    return this.userModel
      .findOne({ email: email.toLowerCase().trim() })
      .select('+passwordHash +failedLoginAttempts +lockedUntil +lockoutLevel')
      .exec();
  }

  async findByIdForLogin(id: string): Promise<UserDocument | null> {
    return this.userModel
      .findById(id)
      .select('+passwordHash +failedLoginAttempts +lockedUntil +lockoutLevel')
      .exec();
  }

  async findById(id: string): Promise<UserDocument> {
    const user = await this.userModel.findById(id).exec();
    if (!user) throw new NotFoundException('Пользователь не найден');
    return user;
  }

  async findAll(role?: UserRole): Promise<UserDocument[]> {
    const filter = role ? { role } : {};
    return this.userModel.find(filter).sort({ createdAt: -1 }).exec();
  }

  /** Демо-ученики и их лиды: для дашборда менеджера. */
  async findDemoStudents() {
    const students = await this.userModel
      .find({ role: UserRole.STUDENT, 'studentProfile.isDemo': true })
      .select('fullName email phone studentProfile createdAt')
      .sort({ createdAt: -1 })
      .lean()
      .exec();

    // Привязки к Telegram для отображения статуса
    const links = await this.telegramLinkModel
      .find({ platformUserId: { $in: students.map((s) => s._id) } })
      .select('platformUserId telegramName')
      .lean()
      .exec();
    const linkByStudent = new Map(links.map((l) => [String(l.platformUserId), l.telegramName]));
    const activity = await this.demoActivity(students.map((s) => String(s._id)));

    return students.map((s) => {
      const p = s.studentProfile;
      return {
        _id: String(s._id),
        fullName: s.fullName,
        email: s.email,
        phone: s.phone || null,
        interestedSubjects: p?.interestedSubjects ?? [],
        gradeLevel: p?.gradeLevel ?? 11,
        examType: p?.examType ?? ExamType.EGE,
        isDemo: p?.isDemo ?? false,
        demoExpiresAt: p?.demoExpiresAt ?? null,
        demoCourseIds: (p?.demoCourseIds ?? []).map(String),
        createdAt: (s as { createdAt?: Date }).createdAt,
        telegram: linkByStudent.get(String(s._id)) ?? null,
        daysLeft: daysUntil(p?.demoExpiresAt),
        contactMethod: p?.contactMethod ?? null,
        leadStatus: p?.leadStatus ?? 'demo',
        leadNote: p?.leadNote ?? '',
        leadCode: p?.leadCode ?? null,
        continueRequestedAt: p?.continueRequestedAt ?? null,
        activity: activity.get(String(s._id)) ?? { testsDone: 0, topicsMastered: 0, lastActiveAt: null },
      };
    });
  }

  /** Итоги демо для самого ученика: тесты, средний результат, пробелы, освоенные темы. */
  async getDemoSummary(userId: string) {
    const [attempts, mastered] = await Promise.all([
      this.attemptModel.find({ userId }, { percentage: 1, maxScore: 1, manualCount: 1, spentTimeSeconds: 1, createdAt: 1 }).lean().exec(),
      this.progressModel.countDocuments({ studentId: new Types.ObjectId(userId), status: TopicProgressStatus.MASTERED }).exec(),
    ]);
    return { ...buildDemoSummary(attempts as any, mastered), courses: await this.demoCoursesOverview(userId) };
  }

  /**
   * Курсы, которые ученик выбрал для демо, и сколько в каждом опубликованных
   * уроков. Нужно экрану «демо закончилось»: после окончания каталог курсов
   * ученику пуст, а показать, к чему он вернётся на полном доступе, надо.
   */
  private async demoCoursesOverview(userId: string) {
    const user = await this.userModel.findById(userId).select('studentProfile.demoCourseIds').lean().exec();
    const ids = (user?.studentProfile?.demoCourseIds ?? []).map(String);
    if (!ids.length) return [];
    const courses = await this.courseModel.find({ _id: { $in: ids }, isPublished: true }).select('_id title subject').lean().exec();
    const topics = await this.topicModel.find({ courseId: refMatch(ids) }).select('_id courseId').lean().exec();
    const courseOfTopic = new Map(topics.map((t) => [String(t._id), String(t.courseId)]));
    const lessons = await this.lessonModel
      .find({ topicId: refMatch(topics.map((t) => String(t._id))), isPublished: true })
      .select('topicId')
      .lean()
      .exec();
    const count = new Map<string, number>();
    for (const l of lessons) {
      const c = courseOfTopic.get(String(l.topicId));
      if (c) count.set(c, (count.get(c) ?? 0) + 1);
    }
    return courses.map((c) => ({ _id: String(c._id), title: c.title, subject: c.subject, lessons: count.get(String(c._id)) ?? 0 }));
  }

  /** Чем занимались демо-ученики: решённые тесты, освоенные темы, последняя активность. */
  private async demoActivity(ids: string[]) {
    const result = new Map<string, { testsDone: number; topicsMastered: number; lastActiveAt: Date | null }>();
    if (!ids.length) return result;
    const entry = (id: string) => {
      if (!result.has(id)) result.set(id, { testsDone: 0, topicsMastered: 0, lastActiveAt: null });
      return result.get(id)!;
    };
    const later = (a: Date | null, b?: Date) => (b && (!a || b > a) ? b : a);

    const attempts = await this.attemptModel
      .aggregate<{ _id: string; n: number; last: Date }>([
        { $match: { userId: { $in: ids } } },
        { $group: { _id: '$userId', n: { $sum: 1 }, last: { $max: '$createdAt' } } },
      ])
      .exec();
    for (const a of attempts) {
      const e = entry(a._id);
      e.testsDone = a.n;
      e.lastActiveAt = later(e.lastActiveAt, a.last);
    }

    const progress = await this.progressModel
      .aggregate<{ _id: Types.ObjectId; mastered: number; last: Date }>([
        { $match: { studentId: { $in: ids.map((i) => new Types.ObjectId(i)) } } },
        {
          $group: {
            _id: '$studentId',
            mastered: { $sum: { $cond: [{ $eq: ['$status', TopicProgressStatus.MASTERED] }, 1, 0] } },
            last: { $max: '$updatedAt' },
          },
        },
      ])
      .exec();
    for (const p of progress) {
      const e = entry(String(p._id));
      e.topicsMastered = p.mastered;
      e.lastActiveAt = later(e.lastActiveAt, p.last);
    }
    return result;
  }

  /**
   * Ученик нажал «Продолжить»: фиксируем заявку, выдаём короткий код и один
   * раз сообщаем менеджерам. Код попадает в сообщение боту (t.me/...?start=код),
   * по нему менеджер сразу видит, кто написал и что он смотрел.
   */
  async requestContinue(userId: string): Promise<{ code: string; telegramUrl: string }> {
    const user = await this.findById(userId);
    const profile = user.studentProfile;
    if (user.role !== UserRole.STUDENT || !profile?.isDemo) {
      throw new BadRequestException('Заявка на продолжение нужна только в демо-доступе');
    }

    const firstRequest = !profile.continueRequestedAt;
    if (!profile.leadCode) profile.leadCode = await this.generateLeadCode();
    if (firstRequest) {
      profile.continueRequestedAt = new Date();
      if (profile.leadStatus === 'demo') profile.leadStatus = 'requested';
    }
    await user.save();

    if (firstRequest) void this.notifyManagersAboutRequest(user);

    const bot = this.config.get<string>('MANAGER_TELEGRAM_URL') || 'https://t.me/sotochka_onlineschool_bot';
    return { code: profile.leadCode, telegramUrl: `${bot}?start=lead_${profile.leadCode}` };
  }

  /**
   * Нажали «Оплатить» (заглушка). Для демо-ученика заводим заявку, как при
   * «Продолжить», и дописываем в заметку менеджера, какой тариф и откуда.
   * Платёж здесь не проводится.
   */
  async recordPayIntent(
    userId: string,
    tariff: TariffId | null,
    source: PaySource,
  ): Promise<{ code: string | null; telegramUrl: string | null }> {
    const user = await this.findById(userId);
    const profile = user.studentProfile;
    if (user.role !== UserRole.STUDENT || !profile) return { code: null, telegramUrl: null };
    if (!profile.isDemo) {
      return { code: profile.leadCode ?? null, telegramUrl: null };
    }
    const lead = await this.requestContinue(userId);
    const fresh = await this.findById(userId);
    fresh.studentProfile!.leadNote = appendNote(fresh.studentProfile!.leadNote ?? '', payIntentNote(tariff, source));
    await fresh.save();
    return lead;
  }

  /** Менеджер двигает лид по воронке, оставляет заметку или продлевает демо. */
  async updateLead(
    id: string,
    dto: { status?: 'demo' | 'requested' | 'in_progress' | 'paid' | 'lost'; note?: string; extendDays?: number },
  ): Promise<UserDocument> {
    const user = await this.findById(id);
    const profile = user.studentProfile;
    if (user.role !== UserRole.STUDENT || !profile) {
      throw new BadRequestException('Лид бывает только у ученика');
    }
    if (dto.status) profile.leadStatus = dto.status;
    if (dto.note !== undefined) profile.leadNote = dto.note;
    if (dto.extendDays) {
      const base = Math.max(Date.now(), profile.demoExpiresAt?.getTime() ?? 0);
      profile.demoExpiresAt = new Date(base + dto.extendDays * 24 * 60 * 60 * 1000);
    }
    await user.save();
    return user;
  }

  /** Код без похожих символов (0/O, 1/I), чтобы его можно было продиктовать. */
  private async generateLeadCode(): Promise<string> {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (let attempt = 0; attempt < 5; attempt++) {
      let code = '';
      for (let i = 0; i < 6; i++) code += alphabet[randomInt(alphabet.length)];
      const taken = await this.userModel.exists({ 'studentProfile.leadCode': code });
      if (!taken) return code;
    }
    throw new ConflictException('Не удалось выдать код заявки, попробуйте ещё раз');
  }

  private async notifyManagersAboutRequest(user: UserDocument): Promise<void> {
    const p = user.studentProfile!;
    const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const courses = p.demoCourseIds.length
      ? await this.courseModel.find({ _id: { $in: p.demoCourseIds } }).select('title').lean().exec()
      : [];
    const contact = { telegram: 'Telegram', whatsapp: 'WhatsApp', phone: 'Звонок' }[p.contactMethod ?? 'phone'];
    const left = daysUntil(p.demoExpiresAt);
    const lines = [
      '🔥 <b>Хочет продолжить после демо</b>',
      '',
      `<b>Код:</b> ${p.leadCode}`,
      `<b>Имя:</b> ${esc(user.fullName)}`,
      `<b>Телефон:</b> ${esc(user.phone || '—')}`,
      `<b>Email:</b> ${esc(user.email)}`,
      `<b>Связаться:</b> ${contact}`,
      `<b>Класс:</b> ${p.gradeLevel} (${p.examType === ExamType.OGE ? 'ОГЭ' : 'ЕГЭ'})`,
      `<b>Смотрел курсы:</b> ${courses.length ? esc(courses.map((c) => c.title).join(', ')) : '—'}`,
      `<b>Демо:</b> ${left === null ? 'без срока' : left > 0 ? `осталось дней: ${left}` : 'закончилось'}`,
    ];
    await this.leads.notifyManagers(lines.join('\n'));
  }

  /**
   * Поиск учеников по имени или почте — для привязки преподавателем.
   *
   * От двух символов и не больше двадцати ответов: это инструмент «найти
   * того, кого знаешь», а не способ выгрузить базу по одной букве. Демо-
   * аккаунты не отдаём вовсе — связывать их всё равно нельзя.
   */
  async searchStudents(query: string) {
    const q = query.trim();
    if (q.length < 2) return [];

    // Экранируем спецсимволы: без этого «(» роняет запрос как битый regexp,
    // а «.*» превращает поиск в выгрузку всех.
    const safe = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(safe, 'i');

    return this.userModel
      .find({
        role: UserRole.STUDENT,
        $or: [{ fullName: rx }, { email: rx }],
        'studentProfile.isDemo': { $ne: true },
      })
      .select('_id fullName email')
      .limit(20)
      .lean()
      .exec();
  }

  // Публичная регистрация — всегда создаёт STUDENT.
  // Учителей и админов заводит только администратор через createByAdmin().
  //
  // isDemo решает сервер, а не тело запроса: иначе любой мог отправить
  // isDemo:false (или вовсе не присылать поле) и получить полный доступ мимо
  // оплаты. Полный доступ при регистрации даёт только приглашение реального
  // учителя (см. AuthService.register).
  async registerStudent(dto: RegisterDto, isDemo: boolean): Promise<UserDocument> {
    await this.assertEmailFree(dto.email);
    const passwordHash = await bcrypt.hash(dto.password, SALT_ROUNDS);

    return this.userModel.create({
      email: dto.email,
      passwordHash,
      role: UserRole.STUDENT,
      // имя в схеме обязательно, а форма регистрации его больше не спрашивает:
      // подставляем часть email до @, ученик поправит имя в кабинете
      fullName: dto.fullName?.trim() || dto.email.split('@')[0],
      phone: dto.phone ? dto.phone.trim() : '',
      studentProfile: {
        examType: dto.examType ?? ExamType.EGE,
        gradeLevel: dto.gradeLevel ?? 11,
        parentId: null,
        isDemo,
        demoExpiresAt: isDemo ? demoExpiryFromNow() : null,
        demoCourseIds: [],
        interestedSubjects: dto.interestedSubjects ?? [],
        contactMethod: dto.contactMethod ?? null,
        leadStatus: 'demo',
      },
    });
  }

  /** Регистрация преподавателя по подписанной ссылке из CRM/Дневника. */
  async registerTeacher(dto: RegisterDto, subjects: Subject[]): Promise<UserDocument> {
    await this.assertEmailFree(dto.email);
    const passwordHash = await bcrypt.hash(dto.password, SALT_ROUNDS);

    return this.userModel.create({
      email: dto.email,
      passwordHash,
      role: UserRole.TEACHER,
      fullName: dto.fullName?.trim() || dto.email.split('@')[0],
      phone: dto.phone ? dto.phone.trim() : '',
      teacherProfile: {
        subjects,
      },
    });
  }

  /** Активация приглашения преподавателя уже авторизованным пользователем Платформы. */
  async redeemTeacherToken(userId: string, rawToken: string) {
    const { verifyTeacherInviteToken } = await import('../../common/pay-token.helper');
    const doc = await verifyTeacherInviteToken(this.userModel.db, rawToken);
    if (!doc) {
      throw new BadRequestException('Ссылка регистрации преподавателя недействительна или устарела');
    }
    if (doc.redeemedBy && String(doc.redeemedBy) !== String(userId)) {
      throw new BadRequestException('Ссылка уже активирована другим пользователем');
    }

    const user = await this.userModel.findById(userId).exec();
    if (!user) throw new NotFoundException('Пользователь не найден');

    const tokenSubjs = (doc.subjects || []).filter((s) =>
      (ALL_SUBJECTS as readonly string[]).includes(s as Subject),
    ) as Subject[];
    const mergedSubjs = Array.from(
      new Set([...(user.teacherProfile?.subjects || []), ...tokenSubjs]),
    ) as Subject[];

    user.role = UserRole.TEACHER;
    user.teacherProfile = { subjects: mergedSubjs };
    await user.save();

    if (this.userModel.db) {
      const tgCol = this.userModel.db.collection('tgusers');
      let tgDoc: any = null;
      if (doc.tgUserId && Types.ObjectId.isValid(String(doc.tgUserId))) {
        tgDoc = await tgCol.findOne({ _id: new Types.ObjectId(String(doc.tgUserId)) });
      }
      if (!tgDoc && doc.telegramId) {
        tgDoc = await tgCol.findOne({
          $or: [{ telegramId: String(doc.telegramId) }, { telegramId: Number(doc.telegramId) || -1 }],
        });
      }
      if (tgDoc?._id) {
        await tgCol.updateOne(
          { _id: tgDoc._id },
          {
            $set: {
              platformUserId: user._id,
              email: user.email,
              role: 'teacher',
              subjects: mergedSubjs,
            },
          },
        );
      }

      const tgNum = String(tgDoc?.telegramId || doc.telegramId || '').trim();
      await this.telegramLinkModel.updateOne(
        { platformUserId: user._id },
        {
          $set: {
            platformUserId: user._id,
            telegramUserId: tgDoc?._id ? String(tgDoc._id) : String(doc.tgUserId || user._id),
            ...( /^\d+$/.test(tgNum) ? { telegramId: tgNum } : {}),
            telegramName: user.fullName,
            username: tgDoc?.username || doc.username || '',
            role: 'teacher',
            updatedAt: new Date(),
          },
          $setOnInsert: { createdAt: new Date() },
        },
        { upsert: true },
      );

      await this.userModel.db.collection('teacher_invite_tokens').updateOne(
        { _id: doc._id as any },
        { $set: { redeemedBy: String(user._id), redeemedAt: new Date() } },
      );
    }

    return {
      success: true,
      role: user.role,
      subjects: mergedSubjs,
      fullName: user.fullName,
    };
  }

  /** Находит преподавателя по Platform User ID или по Telegram User ID (tgusers._id). */
  async resolvePlatformTeacher(id: string): Promise<UserDocument | null> {
    if (!id || !Types.ObjectId.isValid(id)) return null;
    const direct = await this.userModel.findOne({ _id: id, role: UserRole.TEACHER }).exec();
    if (direct) return direct;

    try {
      const link = await this.telegramLinkModel
        .findOne({ telegramUserId: { $in: [id, new Types.ObjectId(id)] } as any })
        .lean()
        .exec();
      if (link?.platformUserId) {
        const linked = await this.userModel
          .findOne({ _id: link.platformUserId, role: UserRole.TEACHER })
          .exec();
        if (linked) return linked;
      }

      if (this.userModel.db) {
        const tgDoc = await this.userModel.db
          .collection('tgusers')
          .findOne({ _id: new Types.ObjectId(id) });
        if (tgDoc?.platformUserId) {
          const fromTg = await this.userModel
            .findOne({ _id: new Types.ObjectId(String(tgDoc.platformUserId)), role: UserRole.TEACHER })
            .exec();
          if (fromTg) return fromTg;
        }
      }
    } catch (err) {
      this.logger.warn(`resolvePlatformTeacher fallback warning: ${err}`);
    }
    return null;
  }

  /** Существует ли активный учитель с таким id — проверка приглашения при регистрации. */
  async isActiveTeacher(id: string): Promise<boolean> {
    if (!Types.ObjectId.isValid(id)) return false;
    const n = await this.userModel
      .countDocuments({ _id: id, role: UserRole.TEACHER, isActive: true })
      .exec();
    if (n > 0) return true;
    const resolved = await this.resolvePlatformTeacher(id);
    return Boolean(resolved && resolved.isActive);
  }

  /** Ученик дозаполняет свой профиль сам — то, что не спросили при регистрации */
  async updateSelf(id: string, dto: UpdateMeDto): Promise<UserDocument> {
    const user = await this.findById(id);

    if (dto.fullName) user.fullName = dto.fullName.trim();

    if (user.role === UserRole.STUDENT && (dto.examType || dto.gradeLevel)) {
      user.studentProfile = {
        examType: dto.examType ?? user.studentProfile?.examType ?? ExamType.EGE,
        gradeLevel: dto.gradeLevel ?? user.studentProfile?.gradeLevel ?? 11,
        parentId: user.studentProfile?.parentId ?? null,
        // isDemo/demoCourseIds/interestedSubjects сохраняем как есть — иначе
        // смена имени в кабинете молча стирала бы демо-статус и интересы
        isDemo: user.studentProfile?.isDemo ?? false,
        demoExpiresAt: user.studentProfile?.demoExpiresAt ?? null,
        demoCourseIds: user.studentProfile?.demoCourseIds ?? [],
        interestedSubjects: user.studentProfile?.interestedSubjects ?? [],
        // доступ по предметам не должен стираться сменой экзамена/класса
        restrictToCourses: user.studentProfile?.restrictToCourses ?? false,
        fullAccessCourseIds: user.studentProfile?.fullAccessCourseIds ?? [],
        leadStatus: user.studentProfile?.leadStatus ?? 'demo',
        teacherIds: user.studentProfile?.teacherIds ?? [],
        subscription: user.studentProfile?.subscription ?? null,
      } as UserDocument['studentProfile'];
    }

    await user.save();
    if (dto.fullName) {
      // Не блокируем ответ ученику: ФИО в Дневнике/CRM подтянется «в фоне»
      void this.mirrorFullNameToDiaryAndCrm(user).catch((e: any) =>
        this.logger.warn(`Не удалось отзеркалить ФИО в Дневник/CRM: ${e?.message || e}`),
      );
    }
    return user;
  }

  /**
   * ФИО с Платформы → tgusers (Дневник/CRM) и clients. Ручное ФИО менеджера
   * (`fioManual`) не перезаписывается, метаданные Telegram не трогаем.
   */
  private async mirrorFullNameToDiaryAndCrm(user: UserDocument): Promise<void> {
    if (!this.userModel.db || !user.fullName) return;
    const tgColl = this.userModel.db.collection('tgusers');
    const clientsColl = this.userModel.db.collection('clients');
    const uid = user._id as Types.ObjectId;
    const tgDocs = await tgColl.find({ $or: [{ platformUserId: uid }, { platformUserId: String(uid) }] }).toArray();
    for (const tg of tgDocs) {
      const upd = buildPlatformFioUpdateForTgUser(tg, {
        fullName: user.fullName,
        email: user.email,
        phone: user.phone,
      });
      if (!upd.fullName) continue;
      await tgColl.updateOne({ _id: tg._id }, { $set: { ...upd, updatedAt: new Date() } });
      if (tg.role === 'teacher' || tg.role === 'admin' || tg.role === 'manager' || tg.role === 'superadmin') continue;
      const ids = [tg._id, String(tg._id)];
      await clientsColl.updateMany(
        { 'tariffs.studentId': { $in: ids } },
        { $set: { 'tariffs.$[el].studentName': String(upd.fullName) } },
        { arrayFilters: [{ 'el.studentId': { $in: ids } }] },
      );
      await clientsColl.updateMany(
        { isSelfStudent: true, studentIds: { $size: 1, $in: ids }, fioManual: { $ne: true } },
        {
          $set: {
            fullName: upd.fullName,
            lastName: upd.lastName ?? '',
            firstName: upd.firstName ?? '',
            patronymic: upd.patronymic ?? '',
          },
        },
      );
    }
  }

  /**
   * Выбор курсов для демо-доступа — до 4 штук, ученик указывает сам при первом
   * входе. Перевыбрать можно в любой момент (не блокируем — тариф всё равно
   * не даёт большего доступа, ужесточать нечего).
   *
   * Демо открыто только по курсам, для которых вручную подобран охват в
   * ContentAccessService.DEMO_COURSE_CONFIG. Ограничение — по id курса, а не
   * по предмету: у предмета есть и версия ОГЭ, и ЕГЭ, и охват у каждой свой.
   * Курс без охвата в этом списке показал бы «первые две темы» целиком, что
   * для курсов из PDF слишком много.
   * Список синхронизирован с DEMO_ALLOWED_COURSE_IDS на странице
   * onboarding/demo-courses (фронт только скрывает то, что бэкенд отклонит).
   */
  private static readonly DEMO_ALLOWED_COURSE_IDS: string[] | null = null; // null = любой опубликованный курс

  async setDemoCourses(id: string, courseIds: string[]): Promise<UserDocument> {
    const user = await this.findById(id);
    if (user.role !== UserRole.STUDENT || !user.studentProfile?.isDemo) {
      throw new ForbiddenException('Выбор демо-курсов доступен только демо-аккаунту');
    }

    if (courseIds.length > 4) {
      throw new BadRequestException('Демо-доступ даётся не более чем к 4 курсам');
    }

    const published = await this.courseModel
      .find({ _id: { $in: courseIds }, isPublished: true, subject: { $nin: DEMO_EXCLUDED_SUBJECTS } })
      .select('_id subject title')
      .lean()
      .exec();
    if (published.length !== new Set(courseIds).size) {
      throw new BadRequestException('Один или несколько курсов недоступны для выбора: не найдены или не опубликованы');
    }

    const hadCourses = (user.studentProfile!.demoCourseIds ?? []).length > 0;
    user.studentProfile!.demoCourseIds = courseIds as unknown as NonNullable<UserDocument['studentProfile']>['demoCourseIds'];
    // Предметы при регистрации больше не спрашиваем - берём их из выбранных демо-курсов,
    // чтобы менеджер и CRM видели, чем интересуется ученик
    const chosenSubjects = Array.from(new Set(published.map((c) => c.subject as Subject)));
    const interested = new Set([...(user.studentProfile!.interestedSubjects ?? []), ...chosenSubjects]);
    user.studentProfile!.interestedSubjects = Array.from(interested) as NonNullable<UserDocument['studentProfile']>['interestedSubjects'];
    await user.save();
    if (published.length > 0) {
      void this.notifyCrmDemoCourses(user, chosenSubjects, published.map((c) => String(c.title)), hadCourses);
    }
    return user;
  }

  /**
   * Курсы выбраны. Если после регистрации алерт менеджерам ещё не отправлен
   * (crmDemoAlertPending), шлём его сейчас — с предметами из выбранных курсов.
   * Флаг снимаем атомарно, чтобы при двойном нажатии и таймере
   * в DemoLifecycleService уведомление ушло ровно один раз.
   * Иначе (старые аккаунты, повторный выбор) — тихое обновление карточки в CRM.
   */
  private async notifyCrmDemoCourses(user: UserDocument, subjects: string[], courseTitles: string[], hadCourses: boolean) {
    try {
      const claimed = await this.userModel.updateOne(
        { _id: user._id, 'studentProfile.crmDemoAlertPending': true },
        { $set: { 'studentProfile.crmDemoAlertPending': false } },
      );
      if (claimed.modifiedCount === 1) {
        await sendCrmDemoSync(this.config, user, 'registered_demo', subjects, { courseTitles });
      } else if (!hadCourses) {
        await sendCrmDemoSync(this.config, user, 'demo_courses_selected', subjects, { courseTitles });
      }
    } catch (e) {
      this.logger.warn(`CRM sync (demo courses) warning: ${e instanceof Error ? e.message : e}`);
    }
  }

  /** Меняем только экзамен: доступы, учителя и прогресс остаются прежними. */
  async setStudentExam(id: string, examType: ExamType): Promise<UserDocument> {
    const user = await this.findById(id);
    if (user.role !== UserRole.STUDENT || !user.studentProfile) {
      throw new BadRequestException('Изменить экзамен можно только у ученика');
    }
    user.studentProfile.examType = examType;
    await user.save();
    return user;
  }

  /** Прямое переключение демо/полный доступ администратором на весь аккаунт */
  async setDemoStatus(id: string, isDemo: boolean, restrictToCourses = false): Promise<UserDocument> {
    const user = await this.findById(id);
    if (user.role !== UserRole.STUDENT || !user.studentProfile) {
      throw new BadRequestException('Демо-статус применим только к ученикам');
    }
    // «по предметам» — это не демо: restrictToCourses имеет смысл только при isDemo=false
    const restrict = !isDemo && restrictToCourses;
    user.studentProfile.isDemo = isDemo;
    user.studentProfile.demoExpiresAt = isDemo ? demoExpiryFromNow() : null;
    user.studentProfile.restrictToCourses = restrict;
    if (restrict) user.studentProfile.leadStatus = 'paid';
    await user.save();
    await this.syncTgDemoFlag(user, isDemo);
    return user;
  }

  /** Зеркалим демо-флаг в Telegram-пользователей (бот смотрит на него) */
  private async syncTgDemoFlag(user: UserDocument, isDemo: boolean): Promise<void> {
    try {
      if (this.userModel.db) {
        await this.userModel.db
          .collection('tgusers')
          .updateMany({ platformUserId: user._id }, { $set: { isDemo } });
      }
    } catch (err) {
      this.logger.warn(`setDemoStatus tgusers sync warning: ${err}`);
    }
  }

  /**
   * Точечная выдача полного доступа по предмету: снимает ограничение в две
   * темы (см. ContentAccessService.demoScopeIfNeeded) для всех опубликованных
   * курсов этого предмета, не трогая demo-статус остальных предметов ученика.
   */
  async grantFullAccessSubject(id: string, subject: Subject): Promise<UserDocument> {
    const user = await this.findById(id);
    if (user.role !== UserRole.STUDENT || !user.studentProfile) {
      throw new BadRequestException('Полный доступ применим только к ученикам');
    }

    // У одного Subject бывает по два опубликованных курса — ЕГЭ и ОГЭ (свой
    // экзамен курс в названии не хранит отдельным полем, только в title).
    // Без фильтра по examType ученика «открыть Русский» выдавало бы доступ
    // сразу к обоим — ученику ЕГЭ прилетал бы ещё и курс ОГЭ.
    const examMarker = user.studentProfile.examType === ExamType.OGE ? 'ОГЭ' : 'ЕГЭ';
    const courses = await this.courseModel
      .find({ subject, isPublished: true, title: { $regex: examMarker } })
      .select('_id')
      .lean()
      .exec();
    if (courses.length === 0) {
      throw new NotFoundException(
        `Нет опубликованных курсов по предмету «${subject}» для экзамена ${examMarker}`,
      );
    }

    const existing = new Set((user.studentProfile.fullAccessCourseIds ?? []).map(String));
    courses.forEach((c) => existing.add(String(c._id)));
    user.studentProfile.fullAccessCourseIds = [...existing] as unknown as NonNullable<
      UserDocument['studentProfile']
    >['fullAccessCourseIds'];

    // Оплата по предмету делает ученика платным, а не демо: снимаем демо-статус
    // и срок, но ограничиваем видимость оплаченными курсами. Ученик с полным
    // доступом (isDemo=false, restrictToCourses=false) остаётся без ограничений.
    const wasDemo = Boolean(user.studentProfile.isDemo);
    if (wasDemo) {
      user.studentProfile.isDemo = false;
      user.studentProfile.demoExpiresAt = null;
      user.studentProfile.restrictToCourses = true;
      user.studentProfile.leadStatus = 'paid';
    }

    await user.save();
    if (wasDemo) await this.syncTgDemoFlag(user, false);
    return user;
  }

  /**
   * Прикрепление ученика к учителю(-ям) администратором — источник получателей
   * для выдачи ДЗ, независимый от Telegram. Список заменяется целиком, как и
   * состав группы: так снятая галочка не теряется где-то на полпути.
   */
  async setStudentTeachers(id: string, teacherIds: string[]): Promise<UserDocument> {
    const user = await this.findById(id);
    if (user.role !== UserRole.STUDENT || !user.studentProfile) {
      throw new BadRequestException('Закрепление за учителем применимо только к ученикам');
    }

    if (teacherIds.length > 0) {
      const teachers = await this.userModel
        .countDocuments({ _id: { $in: teacherIds }, role: UserRole.TEACHER })
        .exec();
      if (teachers !== new Set(teacherIds).size) {
        throw new BadRequestException('Среди выбранных есть не-учителя или несуществующий id');
      }
    }

    user.studentProfile.teacherIds = teacherIds as unknown as NonNullable<
      UserDocument['studentProfile']
    >['teacherIds'];
    await user.save();

    // Сквозная синхронизация привязки учителей с коллекцией tgusers (Электронный дневник)
    try {
      if (this.userModel.db) {
        const tgCol = this.userModel.db.collection('tgusers');
        const stuLink = await this.telegramLinkModel
          .findOne({ platformUserId: user._id })
          .lean()
          .exec();
        const tgStudent = await tgCol.findOne({
          $or: [
            { platformUserId: user._id },
            ...(stuLink?.telegramUserId && Types.ObjectId.isValid(String(stuLink.telegramUserId))
              ? [{ _id: new Types.ObjectId(String(stuLink.telegramUserId)) }]
              : []),
          ],
        });

        if (tgStudent) {
          const teacherDocs = teacherIds.length
            ? await this.userModel
                .find({ _id: { $in: teacherIds }, role: UserRole.TEACHER })
                .lean()
                .exec()
            : [];
          const teacherLinks = teacherIds.length
            ? await this.telegramLinkModel
                .find({ platformUserId: { $in: teacherDocs.map((t) => t._id) } })
                .lean()
                .exec()
            : [];
          const linkByPlat = new Map(teacherLinks.map((l) => [String(l.platformUserId), l]));

          const existingLinks: { teacherId: Types.ObjectId; subject: string }[] = Array.isArray(
            tgStudent.links,
          )
            ? tgStudent.links
            : [];
          const updatedTgLinks: { teacherId: Types.ObjectId; subject: string }[] = [];

          for (const tDoc of teacherDocs) {
            const tl = linkByPlat.get(String(tDoc._id));
            let tgTeacherOid: Types.ObjectId | null = null;
            if (tl?.telegramUserId && Types.ObjectId.isValid(String(tl.telegramUserId))) {
              tgTeacherOid = new Types.ObjectId(String(tl.telegramUserId));
            } else {
              const foundTgT = await tgCol.findOne({
                role: 'teacher',
                $or: [
                  { platformUserId: tDoc._id },
                  ...(tDoc.email ? [{ email: tDoc.email }] : []),
                  ...(tDoc.fullName ? [{ fullName: tDoc.fullName }] : []),
                ],
              });
              if (foundTgT?._id) tgTeacherOid = foundTgT._id as Types.ObjectId;
            }

            if (tgTeacherOid) {
              const prevForTeacher = existingLinks.filter(
                (l) => String(l.teacherId) === String(tgTeacherOid),
              );
              if (prevForTeacher.length > 0) {
                updatedTgLinks.push(...prevForTeacher);
              } else {
                const defSubj = tDoc.teacherProfile?.subjects?.[0] || 'Математика';
                updatedTgLinks.push({ teacherId: tgTeacherOid, subject: defSubj });
              }
            }
          }

          await tgCol.updateOne(
            { _id: tgStudent._id },
            {
              $set: {
                platformUserId: user._id,
                links: updatedTgLinks,
                subjects: Array.from(new Set(updatedTgLinks.map((l) => l.subject).filter(Boolean))),
              },
            },
          );
        }
      }
    } catch (syncErr) {
      this.logger.warn(`setStudentTeachers tgusers sync warning: ${syncErr}`);
    }

    return user;
  }

  /** Ученики, закреплённые за этим учителем администратором — получатели ДЗ. */
  async findStudentsForTeacher(teacherId: string) {
    const students = await this.userModel
      .find({ role: UserRole.STUDENT, 'studentProfile.teacherIds': refMatch(teacherId) })
      .select('_id fullName email studentProfile')
      .sort({ fullName: 1 })
      .lean()
      .exec();
    if (students.length === 0) return [];

    // Статус привязки к Telegram — своим запросом, а не join'ом: только эта
    // коллекция знает, состоялась ли привязка (см. TelegramLink), список
    // учеников от неё не зависит вовсе.
    const links = await this.telegramLinkModel
      .find({ platformUserId: { $in: students.map((s) => s._id) } })
      .select('platformUserId telegramName')
      .lean()
      .exec();
    const linkByStudent = new Map(links.map((l) => [String(l.platformUserId), l.telegramName]));

    return students.map((s) => ({
      ...s,
      telegram: linkByStudent.has(String(s._id))
        ? { linked: true as const, name: linkByStudent.get(String(s._id))! }
        : { linked: false as const, name: null },
    }));
  }

  /** Отзыв точечно выданного полного доступа по предмету */
  async revokeFullAccessSubject(id: string, subject: Subject): Promise<UserDocument> {
    const user = await this.findById(id);
    if (user.role !== UserRole.STUDENT || !user.studentProfile) {
      throw new BadRequestException('Полный доступ применим только к ученикам');
    }

    const courses = await this.courseModel.find({ subject }).select('_id').lean().exec();
    const toRemove = new Set(courses.map((c) => String(c._id)));
    user.studentProfile.fullAccessCourseIds = (user.studentProfile.fullAccessCourseIds ?? []).filter(
      (id2) => !toRemove.has(String(id2)),
    ) as unknown as NonNullable<UserDocument['studentProfile']>['fullAccessCourseIds'];

    await user.save();
    return user;
  }

  async createByAdmin(dto: CreateUserDto): Promise<UserDocument> {
    await this.assertEmailFree(dto.email);
    const passwordHash = await bcrypt.hash(dto.password, SALT_ROUNDS);

    const created = await this.userModel.create({
      email: dto.email,
      passwordHash,
      role: dto.role,
      fullName: dto.fullName,
      studentProfile:
        dto.role === UserRole.STUDENT
          ? { examType: dto.examType, gradeLevel: dto.gradeLevel, parentId: dto.parentId ?? null }
          : null,
      teacherProfile: dto.role === UserRole.TEACHER ? { subjects: dto.subjects ?? [] } : null,
    });

      // .create() возвращает документ с тем, что в него передали, — passwordHash
    // включительно: select:false в схеме гасит поле только в выборках
    // (find/findById), не в свежесозданном документе. Перечитываем через
    // findById, чтобы наружу ушёл ответ без хэша, как из любого другого метода.
    const saved = await this.findById(created._id.toString());
    if (saved.role === UserRole.TEACHER) {
      void this.syncTeacherToDiaryAndCrm(saved);
    }
    return saved;
  }

  /**
   * Сквозная синхронизация роли и предметов сотрудника из Платформы в Дневник (`tgusers`) и CRM.
   */
  private async syncTeacherToDiaryAndCrm(user: UserDocument): Promise<void> {
    try {
      const uid = user._id;
      const uidStr = uid.toString();
      const subjects = user.role === UserRole.TEACHER ? (user.teacherProfile?.subjects ?? []) : [];
      const email = String(user.email || '').trim().toLowerCase();

      const link = await this.telegramLinkModel
        .findOne({ platformUserId: refMatch(uidStr) })
        .lean()
        .exec();

      const tgQuery: Record<string, unknown>[] = [
        { platformUserId: uid },
        { platformUserId: uidStr },
        { telegramId: `plat_${uidStr}` },
      ];
      if (link?.telegramUserId) {
        if (Types.ObjectId.isValid(link.telegramUserId)) {
          tgQuery.push({ _id: new Types.ObjectId(link.telegramUserId) });
        }
        tgQuery.push({ _id: link.telegramUserId });
      }
      if (link?.telegramId) {
        tgQuery.push({ telegramId: String(link.telegramId) });
        if (/^\d+$/.test(String(link.telegramId))) {
          tgQuery.push({ telegramId: Number(link.telegramId) });
        }
      }
      if (email) {
        const escEmail = email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        tgQuery.push({ email: new RegExp(`^${escEmail}$`, 'i') });
      }

      const tgColl = this.userModel.db.collection('tgusers');
      let tgUser = await tgColl.findOne({ $or: tgQuery });
      const diaryRole = user.role === UserRole.ADMIN ? 'admin' : user.role;

      if (tgUser && tgUser.role !== 'superadmin') {
        const updSet: Record<string, unknown> = {
          role: diaryRole,
          subjects,
          platformUserId: uid,
          updatedAt: new Date(),
        };
        if (email && !tgUser.email) updSet.email = email;
        if (user.phone && !tgUser.phone) updSet.phone = user.phone;
        Object.assign(
          updSet,
          buildPlatformFioUpdateForTgUser(tgUser, {
            fullName: user.fullName,
            email,
            phone: user.phone,
          }),
        );
        await tgColl.updateOne({ _id: tgUser._id }, { $set: updSet });
      } else if (!tgUser && user.role === UserRole.TEACHER) {
        const fioParts = String(user.fullName || '').trim().split(/\s+/).filter(Boolean);
        const lastName = fioParts.length >= 2 ? fioParts[0] : '';
        const firstName = fioParts.length >= 2 ? fioParts[1] : (fioParts[0] || 'Преподаватель');
        const patronymic = fioParts.length >= 3 ? fioParts.slice(2).join(' ') : '';
        const shadowDoc: Record<string, unknown> = {
          telegramId: `plat_${uidStr}`,
          platformUserId: uid,
          fullName: user.fullName || email || 'Преподаватель',
          firstName,
          lastName,
          patronymic,
          email,
          phone: user.phone || '',
          role: 'teacher',
          subjects,
          isManual: false,
          links: [],
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        const ins = await tgColl.insertOne(shadowDoc);
        tgUser = { ...shadowDoc, _id: ins.insertedId } as any;
      }

      const tgId = String(tgUser?.telegramId || link?.telegramId || `plat_${uidStr}`).trim();
      const username = String(tgUser?.username || '').trim().replace(/^@/, '');
      const crmUrl = this.config.get<string>('CRM_API_URL') || 'https://api.sotochka-api.ru';
      const crmKey = this.config.get<string>('CRM_API_KEY') ?? '';
      await undiciFetch(`${crmUrl}/api/platform/sync/staff-role`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': crmKey },
        body: JSON.stringify({
          telegram_id: tgId,
          platform_user_id: uidStr,
          email,
          username,
          full_name: user.fullName || '',
          role: user.role,
          subjects,
        }),
        signal: AbortSignal.timeout(5000),
      }).catch((e) => this.logger.warn(`CRM staff-role sync failed: ${e?.message}`));
    } catch (err: any) {
      this.logger.warn(`syncTeacherToDiaryAndCrm failed: ${err?.message}`);
    }
  }

  /**
   * Смена роли — только администратором.
   *
   * Понадобилось живому случаю: человек зарегистрировался сам, а регистрация
   * всегда заводит ученика; вести занятия он при этом должен. До сих пор роль
   * менялась только руками в базе.
   *
   * Профиль прежней роли не стираем. Во-первых, решение обратимо: вернув роль
   * назад, администратор не обнаружит, что класс и экзамен ученика пропали.
   * Во-вторых, лишний профиль ничему не мешает — читается тот, что отвечает
   * текущей роли.
   */
  async setRole(id: string, role: UserRole, subjects?: Subject[]): Promise<UserDocument> {
    const user = await this.findById(id);

    /**
     * Роль та же — но предметы могли прийти новые.
     *
     * Раньше метод здесь просто выходил, и правка предметов у уже назначенного
     * учителя через тот же диалог молча ничего не делала: администратор снимал
     * галочку, видел «сохранено» и уходил, а доступ оставался прежним.
     */
    if (user.role === role) {
      if (role === UserRole.TEACHER && subjects) {
        user.teacherProfile = { subjects };
        await user.save();
        void this.syncTeacherToDiaryAndCrm(user);
      }
      return user;
    }

    user.role = role;

    if (role === UserRole.TEACHER) {
      // пустой список предметов — это «учитель заведён, но доступа к наполнению
      // пока нет»: осознанное состояние, предметы назначаются отдельно
      user.teacherProfile = { subjects: subjects ?? user.teacherProfile?.subjects ?? [] };
    }

    if (role === UserRole.STUDENT && !user.studentProfile) {
      user.studentProfile = {
        examType: ExamType.EGE,
        gradeLevel: 11,
        parentId: null,
      } as UserDocument['studentProfile'];
    }

    await user.save();
    void this.syncTeacherToDiaryAndCrm(user);
    return user;
  }

  /** Назначение предметов учителю — только через админа */
  async setTeacherSubjects(id: string, subjects: Subject[]): Promise<UserDocument> {
    const user = await this.findById(id);
    if (user.role !== UserRole.TEACHER) {
      throw new BadRequestException('Предметы назначаются только учителям');
    }
    user.teacherProfile = { subjects };
    await user.save();
    void this.syncTeacherToDiaryAndCrm(user);
    return user;
  }

  async validatePassword(user: UserDocument, plainPassword: string): Promise<boolean> {
    return bcrypt.compare(plainPassword, user.passwordHash);
  }

  /** Смена пароля: заодно снимает блокировку — владелец доказал, что это он. */
  async setPassword(user: UserDocument, plainPassword: string): Promise<void> {
    user.passwordHash = await bcrypt.hash(plainPassword, SALT_ROUNDS);
    user.failedLoginAttempts = 0;
    user.lockedUntil = null;
    user.lockoutLevel = 0;
    await user.save();
  }

  /**
   * Неудачная попытка входа. Возвращает момент, до которого учётка заперта,
   * либо null, если запас попыток ещё не исчерпан.
   *
   * Счётчик неудач обнуляется при запирании: после паузы человеку снова
   * даётся полный запас попыток — тот, кто просто забыл пароль, не упирается
   * в блокировку с первого же промаха. А `lockoutLevel` не обнуляется до
   * успешного входа, поэтому подбору каждая следующая пауза достаётся длиннее.
   */
  async registerFailedLogin(user: UserDocument, lockoutLadderMs: number[], maxAttempts: number): Promise<Date | null> {
    user.failedLoginAttempts = (user.failedLoginAttempts ?? 0) + 1;

    if (user.failedLoginAttempts < maxAttempts) {
      await user.save();
      return null;
    }

    const level = Math.min(user.lockoutLevel ?? 0, lockoutLadderMs.length - 1);
    const lockedUntil = new Date(Date.now() + lockoutLadderMs[level]);

    user.lockedUntil = lockedUntil;
    user.lockoutLevel = (user.lockoutLevel ?? 0) + 1;
    user.failedLoginAttempts = 0;
    await user.save();

    return lockedUntil;
  }

  async resetLoginFailures(user: UserDocument): Promise<void> {
    if (!user.failedLoginAttempts && !user.lockedUntil && !user.lockoutLevel) return;
    user.failedLoginAttempts = 0;
    user.lockedUntil = null;
    user.lockoutLevel = 0;
    await user.save();
  }

  /**
   * Принятие инвайта преподавателя действующим учеником:
   * прикрепление учителя, открытие курсов, авто-синхронизация с Telegram и оповещения.
   */
  async acceptTeacherInvite(studentUserId: string, dto: AcceptInviteDto) {
    if (!Types.ObjectId.isValid(dto.teacherId)) {
      throw new BadRequestException('Некорректный ID преподавателя');
    }
    const teacher = await this.resolvePlatformTeacher(dto.teacherId);
    if (!teacher || teacher.role !== UserRole.TEACHER) {
      throw new NotFoundException('Преподаватель не найден или не является активным учителем школы');
    }

    const student = await this.userModel.findById(studentUserId).exec();
    if (!student || student.role !== UserRole.STUDENT || !student.studentProfile) {
      throw new BadRequestException('Приглашение может принять только ученик');
    }

    const validSubjects = (dto.subjects || []).filter((s) => (ALL_SUBJECTS as readonly string[]).includes(s as Subject));
    if (validSubjects.length === 0) {
      throw new BadRequestException('Не указаны действительные предметы для приглашения');
    }

    // Проверяем текущие привязки ученика и возможные конфликты по предметам
    const currentTeacherIds = (student.studentProfile.teacherIds || []).map(String);
    const currentTeachers = await this.userModel.find({
      _id: { $in: currentTeacherIds },
      role: UserRole.TEACHER,
    }).exec();

    const conflicts: { subject: string; currentTeacher: { id: string; fullName: string } }[] = [];

    for (const subj of validSubjects) {
      const existingTeacher = currentTeachers.find((t) =>
        String(t._id) !== String(teacher._id) &&
        (t.teacherProfile?.subjects || []).includes(subj as Subject),
      );
      if (existingTeacher) {
        conflicts.push({
          subject: subj,
          currentTeacher: {
            id: String(existingTeacher._id),
            fullName: existingTeacher.fullName,
          },
        });
      }
    }

    // Если есть конфликты и replace не равен true — возвращаем информацию о конфликте
    if (conflicts.length > 0 && dto.replace !== true) {
      return {
        success: false,
        conflict: true,
        conflicts,
        teacher: {
          id: String(teacher._id),
          fullName: teacher.fullName,
        },
        subjects: validSubjects,
        message: 'По указанным предметам уже назначен преподаватель. Требуется подтверждение замены.',
      };
    }

    // Разрешаем конфликты и обновляем teacherIds
    let updatedTeacherIds = [...currentTeacherIds];
    if (conflicts.length > 0 && dto.replace === true) {
      const conflictTeacherIdsToRemove = new Set(conflicts.map((c) => c.currentTeacher.id));
      updatedTeacherIds = updatedTeacherIds.filter((id) => !conflictTeacherIdsToRemove.has(id));
    }

    if (!updatedTeacherIds.includes(String(teacher._id))) {
      updatedTeacherIds.push(String(teacher._id));
    }
    student.studentProfile.teacherIds = updatedTeacherIds as any;

    // Открываем курсы по предметам (снятие демо-ограничений)
    const examMarker = student.studentProfile.examType === ExamType.OGE ? 'ОГЭ' : 'ЕГЭ';
    const coursesToUnlock = await this.courseModel
      .find({
        subject: { $in: validSubjects },
        isPublished: true,
        title: { $regex: examMarker },
      })
      .select('_id')
      .lean()
      .exec();

    const existingCourseIds = new Set((student.studentProfile.fullAccessCourseIds || []).map(String));
    coursesToUnlock.forEach((c) => existingCourseIds.add(String(c._id)));
    student.studentProfile.fullAccessCourseIds = [...existingCourseIds] as any;

    await student.save();

    // Проверяем статус привязки Telegram у ученика
    const studentLink = await this.telegramLinkModel
      .findOne({ platformUserId: student._id })
      .lean()
      .exec();
    const telegramLinked = Boolean(studentLink?.telegramId || studentLink?.telegramUserId);

    // Находим Telegram ID учителя для deep-link и пушей
    const teacherLink = await this.telegramLinkModel
      .findOne({ platformUserId: teacher._id })
      .lean()
      .exec();
    const teacherTgId = teacherLink?.telegramId || null;
    const teacherTgUserId = teacherLink?.telegramUserId || null;

    // 1. Уведомление в колокольчик платформы учителю
    try {
      await this.notificationsService.notify(teacher._id, {
        type: NotificationType.TELEGRAM_LINKED,
        title: `Новый ученик: ${student.fullName}`,
        body: `Ученик принял ваше приглашение по предмету(-ам): ${validSubjects.join(', ')}.`,
        link: `/dashboard/teaching`,
      });
    } catch (notifErr) {
      this.logger.warn(`In-app notification warning: ${notifErr}`);
    }

    // 2. Синхронизация с Telegram API Дневника (если telegramApi доступен)
    try {
      if (this.telegramApi?.isConfigured) {
        await this.telegramApi.syncEnroll({
          platformUserId: student._id.toString(),
          teacherId: String(teacher._id),
          subjects: validSubjects,
          studentName: student.fullName,
          studentEmail: student.email,
          studentPhone: student.phone || undefined,
        });
      }
    } catch (tgErr) {
      this.logger.warn(`telegramApi.syncEnroll warning: ${tgErr}`);
    }

    // 3. Синхронизация с CRM API (алерт менеджерам)
    try {
      const crmUrl = this.config.get<string>('CRM_API_URL') || 'https://api.sotochka-api.ru';
      const crmKey = this.config.get<string>('CRM_API_KEY');
      for (const subj of validSubjects) {
        if (!crmKey) break; // ключ не задан — CRM не настроена
        undiciFetch(`${crmUrl}/api/platform/sync/enroll`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-API-Key': crmKey,
          },
          body: JSON.stringify({
            platform_user_id: String(student._id),
            student_email: student.email,
            student_full_name: student.fullName,
            student_phone: student.phone || undefined,
            student_telegram_id: studentLink?.telegramId ? String(studentLink.telegramId) : undefined,
            teacher_platform_id: String(teacher._id),
            teacher_telegram_id: teacherTgId || teacherTgUserId || undefined,
            subject: subj,
            format: 'individual',
            status: 'active',
            source: 'platform_invite_link',
            event: 'joined_via_platform_invite',
          }),
          signal: AbortSignal.timeout(10_000),
        }).catch((err) => {
          this.logger.warn(`CRM sync/enroll warning: ${err}`);
        });
      }
    } catch (crmErr) {
      this.logger.warn(`CRM sync error: ${crmErr}`);
    }


    // Индексы предметов для формирования Telegram deep-link
    const subjectIndices = validSubjects
      .map((s) => ALL_SUBJECTS.indexOf(s as Subject))
      .filter((i) => i >= 0);
    const subjectIndicesStr = subjectIndices.length > 0 ? subjectIndices.join('-') : '0';

    return {
      success: true,
      conflict: false,
      teacher: {
        id: String(teacher._id),
        fullName: teacher.fullName,
        telegramTgUserId: teacherTgUserId || teacherTgId || '',
      },
      subjects: validSubjects,
      subjectIndices: subjectIndicesStr,
      telegramLinked,
      coursesUnlocked: coursesToUnlock.length,
    };
  }

  /**
   * Погашение токена оплаченного доступа действующим пользователем платформы:
   * открывает оплаченные предметы, прикрепляет преподавателя (с проверкой конфликта) и синхронизирует Telegram.
   */
  async redeemPayToken(studentUserId: string, dto: { payToken: string; replace?: boolean }) {
    const { verifyPaidAccessToken, buildDiaryPaidDeepLink } = await import('../../common/pay-token.helper');
    const token = await verifyPaidAccessToken(this.userModel.db, dto.payToken);
    if (!token) {
      throw new BadRequestException('Ссылка активации оплаты недействительна или устарела');
    }

    const student = await this.userModel.findById(studentUserId).exec();
    if (!student || student.role !== UserRole.STUDENT || !student.studentProfile) {
      throw new BadRequestException('Активация оплаченного доступа доступна только для ученика');
    }

    const validSubjects = (token.subjects || []).filter((s) =>
      (ALL_SUBJECTS as readonly string[]).includes(s as Subject),
    );
    const examType =
      token.examType === ExamType.OGE ? ExamType.OGE : (student.studentProfile.examType || ExamType.EGE);
    const examMarker = examType === ExamType.OGE ? 'ОГЭ' : 'ЕГЭ';

    let teacher: UserDocument | null = null;
    const teacherCand = token.teacherPlatformId || token.teacherTgUserId || '';
    if (teacherCand) {
      const resolved = await this.resolvePlatformTeacher(teacherCand);
      if (resolved && resolved.role === UserRole.TEACHER) {
        teacher = resolved;
      }
    }

    const currentTeacherIds = (student.studentProfile.teacherIds || []).map(String);
    if (teacher && validSubjects.length > 0) {
      const currentTeachers = await this.userModel
        .find({ _id: { $in: currentTeacherIds }, role: UserRole.TEACHER })
        .exec();

      const conflicts: { subject: string; currentTeacher: { id: string; fullName: string } }[] = [];
      for (const subj of validSubjects) {
        const existingTeacher = currentTeachers.find(
          (t) =>
            String(t._id) !== String(teacher!._id) &&
            (t.teacherProfile?.subjects || []).includes(subj as Subject),
        );
        if (existingTeacher) {
          conflicts.push({
            subject: subj,
            currentTeacher: { id: String(existingTeacher._id), fullName: existingTeacher.fullName },
          });
        }
      }

      if (conflicts.length > 0 && dto.replace !== true) {
        return {
          success: false,
          conflict: true,
          conflicts,
          teacher: { id: String(teacher._id), fullName: teacher.fullName },
          subjects: validSubjects,
          message: 'По указанным предметам уже назначен преподаватель. Требуется подтверждение замены.',
        };
      }

      let updatedTeacherIds = [...currentTeacherIds];
      if (conflicts.length > 0 && dto.replace === true) {
        const removeIds = new Set(conflicts.map((c) => c.currentTeacher.id));
        updatedTeacherIds = updatedTeacherIds.filter((id) => !removeIds.has(id));
      }
      if (!updatedTeacherIds.includes(String(teacher._id))) {
        updatedTeacherIds.push(String(teacher._id));
      }
      student.studentProfile.teacherIds = updatedTeacherIds as any;
    }

    const coursesToUnlock = validSubjects.length
      ? await this.courseModel
          .find({
            subject: { $in: validSubjects },
            isPublished: true,
            title: { $regex: examMarker },
          })
          .select('_id')
          .lean()
          .exec()
      : [];

    const existingCourseIds = new Set((student.studentProfile.fullAccessCourseIds || []).map(String));
    coursesToUnlock.forEach((c) => existingCourseIds.add(String(c._id)));
    student.studentProfile.fullAccessCourseIds = [...existingCourseIds] as any;

    const wasDemo = Boolean(student.studentProfile.isDemo);
    const wasRestricted = Boolean(student.studentProfile.restrictToCourses);
    student.studentProfile.isDemo = false;
    student.studentProfile.demoExpiresAt = null;
    student.studentProfile.leadStatus = 'paid';
    if (wasDemo || wasRestricted) {
      student.studentProfile.restrictToCourses = true;
    }

    const bMode = (token.billingMode as any) || (token.formatCode === 'self' ? (Number(token.callsPerMonth || 0) > 0 ? 'days_and_calls' : 'days') : 'lessons');
    const pDays = Number(token.periodDays || 30);
    const callsPm = Number(token.callsPerMonth || 0);
    const lessonsPack = Number(token.lessonsAdded || (bMode === 'days' ? 0 : bMode === 'days_and_calls' ? callsPm : 4));
    const paidAt = new Date();
    const expAt = token.expiresAt ? new Date(`${token.expiresAt}T23:59:59.000Z`) : new Date(paidAt.getTime() + pDays * 24 * 60 * 60 * 1000);
    const tariffId = token.formatCode === 'individual' ? 'personal' : (token.formatCode || 'group');
    const tariffName = token.formatLabel || 'Полный доступ';
    student.studentProfile.subscription = {
      tariffId,
      tariffName,
      period: pDays > 60 ? 'year' : 'month',
      lessonsPerWeek: bMode === 'lessons' ? Math.max(1, Math.round(lessonsPack / 4)) : 1,
      durationMinutes: 60,
      callsPerMonth: callsPm,
      billingMode: bMode,
      periodDays: pDays,
      totalCalls: bMode === 'days_and_calls' ? callsPm : 0,
      lessonsPerPackage: lessonsPack,
      needsTariffReview: Boolean(token.needsTariffReview),
      paidAt,
      expiresAt: expAt,
      lastAmountRub: Number(token.amountRub || 0),
      lastOrderId: token.orderId || null,
      items: (validSubjects as Subject[]).map((subj) => ({
        subject: subj,
        tariffId,
        tariffName,
        lessonsPerWeek: bMode === 'lessons' ? Math.max(1, Math.round(lessonsPack / 4)) : 1,
        durationMinutes: 60,
        callsPerMonth: callsPm,
        billingMode: bMode,
        periodDays: pDays,
        totalCalls: bMode === 'days_and_calls' ? callsPm : 0,
        lessonsPerPackage: lessonsPack,
        needsTariffReview: Boolean(token.needsTariffReview),
        paidAt,
        expiresAt: expAt,
      })),
    };

    await student.save();

    const safeTgId =
      (token.diaryRedeemedTgId && /^\d+$/.test(String(token.diaryRedeemedTgId)) ? String(token.diaryRedeemedTgId) : '') ||
      (token.isSelfStudent && token.studentTgId && /^\d+$/.test(String(token.studentTgId)) ? String(token.studentTgId) : '');

    if (this.userModel.db) {
      const tgCol = this.userModel.db.collection('tgusers');
      const tgOr: any[] = [{ platformUserId: student._id }];
      if (safeTgId) {
        tgOr.push({ telegramId: String(safeTgId) }, { telegramId: Number(safeTgId) });
      }
      if (token.studentId && Types.ObjectId.isValid(String(token.studentId))) {
        tgOr.push({ _id: new Types.ObjectId(String(token.studentId)) });
      }
      if (student.email) {
        const esc = student.email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        tgOr.push({ email: new RegExp(`^${esc}$`, 'i') });
      }
      const tgUser = await tgCol.findOne({ $or: tgOr });
      const effTgId = safeTgId || (tgUser?.telegramId && /^\d+$/.test(String(tgUser.telegramId)) ? String(tgUser.telegramId) : '');
      const tgUserIdStr = tgUser?._id ? String(tgUser._id) : String(student._id);

      if (effTgId) {
        await this.telegramLinkModel.updateOne(
          { platformUserId: student._id },
          {
            $set: {
              platformUserId: student._id,
              telegramUserId: tgUserIdStr,
              telegramId: effTgId,
              telegramName: student.fullName || tgUser?.fullName || 'Ученик',
              username: tgUser?.username || '',
              role: 'student',
              updatedAt: new Date(),
            },
            $setOnInsert: { createdAt: new Date() },
          },
          { upsert: true },
        );
      }
      if (tgUser?._id) {
        await tgCol.updateOne(
          { _id: tgUser._id },
          {
            $set: {
              platformUserId: student._id,
              email: tgUser.email || student.email,
              ...buildPlatformFioUpdateForTgUser(tgUser, {
                fullName: student.fullName,
                email: student.email,
                phone: student.phone,
              }),
            },
          },
        );
      }
    }

    await this.userModel.db.collection('paid_access_tokens').updateOne(
      { _id: token._id as any },
      { $set: { platformRedeemedBy: String(student._id), platformRedeemedAt: new Date() } },
    );

    const existingLink = await this.telegramLinkModel.findOne({ platformUserId: student._id }).lean().exec();
    return {
      success: true,
      conflict: false,
      subjects: validSubjects,
      teacherName: teacher?.fullName || token.teacherName || '',
      coursesUnlocked: coursesToUnlock.length,
      telegramLinked: Boolean(existingLink?.telegramId || existingLink?.telegramUserId || safeTgId),
      diaryUrl: buildDiaryPaidDeepLink(token.shortId),
    };
  }

  private async assertEmailFree(email: string) {
    const existing = await this.findByEmail(email);
    if (existing) throw new ConflictException('Пользователь с таким email уже зарегистрирован');
  }
}

