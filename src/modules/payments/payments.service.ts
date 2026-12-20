import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { randomBytes } from 'crypto';
import { request as undiciRequest } from 'undici';
import { Payment, PaymentDocument, PaymentStatus } from '../../schemas/payment.schema';
import { ExamType, User, UserDocument, UserRole } from '../../schemas/user.schema';
import { Course, CourseDocument } from '../../schemas/course.schema';
import { TelegramLink, TelegramLinkDocument } from '../../schemas/telegram-link.schema';
import { ALL_SUBJECTS, Subject } from '../../schemas/subject.enum';
import {
  appendNote,
  buildReceiptItems,
  calculateTariffPrice,
  mergeTariffRates,
  payIntentNote,
  TARIFF_META,
  type TariffId,
  type TariffRatesMatrix,
} from '../../common/payments.constants';
import { UsersService } from '../users/users.service';
import { LeadsService } from '../leads/leads.service';
import { CheckoutDto } from './dto/checkout.dto';
import {
  generateTBankToken,
  getTBankDispatcher,
  normalizePhoneForTBank,
  verifyTBankToken,
} from './tbank.utils';

const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);
  private tariffsCache: { rates: TariffRatesMatrix; ts: number } | null = null;

  constructor(
    @InjectModel(Payment.name) private paymentModel: Model<PaymentDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(Course.name) private courseModel: Model<CourseDocument>,
    @InjectModel(TelegramLink.name) private telegramLinkModel: Model<TelegramLinkDocument>,
    private config: ConfigService,
    private usersService: UsersService,
    private leadsService: LeadsService,
  ) {}

  /**
   * Оплата включается только явно (PAYMENTS_UI_ENABLED=true) и только когда
   * заданы ключ и пароль терминала. Без настроек кнопок оплаты нет.
   */
  isEnabled(): boolean {
    const val = this.config.get<string>('PAYMENTS_UI_ENABLED')?.trim().toLowerCase();
    return val === 'true' && !!this.getTerminalKey() && !!this.getPassword();
  }

  getTerminalKey(): string {
    return this.config.get<string>('TBANK_TERMINAL_KEY')?.trim() || '';
  }

  getPassword(): string {
    return this.config.get<string>('TBANK_PASSWORD')?.trim() || '';
  }

  getTaxation(): string {
    return this.config.get<string>('TBANK_TAXATION')?.trim() || 'usn_income';
  }

  getApiUrl(): string {
    return (this.config.get<string>('TBANK_API_URL')?.trim() || 'https://securepay.tinkoff.ru/v2').replace(/\/+$/, '');
  }

  isDemoTerminal(): boolean {
    return this.getTerminalKey().toUpperCase().includes('DEMO');
  }

  async getEffectiveTariffRates(force = false): Promise<TariffRatesMatrix> {
    const now = Date.now();
    if (!force && this.tariffsCache && now - this.tariffsCache.ts < 60_000) {
      return this.tariffsCache.rates;
    }
    let raw: Record<string, any> | null = null;
    try {
      const doc = await this.userModel.db.collection('schoolsettings').findOne({ key: 'global' });
      if (doc && doc.tariffs && typeof doc.tariffs === 'object') {
        raw = doc.tariffs;
      }
    } catch {
      // ignore fallback to default matrix
    }
    const merged = mergeTariffRates(raw);
    this.tariffsCache = { rates: merged, ts: now };
    return merged;
  }

  getPublicConfig() {
    const key = this.getTerminalKey();
    return {
      enabled: this.isEnabled(),
      terminalMode: this.isDemoTerminal() ? 'DEMO' : 'PRODUCTION',
      terminalMask: key.length > 4 ? `${key.slice(0, 4)}***` : '***',
    };
  }

  private resolveReturnOrigin(requested?: string): string {
    const fallback = (this.config.get<string>('FRONTEND_URL')?.split(',')[0] || 'https://sotochka.online').trim().replace(/\/+$/, '');
    if (!requested) return fallback;
    try {
      const url = new URL(requested);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return fallback;
      const host = url.hostname.toLowerCase();
      if (
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host === 'sotochka.online' ||
        host.endsWith('.sotochka.online') ||
        host === '91.218.114.150'
      ) {
        return url.origin;
      }
      const allowedEnv = (this.config.get<string>('FRONTEND_URL') || '').split(',').map((s) => s.trim());
      if (allowedEnv.some((a) => a && a.startsWith(url.origin))) {
        return url.origin;
      }
      return fallback;
    } catch {
      return fallback;
    }
  }

  private getNotificationUrl(): string {
    const explicit = this.config.get<string>('TBANK_NOTIFICATION_URL')?.trim();
    if (explicit) return explicit;
    const apiPublic = (this.config.get<string>('API_PUBLIC_URL')?.trim() || 'https://sotochka.online/api').replace(/\/+$/, '');
    return `${apiPublic}/payments/webhook`;
  }

  private generateOrderId(): string {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const yy = String(now.getFullYear()).slice(-2);
    const mm = pad(now.getMonth() + 1);
    const dd = pad(now.getDate());
    const rnd = randomBytes(2).toString('hex').toUpperCase();
    return `ST-PL-${yy}${mm}${dd}-${rnd}`;
  }

  private async resolveDefaultSubjects(user: UserDocument): Promise<Subject[]> {
    const profile = user.studentProfile;
    const courseIds = [
      ...(profile?.fullAccessCourseIds ?? []),
      ...(profile?.demoCourseIds ?? []),
    ];
    if (courseIds.length > 0) {
      const courses = await this.courseModel
        .find({ _id: { $in: courseIds } })
        .select('subject')
        .lean()
        .exec();
      const fromCourses = Array.from(new Set(courses.map((c) => c.subject).filter(Boolean)));
      if (fromCourses.length > 0) return fromCourses;
    }
    if (profile?.interestedSubjects?.length) {
      return Array.from(new Set(profile.interestedSubjects));
    }
    return [Subject.MATH];
  }

  async createCheckout(user: UserDocument, dto: CheckoutDto) {
    if (!this.isEnabled()) {
      throw new BadRequestException('Оплата временно отключена');
    }

    const tariffId: TariffId = dto.tariffId ?? 'group';
    const tariffMeta = TARIFF_META[tariffId];
    const subjects = dto.subjects && dto.subjects.length > 0
      ? Array.from(new Set(dto.subjects))
      : await this.resolveDefaultSubjects(user);

    const lessonsPerWeek = dto.lessonsPerWeek ?? 1;
    const durationMinutes = dto.durationMinutes ?? 60;
    const callsPerMonth = dto.callsPerMonth ?? 2;
    const period: 'month' | 'year' = dto.period === 'year' ? 'year' : 'month';

    const effectiveRates = await this.getEffectiveTariffRates();
    const calc = calculateTariffPrice({
      tariffId,
      subjectsCount: subjects.length,
      callsPerMonth,
      lessonsPerWeek,
      durationMinutes,
      period,
      ratesOverride: effectiveRates,
    });

    const email = (dto.email || user.email || '').trim();
    const phoneRaw = (dto.phone || user.phone || '').trim();
    const phone = normalizePhoneForTBank(phoneRaw);

    if (!email && !phoneRaw) {
      throw new BadRequestException('Укажите телефон или email для формирования чека');
    }

    // Сохраняем телефон в профиль, если раньше его не было
    if (phoneRaw && !user.phone) {
      await this.userModel.updateOne({ _id: user._id }, { $set: { phone: phoneRaw } }).exec();
    }

    const orderId = this.generateOrderId();
    const origin = this.resolveReturnOrigin(dto.returnOrigin);
    const successUrl = `${origin}/dashboard/student/pay?payment=success&orderId=${encodeURIComponent(orderId)}`;
    const failUrl = `${origin}/dashboard/student/pay?payment=fail&orderId=${encodeURIComponent(orderId)}`;

    const periodLabel = period === 'year' ? `${calc.months} мес. до ЕГЭ/ОГЭ` : '1 мес.';
    const description = `Оплата обучения «Соточка»: ${tariffMeta.name} (${subjects.join(', ')})`.slice(0, 245);

    const terminalKey = this.getTerminalKey();
    const password = this.getPassword();

    const initParams: Record<string, unknown> = {
      TerminalKey: terminalKey,
      Amount: calc.totalKopecks,
      OrderId: orderId,
      Description: description,
      NotificationURL: this.getNotificationUrl(),
      SuccessURL: successUrl,
      FailURL: failUrl,
    };

    initParams['Token'] = generateTBankToken(initParams, password);

    initParams['DATA'] = {
      Phone: phone,
      Email: email,
      CustomerName: user.fullName,
      PlatformUserId: String(user._id),
    };

    const receipt: Record<string, unknown> = {
      Taxation: this.getTaxation(),
      Items: buildReceiptItems(subjects, tariffMeta.name, calc.totalKopecks, periodLabel),
    };
    if (email) receipt['Email'] = email;
    if (phone) receipt['Phone'] = phone;
    initParams['Receipt'] = receipt;

    const apiUrl = this.getApiUrl();
    this.logger.log(
      `[T-Bank Init] OrderId=${orderId}, User=${user._id}, Amount=${calc.totalRub} RUB, Mode=${this.isDemoTerminal() ? 'DEMO' : 'PROD'}`,
    );

    let tbankRes: Record<string, any>;
    try {
      const response = await undiciRequest(`${apiUrl}/Init`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'Sotochka-Platform/2.0',
        },
        body: JSON.stringify(initParams),
        dispatcher: getTBankDispatcher(),
        signal: AbortSignal.timeout(15_000),
      });
      const text = await response.body.text();
      tbankRes = JSON.parse(text);
    } catch (err) {
      this.logger.error(`[T-Bank Init] Network/parse error for ${orderId}: ${err instanceof Error ? err.message : err}`);
      throw new BadGatewayException('Не удалось связаться с платёжным шлюзом Т-Банка. Попробуйте чуть позже.');
    }

    if (!tbankRes?.Success || !tbankRes?.PaymentURL) {
      const msg = tbankRes?.Details || tbankRes?.Message || `Код ошибки ${tbankRes?.ErrorCode ?? 'UNKNOWN'}`;
      this.logger.warn(`[T-Bank Init] Rejected for ${orderId}: ${msg}`);
      throw new BadGatewayException(`Т-Банк отклонил создание платежа: ${msg}`);
    }

    const paymentId = String(tbankRes.PaymentId ?? '');
    const paymentUrl = String(tbankRes.PaymentURL);

    await this.paymentModel.create({
      orderId,
      paymentId,
      userId: user._id,
      tariffId,
      tariffName: tariffMeta.name,
      subjects,
      lessonsPerWeek,
      durationMinutes,
      callsPerMonth,
      period,
      periodDays: calc.periodDays,
      amountRub: calc.totalRub,
      baseAmountRub: calc.baseRub,
      discountPercent: calc.discountPercent,
      status: 'NEW',
      paymentUrl,
      customerEmail: email,
      customerPhone: phone,
      customerName: user.fullName,
      source: dto.source ?? 'other',
      isDemoTerminal: this.isDemoTerminal(),
      fulfilled: false,
    });

    // Фиксируем намерение в заметках лида и уведомляем менеджеров
    const source = dto.source ?? 'other';
    if (user.studentProfile) {
      const nextNote = appendNote(
        user.studentProfile.leadNote ?? '',
        `${payIntentNote(tariffId, source)} · #${orderId} (${calc.totalRub} ₽)`,
      );
      await this.userModel.updateOne(
        { _id: user._id },
        { $set: { 'studentProfile.leadNote': nextNote } },
      ).exec();
    }

    void this.notifyNewPayment(user, orderId, tariffMeta.name, subjects, calc.totalRub, paymentUrl);

    return {
      status: 'redirect' as const,
      url: paymentUrl,
      orderId,
      paymentId,
      amount: calc.totalRub,
    };
  }

  async handleWebhook(payload: Record<string, any>): Promise<{ ok: boolean; reason?: string }> {
    const incomingTerminal = String(payload?.TerminalKey || '').trim();
    if (incomingTerminal && incomingTerminal !== this.getTerminalKey()) {
      this.logger.warn(`[T-Bank Webhook] TerminalKey mismatch: ${incomingTerminal}`);
      return { ok: false, reason: 'invalid_terminal' };
    }

    const password = this.getPassword();
    if (!verifyTBankToken(payload, password)) {
      this.logger.warn(`[T-Bank Webhook] Invalid Token for OrderId=${payload?.OrderId}`);
      return { ok: false, reason: 'invalid_token' };
    }

    const orderId = String(payload?.OrderId || '');
    const status = String(payload?.Status || '') as PaymentStatus;
    const paymentId = payload?.PaymentId ? String(payload.PaymentId) : null;
    const pan = payload?.Pan ? String(payload.Pan) : null;

    this.logger.log(`[T-Bank Webhook] OrderId=${orderId}, Status=${status}, PaymentId=${paymentId}`);

    const payment = await this.paymentModel.findOne({ orderId }).exec();
    if (!payment) {
      this.logger.warn(`[T-Bank Webhook] Order not found: ${orderId}`);
      return { ok: true };
    }

    const expectedKopecks = Math.round(payment.amountRub * 100);
    if (payload?.Amount !== undefined && Number(payload.Amount) !== expectedKopecks) {
      this.logger.warn(
        `[T-Bank Webhook] Amount mismatch for OrderId=${orderId}: got ${payload.Amount}, expected ${expectedKopecks}`,
      );
      return { ok: false, reason: 'amount_mismatch' };
    }

    if (paymentId && !payment.paymentId) payment.paymentId = paymentId;
    if (pan) payment.pan = pan;
    if (status) payment.status = status;
    await payment.save();

    if (this.isSuccessStatus(status, payment.isDemoTerminal)) {
      await this.fulfillOrder(payment);
    }

    return { ok: true };
  }

  async verifyOrder(userId: string, orderId: string) {
    const payment = await this.paymentModel.findOne({ orderId }).exec();
    if (!payment || String(payment.userId) !== String(userId)) {
      throw new NotFoundException('Заказ не найден');
    }

    if (!payment.fulfilled && payment.paymentId) {
      const state = await this.fetchTBankState(payment.paymentId);
      if (state?.Success && state?.Status) {
        const expectedKopecks = Math.round(payment.amountRub * 100);
        if (state.Amount !== undefined && Number(state.Amount) !== expectedKopecks) {
          this.logger.warn(
            `[T-Bank Verify] Amount mismatch for OrderId=${orderId}: got ${state.Amount}, expected ${expectedKopecks}`,
          );
        } else {
          const remoteStatus = String(state.Status) as PaymentStatus;
          payment.status = remoteStatus;
          await payment.save();

          if (this.isSuccessStatus(remoteStatus, payment.isDemoTerminal)) {
            await this.fulfillOrder(payment);
          }
        }
      }
    }

    return {
      orderId: payment.orderId,
      paymentId: payment.paymentId,
      status: payment.status,
      fulfilled: payment.fulfilled,
      amountRub: payment.amountRub,
      tariffId: payment.tariffId,
      tariffName: payment.tariffName,
      subjects: payment.subjects,
      paidAt: payment.paidAt,
      expiresAt: payment.expiresAt,
    };
  }

  private isSuccessStatus(status: string, isDemoTerminal: boolean): boolean {
    if (status === 'CONFIRMED') return true;
    if (isDemoTerminal && status === 'AUTHORIZED') return true;
    return false;
  }

  private async fetchTBankState(paymentId: string): Promise<Record<string, any> | null> {
    const params: Record<string, unknown> = {
      TerminalKey: this.getTerminalKey(),
      PaymentId: paymentId,
    };
    params['Token'] = generateTBankToken(params, this.getPassword());

    try {
      const response = await undiciRequest(`${this.getApiUrl()}/GetState`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
        dispatcher: getTBankDispatcher(),
        signal: AbortSignal.timeout(10_000),
      });
      const text = await response.body.text();
      return JSON.parse(text);
    } catch (err) {
      this.logger.warn(`[T-Bank GetState] Error for PaymentId=${paymentId}: ${err instanceof Error ? err.message : err}`);
      return null;
    }
  }

  /**
   * Идемпотентная активация полного доступа и тарифа после успешной оплаты.
   * Открывает курсы по предметам, сохраняет подписку в User.studentProfile и
   * синхронизирует данные с общей коллекцией tgusers (Дневник / CRM).
   */
  async fulfillOrder(payment: PaymentDocument): Promise<void> {
    const now = new Date();
    // Атомарно захватываем право на зачисление, чтобы параллельные webhook + verifyOrder не сработали дважды
    const claimed = await this.paymentModel
      .findOneAndUpdate(
        { _id: payment._id, fulfilled: false },
        { $set: { fulfilled: true, paidAt: now } },
        { new: true },
      )
      .exec();
    if (!claimed) return;

    payment.fulfilled = true;
    payment.paidAt = now;

    const userId = String(payment.userId);
    const user = await this.userModel.findById(userId).exec();
    if (!user || !user.studentProfile) {
      this.logger.warn(`[T-Bank Fulfill] User or studentProfile not found for OrderId=${payment.orderId}`);
      return;
    }

    // Если у ученика уже есть активный неистёкший период на этом тарифе — продлеваем от expiresAt
    const prevExpiry = user.studentProfile.subscription?.expiresAt
      ? new Date(user.studentProfile.subscription.expiresAt)
      : null;
    const baseDate = prevExpiry && prevExpiry.getTime() > now.getTime() ? prevExpiry : now;
    const expiresAt = new Date(baseDate.getTime() + payment.periodDays * DAY_MS);

    // 1. Открываем полные курсы по каждому оплаченному предмету
    for (const subj of payment.subjects) {
      try {
        await this.usersService.grantFullAccessSubject(userId, subj);
      } catch (err) {
        this.logger.warn(`[T-Bank Fulfill] grantFullAccessSubject(${subj}) skipped: ${err instanceof Error ? err.message : err}`);
      }
    }

    // Перечитываем свежего пользователя после grantFullAccessSubject
    const freshUser = await this.userModel.findById(userId).exec();
    if (freshUser?.studentProfile) {
      const wasDemo = Boolean(freshUser.studentProfile.isDemo);
      if (wasDemo) {
        freshUser.studentProfile.isDemo = false;
        freshUser.studentProfile.demoExpiresAt = null;
        freshUser.studentProfile.restrictToCourses = true;
      }
      freshUser.studentProfile.leadStatus = 'paid';

      const billingMode: 'lessons' | 'days' | 'days_and_calls' = payment.tariffId === 'self'
        ? (payment.callsPerMonth <= 0 ? 'days' : 'days_and_calls')
        : 'lessons';
      const lessonsPack = billingMode === 'days'
        ? 0
        : (billingMode === 'days_and_calls' ? payment.callsPerMonth : Math.max(1, payment.lessonsPerWeek * 4));

      const prevItems = freshUser.studentProfile.subscription?.items ?? [];
      const itemMap = new Map(prevItems.map((it) => [it.subject, it]));
      for (const subj of payment.subjects) {
        const oldIt: any = itemMap.get(subj);
        const carryCalls = billingMode === 'days_and_calls'
          ? (Number(oldIt?.totalCalls || 0) + payment.callsPerMonth)
          : 0;
        itemMap.set(subj, {
          subject: subj,
          tariffId: payment.tariffId,
          tariffName: payment.tariffName,
          lessonsPerWeek: payment.lessonsPerWeek,
          durationMinutes: payment.durationMinutes,
          callsPerMonth: payment.callsPerMonth,
          billingMode,
          periodDays: payment.periodDays,
          totalCalls: carryCalls,
          lessonsPerPackage: lessonsPack,
          needsTariffReview: false,
          paidAt: now,
          expiresAt,
        });
      }

      const prevSub: any = freshUser.studentProfile.subscription;
      freshUser.studentProfile.subscription = {
        tariffId: payment.tariffId,
        tariffName: payment.tariffName,
        period: payment.period,
        lessonsPerWeek: payment.lessonsPerWeek,
        durationMinutes: payment.durationMinutes,
        callsPerMonth: payment.callsPerMonth,
        billingMode,
        periodDays: payment.periodDays,
        totalCalls: billingMode === 'days_and_calls'
          ? (Number(prevSub?.totalCalls || 0) + payment.callsPerMonth)
          : 0,
        lessonsPerPackage: lessonsPack,
        needsTariffReview: false,
        paidAt: now,
        expiresAt,
        lastAmountRub: payment.amountRub,
        lastOrderId: payment.orderId,
        items: Array.from(itemMap.values()),
      };

      await freshUser.save();
    }

    // 2. Помечаем платёж выполненным
    payment.fulfilled = true;
    payment.status = 'CONFIRMED';
    payment.paidAt = now;
    payment.expiresAt = expiresAt;
    await payment.save();

    // 3. Синхронизируем с общей коллекцией tgusers и CRM clients (Дневник / CRM)
    await this.syncPaymentToTgUsers(userId, payment, now, expiresAt, freshUser?.studentProfile?.fullAccessCourseIds ?? []);

    // 4. Уведомляем менеджеров в Telegram
    void this.notifyPaymentConfirmed(user, payment, expiresAt);
  }

  private async syncPaymentToTgUsers(
    userId: string,
    payment: PaymentDocument,
    paidAt: Date,
    expiresAt: Date,
    fullAccessCourseIds: Types.ObjectId[],
  ) {
    try {
      if (!this.userModel.db) return;
      const tgCol = this.userModel.db.collection('tgusers');
      const clientsCol = this.userModel.db.collection('clients');
      const userObjId = new Types.ObjectId(userId);
      const link = await this.telegramLinkModel.findOne({ platformUserId: userObjId }).lean().exec();
      const platUser = await this.userModel.findById(userObjId).lean().exec();
      const cleanEmail = String(platUser?.email || '').trim().toLowerCase();
      const escEmail = cleanEmail ? cleanEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '';

      let tgUser = await tgCol.findOne({
        $or: [
          { platformUserId: userObjId },
          ...(link?.telegramUserId && Types.ObjectId.isValid(String(link.telegramUserId))
            ? [{ _id: new Types.ObjectId(String(link.telegramUserId)) }]
            : []),
          ...(escEmail ? [{ email: new RegExp(`^${escEmail}$`, 'i') }] : []),
        ],
      });

      const paidDateStr = paidAt.toISOString().slice(0, 10);
      const expiresDateStr = expiresAt.toISOString().slice(0, 10);

      if (!tgUser) {
        const initDoc: Record<string, unknown> = {
          telegramId: `plat_${userId}`,
          fullName: platUser?.fullName || cleanEmail || 'Ученик с платформы',
          email: cleanEmail,
          phone: String(platUser?.phone || ''),
          role: 'student',
          isDemo: false,
          platformUserId: userObjId,
          exam: platUser?.studentProfile?.examType === ExamType.OGE ? 'ОГЭ 9 класс' : 'ЕГЭ 11 класс',
          gradeLevel: platUser?.studentProfile?.gradeLevel || 11,
          enrollmentDate: paidDateStr,
          lastPaymentDate: paidDateStr,
          subjects: [...payment.subjects],
          links: [],
          packages: [],
          programItems: [],
          fullAccessCourseIds,
          createdAt: paidAt,
        };
        const ins = await tgCol.insertOne(initDoc);
        tgUser = { ...initDoc, _id: ins.insertedId };
      }

      const existingPkgs: any[] = Array.isArray(tgUser.packages) ? [...tgUser.packages] : [];
      const existingProgramItems: any[] = Array.isArray(tgUser.programItems) ? [...tgUser.programItems] : [];

      const bMode: 'lessons' | 'days' | 'days_and_calls' = payment.tariffId === 'self'
        ? (payment.callsPerMonth <= 0 ? 'days' : 'days_and_calls')
        : 'lessons';
      const crmFormat = payment.tariffId === 'personal' ? 'individual' : payment.tariffId;
      const perSubjPrice = Math.round(payment.amountRub / Math.max(1, payment.subjects.length));
      const lessonsInPeriod = bMode === 'days'
        ? 0
        : (bMode === 'days_and_calls'
          ? payment.callsPerMonth
          : Math.max(1, payment.lessonsPerWeek * 4) * (payment.period === 'year' ? Math.max(1, Math.round((payment.periodDays || 30) / 30)) : 1));

      for (const subj of payment.subjects) {
        const pkgIdx = existingPkgs.findIndex((p) => p?.subject === subj);
        const prevPkg = pkgIdx >= 0 ? existingPkgs[pkgIdx] : null;
        const baseDate = prevPkg?.baselineDate || prevPkg?.paidAt || paidDateStr;
        const nextTotalCalls = bMode === 'days_and_calls'
          ? (Number(prevPkg?.totalCalls ?? prevPkg?.totalLessons ?? 0) + lessonsInPeriod)
          : 0;
        const nextTotalLessons = bMode === 'lessons'
          ? (prevPkg ? Number(prevPkg.totalLessons ?? 0) + lessonsInPeriod : lessonsInPeriod)
          : nextTotalCalls;

        const pkgEntry = {
          subject: subj,
          format: crmFormat,
          billingMode: bMode,
          periodDays: payment.periodDays || 30,
          expiresAt: bMode === 'lessons' ? '' : expiresDateStr,
          callsPerMonth: bMode === 'days_and_calls' ? payment.callsPerMonth : 0,
          totalCalls: nextTotalCalls,
          totalLessons: nextTotalLessons,
          lessonsPerPackage: bMode === 'days' ? 0 : (bMode === 'days_and_calls' ? payment.callsPerMonth : Math.max(1, payment.lessonsPerWeek * 4)),
          customPrice: perSubjPrice,
          isCustomPrice: false,
          needsTariffReview: false,
          paidAt: baseDate,
          baselineDate: baseDate,
          lastPaymentDate: paidDateStr,
          manualAdjustments: prevPkg ? Number(prevPkg.manualAdjustments ?? 0) : 0,
          tariffId: payment.tariffId,
          tariffName: payment.tariffName,
          updatedAt: paidAt,
        };
        if (pkgIdx >= 0) {
          existingPkgs[pkgIdx] = { ...prevPkg, ...pkgEntry };
        } else {
          existingPkgs.push(pkgEntry);
        }

        const progIdx = existingProgramItems.findIndex((p) => p?.subject === subj);
        const progEntry = {
          subject: subj,
          format: payment.tariffId,
          tariffName: payment.tariffName,
          lessons: payment.tariffId === 'self'
            ? `${payment.callsPerMonth} созвон/мес`
            : `${payment.lessonsPerWeek} зан/нед · ${payment.durationMinutes} мин`,
          price: perSubjPrice,
        };
        if (progIdx >= 0) {
          existingProgramItems[progIdx] = { ...existingProgramItems[progIdx], ...progEntry };
        } else {
          existingProgramItems.push(progEntry);
        }
      }

      const mergedSubjects = Array.from(new Set([
        ...(Array.isArray(tgUser.subjects) ? tgUser.subjects : []),
        ...payment.subjects,
      ]));

      const updateSet: Record<string, unknown> = {
        platformUserId: userObjId,
        isDemo: false,
        lastPaymentDate: paidDateStr,
        fullAccessCourseIds,
        subjects: mergedSubjects,
        packages: existingPkgs,
        programItems: existingProgramItems,
      };
      if (!tgUser.enrollmentDate) {
        updateSet.enrollmentDate = paidDateStr;
      }

      await tgCol.updateOne({ _id: tgUser._id }, { $set: updateSet });

      // Синхронизируем клиента CRM (коллекция clients)
      let cDoc = await clientsCol.findOne({
        $or: [
          { studentIds: tgUser._id },
          ...(tgUser.clientId ? [{ _id: tgUser.clientId }] : []),
          ...(escEmail ? [{ email: new RegExp(`^${escEmail}$`, 'i') }] : []),
        ],
      });
      const existingTariffs: any[] = Array.isArray(cDoc?.tariffs) ? [...cDoc.tariffs] : [];
      for (const pkg of existingPkgs) {
        const tIdx = existingTariffs.findIndex((t) => t?.subject === pkg.subject && (!t?.studentId || String(t.studentId) === String(tgUser._id)));
        const tObj = {
          studentId: tgUser._id,
          studentName: tgUser.fullName || platUser?.fullName || 'Ученик',
          subject: pkg.subject,
          teacherId: pkg.teacherId || null,
          format: pkg.format,
          billingMode: pkg.billingMode,
          periodDays: pkg.periodDays,
          expiresAt: pkg.expiresAt,
          callsPerMonth: pkg.callsPerMonth,
          lessonsPerPackage: pkg.lessonsPerPackage,
          priceRub: pkg.customPrice || perSubjPrice,
          isCustomPrice: false,
          needsTariffReview: false,
          lastPaymentDate: paidDateStr,
        };
        if (tIdx >= 0) existingTariffs[tIdx] = { ...existingTariffs[tIdx], ...tObj };
        else existingTariffs.push(tObj);
      }

      if (cDoc?._id) {
        await clientsCol.updateOne(
          { _id: cDoc._id },
          {
            $addToSet: { studentIds: tgUser._id },
            $set: {
              tariffs: existingTariffs,
              lastPaymentDate: paidDateStr,
              updatedAt: paidAt,
            },
          },
        );
        if (!tgUser.clientId) {
          await tgCol.updateOne({ _id: tgUser._id }, { $set: { clientId: cDoc._id } });
        }
      } else {
        const cIns = await clientsCol.insertOne({
          fullName: platUser?.fullName || tgUser.fullName || cleanEmail || 'Клиент',
          email: cleanEmail,
          phone: String(platUser?.phone || tgUser.phone || ''),
          username: String(tgUser.username || ''),
          telegramId: /^\d+$/.test(String(tgUser.telegramId || '')) ? String(tgUser.telegramId) : '',
          isSelfStudent: true,
          lastPaymentDate: paidDateStr,
          studentIds: [tgUser._id],
          tariffs: existingTariffs,
          createdAt: paidAt,
          updatedAt: paidAt,
        });
        await tgCol.updateOne({ _id: tgUser._id }, { $set: { clientId: cIns.insertedId } });
      }
    } catch (err) {
      this.logger.warn(`[T-Bank Fulfill] tgusers/clients sync warning: ${err instanceof Error ? err.message : err}`);
    }
  }

  /**
   * Сводка «Мой тариф» для ученика:
   * объединяет подписку из User.studentProfile, историю payments, открытые курсы,
   * закреплённых учителей и данные из общей коллекции tgusers (Дневник/CRM).
   */
  async getMyTariff(userId: string) {
    const user = await this.userModel.findById(userId).lean().exec();
    if (!user || !user.studentProfile) {
      throw new NotFoundException('Профиль ученика не найден');
    }

    const profile = user.studentProfile;
    const isDemo = Boolean(profile.isDemo);
    const examMarker = profile.examType === ExamType.OGE ? 'ОГЭ' : 'ЕГЭ';

    // 1. Все опубликованные курсы нужного экзамена
    const allPublishedCourses = await this.courseModel
      .find({ isPublished: true, title: { $regex: examMarker } })
      .select('_id title subject')
      .lean()
      .exec();

    const fullAccessSet = new Set((profile.fullAccessCourseIds ?? []).map(String));
    const openCourses = !isDemo && !profile.restrictToCourses
      ? allPublishedCourses
      : allPublishedCourses.filter((c) => fullAccessSet.has(String(c._id)));

    const courseBySubject = new Map<string, { _id: string; title: string; subject: Subject }>();
    for (const c of openCourses) {
      if (!courseBySubject.has(c.subject)) {
        courseBySubject.set(c.subject, { _id: String(c._id), title: c.title, subject: c.subject });
      }
    }

    // 2. Учителя ученика на платформе
    const teacherIds = (profile.teacherIds ?? []).map(String);
    const platformTeachers = teacherIds.length > 0
      ? await this.userModel
          .find({ _id: { $in: teacherIds }, role: UserRole.TEACHER })
          .select('_id fullName teacherProfile')
          .lean()
          .exec()
      : [];

    // 3. Данные из общей коллекции tgusers (для связки с CRM/Дневником)
    let tgUser: any = null;
    try {
      if (this.userModel.db) {
        const tgCol = this.userModel.db.collection('tgusers');
        const link = await this.telegramLinkModel.findOne({ platformUserId: user._id }).lean().exec();
        tgUser = await tgCol.findOne({
          $or: [
            { platformUserId: user._id },
            ...(link?.telegramUserId && Types.ObjectId.isValid(String(link.telegramUserId))
              ? [{ _id: new Types.ObjectId(String(link.telegramUserId)) }]
              : []),
            ...(user.email ? [{ email: user.email }] : []),
          ],
        });
      }
    } catch (err) {
      this.logger.warn(`getMyTariff tgusers read warning: ${err instanceof Error ? err.message : err}`);
    }

    // Карта учителей из tgusers.links
    const tgTeacherBySubject = new Map<string, string>();
    if (tgUser && Array.isArray(tgUser.links) && tgUser.links.length > 0 && this.userModel.db) {
      try {
        const tgTeacherIds = tgUser.links.map((l: any) => l.teacherId).filter(Boolean);
        if (tgTeacherIds.length > 0) {
          const tgTeachers = await this.userModel.db
            .collection('tgusers')
            .find({ _id: { $in: tgTeacherIds } })
            .toArray();
          const tNameMap = new Map(tgTeachers.map((t: any) => [String(t._id), t.fullName || t.firstName || 'Преподаватель']));
          for (const l of tgUser.links) {
            if (l?.subject && l?.teacherId) {
              tgTeacherBySubject.set(l.subject, tNameMap.get(String(l.teacherId)) || 'Преподаватель');
            }
          }
        }
      } catch {
        /* не критично */
      }
    }

    // 4. История платежей
    const payments = await this.paymentModel
      .find({ userId: user._id })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean()
      .exec();

    // 5. Данные clients + проведённых уроков в schedules для живого 3-режимного расчёта остатка/долга
    let clientDoc: any = null;
    let conductedSlots: any[] = [];
    if (this.userModel.db) {
      try {
        const matchIds: any[] = [user._id, String(user._id)];
        if (tgUser?._id) matchIds.push(tgUser._id, String(tgUser._id));
        const cleanEmail = String(user.email || '').trim().toLowerCase();
        const escEmail = cleanEmail ? cleanEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '';
        [clientDoc, conductedSlots] = await Promise.all([
          this.userModel.db.collection('clients').findOne({
            $or: [
              ...(tgUser?._id ? [{ studentIds: tgUser._id }] : []),
              ...(tgUser?.clientId ? [{ _id: tgUser.clientId }] : []),
              ...(escEmail ? [{ email: new RegExp(`^${escEmail}$`, 'i') }] : []),
            ],
          }),
          this.userModel.db.collection('schedules').find(
            {
              $or: [{ studentId: { $in: matchIds } }, { studentIds: { $in: matchIds } }],
              status: { $ne: 'free' },
              lessonStatus: 'conducted',
              deleted: { $ne: true },
            },
            { projection: { subject: 1, date: 1, status: 1, lessonStatus: 1 } },
          ).toArray(),
        ]);
      } catch (calcErr) {
        this.logger.warn(`getMyTariff schedules/clients read warning: ${calcErr instanceof Error ? calcErr.message : calcErr}`);
      }
    }

    // 6. Подсчёт дат и счётчика доступных дней
    const sub: any = profile.subscription ?? null;
    const now = new Date();
    const fallbackPaidAt = tgUser?.enrollmentDate
      ? new Date(`${tgUser.enrollmentDate}T00:00:00.000Z`)
      : (user.createdAt ? new Date(user.createdAt) : now);

    const paidAt = sub?.paidAt ? new Date(sub.paidAt) : fallbackPaidAt;
    const isEstimated = !sub?.paidAt || !sub?.expiresAt;

    let expiresAt: Date;
    if (sub?.expiresAt) {
      expiresAt = new Date(sub.expiresAt);
    } else {
      const elapsed = Math.max(0, now.getTime() - paidAt.getTime());
      const cyclesPassed = Math.floor(elapsed / (30 * DAY_MS));
      expiresAt = new Date(paidAt.getTime() + (cyclesPassed + 1) * 30 * DAY_MS);
    }

    const totalDays = Math.max(1, Math.round((expiresAt.getTime() - paidAt.getTime()) / DAY_MS));
    const diffMs = expiresAt.getTime() - now.getTime();
    const daysLeft = Math.max(0, Math.ceil(diffMs / DAY_MS));
    const overdueDays = diffMs < 0 ? Math.max(1, Math.floor(-diffMs / DAY_MS)) : 0;

    // 7. Формируем список предметов для сверки «Оплачено ↔ Открыто на платформе»
    const tgPackages: any[] = Array.isArray(tgUser?.packages) ? tgUser.packages : [];
    const tgPrograms: any[] = Array.isArray(tgUser?.programItems) ? tgUser.programItems : [];
    const clientTariffs: any[] = Array.isArray(clientDoc?.tariffs) ? clientDoc.tariffs : [];
    const subItems: any[] = Array.isArray(sub?.items) ? sub.items : [];

    const subjectSet = new Set<string>();
    subItems.forEach((it) => subjectSet.add(it.subject));
    tgPackages.forEach((p) => p?.subject && subjectSet.add(p.subject));
    tgPrograms.forEach((p) => p?.subject && subjectSet.add(p.subject));
    courseBySubject.forEach((_, subj) => subjectSet.add(subj));
    if (subjectSet.size === 0 && profile.interestedSubjects?.length) {
      profile.interestedSubjects.forEach((s) => subjectSet.add(s));
    }

    const enrolledBaseStr = (tgUser?.enrollmentDate || (user.createdAt ? new Date(user.createdAt).toISOString().slice(0, 10) : now.toISOString().slice(0, 10)));
    const clientBillingStatus = String(clientDoc?.billingStatus || tgUser?.billingStatus || sub?.billingStatus || 'active').toLowerCase() === 'paused' ? 'paused' : 'active';
    const billingExcluded = Boolean(tgUser?.billingExcluded);
    const activeSubjsCount = Math.max(1, subjectSet.size);

    const subjectComparisons = Array.from(subjectSet)
      .filter((s): s is Subject => (ALL_SUBJECTS as readonly string[]).includes(s))
      .map((subj) => {
        const subItem = subItems.find((it) => it.subject === subj);
        const tgPkg = tgPackages.find((p) => p?.subject === subj);
        const clientTariff = clientTariffs.find((t) => t?.subject === subj);
        const tgProg = tgPrograms.find((p) => p?.subject === subj);
        const openCourse = courseBySubject.get(subj) ?? null;

        const platTeacher = platformTeachers.find((t) =>
          (t.teacherProfile?.subjects ?? []).includes(subj),
        );
        const teacherName = platTeacher?.fullName || tgTeacherBySubject.get(subj) || null;

        const rawFmt = String(tgPkg?.format || clientTariff?.format || subItem?.tariffId || tgProg?.format || sub?.tariffId || 'group');
        const effTariffId = (rawFmt === 'individual' ? 'personal' : rawFmt) as TariffId;
        const effTariffName =
          subItem?.tariffName ||
          tgProg?.tariffName ||
          TARIFF_META[effTariffId]?.name ||
          sub?.tariffName ||
          'Полный доступ';

        const callsPm = Number(tgPkg?.callsPerMonth ?? clientTariff?.callsPerMonth ?? subItem?.callsPerMonth ?? sub?.callsPerMonth ?? (effTariffId === 'self' ? 2 : 0));
        const bMode: 'lessons' | 'days' | 'days_and_calls' =
          tgPkg?.billingMode || clientTariff?.billingMode || subItem?.billingMode ||
          (effTariffId === 'self' ? (callsPm <= 0 ? 'days' : 'days_and_calls') : 'lessons');
        const isAnnual = Boolean(tgPkg?.isAnnual || clientTariff?.isAnnual || subItem?.isAnnual);
        const itemStatus: 'active' | 'paused' =
          clientBillingStatus === 'paused' || String(tgPkg?.billingStatus || clientTariff?.billingStatus || 'active').toLowerCase() === 'paused'
            ? 'paused'
            : 'active';
        const itemPaused = itemStatus === 'paused';

        let scheduleLabel = tgProg?.lessons || '';
        if (!scheduleLabel) {
          if (isAnnual) {
            scheduleLabel = 'Годовой абонемент';
          } else if (bMode === 'days') {
            scheduleLabel = 'Платформа без созвонов (по дням)';
          } else if (bMode === 'days_and_calls' || effTariffId === 'self') {
            scheduleLabel = `${callsPm || 2} созвон(а) с куратором/мес`;
          } else {
            const packSz = Number(tgPkg?.lessonsPerPackage || clientTariff?.lessonsPerPackage || subItem?.lessonsPerPackage || 0);
            const lpw = subItem?.lessonsPerWeek ?? sub?.lessonsPerWeek ?? (packSz > 0 ? Math.max(1, Math.round(packSz / 4)) : 1);
            const dur = subItem?.durationMinutes ?? sub?.durationMinutes ?? 60;
            scheduleLabel = `${lpw} зан./нед. · ${dur} мин`;
          }
        }

        const itemPaidStr = tgPkg?.lastPaymentDate || tgPkg?.paidAt || '';
        const itemPaidAt = subItem?.paidAt ? new Date(subItem.paidAt) : (itemPaidStr ? new Date(`${itemPaidStr}T00:00:00.000Z`) : paidAt);
        const itemExpStr = tgPkg?.expiresAt || clientTariff?.expiresAt || (isAnnual && itemPaidStr ? new Date(new Date(`${itemPaidStr}T00:00:00.000Z`).getTime() + 365 * DAY_MS).toISOString().slice(0, 10) : '');
        const itemExpiresAt = subItem?.expiresAt ? new Date(subItem.expiresAt) : (itemExpStr ? new Date(`${itemExpStr}T23:59:59.000Z`) : expiresAt);
        const itemDiffMs = itemExpiresAt.getTime() - now.getTime();
        const itemDaysLeft = Math.max(0, Math.ceil(itemDiffMs / DAY_MS));
        const itemOverdueDays = itemPaused ? 0 : (itemDiffMs < 0 ? Math.max(1, Math.floor(-itemDiffMs / DAY_MS)) : 0);

        const explicitBase = tgPkg?.baselineDate || tgPkg?.baseline_date || clientTariff?.baselineDate || clientTariff?.baseline_date;
        const baselineDate = String(explicitBase || tgPkg?.paidAt || enrolledBaseStr).slice(0, 10);
        const usedCount = conductedSlots.filter((cs: any) =>
          (!cs?.subject ? activeSubjsCount === 1 : String(cs.subject) === subj) &&
          String(cs?.date || '') >= baselineDate,
        ).length;

        const packSize = bMode === 'days'
          ? 0
          : (bMode === 'days_and_calls'
            ? Math.max(1, callsPm || 2)
            : (isAnnual
              ? Math.max(0, Number(tgPkg?.lessonsPerPackage ?? clientTariff?.lessonsPerPackage ?? subItem?.lessonsPerPackage ?? 0) || 0)
              : Number(tgPkg?.lessonsPerPackage ?? clientTariff?.lessonsPerPackage ?? subItem?.lessonsPerPackage ?? tgPkg?.totalLessons ?? ((subItem?.lessonsPerWeek ?? sub?.lessonsPerWeek ?? 1) * 4)) || 4));

        const totalLessons = bMode === 'lessons'
          ? (isAnnual && packSize === 0 ? 0 : Number(tgPkg?.totalLessons ?? packSize))
          : (bMode === 'days_and_calls' ? Number(tgPkg?.totalCalls ?? tgPkg?.totalLessons ?? packSize) : 0);
        const manualAdj = Number(tgPkg?.manualAdjustments ?? 0);
        const isDateOnlyAnnual = isAnnual && packSize === 0;
        const rawBalance = isDateOnlyAnnual
          ? (itemDiffMs >= 0 ? itemDaysLeft : -Math.max(1, Math.floor(-itemDiffMs / DAY_MS)))
          : (bMode === 'lessons'
            ? (totalLessons + manualAdj - usedCount)
            : (itemDiffMs >= 0 ? itemDaysLeft : -itemOverdueDays));
        const remainingLessons = bMode === 'lessons' ? Math.max(0, rawBalance) : 0;
        const debtLessons = (bMode === 'lessons' && !isDateOnlyAnnual) ? Math.max(0, -rawBalance) : 0;
        const totalCalls = bMode === 'days_and_calls' ? Number(tgPkg?.totalCalls ?? tgPkg?.totalLessons ?? (callsPm || 2)) : 0;
        const callsRemaining = bMode === 'days_and_calls' ? (totalCalls + manualAdj - usedCount) : 0;
        const itemPrice = Number(clientTariff?.priceRub ?? tgPkg?.customPrice ?? sub?.lastAmountRub ?? 0);
        const unitPrice = (bMode === 'lessons' && itemPrice > 0 && packSize > 0) ? itemPrice / packSize : 0;
        const debtRub = itemPaused
          ? 0
          : ((bMode === 'lessons' && !isDateOnlyAnnual)
            ? Math.round(debtLessons * unitPrice)
            : (itemOverdueDays > 0 ? Math.round(itemPrice) : 0));
        const isDebt = !itemPaused && (
          isDateOnlyAnnual
            ? itemOverdueDays > 0
            : (bMode === 'lessons' ? (rawBalance < 0 || (isAnnual && itemOverdueDays > 0)) : (itemOverdueDays > 0 || callsRemaining < 0))
        );
        const isWarning = !itemPaused && (
          isDateOnlyAnnual
            ? (itemDaysLeft > 0 && itemDaysLeft <= 14)
            : (bMode === 'lessons'
              ? (rawBalance === 1 || (isAnnual && itemDaysLeft > 0 && itemDaysLeft <= 14))
              : ((itemDaysLeft > 0 && itemDaysLeft <= 3) || (bMode === 'days_and_calls' && itemDaysLeft > 0 && callsRemaining === 1)))
        );
        const isExhausted = !itemPaused && (
          isDateOnlyAnnual
            ? itemDaysLeft <= 0
            : (bMode === 'lessons'
              ? (rawBalance <= 0 || (isAnnual && itemDaysLeft <= 0))
              : (itemDaysLeft <= 0 || (bMode === 'days_and_calls' && callsRemaining <= 0)))
        );

        return {
          subject: subj,
          paidInfo: {
            tariffId: effTariffId,
            tariffName: effTariffName,
            billingMode: bMode,
            billingStatus: itemStatus,
            isAnnual,
            baselineDate,
            scheduleLabel,
            paidAt: itemPaidAt.toISOString(),
            expiresAt: itemExpiresAt.toISOString(),
            daysLeft: itemDaysLeft,
            overdueDays: itemOverdueDays,
            callsPerMonth: callsPm,
            totalCalls,
            callsRemaining,
            lessonsTotal: bMode === 'lessons' && !isDateOnlyAnnual ? packSize : null,
            lessonsPerPackage: packSize,
            usedLessons: usedCount,
            remainingLessons,
            rawBalance,
            debtLessons,
            debtRub,
            needsTariffReview: Boolean(tgPkg?.needsTariffReview || clientTariff?.needsTariffReview),
            isDebt,
            isWarning,
            isExhausted,
            isEstimated: !subItem?.paidAt && !tgPkg?.paidAt,
          },
          platformInfo: {
            isCourseOpen: Boolean(openCourse),
            courseId: openCourse?._id ?? null,
            courseTitle: openCourse?.title ?? null,
            teacherName,
          },
        };
      });

    const summaryTariffId = (sub?.tariffId || (subjectComparisons[0]?.paidInfo.tariffId ?? 'group')) as TariffId;
    const summaryTariffName = sub?.tariffName || TARIFF_META[summaryTariffId]?.name || 'Полный доступ';
    const summaryMode = (sub?.billingMode || subjectComparisons[0]?.paidInfo.billingMode || (summaryTariffId === 'self' ? ((sub?.callsPerMonth ?? 2) <= 0 ? 'days' : 'days_and_calls') : 'lessons')) as 'lessons' | 'days' | 'days_and_calls';
    const summaryIsAnnual = Boolean(sub?.isAnnual || subjectComparisons.some((c) => c.paidInfo.isAnnual));
    const summaryRemaining = subjectComparisons.reduce((acc, c) => acc + (c.paidInfo.remainingLessons || 0), 0);
    const summaryLessonsPerPackage = subjectComparisons.reduce((acc, c) => acc + (c.paidInfo.lessonsPerPackage || 0), 0);
    const summaryDebtLessons = clientBillingStatus === 'paused' ? 0 : subjectComparisons.reduce((acc, c) => acc + (c.paidInfo.debtLessons || 0), 0);
    const summaryDebtRub = clientBillingStatus === 'paused' ? 0 : subjectComparisons.reduce((acc, c) => acc + (c.paidInfo.debtRub || 0), 0);
    const summaryCallsTotal = subjectComparisons.reduce((acc, c) => acc + (c.paidInfo.totalCalls || 0), 0);
    const summaryCallsRemaining = subjectComparisons.reduce((acc, c) => acc + (c.paidInfo.callsRemaining || 0), 0);
    const summaryRawBalance = summaryMode === 'lessons' && !summaryIsAnnual
      ? (subjectComparisons.length ? Math.min(...subjectComparisons.map((c) => c.paidInfo.rawBalance)) : 0)
      : (diffMs >= 0 ? daysLeft : -(clientBillingStatus === 'paused' ? 0 : overdueDays));

    return {
      isDemo,
      terminalMode: this.isDemoTerminal() ? 'DEMO' : 'PRODUCTION',
      summary: {
        tariffId: summaryTariffId,
        tariffName: summaryTariffName,
        billingMode: summaryMode,
        billingStatus: clientBillingStatus,
        billingExcluded,
        isAnnual: summaryIsAnnual,
        lessonsPerPackage: summaryLessonsPerPackage,
        period: sub?.period ?? (summaryIsAnnual ? 'year' : 'month'),
        lessonsPerWeek: sub?.lessonsPerWeek ?? 1,
        durationMinutes: sub?.durationMinutes ?? 60,
        callsPerMonth: sub?.callsPerMonth ?? 2,
        totalCalls: summaryCallsTotal,
        callsRemaining: summaryCallsRemaining,
        remainingLessons: summaryRemaining,
        rawBalance: summaryRawBalance,
        debtLessons: summaryDebtLessons,
        debtRub: summaryDebtRub,
        hasDebt: clientBillingStatus === 'paused' ? false : subjectComparisons.some((c) => c.paidInfo.isDebt),
        needsTariffReview: subjectComparisons.some((c) => c.paidInfo.needsTariffReview),
        paidAt: paidAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
        daysLeft,
        overdueDays: clientBillingStatus === 'paused' ? 0 : overdueDays,
        totalDays,
        lastAmountRub: sub?.lastAmountRub ?? 0,
        lastOrderId: sub?.lastOrderId ?? null,
        isEstimated,
        subjects: subjectComparisons.map((c) => c.subject),
      },
      subjectComparisons,
      paymentsHistory: payments.map((p) => ({
        orderId: p.orderId,
        paymentId: p.paymentId,
        tariffName: p.tariffName,
        subjects: p.subjects,
        amountRub: p.amountRub,
        status: p.status,
        fulfilled: p.fulfilled,
        pan: p.pan,
        paidAt: p.paidAt ? new Date(p.paidAt).toISOString() : null,
        createdAt: p.createdAt ? new Date(p.createdAt).toISOString() : null,
      })),
    };
  }

  private async notifyNewPayment(
    user: UserDocument,
    orderId: string,
    tariffName: string,
    subjects: Subject[],
    amountRub: number,
    paymentUrl: string,
  ) {
    const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const text = [
      `🛒 <b>НОВЫЙ СЧЁТ НА ОПЛАТУ (Т-БАНК${this.isDemoTerminal() ? ' DEMO' : ''})</b>`,
      '',
      `<b>Заказ:</b> <code>#${esc(orderId)}</code>`,
      `<b>Ученик:</b> ${esc(user.fullName)} (${esc(user.email)})`,
      `<b>Телефон:</b> ${esc(user.phone || '—')}`,
      `<b>Тариф:</b> ${esc(tariffName)}`,
      `<b>Предметы:</b> ${esc(subjects.join(', '))}`,
      `<b>Сумма:</b> <b>${amountRub.toLocaleString('ru-RU')} ₽</b>`,
      `<b>Ссылка:</b> ${esc(paymentUrl)}`,
    ].join('\n');
    await this.leadsService.notifyManagers(text);
  }

  private async notifyPaymentConfirmed(user: UserDocument, payment: PaymentDocument, expiresAt: Date) {
    const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const expStr = expiresAt.toLocaleDateString('ru-RU');
    const text = [
      `💰 <b>ОПЛАТА НА ПЛАТФОРМЕ ПОЛУЧЕНА!${payment.isDemoTerminal ? ' (DEMO)' : ''}</b>`,
      '',
      `<b>Заказ:</b> <code>#${esc(payment.orderId)}</code>`,
      `<b>PaymentId:</b> <code>${esc(payment.paymentId || '—')}</code>`,
      `<b>Ученик:</b> ${esc(user.fullName)} (${esc(user.email)})`,
      `<b>Тариф:</b> ${esc(payment.tariffName)}`,
      `<b>Предметы:</b> ${esc(payment.subjects.join(', '))}`,
      `<b>Сумма:</b> <b>${payment.amountRub.toLocaleString('ru-RU')} ₽</b>`,
      `<b>Доступ открыт до:</b> ${expStr}`,
      '',
      '✅ <i>Полный доступ к курсам открыт автоматически.</i>',
    ].join('\n');
    await this.leadsService.notifyManagers(text);
  }
}
