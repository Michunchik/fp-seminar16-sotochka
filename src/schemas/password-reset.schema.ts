import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type PasswordResetDocument = PasswordReset & Document;

/**
 * Одноразовая ссылка восстановления пароля.
 *
 * В базе лежит только SHA-256 от токена. Сам токен существует единственный
 * раз — в письме: утечка дампа базы не должна давать возможность войти в
 * чужие учётные записи, а хранить в открытом виде то, что равносильно
 * паролю, — это ровно оно.
 *
 * Отдельная коллекция, а не поля на пользователе: у записи свой срок жизни,
 * и Mongo убирает просроченные сама по TTL-индексу.
 */
@Schema({ timestamps: { createdAt: true, updatedAt: false }, collection: 'passwordresets' })
export class PasswordReset {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  userId: Types.ObjectId;

  @Prop({ type: String, required: true, index: true })
  tokenHash: string;

  @Prop({ type: Date, required: true })
  expiresAt: Date;

  /** Проставляется при использовании — повторно по той же ссылке не пустит. */
  @Prop({ type: Date, default: null })
  usedAt: Date | null;

  createdAt: Date;
}

export const PasswordResetSchema = SchemaFactory.createForClass(PasswordReset);

// Просроченные записи Mongo удаляет сама: отдельная чистка на нашей стороне
// была бы ещё одним фоновым заданием, которое некому чинить, если оно встанет.
PasswordResetSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
