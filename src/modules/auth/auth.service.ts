import { BadRequestException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'crypto';
import { fetch as undiciFetch } from 'undici';
import { sendCrmDemoSync } from '../../common/crm-demo-alert';
import { MongoThrottlerStorage } from '../../common/mongo-throttler.storage';
import { UsersService } from '../users/users.service';
import { MailService } from '../mail/mail.service';
import { TelegramApiService } from '../integration/telegram-api.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { ForgotPasswordDto, ResetPasswordDto } from './dto/password-reset.dto';
import { User, UserDocument, UserRole, ExamType } from '../../schemas/user.schema';
import { ALL_SUBJECTS, Subject } from '../../schemas/subject.enum';
import { Course, CourseDocument } from '../../schemas/course.schema';
import { TelegramLink, TelegramLinkDocument } from '../../schemas/telegram-link.schema';
import { PasswordReset, PasswordResetDocument } from '../../schemas/password-reset.schema';
import {
  PaidAccessTokenDoc,
  TeacherInviteTokenDoc,
  buildDiaryPaidDeepLink,
  verifyPaidAccessToken,
  verifyTeacherInviteToken,
} from '../../common/pay-token.helper';
import { buildPlatformFioUpdateForTgUser } from '../../common/tg-fio.helper';

/** Промахов подряд, после которых учётная запись запирается. */
const MAX_ATTEMPTS = 5;

/**
 * Сколько ждать после каждого следующего запирания. Первая пауза короткая —
 * человек, который просто путает пароль, теряет полминуты и идёт дальше. Для
 * перебора же важна не длина первой паузы, а то, что дальше они растут: даже
 * при полном запасе попыток между паузами это меньше сорока проверок в час,
 * и словарь любого размера становится делом лет.
 */
const LOCKOUT_LADDER_MS = [
  30 * 1000,
  2 * 60 * 1000,
  5 * 60 * 1000,
  15 * 60 * 1000,
  60 * 60 * 1000,
  4 * 60 * 60 * 1000,
];

/** Сколько живёт ссылка восстановления. */
const RESET_TTL_MINUTES = 60;

/**
 * Промахов с одного адреса, после которых он отдыхает.
 *
 * Считаем именно промахи, а не все обращения к входу. За одним адресом
 * сидит целый класс: школьный Wi-Fi выпускает три десятка человек через
 * один IP, и общий счёт запросов означал бы, что двадцать первый вошедший
 * утром получает отказ, ничего не сделав. Успешный вход бюджет не тратит,
 * а тридцать промахов за четверть часа с одного адреса — это уже не
 * забывчивость, это перебор.
 */
const IP_FAIL_LIMIT = 30;
const IP_FAIL_WINDOW_MS = 15 * 60 * 1000;

/**
 * Хэш заведомо несуществующего пароля. Когда адреса нет в базе, мы всё равно
 * прогоняем bcrypt: без этого «нет такого пользователя» отвечалось бы за
 * миллисекунды, а «неверный пароль» — за сотню, и по времени ответа можно
 * было бы перебрать, кто у нас зарегистрирован.
 */
const DUMMY_HASH = bcrypt.hashSync('sotochka-timing-equalizer', 10);

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private usersService: UsersService,
    private jwtService: JwtService,
    private mailService: MailService,
    private config: ConfigService,
    private rateLimits: MongoThrottlerStorage,
    private telegramApi: TelegramApiService,
    @InjectModel(PasswordReset.name) private resetModel: Model<PasswordResetDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(Course.name) private courseModel: Model<CourseDocument>,
    @InjectModel(TelegramLink.name) private linkModel: Model<TelegramLinkDocument>,
  ) {}

  async getTeacherInfo(id: string) {
    if (!id || !Types.ObjectId.isValid(id)) {
      return { fullName: 'Ваш преподаватель', subjects: [] };
    }
    const teacher = await this.usersService.resolvePlatformTeacher(id);
    if (!teacher || teacher.role !== UserRole.TEACHER) {
      return { fullName: 'Ваш преподаватель', subjects: [] };
    }
    return {
      id: String(teacher._id),
      fullName: teacher.fullName,
      subjects: teacher.teacherProfile?.subjects || [],
    };
  }

  async getPayTokenPreview(rawToken: string) {
    const doc = await verifyPaidAccessToken(this.userModel.db, rawToken);
    if (!doc) {
      return { valid: false };
    }
    return {
      valid: true,
      shortId: doc.shortId,
      subjects: Array.isArray(doc.subjects) ? doc.subjects : [],
      examType: doc.examType === ExamType.OGE ? ExamType.OGE : ExamType.EGE,
      examLabel: doc.examLabel || (doc.examType === ExamType.OGE ? 'ОГЭ' : 'ЕГЭ'),
      formatLabel: doc.formatLabel || '',
      billingMode: doc.billingMode || 'lessons',
      periodDays: doc.periodDays ?? 30,
      callsPerMonth: doc.callsPerMonth ?? 0,
      expiresAt: doc.expiresAt || '',
      studentName: doc.studentName || '',
      teacherName: doc.teacherName || '',
      teacherPlatformId: doc.teacherPlatformId || '',
      diaryUrl: buildDiaryPaidDeepLink(doc.shortId),
      alreadyRedeemed: Boolean(doc.platformRedeemedBy),
      isSelfStudent: doc.isSelfStudent !== false,
    };
  }

  async getTeacherTokenPreview(rawToken: string) {
    const doc = await verifyTeacherInviteToken(this.userModel.db, rawToken);
    if (!doc) {
      return { valid: false };
    }
    return {
      valid: true,
      shortId: doc.shortId,
      fullName: doc.fullName || '',
      subjects: Array.isArray(doc.subjects) ? doc.subjects : [],
      email: doc.email || '',
      phone: doc.phone || '',
      username: doc.username || '',
      alreadyRedeemed: Boolean(doc.redeemedBy),
    };
  }

  async register(dto: RegisterDto) {
    // Согласие с политикой обработки ПДн — обязательно для регистрации
    if (!dto.agreedToPolicy || dto.agreedToPolicy.trim() !== 'yes') {
      throw new BadRequestException(
        'Необходимо согласие с политикой обработки персональных данных',
      );
    }

    // Ловушка заполнена — это бот. Отвечаем обычной ошибкой формы: сообщать
    // «вы попались на honeypot» значит объяснять, как его обойти.
    if (dto.website && dto.website.trim().length > 0) {
      this.logger.warn(`Регистрация отклонена: заполнено поле-ловушка (${dto.email})`);
      throw new BadRequestException('Не удалось зарегистрироваться. Обновите страницу и попробуйте ещё раз.');
    }

    const { website, teacherId, teacherSubjects, subjects, payToken, teacherToken, ...payload } = dto;

    // Отдельная ветка: регистрация преподавателя по одноразовому teacherToken из CRM/Дневника
    if (teacherToken?.trim()) {
      const tDoc = await verifyTeacherInviteToken(this.userModel.db, teacherToken);
      if (!tDoc) {
        throw new BadRequestException('Ссылка регистрации преподавателя недействительна или устарела');
      }
      if (tDoc.redeemedBy) {
        throw new BadRequestException('Ссылка регистрации преподавателя уже использована');
      }
      const rawSubjs = Array.isArray(tDoc.subjects) && tDoc.subjects.length
        ? tDoc.subjects
        : (teacherSubjects?.length ? teacherSubjects : (subjects || []));
      const validTeacherSubjs = rawSubjs.filter((s) =>
        (ALL_SUBJECTS as readonly string[]).includes(s as Subject),
      ) as Subject[];

      const teacherUser = await this.usersService.registerTeacher(
        {
          ...payload,
          fullName: payload.fullName?.trim() || tDoc.fullName || undefined,
          phone: payload.phone?.trim() || tDoc.phone || undefined,
        } as RegisterDto,
        validTeacherSubjs,
      );

      await this.bindRegisteredTeacherToTg(teacherUser, tDoc, validTeacherSubjs);
      return this.buildAuthResponse(teacherUser);
    }

    const paidTokenDoc = payToken?.trim()
      ? await verifyPaidAccessToken(this.userModel.db, payToken)
      : null;
    if (payToken?.trim() && !paidTokenDoc) {
      throw new BadRequestException('Ссылка активации оплаты недействительна или устарела');
    }

    // Без контакта продавать нечего: для демо нужен телефон или Telegram
    const hasContact = Boolean(dto.phone?.trim() || dto.telegramUsername?.trim() || dto.telegramId);
    if (!teacherId && !paidTokenDoc && !hasContact) {
      throw new BadRequestException('Оставьте телефон или Telegram, чтобы мы могли с вами связаться');
    }

    // Полный доступ — только по приглашению реального учителя или валидному payToken оплаты.
    const invitedByTeacher = Boolean(teacherId) && (await this.usersService.isActiveTeacher(teacherId!));
    const user = await this.usersService.registerStudent(
      payload as RegisterDto,
      !(invitedByTeacher || Boolean(paidTokenDoc)),
    );

    if (paidTokenDoc) {
      try {
        await this.applyPaidTokenOnRegister(user, paidTokenDoc, dto);
      } catch (err) {
        this.logger.error(`Ошибка активации payToken при регистрации (${user._id}): ${err}`);
      }
    } else if (invitedByTeacher && teacherId) {
      try {
        await this.handleTeacherEnrollment(user, dto);
      } catch (err) {
        this.logger.error(`Ошибка при привязке учителя к ученику (${user._id}): ${err}`);
      }
    } else {
      // Регистрация на демо-доступ: фоновое уведомление CRM для оперативной связи
      void this.syncDemoRegistration(user, dto);
    }

    if (dto.telegramId) {
      void this.handleTelegramLinkingOnRegister(user, dto);
    }

    // Авто-линковка с существующей теневой/ТГ карточкой в tgusers и клиентом CRM (email / телефон / token)
    try {
      await this.linkShadowTgUserAndClientOnRegister(user, dto, paidTokenDoc);
    } catch (err) {
      this.logger.warn(`Ошибка авто-линковки tgusers/clients при регистрации (${user._id}): ${err}`);
    }

    return this.buildAuthResponse(user);
  }

  private async bindRegisteredTeacherToTg(
    teacherUser: UserDocument,
    tDoc: TeacherInviteTokenDoc,
    subjects: Subject[],
  ) {
    if (!this.userModel.db) return;
    try {
      const tgCol = this.userModel.db.collection('tgusers');
      let tgDoc: any = null;
      if (tDoc.tgUserId && Types.ObjectId.isValid(String(tDoc.tgUserId))) {
        tgDoc = await tgCol.findOne({ _id: new Types.ObjectId(String(tDoc.tgUserId)) });
      }
      if (!tgDoc && tDoc.telegramId) {
        tgDoc = await tgCol.findOne({
          $or: [{ telegramId: String(tDoc.telegramId) }, { telegramId: Number(tDoc.telegramId) || -1 }],
        });
      }
      if (tgDoc?._id) {
        await tgCol.updateOne(
          { _id: tgDoc._id },
          {
            $set: {
              platformUserId: teacherUser._id,
              email: teacherUser.email,
              role: 'teacher',
              subjects: subjects.length ? subjects : (tgDoc.subjects || []),
            },
          },
        );
      }

      const tgNum = String(tgDoc?.telegramId || tDoc.telegramId || '').trim();
      await this.linkModel.updateOne(
        { platformUserId: teacherUser._id },
        {
          $set: {
            platformUserId: teacherUser._id,
            telegramUserId: tgDoc?._id ? String(tgDoc._id) : String(tDoc.tgUserId || teacherUser._id),
            ...( /^\d+$/.test(tgNum) ? { telegramId: tgNum } : {}),
            telegramName: teacherUser.fullName,
            username: tgDoc?.username || tDoc.username || '',
            role: 'teacher',
            updatedAt: new Date(),
          },
          $setOnInsert: { createdAt: new Date() },
        },
        { upsert: true },
      );

      await this.userModel.db.collection('teacher_invite_tokens').updateOne(
        { _id: tDoc._id as any },
        { $set: { redeemedBy: String(teacherUser._id), redeemedAt: new Date() } },
      );
    } catch (e: any) {
      this.logger.warn(`bindRegisteredTeacherToTg warning: ${e?.message || e}`);
    }
  }

  private async linkShadowTgUserAndClientOnRegister(
    user: UserDocument,
    dto: RegisterDto,
    paidTokenDoc: PaidAccessTokenDoc | null,
  ) {
    if (!this.userModel.db) return;
    const tgCol = this.userModel.db.collection('tgusers');
    const clientsCol = this.userModel.db.collection('clients');
    const cleanEmail = String(user.email || '').trim().toLowerCase();
    const digitsPhone = String(user.phone || dto.phone || '').replace(/\D/g, '');
    const phoneSuffix = digitsPhone.length >= 10 ? digitsPhone.slice(-10) : '';

    const orQueries: any[] = [{ platformUserId: user._id }];
    if (paidTokenDoc?.studentId && Types.ObjectId.isValid(String(paidTokenDoc.studentId))) {
      orQueries.push({ _id: new Types.ObjectId(String(paidTokenDoc.studentId)) });
    }
    const candidateTgId =
      (paidTokenDoc?.isSelfStudent && paidTokenDoc?.studentTgId && /^\d+$/.test(String(paidTokenDoc.studentTgId))
        ? String(paidTokenDoc.studentTgId)
        : '') || (dto.telegramId ? String(dto.telegramId).trim() : '');
    if (candidateTgId) {
      orQueries.push({ telegramId: candidateTgId });
      if (/^\d+$/.test(candidateTgId)) orQueries.push({ telegramId: Number(candidateTgId) });
    }
    if (cleanEmail) {
      const esc = cleanEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      orQueries.push({ email: new RegExp(`^${esc}$`, 'i') });
    }
    if (phoneSuffix) {
      orQueries.push({ phone: new RegExp(`${phoneSuffix}$`) });
    }

    const tgUser = await tgCol.findOne({
      role: { $nin: ['teacher', 'admin', 'manager', 'superadmin'] },
      $or: orQueries,
    });
    if (!tgUser) return;

    const tgUpd: Record<string, unknown> = { platformUserId: user._id };
    if (!tgUser.email && cleanEmail) tgUpd.email = cleanEmail;
    if (!tgUser.phone && (user.phone || dto.phone)) tgUpd.phone = user.phone || dto.phone;
    Object.assign(
      tgUpd,
      buildPlatformFioUpdateForTgUser(tgUser, {
        fullName: user.fullName,
        email: cleanEmail,
        phone: user.phone || dto.phone,
      }),
    );
    await tgCol.updateOne({ _id: tgUser._id }, { $set: tgUpd });

    const tgNum = String(tgUser.telegramId || '').trim();
    if (/^\d+$/.test(tgNum)) {
      await this.linkModel.updateOne(
        { platformUserId: user._id },
        {
          $set: {
            platformUserId: user._id,
            telegramUserId: String(tgUser._id),
            telegramId: tgNum,
            telegramName: tgUser.fullName || user.fullName || 'Ученик',
            username: tgUser.username || '',
            role: 'student',
            updatedAt: new Date(),
          },
          $setOnInsert: { createdAt: new Date() },
        },
        { upsert: true },
      );
    }

    // Гидратация оплаченной подписки и учителей из найденной CRM/Дневник карточки
    const clientDoc = await clientsCol.findOne({
      $or: [
        { studentIds: tgUser._id },
        ...(tgUser.clientId ? [{ _id: tgUser.clientId }] : []),
        ...(cleanEmail ? [{ email: new RegExp(`^${cleanEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }] : []),
      ],
    });
    if (clientDoc && Array.isArray(clientDoc.studentIds) && !clientDoc.studentIds.some((x: any) => String(x) === String(tgUser._id))) {
      await clientsCol.updateOne({ _id: clientDoc._id }, { $addToSet: { studentIds: tgUser._id } }).catch(() => {});
    }

    const packages: any[] = Array.isArray(tgUser.packages) ? tgUser.packages : [];
    if (packages.length > 0 && user.studentProfile) {
      const pkgSubjects = packages
        .map((p) => p?.subject)
        .filter((s): s is Subject => (ALL_SUBJECTS as readonly string[]).includes(s));

      const teacherPlatOids: Types.ObjectId[] = [...(user.studentProfile.teacherIds || [])];
      for (const lk of tgUser.links || []) {
        if (!lk?.teacherId) continue;
        const resolvedT = await this.usersService.resolvePlatformTeacher(String(lk.teacherId));
        if (resolvedT?._id && !teacherPlatOids.some((id) => String(id) === String(resolvedT._id))) {
          teacherPlatOids.push(resolvedT._id as Types.ObjectId);
        }
      }
      user.studentProfile.teacherIds = teacherPlatOids;

      if (pkgSubjects.length > 0 && (user.studentProfile.isDemo || paidTokenDoc)) {
        const examMarker = user.studentProfile.examType === ExamType.OGE ? 'ОГЭ' : 'ЕГЭ';
        const courses = await this.courseModel
          .find({ subject: { $in: pkgSubjects }, isPublished: true, title: { $regex: examMarker } })
          .select('_id')
          .lean()
          .exec();
        const cSet = new Set((user.studentProfile.fullAccessCourseIds || []).map(String));
        courses.forEach((c) => cSet.add(String(c._id)));
        user.studentProfile.fullAccessCourseIds = [...cSet].map((id) => new Types.ObjectId(id));
        user.studentProfile.isDemo = false;
        user.studentProfile.demoExpiresAt = null;
        user.studentProfile.leadStatus = 'paid';
        user.studentProfile.restrictToCourses = true;
      }

      if (!user.studentProfile.subscription) {
        const primaryPkg = packages[0];
        const bMode = primaryPkg?.billingMode || (primaryPkg?.format === 'self' ? (Number(primaryPkg?.callsPerMonth || 0) > 0 ? 'days_and_calls' : 'days') : 'lessons');
        const paidAtDt = primaryPkg?.lastPaymentDate || primaryPkg?.paidAt ? new Date(`${primaryPkg.lastPaymentDate || primaryPkg.paidAt}T00:00:00.000Z`) : new Date();
        const expDt = primaryPkg?.expiresAt ? new Date(`${primaryPkg.expiresAt}T23:59:59.000Z`) : new Date(paidAtDt.getTime() + 30 * 24 * 60 * 60 * 1000);
        const tariffMap: Record<string, string> = {
          self: 'Самостоятельное',
          group: 'Групповое',
          individual: 'Индивидуальное',
          personal: 'Индивидуальное',
          intensive: 'Интенсив',
        };
        const rawFmt = String(primaryPkg?.format || 'group');
        user.studentProfile.subscription = {
          tariffId: rawFmt === 'individual' ? 'personal' : rawFmt,
          tariffName: tariffMap[rawFmt] || 'Полный доступ',
          period: Number(primaryPkg?.periodDays || 30) > 60 ? 'year' : 'month',
          lessonsPerWeek: Math.max(1, Math.round(Number(primaryPkg?.lessonsPerPackage || 4) / 4)),
          durationMinutes: 60,
          callsPerMonth: Number(primaryPkg?.callsPerMonth || 0),
          billingMode: bMode,
          periodDays: Number(primaryPkg?.periodDays || 30),
          totalCalls: Number(primaryPkg?.totalCalls || 0),
          lessonsPerPackage: Number(primaryPkg?.lessonsPerPackage || 0),
          needsTariffReview: Boolean(primaryPkg?.needsTariffReview),
          paidAt: paidAtDt,
          expiresAt: expDt,
          lastAmountRub: Number(primaryPkg?.customPrice || clientDoc?.tariffs?.[0]?.priceRub || 0),
          lastOrderId: null,
          items: pkgSubjects.map((subj) => {
            const p = packages.find((x) => x?.subject === subj) || primaryPkg;
            const pMode = p?.billingMode || bMode;
            const pFmt = String(p?.format || rawFmt);
            return {
              subject: subj,
              tariffId: pFmt === 'individual' ? 'personal' : pFmt,
              tariffName: tariffMap[pFmt] || 'Полный доступ',
              lessonsPerWeek: Math.max(1, Math.round(Number(p?.lessonsPerPackage || 4) / 4)),
              durationMinutes: 60,
              callsPerMonth: Number(p?.callsPerMonth || 0),
              billingMode: pMode,
              periodDays: Number(p?.periodDays || 30),
              totalCalls: Number(p?.totalCalls || 0),
              lessonsPerPackage: Number(p?.lessonsPerPackage || 0),
              needsTariffReview: Boolean(p?.needsTariffReview),
              paidAt: p?.lastPaymentDate || p?.paidAt ? new Date(`${p.lastPaymentDate || p.paidAt}T00:00:00.000Z`) : paidAtDt,
              expiresAt: p?.expiresAt ? new Date(`${p.expiresAt}T23:59:59.000Z`) : expDt,
            };
          }),
        };
      }
      await user.save();
    }
  }

  private async applyPaidTokenOnRegister(
    user: UserDocument,
    token: PaidAccessTokenDoc,
    dto: RegisterDto,
  ) {
    const validSubjects = (token.subjects || []).filter((s) =>
      (ALL_SUBJECTS as readonly string[]).includes(s as Subject),
    );
    const examType =
      token.examType === ExamType.OGE ? ExamType.OGE : (user.studentProfile?.examType ?? dto.examType ?? ExamType.EGE);
    const examMarker = examType === ExamType.OGE ? 'ОГЭ' : 'ЕГЭ';

    const courses = validSubjects.length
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

    const profile = (user.studentProfile ?? {
      examType,
      gradeLevel: dto.gradeLevel ?? 11,
      parentId: null,
      isDemo: false,
      demoExpiresAt: null,
      demoCourseIds: [],
      interestedSubjects: [],
      fullAccessCourseIds: [],
      restrictToCourses: true,
      teacherIds: [],
      leadStatus: 'paid' as const,
      subscription: null,
    }) as NonNullable<UserDocument['studentProfile']>;

    profile.examType = examType;
    profile.isDemo = false;
    profile.demoExpiresAt = null;
    profile.leadStatus = 'paid';
    profile.restrictToCourses = true;
    profile.interestedSubjects = validSubjects as Subject[];
    profile.fullAccessCourseIds = courses.map((c) => c._id as Types.ObjectId);

    const bMode = (token.billingMode as any) || (token.formatCode === 'self' ? (Number(token.callsPerMonth || 0) > 0 ? 'days_and_calls' : 'days') : 'lessons');
    const pDays = Number(token.periodDays || 30);
    const callsPm = Number(token.callsPerMonth || 0);
    const lessonsPack = Number(token.lessonsAdded || (bMode === 'days' ? 0 : bMode === 'days_and_calls' ? callsPm : 4));
    const paidAt = new Date();
    const expAt = token.expiresAt ? new Date(`${token.expiresAt}T23:59:59.000Z`) : new Date(paidAt.getTime() + pDays * 24 * 60 * 60 * 1000);
    const tariffId = token.formatCode === 'individual' ? 'personal' : (token.formatCode || 'group');
    const tariffName = token.formatLabel || 'Полный доступ';
    profile.subscription = {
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

    const teacherCandidate = token.teacherPlatformId || token.teacherTgUserId || '';
    if (teacherCandidate) {
      const resolvedTeacher = await this.usersService.resolvePlatformTeacher(teacherCandidate);
      if (resolvedTeacher && resolvedTeacher.role === UserRole.TEACHER) {
        profile.teacherIds = [resolvedTeacher._id as Types.ObjectId];
      }
    }

    user.studentProfile = profile as NonNullable<UserDocument['studentProfile']>;
    await user.save();

    const safeTgId =
      (token.diaryRedeemedTgId && /^\d+$/.test(String(token.diaryRedeemedTgId)) ? String(token.diaryRedeemedTgId) : '') ||
      (token.isSelfStudent && token.studentTgId && /^\d+$/.test(String(token.studentTgId)) ? String(token.studentTgId) : '');

    if (safeTgId) {
      await this.handleTelegramLinkingOnRegister(user, { ...dto, telegramId: safeTgId } as RegisterDto);
    }

    await this.userModel.db.collection('paid_access_tokens').updateOne(
      { _id: token._id as any },
      { $set: { platformRedeemedBy: String(user._id), platformRedeemedAt: new Date() } },
    );
  }

  /**
   * Демо-регистрация. Предметы ученик выбирает на втором шаге
   * (onboarding/demo-courses), поэтому здесь CRM получает только карточку
   * ученика без уведомления менеджерам, а сам алерт «новая регистрация на
   * демо-доступ» уходит из UsersService.setDemoCourses — уже с предметами.
   * Если курсы так и не выбраны, алерт отправит DemoLifecycleService по таймеру.
   * Старый сценарий (предметы пришли прямо с формы) шлёт алерт сразу.
   */
  private async syncDemoRegistration(user: UserDocument, dto: RegisterDto) {
    const subjects = (dto.interestedSubjects || dto.subjects || []).filter(Boolean) as string[];
    const extra = {
      phone: dto.phone || undefined,
      telegramId: dto.telegramId ? String(dto.telegramId) : undefined,
      telegramUsername: dto.telegramUsername || undefined,
      contactMethod: dto.contactMethod || undefined,
    };
    try {
      if (subjects.length) {
        await sendCrmDemoSync(this.config, user, 'registered_demo', subjects, extra);
        return;
      }
      await this.userModel.updateOne(
        { _id: user._id },
        { $set: { 'studentProfile.crmDemoAlertPending': true } },
      );
      await sendCrmDemoSync(this.config, user, 'registered_pending', [], extra);
    } catch (e: any) {
      this.logger.warn(`Ошибка при уведомлении CRM о демо-регистрации: ${e?.message || e}`);
    }
  }

  private async handleTelegramLinkingOnRegister(user: UserDocument, dto: RegisterDto) {
    if (!dto.telegramId) return;
    try {
      const tgId = String(dto.telegramId).trim();
      if (!tgId) return;

      const tgUser = await this.userModel.db.collection('tgusers').findOne({
        $or: [{ telegramId: tgId }, { telegramId: Number(tgId) }],
      });

      const telegramUserId = tgUser?._id ? String(tgUser._id) : String(user._id);

      await this.linkModel.updateOne(
        { platformUserId: user._id },
        {
          $set: {
            platformUserId: user._id,
            telegramUserId,
            telegramId: tgId,
            telegramName: user.fullName || dto.telegramUsername || 'Ученик',
            username: dto.telegramUsername ? dto.telegramUsername.replace(/^@/, '') : (tgUser?.username || ''),
            role: 'student',
            updatedAt: new Date(),
          },
          $setOnInsert: { createdAt: new Date() },
        },
        { upsert: true },
      );

      if (tgUser) {
        await this.userModel.db.collection('tgusers').updateOne(
          { _id: tgUser._id },
          {
            $set: {
              platformUserId: user._id,
              ...buildPlatformFioUpdateForTgUser(tgUser, {
                fullName: user.fullName,
                email: user.email,
                phone: user.phone,
              }),
            },
          },
        );
      }
    } catch (e: any) {
      this.logger.warn(`Ошибка при авто-привязке Telegram при регистрации: ${e.message}`);
    }
  }

  private async handleTeacherEnrollment(user: UserDocument, dto: RegisterDto) {
    const resolvedTeacher = await this.usersService.resolvePlatformTeacher(dto.teacherId!);
    const teacherId = resolvedTeacher ? String(resolvedTeacher._id) : dto.teacherId!;
    const profile = user.studentProfile ?? {
      examType: dto.examType ?? ExamType.EGE,
      gradeLevel: dto.gradeLevel ?? 11,
      parentId: null,
      isDemo: false,
      demoExpiresAt: null,
      demoCourseIds: [],
      interestedSubjects: dto.interestedSubjects ?? [],
      fullAccessCourseIds: [],
      teacherIds: [],
    };
    profile.teacherIds = [new Types.ObjectId(teacherId)];

    const rawSubjects = dto.teacherSubjects?.length
      ? dto.teacherSubjects
      : (dto.subjects?.length ? dto.subjects : (dto.interestedSubjects || []));

    const targetSubjects = rawSubjects.map((s) => s.trim()).filter(Boolean);

    if (targetSubjects.length > 0) {
      const courses = await this.courseModel
        // только опубликованные курсы и только под экзамен ученика — как при
        // выдаче доступа админом (UsersService.grantFullAccessSubject): раньше
        // ученику 9 класса открывался и ЕГЭ-курс предмета, и черновики
        .find({
          subject: { $in: targetSubjects },
          isPublished: true,
          title: { $regex: profile.examType === ExamType.OGE ? 'ОГЭ' : 'ЕГЭ' },
        })
        .select('_id')
        .lean()
        .exec();

      const existingCourseIds = (profile.fullAccessCourseIds || []).map((id) => String(id));
      const newCourseIds = courses
        .map((c) => c._id as Types.ObjectId)
        .filter((cid) => !existingCourseIds.includes(String(cid)));

      profile.fullAccessCourseIds = [
        ...(profile.fullAccessCourseIds || []),
        ...newCourseIds,
      ];
    }

    user.studentProfile = profile as NonNullable<UserDocument['studentProfile']>;
    await user.save();

    // Фоновая отправка в CRM и Дневник
    void this.syncInviteRegistration(user, teacherId, targetSubjects);
  }

  private async syncInviteRegistration(user: UserDocument, teacherId: string, subjects: string[]) {
    try {
      // адрес и ключ CRM — из окружения (CRM_API_URL, CRM_API_KEY); без ключа
      // отправку пропускаем, регистрация от этого не страдает
      const crmUrl = this.config.get<string>('CRM_API_URL') || 'https://api.sotochka-api.ru';
      const crmKey = this.config.get<string>('CRM_API_KEY');
      if (!crmKey) {
        this.logger.warn('CRM_API_KEY не задан — ученик по приглашению в CRM не отправлен');
        return;
      }

      // 1. CRM API: POST /api/platform/sync/student
      const studentPayload = {
        platform_user_id: String(user._id),
        full_name: user.fullName,
        email: user.email,
        phone: user.phone || undefined,
        grade: String(user.studentProfile?.gradeLevel || 11),
        exam: user.studentProfile?.examType === 'OGE' ? 'ОГЭ' : 'ЕГЭ',
        subjects: subjects,
        is_demo: false,
        event: 'registered_via_invite',
      };

      await undiciFetch(`${crmUrl}/api/platform/sync/student`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': crmKey,
        },
        body: JSON.stringify(studentPayload),
        signal: AbortSignal.timeout(10_000),
      }).catch((err) => {
        this.logger.warn(`CRM sync/student warning: ${err}`);
      });

      // 2. CRM API: POST /api/platform/sync/enroll
      let teacherTgId: string | undefined;
      const teacherLink = await this.linkModel
        .findOne({ platformUserId: new Types.ObjectId(teacherId) })
        .lean()
        .exec();

      if (teacherLink) {
        teacherTgId = teacherLink.telegramUserId || teacherLink.telegramId || undefined;
      }

      for (const subject of subjects) {
        const enrollPayload = {
          platform_user_id: String(user._id),
          student_email: user.email,
          student_full_name: user.fullName,
          student_phone: user.phone || undefined,
          teacher_platform_id: teacherId,
          teacher_telegram_id: teacherTgId,
          subject,
          format: 'individual',
          status: 'active',
          event: 'registered_via_invite',
        };

        await undiciFetch(`${crmUrl}/api/platform/sync/enroll`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-API-Key': crmKey,
          },
          body: JSON.stringify(enrollPayload),
          signal: AbortSignal.timeout(10_000),
        }).catch((err) => {
          this.logger.warn(`CRM sync/enroll warning: ${err}`);
        });
      }

      // 3. Telegram API: syncEnroll
      await this.telegramApi
        .syncEnroll({
          platformUserId: user._id.toString(),
          teacherId,
          subjects,
          studentName: user.fullName,
          studentEmail: user.email,
          studentPhone: user.phone || undefined,
        })
        .catch((err) => {
          this.logger.warn(`telegramApi.syncEnroll warning: ${err}`);
        });
    } catch (error) {
      this.logger.error(`Error in syncInviteRegistration: ${error}`);
    }
  }

  async login(dto: LoginDto, ip?: string) {
    // Адрес, который уже наошибался, дальше не пускаем — иначе перебор по
    // несуществующим адресам не упирался бы ни во что: блокировать там
    // нечего, учётной записи не существует.
    const ipWait = await this.ipPenalty(ip);
    if (ipWait > 0) {
      throw new UnauthorizedException(
        `Слишком много неудачных попыток с этого адреса. Попробуйте через ${formatWait(ipWait * 1000)}.`,
      );
    }

    const user = await this.usersService.findForLogin(dto.email);

    // Сообщение одно на все случаи: по разнице между «нет такого адреса» и
    // «пароль не тот» перебирают базу зарегистрированных.
    const wrong = () => new UnauthorizedException('Неверный email или пароль');

    if (!user) {
      await bcrypt.compare(dto.password, DUMMY_HASH);
      await this.countIpFailure(ip);
      throw wrong();
    }

    const lockedFor = remainingLockMs(user);
    if (lockedFor > 0) {
      // Заперто — пароль даже не проверяем: иначе подбор шёл бы дальше,
      // а блокировка только меняла бы текст ответа.
      throw new UnauthorizedException(
        `Слишком много неудачных попыток. Вход в эту учётную запись закрыт на ${formatWait(lockedFor)}.`,
      );
    }

    if (!(await this.usersService.validatePassword(user, dto.password))) {
      await this.countIpFailure(ip);
      const lockedUntil = await this.usersService.registerFailedLogin(user, LOCKOUT_LADDER_MS, MAX_ATTEMPTS);
      if (lockedUntil) {
        throw new UnauthorizedException(
          `Слишком много неудачных попыток. Вход в эту учётную запись закрыт на ${formatWait(
            lockedUntil.getTime() - Date.now(),
          )}. Пароль можно восстановить по почте.`,
        );
      }

      const left = MAX_ATTEMPTS - user.failedLoginAttempts;
      // Остаток показываем только с предпоследней попытки: раньше это лишь
      // подсказывало бы подбору, что адрес существует.
      throw new UnauthorizedException(
        left <= 2
          ? `Неверный email или пароль. Осталось попыток: ${left}.`
          : 'Неверный email или пароль',
      );
    }

    // Отключённая учётка не должна пускать: флаг isActive был в схеме, но
    // вход его не смотрел, и «отключить человека» ничего не делало.
    if (!user.isActive) {
      throw new UnauthorizedException('Доступ к этой учётной записи закрыт. Обратитесь к администратору.');
    }

    await this.usersService.resetLoginFailures(user);
    return this.buildAuthResponse(user);
  }

  /**
   * Запрос ссылки восстановления.
   *
   * Ответ всегда одинаков и всегда успешен — есть такой адрес или нет. Иначе
   * форма «забыли пароль» становится готовым средством проверки, кто у нас
   * учится: адрес вводится без всякой авторизации.
   */
  async forgotPassword(dto: ForgotPasswordDto): Promise<{ ok: true; delivered: boolean }> {
    const user = await this.usersService.findByEmail(dto.email);

    if (!user || !user.isActive) {
      return { ok: true, delivered: this.mailService.enabled };
    }

    // Прежние неиспользованные ссылки гасим: две живые ссылки на одну учётку —
    // это две возможности для того, кто перехватил старое письмо.
    await this.resetModel.updateMany(
      { userId: user._id, usedAt: null },
      { $set: { usedAt: new Date() } },
    );

    const token = randomBytes(32).toString('base64url');
    await this.resetModel.create({
      userId: user._id,
      tokenHash: sha256(token),
      expiresAt: new Date(Date.now() + RESET_TTL_MINUTES * 60 * 1000),
      usedAt: null,
    });

    const base = this.config.get<string>('APP_URL', 'https://sotochka.online').replace(/\/+$/, '');
    const link = `${base}/reset-password?token=${token}`;
    const delivered = await this.mailService.sendPasswordReset(
      user.email,
      user.fullName,
      link,
      RESET_TTL_MINUTES,
    );

    return { ok: true, delivered };
  }

  /** Установка нового пароля по ссылке из письма. */
  async resetPassword(dto: ResetPasswordDto) {
    const record = await this.resetModel.findOne({ tokenHash: sha256(dto.token) }).exec();

    const invalid = () =>
      new BadRequestException('Ссылка недействительна или устарела. Запросите восстановление ещё раз.');

    if (!record || record.usedAt || record.expiresAt.getTime() < Date.now()) throw invalid();

    const user = await this.usersService.findByIdForLogin(String(record.userId));
    if (!user || !user.isActive) throw invalid();

    await this.usersService.setPassword(user, dto.password);

    record.usedAt = new Date();
    await record.save();

    // Пускаем сразу: человек только что доказал доступ к почте учётной записи,
    // и ещё один экран входа здесь ничего не проверяет, а только раздражает.
    return this.buildAuthResponse(user);
  }

  /** Сколько секунд адресу ещё отдыхать; 0 — можно пробовать. */
  private async ipPenalty(ip?: string): Promise<number> {
    if (!ip) return 0;
    // Только читаем состояние, не начисляя промах: сама проверка попыткой
    // входа не является.
    const record = await this.rateLimits.peek(`login-fail:${ip}`);
    return record.isBlocked ? record.timeToBlockExpire : 0;
  }

  private async countIpFailure(ip?: string): Promise<void> {
    if (!ip) return;
    await this.rateLimits.increment(
      `login-fail:${ip}`,
      IP_FAIL_WINDOW_MS,
      IP_FAIL_LIMIT,
      IP_FAIL_WINDOW_MS,
      'loginfail',
    );
  }

  private buildAuthResponse(user: UserDocument) {
    const payload = { sub: user._id.toString(), email: user.email, role: user.role };
    return {
      accessToken: this.jwtService.sign(payload),
      user: {
        id: user._id.toString(),
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        studentProfile: user.studentProfile,
        teacherProfile: user.teacherProfile,
      },
    };
  }
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function remainingLockMs(user: UserDocument): number {
  if (!user.lockedUntil) return 0;
  return Math.max(0, user.lockedUntil.getTime() - Date.now());
}

/** «30 секунд», «5 минут», «4 часа» — человеку нужен срок ожидания, а не отметка времени */
function formatWait(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 60) return `${seconds} ${pluralRu(seconds, ['секунду', 'секунды', 'секунд'])}`;

  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} ${pluralRu(minutes, ['минуту', 'минуты', 'минут'])}`;

  const hours = Math.ceil(minutes / 60);
  return `${hours} ${pluralRu(hours, ['час', 'часа', 'часов'])}`;
}

function pluralRu(count: number, forms: [string, string, string]): string {
  const n = Math.abs(count) % 100;
  const last = n % 10;
  if (n > 10 && n < 20) return forms[2];
  if (last > 1 && last < 5) return forms[1];
  if (last === 1) return forms[0];
  return forms[2];
}
