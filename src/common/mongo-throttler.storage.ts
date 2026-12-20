import { Logger } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface';
import { Model } from 'mongoose';
import { RateLimitDocument } from '../schemas/rate-limit.schema';

/**
 * Хранилище лимитов частоты в MongoDB вместо памяти процесса.
 *
 * Штатное хранилище держит счётчики в Map, и они исчезают вместе с
 * контейнером: каждый деплой раздавал всем свежий запас попыток, а при
 * нескольких выкладках подряд лимит переставал ограничивать что-либо.
 *
 * Весь подсчёт делает один запрос конвейером обновления — он выполняется
 * атомарно на стороне базы. Читать документ, считать в Node и писать
 * обратно нельзя: два одновременных входа прочитали бы одно и то же
 * значение и записали бы одну и ту же единицу вместо двойки, а перебор
 * паролей идёт как раз параллельными запросами.
 */
export class MongoThrottlerStorage implements ThrottlerStorage {
  private readonly logger = new Logger(MongoThrottlerStorage.name);

  constructor(private readonly model: Model<RateLimitDocument>) {}

  /**
   * Состояние счётчика без начисления обращения.
   *
   * Нужно там, где проверка не должна сама считаться попыткой: вход сперва
   * смотрит, не наказан ли адрес, и только потом решает, был ли промах.
   */
  async peek(key: string, throttlerName = 'loginfail'): Promise<{ isBlocked: boolean; timeToBlockExpire: number }> {
    try {
      const doc = await this.model.findById(`${throttlerName}:${key}`).lean().exec();
      const now = Date.now();
      const blockedUntil = doc?.blockedUntil ? new Date(doc.blockedUntil).getTime() : 0;
      const isBlocked = blockedUntil > now;
      return { isBlocked, timeToBlockExpire: isBlocked ? Math.ceil((blockedUntil - now) / 1000) : 0 };
    } catch (error) {
      this.logger.error(`Не удалось прочитать счётчик (${key}): ${(error as Error).message}`);
      return { isBlocked: false, timeToBlockExpire: 0 };
    }
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const now = new Date();
    const id = `${throttlerName}:${key}`;
    const windowEnd = new Date(now.getTime() + ttl);
    const blockEnd = new Date(now.getTime() + (blockDuration || ttl));

    try {
      const doc = await this.model
        .findOneAndUpdate(
          { _id: id },
          [
            {
              // Окно ещё идёт — прибавляем обращение; истекло — начинаем новое
              $set: {
                hits: {
                  $cond: [
                    { $gt: ['$expiresAt', now] },
                    { $add: [{ $ifNull: ['$hits', 0] }, 1] },
                    1,
                  ],
                },
                expiresAt: { $cond: [{ $gt: ['$expiresAt', now] }, '$expiresAt', windowEnd] },
                // истёкшую блокировку снимаем здесь же
                blockedUntil: { $cond: [{ $gt: ['$blockedUntil', now] }, '$blockedUntil', null] },
              },
            },
            {
              // Второй этап видит значения, выставленные первым
              $set: {
                blockedUntil: {
                  $cond: [
                    { $and: [{ $not: ['$blockedUntil'] }, { $gt: ['$hits', limit] }] },
                    blockEnd,
                    '$blockedUntil',
                  ],
                },
              },
            },
            { $set: { cleanupAt: { $max: ['$expiresAt', '$blockedUntil'] } } },
          ],
          { upsert: true, new: true },
        )
        .lean()
        .exec();

      const blockedUntil = doc?.blockedUntil ? new Date(doc.blockedUntil).getTime() : 0;
      const expiresAt = doc?.expiresAt ? new Date(doc.expiresAt).getTime() : now.getTime();
      const isBlocked = blockedUntil > now.getTime();

      return {
        totalHits: doc?.hits ?? 1,
        timeToExpire: Math.max(0, Math.ceil((expiresAt - now.getTime()) / 1000)),
        isBlocked,
        timeToBlockExpire: isBlocked ? Math.ceil((blockedUntil - now.getTime()) / 1000) : 0,
      };
    } catch (error) {
      // База недоступна — пропускаем запрос, а не роняем вход всей школе.
      // Подбор паролей при этом всё равно упирается в блокировку учётной
      // записи, которая живёт на самом пользователе.
      this.logger.error(`Не удалось учесть обращение (${id}): ${(error as Error).message}`);
      return { totalHits: 0, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 };
    }
  }
}
