import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Notification, NotificationDocument, NotificationType } from '../../schemas/notification.schema';

export interface NotifyInput {
  type: NotificationType;
  title: string;
  body?: string;
  link?: string | null;
  /** См. Notification.groupKey: одинаковые непрочитанные склеиваются. */
  groupKey?: string;
}

const oid = (id: string | Types.ObjectId) => new Types.ObjectId(String(id));

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(@InjectModel(Notification.name) private model: Model<NotificationDocument>) {}

  /**
   * Создать уведомление. Никогда не бросает: колокольчик — приятное
   * дополнение к событию, и сорвать из-за него выдачу ДЗ или отправку
   * сообщения нельзя.
   */
  async notify(userId: string | Types.ObjectId, input: NotifyInput): Promise<void> {
    try {
      const now = new Date();
      const body = (input.body ?? '').slice(0, 400);
      const title = input.title.slice(0, 160);

      if (input.groupKey) {
        // одна непрочитанная строка на ключ; count растёт, время и текст свежие
        await this.model
          .findOneAndUpdate(
            { userId: oid(userId), groupKey: input.groupKey, readAt: null },
            {
              $set: { type: input.type, title, body, link: input.link ?? null, at: now },
              $inc: { count: 1 },
              $setOnInsert: { userId: oid(userId), groupKey: input.groupKey, readAt: null },
            },
            { upsert: true, new: true },
          )
          .exec();
        return;
      }

      await this.model.create({
        userId: oid(userId),
        type: input.type,
        title,
        body,
        link: input.link ?? null,
        groupKey: null,
        count: 1,
        at: now,
        readAt: null,
      });
    } catch (err) {
      this.logger.warn(`Не удалось создать уведомление (${input.type}) для ${String(userId)}: ${String(err)}`);
    }
  }

  async notifyMany(userIds: (string | Types.ObjectId)[], input: NotifyInput): Promise<void> {
    const unique = [...new Set(userIds.map(String))];
    await Promise.all(unique.map((id) => this.notify(id, input)));
  }

  async list(userId: string, limit = 20, before?: string) {
    const filter: Record<string, unknown> = { userId: oid(userId) };
    if (before) {
      const d = new Date(before);
      if (!Number.isNaN(d.getTime())) filter.at = { $lt: d };
    }
    const take = Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), 50) : 20;
    const rows = await this.model
      .find(filter)
      .sort({ at: -1 })
      .limit(take + 1)
      .lean()
      .exec();
    const hasMore = rows.length > take;
    return {
      items: rows.slice(0, take).map((n) => ({
        id: String(n._id),
        type: n.type,
        title: n.title,
        body: n.body,
        link: n.link,
        count: n.count,
        at: n.at,
        read: Boolean(n.readAt),
      })),
      hasMore,
    };
  }

  async unreadCount(userId: string): Promise<number> {
    return this.model.countDocuments({ userId: oid(userId), readAt: null }).exec();
  }

  async markRead(userId: string, id: string): Promise<void> {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Уведомление не найдено');
    const r = await this.model
      .updateOne({ _id: oid(id), userId: oid(userId), readAt: null }, { $set: { readAt: new Date() } })
      .exec();
    // повторное прочтение — не ошибка; чужое или несуществующее — 404
    if (r.matchedCount === 0) {
      const exists = await this.model.exists({ _id: oid(id), userId: oid(userId) }).exec();
      if (!exists) throw new NotFoundException('Уведомление не найдено');
    }
  }

  async markAllRead(userId: string): Promise<{ updated: number }> {
    const r = await this.model
      .updateMany({ userId: oid(userId), readAt: null }, { $set: { readAt: new Date() } })
      .exec();
    return { updated: r.modifiedCount };
  }

  /** Пометить прочитанными уведомления по ключу (открыл чат — сообщения прочитаны). */
  async markGroupRead(userId: string, groupKey: string): Promise<void> {
    await this.model
      .updateMany({ userId: oid(userId), groupKey, readAt: null }, { $set: { readAt: new Date() } })
      .exec();
  }
}
