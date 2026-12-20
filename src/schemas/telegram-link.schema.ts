import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import { UserRole } from './user.schema';

export type TelegramLinkDocument = TelegramLink & Document;

/**
 * Соответствие человека на платформе человеку в Telegram.
 *
 * Общего идентификатора у систем нет и быть не может: в мини-приложение
 * человек приходит из Telegram без почты, а на платформу регистрируется
 * почтой без Telegram. Сопоставляет их администратор руками — это
 * осознанный выбор в пользу точности: ошибка автосопоставления по имени
 * показала бы ученику чужое расписание.
 */
@Schema({ timestamps: true, collection: 'telegramlinks' })
export class TelegramLink {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, unique: true })
  platformUserId: Types.ObjectId;

  // _id пользователя в базе мини-приложения — по нему приходят занятия.
  @Prop({ type: String, required: true, unique: true, trim: true })
  telegramUserId: string;

  // Собственно Telegram ID. Хранится для показа администратору: по нему
  // человека можно опознать, если имена в системах записаны по-разному.
  @Prop({ type: String, default: null })
  telegramId: string | null;

  // Имя из мини-приложения на момент привязки — чтобы список привязок
  // читался, даже когда мини-приложение недоступно.
  @Prop({ type: String, default: '' })
  telegramName: string;

  @Prop({ type: String, enum: UserRole, required: true, index: true })
  role: UserRole;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  linkedBy: Types.ObjectId | null;

  createdAt: Date;
  updatedAt: Date;
}

export const TelegramLinkSchema = SchemaFactory.createForClass(TelegramLink);
