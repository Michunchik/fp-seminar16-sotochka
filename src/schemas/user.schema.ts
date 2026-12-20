import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import { Subject } from './subject.enum';

export enum UserRole {
  ADMIN = 'admin',
  TEACHER = 'teacher',
  STUDENT = 'student',
}

export enum ExamType {
  EGE = 'EGE',
  OGE = 'OGE',
}

@Schema({ _id: false })
export class StudentSubscriptionItem {
  @Prop({ type: String, enum: Subject, required: true })
  subject: Subject;

  @Prop({ type: String, required: true })
  tariffId: string;

  @Prop({ type: String, required: true })
  tariffName: string;

  @Prop({ type: Number, default: 1 })
  lessonsPerWeek: number;

  @Prop({ type: Number, default: 60 })
  durationMinutes: number;

  @Prop({ type: Number, default: 2 })
  callsPerMonth: number;

  @Prop({ type: String, enum: ['lessons', 'days', 'days_and_calls'], required: false })
  billingMode?: 'lessons' | 'days' | 'days_and_calls';

  @Prop({ type: Number, required: false })
  periodDays?: number;

  @Prop({ type: Number, required: false })
  totalCalls?: number;

  @Prop({ type: Number, required: false })
  lessonsPerPackage?: number;

  @Prop({ type: Boolean, required: false })
  needsTariffReview?: boolean;

  @Prop({ type: Date, default: null })
  paidAt: Date | null;

  @Prop({ type: Date, default: null })
  expiresAt: Date | null;
}
export const StudentSubscriptionItemSchema = SchemaFactory.createForClass(StudentSubscriptionItem);

@Schema({ _id: false })
export class StudentSubscription {
  @Prop({ type: String, default: null })
  tariffId: string | null;

  @Prop({ type: String, default: null })
  tariffName: string | null;

  @Prop({ type: String, enum: ['month', 'year'], default: 'month' })
  period: 'month' | 'year';

  @Prop({ type: Number, default: 1 })
  lessonsPerWeek: number;

  @Prop({ type: Number, default: 60 })
  durationMinutes: number;

  @Prop({ type: Number, default: 2 })
  callsPerMonth: number;

  @Prop({ type: String, enum: ['lessons', 'days', 'days_and_calls'], required: false })
  billingMode?: 'lessons' | 'days' | 'days_and_calls';

  @Prop({ type: Number, required: false })
  periodDays?: number;

  @Prop({ type: Number, required: false })
  totalCalls?: number;

  @Prop({ type: Number, required: false })
  lessonsPerPackage?: number;

  @Prop({ type: Boolean, required: false })
  needsTariffReview?: boolean;

  @Prop({ type: Date, default: null })
  paidAt: Date | null;

  @Prop({ type: Date, default: null })
  expiresAt: Date | null;

  @Prop({ type: Number, default: 0 })
  lastAmountRub: number;

  @Prop({ type: String, default: null })
  lastOrderId: string | null;

  @Prop({ type: [StudentSubscriptionItemSchema], default: [] })
  items: StudentSubscriptionItem[];
}
export const StudentSubscriptionSchema = SchemaFactory.createForClass(StudentSubscription);

@Schema({ _id: false })
export class StudentProfile {
  @Prop({ type: String, enum: ExamType, required: true })
  examType: ExamType;

  @Prop({ type: Number, required: true })
  gradeLevel: number;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  parentId: Types.ObjectId | null;

  /**
   * Демо-аккаунт: зарегистрировался по ссылке демо-доступа, полного доступа
   * ко всем курсам нет. Видны только курсы из demoCourseIds (до 4, выбирает
   * сам при первом входе), и внутри каждого — только первая тема верхнего
   * уровня (см. ContentAccessService.demoTopicScope).
   * Демо-доступ автоматически истекает через 3 дня (demoExpiresAt).
   */
  @Prop({ type: Boolean, default: false })
  isDemo: boolean;

  /** Дата истечения демо-доступа. null = бессрочный (для обратной совместимости со старыми аккаунтами) */
  @Prop({ type: Date, default: null })
  demoExpiresAt: Date | null;

  @Prop({ type: [Types.ObjectId], ref: 'Course', default: [] })
  demoCourseIds: Types.ObjectId[];

  /** Как ученик просил с ним связаться — выбирает при регистрации. */
  @Prop({ type: String, enum: ['telegram', 'whatsapp', 'phone'], default: null })
  contactMethod: 'telegram' | 'whatsapp' | 'phone' | null;

  /**
   * Статус лида в воронке продаж: demo — только зарегистрировался,
   * requested — нажал «Продолжить», in_progress — менеджер в работе,
   * paid — оплатил, lost — отказ.
   */
  @Prop({ type: String, enum: ['demo', 'requested', 'in_progress', 'paid', 'lost'], default: 'demo' })
  leadStatus: 'demo' | 'requested' | 'in_progress' | 'paid' | 'lost';

  /** Заметка менеджера по лиду. */
  @Prop({ type: String, default: '' })
  leadNote: string;

  /** Короткий код заявки: по нему менеджер узнаёт, кто пишет в Telegram. */
  @Prop({ type: String, default: null })
  leadCode: string | null;

