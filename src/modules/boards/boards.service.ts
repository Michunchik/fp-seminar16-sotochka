import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Board, BoardDocument } from '../../schemas/board.schema';
import { TestAttempt, TestAttemptDocument } from '../../schemas/test-attempt.schema';
import { User, UserDocument, UserRole } from '../../schemas/user.schema';
import { IntegrationService } from '../integration/integration.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType } from '../../schemas/notification.schema';
import { BoardAccess, boardAccess, NO_ACCESS } from './board-access';
import { CreateBoardDto, UpdateBoardDto } from './dto/board.dto';

export interface BoardPerson {
  id: string;
  fullName: string;
}

export interface BoardTestResult extends BoardPerson {
  attempt: { score: number; maxScore: number; percentage: number; at: Date } | null;
}

export interface BoardView {
  id: string;
  title: string;
  owner: BoardPerson | null;
  students: BoardPerson[];
  studentsCanEdit: boolean;
  lessonDate: string | null;
  sizeBytes: number;
  contentUpdatedAt: Date | null;
  archived: boolean;
  createdAt: Date;
  updatedAt: Date;
  access: BoardAccess;
}

const oid = (id: string) => new Types.ObjectId(id);

@Injectable()
export class BoardsService {
  constructor(
    @InjectModel(Board.name) private readonly boardModel: Model<BoardDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(TestAttempt.name) private readonly attemptModel: Model<TestAttemptDocument>,
    private readonly integration: IntegrationService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Доски, которые человек видит: свои (учитель), где он участник (ученик), все (админ). */
  async list(user: UserDocument, archived = false): Promise<BoardView[]> {
    const filter: Record<string, unknown> = { archivedAt: archived ? { $ne: null } : null };
    if (user.role === UserRole.STUDENT) filter.studentIds = user._id;
    else if (user.role === UserRole.TEACHER) filter.ownerId = user._id;

    const boards = await this.boardModel.find(filter).sort({ updatedAt: -1 }).limit(300).lean().exec();
    return this.present(user, boards as BoardLean[]);
  }

  async get(user: UserDocument, id: string): Promise<BoardView> {
    const board = await this.load(id);
    const access = boardAccess(user, board);
    // Чужому — 404, а не 403: по ответу нельзя узнать, существует ли доска.
    if (!access.canRead) throw new NotFoundException('Доска не найдена');
    const [view] = await this.present(user, [board]);
    return view;
  }

  /** Права для board-sync: без исключений, просто «можно или нет». */
  async access(user: UserDocument, id: string): Promise<BoardAccess & { userId: string; fullName: string; role: string }> {
    const who = { userId: String(user._id), fullName: user.fullName, role: user.role };
    if (!Types.ObjectId.isValid(id)) return { ...NO_ACCESS, ...who };
    const board = await this.boardModel.findById(id).lean().exec();
    if (!board) return { ...NO_ACCESS, ...who };
    return { ...boardAccess(user, board), ...who };
  }

  /** Кого учитель может позвать на доску: его ученики (та же связь, что и для чата). */
  async candidates(user: UserDocument): Promise<BoardPerson[]> {
    const filter: Record<string, unknown> = { role: UserRole.STUDENT, isActive: { $ne: false } };
    if (user.role !== UserRole.ADMIN) {
      const ids = [...(await this.integration.boundStudentIds(user))].filter((id) => Types.ObjectId.isValid(id));
      filter._id = { $in: ids.map(oid) };
    }
    const people = await this.userModel.find(filter).select('fullName').sort({ fullName: 1 }).limit(500).lean().exec();
    return people.map((p) => ({ id: String(p._id), fullName: p.fullName }));
  }

  async create(user: UserDocument, dto: CreateBoardDto): Promise<BoardView> {
    const studentIds = await this.checkStudents(user, dto.studentIds ?? []);
    const board = await this.boardModel.create({
      title: dto.title.trim(),
      ownerId: user._id,
      studentIds,
      lessonDate: dto.lessonDate ?? null,
    });
    this.invite(user, String(board._id), board.title, studentIds.map(String));
    return this.get(user, String(board._id));
  }

  async update(user: UserDocument, id: string, dto: UpdateBoardDto): Promise<BoardView> {
    const board = await this.load(id);
    const access = boardAccess(user, board);
    if (!access.canRead) throw new NotFoundException('Доска не найдена');
    if (!access.canManage) throw new NotFoundException('Доска не найдена');

    const set: Record<string, unknown> = {};
    if (dto.title !== undefined) set.title = dto.title.trim();
    if (dto.studentsCanEdit !== undefined) set.studentsCanEdit = dto.studentsCanEdit;
    let added: string[] = [];
    if (dto.studentIds !== undefined) {
      const next = await this.checkStudents(user, dto.studentIds);
      const before = new Set(board.studentIds.map(String));
      added = next.map(String).filter((id) => !before.has(id));
      set.studentIds = next;
    }
    if (dto.archived !== undefined) set.archivedAt = dto.archived ? new Date() : null;

    await this.boardModel.updateOne({ _id: board._id }, { $set: set }).exec();
    if (added.length) this.invite(user, id, (set.title as string) ?? board.title, added);
    return this.get(user, id);
  }

  /**
   * «Позвать на доску» прямо во время урока: всем ученикам доски приходит
   * уведомление со ссылкой. Одна непрочитанная строка на доску (groupKey),
   * поэтому повторный зов не заваливает колокольчик.
   */
  async call(user: UserDocument, id: string): Promise<{ notified: number }> {
    const board = await this.load(id);
    if (!boardAccess(user, board).canManage) throw new NotFoundException('Доска не найдена');
    const ids = board.studentIds.map(String);
    void this.notifications.notifyMany(ids, {
      type: NotificationType.BOARD_INVITE,
      title: 'Вас ждут на доске',
      body: `${user.fullName}: «${board.title}»`,
      link: `/boards/${id}`,
      groupKey: `board:${id}`,
    });
    return { notified: ids.length };
  }

  /**
   * Результаты теста с доски: последняя попытка каждого ученика доски.
   * `since` — когда тест положили на доску: попытка из прошлой домашки того
   * же варианта сегодняшним результатом не считается. Только учителю доски:
   * ученики друг друга не видят.
   */
  async testResults(user: UserDocument, id: string, testId: string, since?: string): Promise<BoardTestResult[]> {
    const board = await this.load(id);
    if (!boardAccess(user, board).canManage) throw new NotFoundException('Доска не найдена');
    if (!/^t_[a-f0-9]{4,40}$/i.test(testId)) throw new BadRequestException('Неизвестный тест');
    const from = since && !Number.isNaN(Date.parse(since)) ? new Date(since) : null;

    const [view] = await this.present(user, [board]);
    const ids = view.students.map((s) => s.id);
    const attempts = ids.length
      ? await this.attemptModel
          .find({ testId, userId: { $in: ids }, ...(from ? { createdAt: { $gte: from } } : {}) })
          .sort({ createdAt: -1 })
          .select('userId score maxScore percentage createdAt')
          .lean()
          .exec()
      : [];
    const latest = new Map<string, (typeof attempts)[number]>();
    for (const a of attempts) if (a.userId && !latest.has(a.userId)) latest.set(a.userId, a);
    return view.students.map((s) => {
      const a = latest.get(s.id);
      return {
        ...s,
        attempt: a ? { score: a.score, maxScore: a.maxScore, percentage: a.percentage, at: a.createdAt } : null,
      };
    });
  }

  /** Новым ученикам доски — уведомление в колокольчик, не ждём и не роняем запрос. */
  private invite(user: UserDocument, id: string, title: string, studentIds: string[]) {
    if (!studentIds.length) return;
    void this.notifications.notifyMany(studentIds, {
      type: NotificationType.BOARD_INVITE,
      title: 'Новая доска к занятию',
      body: `${user.fullName}: «${title}»`,
      link: `/boards/${id}`,
      groupKey: `board:${id}`,
    });
  }

  async assertAccess(user: UserDocument, id: string, need: 'read' | 'write'): Promise<void> {
    const board = await this.load(id);
    const access = boardAccess(user, board);
    if (!access.canRead) throw new NotFoundException('Доска не найдена');
    if (need === 'write' && !access.canWrite) throw new BadRequestException('Рисовать на этой доске сейчас нельзя');
  }

  private async load(id: string): Promise<BoardLean> {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Доска не найдена');
    const board = await this.boardModel.findById(id).lean().exec();
    if (!board) throw new NotFoundException('Доска не найдена');
    return board as BoardLean;
  }

  /** Учитель зовёт только своих учеников; администратор — любых учеников. */
  private async checkStudents(user: UserDocument, ids: string[]): Promise<Types.ObjectId[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    const allowed = new Set((await this.candidates(user)).map((p) => p.id));
    const foreign = unique.filter((id) => !allowed.has(id));
    if (foreign.length > 0) throw new BadRequestException('Среди выбранных есть ученики, которые к вам не привязаны');
    return unique.map(oid);
  }

  private async present(user: UserDocument, boards: BoardLean[]): Promise<BoardView[]> {
    const ids = new Set<string>();
    boards.forEach((b) => {
      ids.add(String(b.ownerId));
      b.studentIds.forEach((s) => ids.add(String(s)));
    });
    const people = ids.size
      ? await this.userModel
          .find({ _id: { $in: [...ids].filter((i) => Types.ObjectId.isValid(i)).map(oid) } })
          .select('fullName')
          .lean()
          .exec()
      : [];
    const name = new Map(people.map((p) => [String(p._id), p.fullName]));
    const person = (id: unknown): BoardPerson | null =>
      name.has(String(id)) ? { id: String(id), fullName: name.get(String(id))! } : null;

    return boards.map((b) => ({
      id: String(b._id),
      title: b.title,
      owner: person(b.ownerId),
      students: b.studentIds.map(person).filter((p): p is BoardPerson => p !== null),
      studentsCanEdit: b.studentsCanEdit,
      lessonDate: b.lessonDate ?? null,
      sizeBytes: b.sizeBytes ?? 0,
      contentUpdatedAt: b.contentUpdatedAt ?? null,
      archived: Boolean(b.archivedAt),
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
      access: boardAccess(user, b),
    }));
  }
}

type BoardLean = Board & { _id: Types.ObjectId };
