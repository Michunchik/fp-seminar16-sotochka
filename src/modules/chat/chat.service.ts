import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { isRestrictedDemo } from '../../common/demo-access';
import { ChatMessage, ChatMessageDocument, ChatThread, ChatThreadDocument } from '../../schemas/chat.schema';
import { NotificationType } from '../../schemas/notification.schema';
import { User, UserDocument, UserRole } from '../../schemas/user.schema';
import { IntegrationService } from '../integration/integration.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SendMessageDto } from './dto/chat.dto';

const oid = (id: string | Types.ObjectId) => new Types.ObjectId(String(id));
const PAGE = 30;

const preview = (text: string, attachments: number) => {
  const t = text.trim().replace(/\s+/g, ' ');
  if (t) return t.slice(0, 120);
  return attachments > 0 ? '📎 Вложение' : '';
};

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    @InjectModel(ChatThread.name) private threadModel: Model<ChatThreadDocument>,
    @InjectModel(ChatMessage.name) private messageModel: Model<ChatMessageDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    private integration: IntegrationService,
    private notifications: NotificationsService,
  ) {}

  /** Чат — для учеников (в т.ч. демо), преподавателей и администрации. */
  assertParticipant(user: UserDocument) {
    if (user.role === UserRole.ADMIN) return;
    if (user.role === UserRole.TEACHER) return;
    if (user.role === UserRole.STUDENT) return;
    throw new ForbiddenException('Чат доступен авторизованным пользователям');
  }

  async getAdminUser(): Promise<UserDocument | null> {
    return this.userModel.findOne({ role: UserRole.ADMIN, isActive: { $ne: false } }).sort({ createdAt: 1 }).exec();
  }

  async getOrCreateSupportThread(user: UserDocument) {
    if (user.role === UserRole.ADMIN) return null;
    const admin = await this.getAdminUser();
    if (!admin || String(admin._id) === String(user._id)) return null;
    const isTeacher = user.role === UserRole.TEACHER;
    const teacherId = isTeacher ? oid(user._id) : oid(admin._id);
    const studentId = isTeacher ? oid(admin._id) : oid(user._id);

    return this.threadModel
      .findOneAndUpdate(
        { teacherId, studentId },
        {
          $setOnInsert: {
            teacherId,
            studentId,
            lastText: 'Чат с администрацией онлайн-школы «Соточка»',
            lastMessageAt: new Date(),
          },
        },
        { upsert: true, new: true },
      )
      .lean()
      .exec();
  }

  private isTeacher = (user: UserDocument) => user.role === UserRole.TEACHER;

  /**
   * С кем можно начать диалог:
   * - Администратор — со всеми учениками и учителями (без самого себя)
   * - Преподаватель — с администратором и привязанными учениками (без самого себя)
   * - Ученик — с администратором и своими преподавателями (без самого себя)
   */
  async contacts(user: UserDocument) {
    this.assertParticipant(user);
    const mine = String(user._id);

    if (user.role === UserRole.ADMIN) {
      const activeUsers = await this.userModel
        .find({
          _id: { $ne: user._id },
          role: { $in: [UserRole.STUDENT, UserRole.TEACHER] },
          isActive: { $ne: false },
        })
        .select('fullName role teacherProfile studentProfile')
        .sort({ role: -1, fullName: 1 })
        .limit(300)
        .lean()
        .exec();

      return activeUsers.map((p) => ({
        id: String(p._id),
        fullName: p.fullName,
        role: p.role,
        subjects: p.teacherProfile?.subjects ?? [],
        hasThread: true,
      }));
    }

    const admin = await this.getAdminUser();
    const adminContact = admin && String(admin._id) !== mine
      ? [
          {
            id: String(admin._id),
            fullName: 'Администратор / Поддержка школы',
            role: 'admin',
            subjects: [],
            hasThread: true,
            isSupport: true,
          },
        ]
      : [];

    let ids: string[];
    if (this.isTeacher(user)) {
      ids = [...(await this.integration.boundStudentIds(user))];
    } else {
      ids = (user.studentProfile?.teacherIds ?? []).map(String);
    }
    // Строго исключаем собственный аккаунт
    ids = ids.filter((id) => id && id !== mine);

    const people = ids.length
      ? await this.userModel
          .find({ _id: { $in: ids.map(oid), $ne: user._id }, isActive: { $ne: false } })
          .select('fullName role teacherProfile studentProfile')
          .lean()
          .exec()
      : [];

    const threads = await this.threadModel
      .find(this.isTeacher(user) ? { teacherId: oid(mine) } : { studentId: oid(mine) })
      .select('teacherId studentId')
      .lean()
      .exec();
    const withThread = new Set(threads.map((t) => String(this.isTeacher(user) ? t.studentId : t.teacherId)));

    const regularContacts = people
      .filter((p) => String(p._id) !== mine && !(p.role === UserRole.STUDENT && isRestrictedDemo(p.studentProfile)))
      .map((p) => ({
        id: String(p._id),
        fullName: p.fullName,
        role: p.role,
        subjects: p.teacherProfile?.subjects ?? [],
        hasThread: withThread.has(String(p._id)),
      }))
      .sort((a, b) => a.fullName.localeCompare(b.fullName, 'ru'));

    return [...adminContact, ...regularContacts];
  }

  /** Получить диалог с собеседником или создать */
  async openThread(user: UserDocument, peerId: string) {
    this.assertParticipant(user);
    if (peerId === String(user._id)) {
      throw new BadRequestException('Нельзя начать диалог с самим собой');
    }

    const admin = await this.getAdminUser();
    const isAdmin = user.role === UserRole.ADMIN;
    const isPeerAdmin = admin && String(admin._id) === peerId;

    if (!isAdmin && !isPeerAdmin) {
      const allowed = (await this.contacts(user)).some((c) => c.id === peerId);
      if (!allowed) throw new ForbiddenException('Писать можно только своим ученикам, преподавателям и администратору');
    }

    let teacherId: Types.ObjectId;
    let studentId: Types.ObjectId;

    if (isAdmin) {
      const peer = await this.userModel.findById(peerId).lean().exec();
      if (peer?.role === UserRole.TEACHER) {
        teacherId = oid(peerId);
        studentId = oid(user._id);
      } else {
        teacherId = oid(user._id);
        studentId = oid(peerId);
      }
    } else if (isPeerAdmin) {
      const isTeacher = this.isTeacher(user);
      teacherId = isTeacher ? oid(user._id) : oid(admin._id);
      studentId = isTeacher ? oid(admin._id) : oid(user._id);
    } else {
      teacherId = this.isTeacher(user) ? oid(user._id) : oid(peerId);
      studentId = this.isTeacher(user) ? oid(peerId) : oid(user._id);
    }

    const open = () =>
      this.threadModel
        .findOneAndUpdate({ teacherId, studentId }, { $setOnInsert: { teacherId, studentId } }, { upsert: true, new: true })
        .lean()
        .exec();
    let thread;
    try {
      thread = await open();
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
      thread = await this.threadModel.findOne({ teacherId, studentId }).lean().exec();
    }
    return this.present(thread!, user);
  }

  private async present(
    thread: ChatThread & { _id: Types.ObjectId },
    user: UserDocument,
    peer?: { fullName: string; role: string },
    isPinned = false,
  ) {
    const admin = await this.getAdminUser();
    const adminId = admin ? String(admin._id) : '';
    const isAdmin = user.role === UserRole.ADMIN;
    const teacherSide = this.isTeacher(user);

    // Собеседник — противоположная сторона
    const peerId = String(thread.teacherId) === String(user._id)
      ? String(thread.studentId)
      : (String(thread.studentId) === String(user._id)
          ? String(thread.teacherId)
          : (teacherSide ? String(thread.studentId) : String(thread.teacherId)));

    const isSupport = Boolean(adminId && (String(thread.teacherId) === adminId || String(thread.studentId) === adminId));

    let peerName = peer?.fullName ?? 'Пользователь';
    let peerRole = peer?.role ?? '';

    // Только для не-админов диалог с администратором подписывается «Администратор / Поддержка школы»
    if (!isAdmin && isSupport && peerId === adminId) {
      peerName = 'Администратор / Поддержка школы';
      peerRole = 'admin';
    } else if (!peer) {
      const who = await this.userModel.findById(peerId).select('fullName role').lean().exec();
      peerName = who?.fullName ?? 'Пользователь';
      peerRole = who?.role ?? '';
    }

    return {
      id: String(thread._id),
      peer: { id: String(peerId), fullName: peerName, role: peerRole },
      lastText: thread.lastText,
      lastAt: thread.lastMessageAt,
      lastMine: thread.lastSenderId ? String(thread.lastSenderId) === String(user._id) : false,
      unread: String(thread.teacherId) === String(user._id) ? thread.teacherUnread : thread.studentUnread,
      isPinned: isPinned || (!isAdmin && isSupport),
      isSupport: !isAdmin && isSupport,
    };
  }

  async threads(user: UserDocument) {
    this.assertParticipant(user);
    const admin = await this.getAdminUser();
    const adminId = admin ? String(admin._id) : '';

    if (user.role === UserRole.ADMIN) {
      // Для администратора: все диалоги, где он является участником (без диалогов с самим собой)
      const rows = await this.threadModel
        .find({
          $or: [{ teacherId: oid(user._id) }, { studentId: oid(user._id) }],
          $expr: { $ne: ['$teacherId', '$studentId'] },
        })
        .sort({ lastMessageAt: -1, updatedAt: -1 })
        .limit(200)
        .lean()
        .exec();

      const userIds = rows.map((r) => (String(r.teacherId) === String(user._id) ? String(r.studentId) : String(r.teacherId)));
      const peers = await this.userModel.find({ _id: { $in: userIds.map(oid) } }).select('fullName role').lean().exec();
      const byId = new Map(peers.map((p) => [String(p._id), p]));

      return rows.map((r) => {
        const otherId = String(r.teacherId) === String(user._id) ? String(r.studentId) : String(r.teacherId);
        const who = byId.get(otherId);
        return {
          id: String(r._id),
          peer: { id: otherId, fullName: who?.fullName ?? 'Пользователь', role: who?.role ?? '' },
          lastText: r.lastText,
          lastAt: r.lastMessageAt,
          lastMine: r.lastSenderId ? String(r.lastSenderId) === String(user._id) : false,
          unread: String(r.teacherId) === String(user._id) ? r.teacherUnread : r.studentUnread,
          isPinned: false,
          isSupport: false,
        };
      });
    }

    const supportThread = await this.getOrCreateSupportThread(user);
    const teacherSide = this.isTeacher(user);
    const rows = await this.threadModel
      .find({
        ...(teacherSide ? { teacherId: oid(user._id) } : { studentId: oid(user._id) }),
        $expr: { $ne: ['$teacherId', '$studentId'] },
      })
      .sort({ lastMessageAt: -1, updatedAt: -1 })
      .limit(200)
      .lean()
      .exec();

    // Определяем закрепленные диалоги
    const pinnedPeerIds = new Set<string>();
    if (adminId && adminId !== String(user._id)) pinnedPeerIds.add(adminId);
    if (user.role === UserRole.STUDENT) {
      (user.studentProfile?.teacherIds || []).forEach((tid) => {
        if (String(tid) !== String(user._id)) pinnedPeerIds.add(String(tid));
      });
    } else if (user.role === UserRole.TEACHER) {
      const boundIds = await this.integration.boundStudentIds(user);
      boundIds.forEach((sid) => {
        if (String(sid) !== String(user._id)) pinnedPeerIds.add(String(sid));
      });
    }

    const peerIds = rows.map((t) => (teacherSide ? t.studentId : t.teacherId));
    const peers = await this.userModel.find({ _id: { $in: peerIds } }).select('fullName role').lean().exec();
    const byId = new Map(peers.map((p) => [String(p._id), p]));

    const out = (
      await Promise.all(
        rows.map((t) => {
          const pId = String(teacherSide ? t.studentId : t.teacherId);
          if (pId === String(user._id)) return null;
          return this.present(t as never, user, byId.get(pId), pinnedPeerIds.has(pId));
        }),
      )
    ).filter(Boolean) as any[];

    if (supportThread && !out.some((t) => t.id === String(supportThread._id))) {
      out.unshift({
        id: String(supportThread._id),
        peer: { id: adminId, fullName: 'Администратор / Поддержка школы', role: 'admin' },
        lastText: supportThread.lastText || 'Официальный чат с администрацией онлайн-школы «Соточка»',
        lastAt: supportThread.lastMessageAt || (supportThread as any).createdAt,
        lastMine: false,
        unread: teacherSide ? supportThread.teacherUnread : supportThread.studentUnread,
        isPinned: true,
        isSupport: true,
      });
    }

    return out.sort((a, b) => {
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      return new Date(b.lastAt || 0).getTime() - new Date(a.lastAt || 0).getTime();
    });
  }

  async unreadTotal(user: UserDocument): Promise<number> {
    if (user.role !== UserRole.TEACHER && user.role !== UserRole.STUDENT) return 0;
    const teacherSide = this.isTeacher(user);
    const [agg] = await this.threadModel
      .aggregate<{ total: number }>([
        { $match: teacherSide ? { teacherId: oid(user._id) } : { studentId: oid(user._id) } },
        { $group: { _id: null, total: { $sum: teacherSide ? '$teacherUnread' : '$studentUnread' } } },
      ])
      .exec();
    return agg?.total ?? 0;
  }

  private async mine(user: UserDocument, threadId: string) {
    this.assertParticipant(user);
    if (!Types.ObjectId.isValid(threadId)) throw new NotFoundException('Диалог не найден');
    const thread = await this.threadModel.findById(threadId).lean().exec();
    if (!thread) throw new NotFoundException('Диалог не найден');
    if (user.role === UserRole.ADMIN) return thread;

    const me = String(user._id);
    if (String(thread.teacherId) !== me && String(thread.studentId) !== me) {
      throw new NotFoundException('Диалог не найден');
    }
    return thread;
  }

  async messages(user: UserDocument, threadId: string, before?: string) {
    const thread = await this.mine(user, threadId);
    const filter: Record<string, unknown> = { threadId: oid(threadId) };
    if (before) {
      const d = new Date(before);
      if (!Number.isNaN(d.getTime())) filter.createdAt = { $lt: d };
    }
    const rows = await this.messageModel.find(filter).sort({ createdAt: -1 }).limit(PAGE + 1).lean().exec();
    const hasMore = rows.length > PAGE;
    const items = rows
      .slice(0, PAGE)
      .reverse()
      .map((m) => ({
        id: String(m._id),
        mine: String(m.senderId) === String(user._id),
        text: m.text,
        attachments: m.attachments ?? [],
        at: m.createdAt,
      }));
    const teacherSide = this.isTeacher(user);
    return { items, hasMore, peerReadAt: teacherSide ? thread.studentReadAt : thread.teacherReadAt };
  }

  async send(user: UserDocument, threadId: string, dto: SendMessageDto) {
    const thread = await this.mine(user, threadId);
    const text = (dto.text ?? '').trim();
    const attachments = dto.attachments ?? [];
    if (!text && attachments.length === 0) throw new BadRequestException('Сообщение пустое');

    if (attachments.some((a) => !a.url.startsWith(`/chat/files/${String(user._id)}_`))) {
      throw new ForbiddenException('Можно прикреплять только свои файлы');
    }

    const isAdmin = user.role === UserRole.ADMIN;
    let peerId: Types.ObjectId;
    let teacherSide: boolean;

    if (isAdmin) {
      if (String(thread.teacherId) === String(user._id)) {
        peerId = thread.studentId;
        teacherSide = true;
      } else if (String(thread.studentId) === String(user._id)) {
        peerId = thread.teacherId;
        teacherSide = false;
      } else {
        peerId = thread.studentId;
        teacherSide = true;
      }
    } else {
      teacherSide = this.isTeacher(user);
      peerId = teacherSide ? thread.studentId : thread.teacherId;
    }

    const peer = await this.userModel.findById(peerId).select('isActive fullName').lean().exec();
    if (!peer || peer.isActive === false) throw new ForbiddenException('Собеседник недоступен');

    const message = await this.messageModel.create({
      threadId: oid(threadId),
      senderId: oid(user._id),
      text,
      attachments,
    });

    const now = new Date();
    await this.threadModel
      .updateOne(
        { _id: oid(threadId) },
        {
          $set: {
            lastMessageAt: now,
            lastText: preview(text, attachments.length),
            lastSenderId: oid(user._id),
            ...(teacherSide ? { teacherReadAt: now } : { studentReadAt: now }),
          },
          $inc: teacherSide ? { studentUnread: 1 } : { teacherUnread: 1 },
        },
      )
      .exec();
    await this.resetOwn(user, threadId, teacherSide, false);

    void this.notifications.notify(peerId, {
      type: NotificationType.CHAT_MESSAGE,
      title: isAdmin ? 'Сообщение от Администрации школы' : `Сообщение от ${user.fullName}`,
      body: preview(text, attachments.length),
      link: `/chat?thread=${threadId}`,
      groupKey: `chat:${threadId}`,
    });

    return {
      id: String(message._id),
      mine: true,
      text: message.text,
      attachments: message.attachments ?? [],
      at: message.createdAt,
    };
  }

  private async resetOwn(user: UserDocument, threadId: string, teacherSide: boolean, setReadAt: boolean) {
    await this.threadModel
      .updateOne(
        { _id: oid(threadId) },
        { $set: { ...(teacherSide ? { teacherUnread: 0 } : { studentUnread: 0 }), ...(setReadAt ? (teacherSide ? { teacherReadAt: new Date() } : { studentReadAt: new Date() }) : {}) } },
      )
      .exec();
  }

  /** Открыл диалог — свои непрочитанные сброшены, уведомление о нём прочитано. */
  async markRead(user: UserDocument, threadId: string) {
    await this.mine(user, threadId);
    await this.resetOwn(user, threadId, this.isTeacher(user), true);
    await this.notifications.markGroupRead(String(user._id), `chat:${threadId}`);
    return { ok: true };
  }

  // ===== Обзор администратора (только чтение) =====

  /**
   * Администрация школы может просматривать переписку. Только чтение, и каждое
   * открытие пишется в журнал сервера.
   */
  async adminThreads(admin: UserDocument, q?: string) {
    const rows = await this.threadModel.find({ lastMessageAt: { $ne: null } }).sort({ lastMessageAt: -1 }).limit(300).lean().exec();
    const ids = [...new Set(rows.flatMap((t) => [String(t.teacherId), String(t.studentId)]))];
    const people = await this.userModel.find({ _id: { $in: ids.map(oid) } }).select('fullName').lean().exec();
    const name = new Map(people.map((p) => [String(p._id), p.fullName]));
    const needle = (q ?? '').trim().toLowerCase();
    return rows
      .map((t) => ({
        id: String(t._id),
        teacher: { id: String(t.teacherId), fullName: name.get(String(t.teacherId)) ?? '—' },
        student: { id: String(t.studentId), fullName: name.get(String(t.studentId)) ?? '—' },
        lastText: t.lastText,
        lastAt: t.lastMessageAt,
      }))
      .filter((t) => !needle || `${t.teacher.fullName} ${t.student.fullName}`.toLowerCase().includes(needle))
      .slice(0, 100);
  }

  async adminMessages(admin: UserDocument, threadId: string, before?: string) {
    if (!Types.ObjectId.isValid(threadId)) throw new NotFoundException('Диалог не найден');
    const thread = await this.threadModel.findById(threadId).lean().exec();
    if (!thread) throw new NotFoundException('Диалог не найден');
    // журнал доступа: кто из администрации и чью переписку открыл (первая страница)
    if (!before) this.logger.log(`Админ ${String(admin._id)} открыл переписку ${threadId}`);

    const filter: Record<string, unknown> = { threadId: oid(threadId) };
    if (before) {
      const d = new Date(before);
      if (!Number.isNaN(d.getTime())) filter.createdAt = { $lt: d };
    }
    const rows = await this.messageModel.find(filter).sort({ createdAt: -1 }).limit(PAGE + 1).lean().exec();
    const people = await this.userModel.find({ _id: { $in: [thread.teacherId, thread.studentId] } }).select('fullName').lean().exec();
    const name = new Map(people.map((p) => [String(p._id), p.fullName]));
    return {
      teacher: { id: String(thread.teacherId), fullName: name.get(String(thread.teacherId)) ?? '—' },
      student: { id: String(thread.studentId), fullName: name.get(String(thread.studentId)) ?? '—' },
      hasMore: rows.length > PAGE,
      // «mine» здесь — реплики преподавателя (правая сторона), ученика — левая
      items: rows
        .slice(0, PAGE)
        .reverse()
        .map((m) => ({
          id: String(m._id),
          mine: String(m.senderId) === String(thread.teacherId),
          text: m.text,
          attachments: m.attachments ?? [],
          at: m.createdAt,
        })),
    };
  }

  /**
   * Можно ли этому человеку получить файл вложения: загрузивший его (до
   * отправки — предпросмотр), участник диалога, где файл отправлен, или
   * администратор.
   */
  async canReadFile(user: UserDocument, name: string): Promise<boolean> {
    if (name.startsWith(`${String(user._id)}_`)) return true;
    const message = await this.messageModel.findOne({ 'attachments.url': `/chat/files/${name}` }).select('threadId').lean().exec();
    if (!message) return false;
    if (user.role === UserRole.ADMIN) return true;
    const thread = await this.threadModel.findById(message.threadId).select('teacherId studentId').lean().exec();
    const me = String(user._id);
    return Boolean(thread && (String(thread.teacherId) === me || String(thread.studentId) === me));
  }
}