  /**
   * Алерт менеджерам о демо-регистрации ещё не отправлен: ждём, пока ученик
   * выберет демо-курсы, чтобы в уведомлении были предметы
   * (см. common/crm-demo-alert.ts). Снимается при отправке.
   */
  @Prop({ type: Boolean, default: false })
  crmDemoAlertPending: boolean;

  /** Какие напоминания о конце демо уже отправлены (чтобы не слать дважды). */
  @Prop({ type: [String], default: [] })
  demoReminders: string[];

  /** Когда ученик в первый раз нажал «Продолжить». */
  @Prop({ type: Date, default: null })
  continueRequestedAt: Date | null;

  /** Предметы, которые ученик отметил на регистрации — не право доступа, а сигнал для рекомендаций */
  @Prop({ type: [String], enum: Subject, default: [] })
  interestedSubjects: Subject[];

  /**
   * Курсы, которые администратор явно открыл демо-ученику целиком — снимает
   * ограничение в две темы (см. ContentAccessService.demoScopeIfNeeded) для
   * конкретного курса, не трогая demo-статус остального аккаунта. Так можно
   * выдать полный доступ по одному предмету, оставив ученика демо во всех
   * остальных — булев isDemo один на весь аккаунт этого не позволяет.
   */
  @Prop({ type: [Types.ObjectId], ref: 'Course', default: [] })
  fullAccessCourseIds: Types.ObjectId[];

  /**
   * Платный ученик «по предметам»: isDemo=false, но видны ТОЛЬКО курсы из
   * fullAccessCourseIds, и целиком (без демо-охвата и срока). false/отсутствует
   * (все старые аккаунты) — полный доступ ко всем опубликованным курсам.
   * Имеет смысл только при isDemo=false; для демо игнорируется.
   */
  @Prop({ type: Boolean, default: false })
  restrictToCourses: boolean;

  /**
   * Учителя, к которым администратор напрямую прикрепил ученика — источник
   * получателей для выдачи ДЗ (см. HomeworkController). Не группа: у ученика
   * уже есть свой examType/gradeLevel выше, а предмет виден по тому, к какому
   * курсу открыт доступ, — заводить для этого ещё и общую сущность-группу
   * с одним предметом на всех не нужно. Один ученик может быть закреплён за
   * несколькими учителями (разные предметы у разных учителей).
   */
  @Prop({ type: [Types.ObjectId], ref: 'User', default: [] })
  teacherIds: Types.ObjectId[];

  @Prop({ type: StudentSubscriptionSchema, default: null })
  subscription?: StudentSubscription | null;
}
export const StudentProfileSchema = SchemaFactory.createForClass(StudentProfile);

/**
 * Предметы, которые учитель имеет право наполнять. Пустой список означает,
 * что учитель заведён, но доступа к редактированию контента у него нет —
 * это осознанное состояние по умолчанию, а не ошибка: предметы назначает
 * администратор.
 */
@Schema({ _id: false })
export class TeacherProfile {
  @Prop({ type: [String], enum: Subject, default: [] })
  subjects: Subject[];
}
export const TeacherProfileSchema = SchemaFactory.createForClass(TeacherProfile);

export type UserDocument = User & Document;

@Schema({ timestamps: { createdAt: true, updatedAt: true } })
export class User {
  @Prop({ type: String, required: true, unique: true, lowercase: true, trim: true })
  email: string;

  @Prop({ type: String, required: true, select: false })
  passwordHash: string;

  @Prop({ type: String, enum: UserRole, required: true, index: true })
  role: UserRole;

  @Prop({ type: String, required: true, trim: true })
  fullName: string;

  @Prop({ type: String, default: null })
  phone: string | null;

  @Prop({ type: Boolean, default: true })
  isActive: boolean;

  /**
   * Защита от подбора пароля. Считаем по учётной записи, а не только по адресу
   * запроса: подбор с ботнета приходит с сотни разных IP, и лимит по IP его
   * не замечает.
   *
   * `failedLoginAttempts` — неудачи подряд с последнего успешного входа.
   * `lockoutLevel` — сколько раз учётку уже запирали; от него растёт пауза,
   * иначе подбор просто ждёт полминуты и продолжает с той же скоростью.
   * Оба поля скрыты от выдачи: админской таблице они не нужны, а знать,
   * что по чужой учётке идёт подбор, посторонним незачем.
   */
  @Prop({ type: Number, default: 0, select: false })
  failedLoginAttempts: number;

  @Prop({ type: Date, default: null, select: false })
  lockedUntil: Date | null;

  @Prop({ type: Number, default: 0, select: false })
  lockoutLevel: number;

  // Заполняется только для role === STUDENT. Не выносим в отдельную коллекцию —
  // это 1:1 расширение профиля, всегда читается вместе с пользователем.
  @Prop({ type: StudentProfileSchema, default: null })
  studentProfile: StudentProfile | null;

  // Заполняется только для role === TEACHER.
  @Prop({ type: TeacherProfileSchema, default: null })
  teacherProfile: TeacherProfile | null;

  createdAt: Date;
  updatedAt: Date;
}

export const UserSchema = SchemaFactory.createForClass(User);

// role уже проиндексирован через @Prop({ index: true }) выше — второй
// UserSchema.index({ role: 1 }) здесь был бы дублирующимся определением.
UserSchema.index({ 'studentProfile.parentId': 1 });
UserSchema.index({ 'studentProfile.teacherIds': 1 });
