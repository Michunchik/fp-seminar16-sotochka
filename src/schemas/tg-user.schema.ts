import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type TgUserDocument = TgUser & Document;

@Schema({ _id: false })
export class TgLink {
  @Prop({ type: String, required: true })
  subject: string;

  @Prop({ type: Types.ObjectId, required: true })
  teacherId: Types.ObjectId;
}
export const TgLinkSchema = SchemaFactory.createForClass(TgLink);

/**
 * Человек в мини-приложении Telegram. База у нас общая, поэтому платформа
 * читает ту же коллекцию, которую ведёт мини-приложение, — не копию.
 *
 * Своих `users` мини-приложение не заводит: здесь человек приходит из
 * Telegram без почты, а на платформе заводится почтой и паролем. Две разные
 * сущности, связанные через telegramlinks.
 *
 * Схема описана только в той части, которая нужна платформе для чтения.
 * Хозяин записи — мини-приложение, оно же отвечает за полноту полей.
 */
@Schema({ collection: 'tgusers', timestamps: false })
export class TgUser {
  @Prop({ type: String, required: true })
  telegramId: string;

  @Prop({ type: String })
  firstName: string;

  @Prop({ type: String })
  lastName: string;

  @Prop({ type: String })
  username: string;

  @Prop({ type: String, default: '' })
  fullName: string;

  @Prop({ type: String })
  patronymic?: string;

  /** Имя из профиля Telegram — метаданные, не ФИО. */
  @Prop({ type: String })
  tgFirstName?: string;

  @Prop({ type: String })
  tgLastName?: string;

  @Prop({ type: String })
  tgDisplayName?: string;

  /** Откуда взято ФИО: 'manual' (CRM/Дневник) | 'platform' | пусто. */
  @Prop({ type: String })
  fioSource?: string;

  /** ФИО вручную исправлено сотрудником — Платформа его не перезаписывает. */
  @Prop({ type: Boolean })
  fioManual?: boolean;

  @Prop({ type: String, default: 'student' })
  role: 'student' | 'teacher' | 'manager' | 'admin' | 'superadmin';

  @Prop({ type: [String], default: [] })
  subjects: string[];

  @Prop({ type: [TgLinkSchema], default: [] })
  links: TgLink[];

  // Ставки и реквизиты выплаты ведёт мини-приложение; здесь — только чтение.
  @Prop({ type: Object })
  rates?: Record<string, number>;

  @Prop({ type: String })
  payoutPhone?: string;

  @Prop({ type: String })
  payoutBank?: string;
}

export const TgUserSchema = SchemaFactory.createForClass(TgUser);
