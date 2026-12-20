import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export const SLOT_STATUSES = ['free', 'busy', 'lesson'] as const;
export type SlotStatus = (typeof SLOT_STATUSES)[number];

export type TgScheduleTemplateDocument = TgScheduleTemplate & Document;
export type TgScheduleDocument = TgSchedule & Document;

/**
 * Шаблон времени: «понедельник, 10:00–11:00, начиная с такой-то даты».
 * Действует бесконечно вперёд, поэтому в базе лежит одна запись на всё
 * повторение, а не сотни строк по неделям.
 *
 * Дублируется только ВРЕМЯ. Статус, ученик и предмет живут в исключениях
 * и задаются отдельно на каждую неделю.
 *
 * Коллекция общая с мини-приложением: обе системы пишут сюда, копий нет.
 * Поэтому и форма записи в точности повторяет тамошнюю — расхождение в
 * одном поле означало бы, что окно, созданное здесь, там не откроется.
 */
@Schema({ collection: 'scheduletemplates', timestamps: false })
export class TgScheduleTemplate {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  teacherId: Types.ObjectId;

  // 0 — понедельник … 6 — воскресенье
  @Prop({ type: Number, required: true, min: 0, max: 6 })
  weekday: number;

  @Prop({ type: String, required: true })
  startTime: string;

  @Prop({ type: String, required: true })
  endTime: string;

  @Prop({ type: String, required: true })
  startDate: string;

  // null — бесконечно. Перенос «на все будущие» закрывает старый шаблон
  // этой датой и заводит новый, чтобы прошлые недели не переписывались.
  @Prop({ type: String, default: null })
  endDate: string | null;

  @Prop({ type: Date, default: Date.now })
  createdAt: Date;
}

export const TgScheduleTemplateSchema = SchemaFactory.createForClass(TgScheduleTemplate);
TgScheduleTemplateSchema.index({ teacherId: 1, weekday: 1, startDate: 1 });

/**
 * Исключение на конкретную дату — либо переопределение шаблона, либо разовое
 * окно, если templateId пуст.
 *
 * Запись создаётся лениво: пока преподаватель ничего не менял, неделя
 * разворачивается из шаблонов и в базе не лежит.
 */
@Schema({ collection: 'schedules', timestamps: false })
export class TgSchedule {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  teacherId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, default: null })
  templateId: Types.ObjectId | null;

  // Дата строкой: часовые пояса на границе суток сдвигают занятие на день.
  @Prop({ type: String, required: true })
  date: string;

  @Prop({ type: String, required: true })
  startTime: string;

  @Prop({ type: String, required: true })
  endTime: string;

  @Prop({ type: String, default: 'free' })
  status: SlotStatus;

  @Prop({ type: Types.ObjectId, default: null })
  studentId: Types.ObjectId | null;

  @Prop({ type: String, default: '' })
  studentName?: string;

  @Prop({ type: String, default: null })
  subject: string | null;

  @Prop({ type: String, default: '' })
  topic: string;

  @Prop({ type: String, default: '' })
  comment: string;

  @Prop({
    type: { text: { type: String, default: '' }, updatedAt: { type: Date, default: null } },
    default: () => ({ text: '', updatedAt: null }),
    _id: false,
  })
  homework: { text: string; updatedAt: Date | null };

  // Окно убрано именно на этой неделе, шаблон при этом цел.
  @Prop({ type: Boolean, default: false })
  deleted: boolean;

  // ---- Ведомость. Поля пишет мини-приложение (экран «Зарплата»); здесь они
  // описаны для чтения и намеренно без значений по умолчанию, чтобы окна,
  // созданные с платформы, не обзаводились ими раньше времени.
  @Prop({ type: String })
  format?: string;

  @Prop({ type: String })
  lessonStatus?: string;

  @Prop({ type: Number })
  durationMinutes?: number;

  @Prop({ type: String })
  payrollComment?: string;

  @Prop({ type: Boolean })
  isPaid?: boolean;

  @Prop({ type: Date })
  paidAt?: Date | null;

  @Prop({ type: [{ type: Types.ObjectId, ref: 'User' }], default: [] })
  studentIds?: Types.ObjectId[];

  @Prop({ type: Number })
  rateApplied?: number;

  @Prop({ type: Number })
  payoutAmount?: number;

  @Prop({ type: Number })
  bonusApplied?: number;

  @Prop({ type: String })
  activityId?: string;

  @Prop({ type: String })
  activityName?: string;

  @Prop({ type: Number })
  quantity?: number;

  @Prop({ type: Date, default: Date.now })
  createdAt: Date;
}

export const TgScheduleSchema = SchemaFactory.createForClass(TgSchedule);
TgScheduleSchema.index({ teacherId: 1, date: 1 });
TgScheduleSchema.index({ studentId: 1, date: 1 });
TgScheduleSchema.index({ studentIds: 1, date: 1 });
