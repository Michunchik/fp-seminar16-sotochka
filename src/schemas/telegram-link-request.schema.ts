import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type TelegramLinkRequestDocument = TelegramLinkRequest & Document;

export enum LinkRequestStatus {
  PENDING = 'pending',
  APPROVED = 'approved',
  REJECTED = 'rejected',
}

/**
 * Заявка на привязку своего аккаунта к Telegram.
 *
 * Человек называет свой ник в профиле сам — это дешевле, чем разыскивать
 * каждого и сверять руками. Но названный ник ничего не доказывает: за
 * привязкой стоит расписание и оценки, в том числе несовершеннолетних, и
 * тот, кто знает чужой ник, получил бы к ним доступ. Поэтому заявка и
 * привязка — разные вещи: заявка лежит здесь и прав не даёт, привязка
 * появляется в telegramlinks только после подтверждения.
 *
 * Отдельная коллекция, а не поле `status` на самой привязке: в telegramlinks
 * действует правило «запись есть — доступ есть», на нём держится вся
 * проверка прав. Заведи там непадтверждённые записи — и каждое место,
 * читающее привязки, обязано помнить про статус; забудут в одном — дыра.
 */
@Schema({ timestamps: true, collection: 'telegramlinkrequests' })
export class TelegramLinkRequest {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  platformUserId: Types.ObjectId;

  /** Ник как его ввёл человек, уже без «@» и в нижнем регистре. */
  @Prop({ type: String, required: true, trim: true, lowercase: true })
  username: string;

  /** _id в базе мини-приложения, найденный по нику на момент заявки. */
  @Prop({ type: String, required: true })
  telegramUserId: string;

  @Prop({ type: String, default: '' })
  telegramName: string;

  @Prop({ type: String, enum: LinkRequestStatus, default: LinkRequestStatus.PENDING, index: true })
  status: LinkRequestStatus;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  resolvedBy: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  resolvedAt: Date | null;

  createdAt: Date;
  updatedAt: Date;
}

export const TelegramLinkRequestSchema = SchemaFactory.createForClass(TelegramLinkRequest);

// Больше одной висящей заявки на человека не нужно: вторая означала бы, что
// первую забыли отозвать, а администратор увидел бы две строки про одного.
TelegramLinkRequestSchema.index(
  { platformUserId: 1 },
  { unique: true, partialFilterExpression: { status: LinkRequestStatus.PENDING } },
);
