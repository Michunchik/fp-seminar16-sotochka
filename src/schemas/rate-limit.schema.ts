import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type RateLimitDocument = RateLimit & Document;

/**
 * Счётчик обращений с одного адреса — хранилище лимитов частоты.
 *
 * Лежит в базе, а не в памяти процесса, по одной причине: память умирает
 * вместе с контейнером. Каждый деплой обнулял все счётчики и выдавал всем,
 * включая перебор паролей, свежий запас попыток; при нескольких деплоях
 * подряд лимит переставал что-либо ограничивать. Заодно счётчик становится
 * общим, если контейнеров API когда-нибудь станет больше одного.
 *
 * `_id` — готовый ключ вида «имя-ограничителя:контроллер-метод-адрес»,
 * который собирает сам ThrottlerGuard.
 */
@Schema({ collection: 'ratelimits', timestamps: false, _id: false })
export class RateLimit {
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ type: Number, default: 0 })
  hits: number;

  /** Конец текущего окна подсчёта. */
  @Prop({ type: Date, default: null })
  expiresAt: Date | null;

  /** До какого момента обращения отклоняются. */
  @Prop({ type: Date, default: null })
  blockedUntil: Date | null;

  /** Позднейшая из двух дат — по ней Mongo убирает запись сама. */
  @Prop({ type: Date, default: null })
  cleanupAt: Date | null;
}

export const RateLimitSchema = SchemaFactory.createForClass(RateLimit);

// Отдельная чистка была бы ещё одним фоновым заданием, которое некому
// чинить, если оно встанет.
RateLimitSchema.index({ cleanupAt: 1 }, { expireAfterSeconds: 0 });
