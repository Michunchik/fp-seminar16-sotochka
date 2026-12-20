import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export enum NotificationType {
  HOMEWORK_ASSIGNED = 'homework_assigned',
  HOMEWORK_SUBMITTED = 'homework_submitted',
  HOMEWORK_GRADED = 'homework_graded',
  CHAT_MESSAGE = 'chat_message',
  DIARY_HOMEWORK = 'diary_homework',
  LESSON_CHANGED = 'lesson_changed',
  TELEGRAM_LINKED = 'telegram_linked',
  /** Позвали на интерактивную доску (создали, добавили, «зовёт на урок»). */
  BOARD_INVITE = 'board_invite',
  SYSTEM = 'system',
}

/** Сколько живёт уведомление: старше — уже не новость, и база не пухнет. */
export const NOTIFICATION_TTL_DAYS = 90;

/**
 * Уведомление в колокольчик. Создают сервисы по ходу событий (ДЗ, чат,
 * привязка Telegram), ничего в интерфейсе не выдумывается на лету.
 *
 * Пути вида ObjectId объявлены через MongooseSchema.Types.ObjectId, а не
 * Types.ObjectId из mongoose: в связке nestjs/mongoose 10 + mongoose 8 второй
 * резолвится в Mixed и запросы по строке не находят документов (см.
 * common/ref-match.ts). Здесь запись и чтение работают с настоящим ObjectId.
 */
@Schema({ collection: 'notifications' })
export class Notification {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  userId: Types.ObjectId;

  @Prop({ type: String, enum: NotificationType, required: true })
  type: NotificationType;

  @Prop({ type: String, required: true, maxlength: 160 })
  title: string;

  @Prop({ type: String, default: '', maxlength: 400 })
  body: string;

  /** Куда ведёт клик — относительный путь внутри платформы. */
  @Prop({ type: String, default: null })
  link: string | null;

  /**
   * Ключ склейки: пока предыдущее уведомление с тем же ключом не прочитано,
   * новое событие не создаёт вторую строку, а обновляет первую и увеличивает
   * count. Так десять сообщений в чате — это одна строка «10 новых сообщений».
   */
  @Prop({ type: String, default: null })
  groupKey: string | null;

  @Prop({ type: Number, default: 1 })
  count: number;

  /** Время события: по нему сортируется список и истекает TTL. */
  @Prop({ type: Date, default: () => new Date() })
  at: Date;

  @Prop({ type: Date, default: null })
  readAt: Date | null;
}

export type NotificationDocument = Notification & Document;
export const NotificationSchema = SchemaFactory.createForClass(Notification);

NotificationSchema.index({ userId: 1, at: -1 });
NotificationSchema.index({ userId: 1, readAt: 1 });
NotificationSchema.index({ userId: 1, groupKey: 1, readAt: 1 });
NotificationSchema.index({ at: 1 }, { expireAfterSeconds: NOTIFICATION_TTL_DAYS * 24 * 3600 });
