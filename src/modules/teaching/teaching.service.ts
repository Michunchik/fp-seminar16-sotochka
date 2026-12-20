import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { addDays, isDate, isTime, mondayOf, overlaps, todayISO, toMinutes, weekDates, weekdayOf } from '../../common/week';
import { ALL_SUBJECTS } from '../../schemas/subject.enum';
import { TelegramLink, TelegramLinkDocument } from '../../schemas/telegram-link.schema';
import { TgUser, TgUserDocument } from '../../schemas/tg-user.schema';
import {
  SLOT_STATUSES,
  SlotStatus,
  TgSchedule,
  TgScheduleDocument,
  TgScheduleTemplate,
  TgScheduleTemplateDocument,
} from '../../schemas/tg-schedule.schema';
import { CreateSlotDto, UpdateSlotDto } from './dto/slot.dto';

/** Окно недели в том виде, в котором его показывают преподавателю. */
export interface WeekSlot {
  id: string;
  templateId: string | null;
  date: string;
  startTime: string;
  endTime: string;
  status: SlotStatus;
  studentId: string | null;
  studentName: string | null;
  subject: string | null;
  topic: string;
  comment: string;
  homework: { text: string; updatedAt: Date | null };
  repeating: boolean;
  virtual: boolean;
}

export interface PublicFreeSlot {
  date: string;
  weekday: number;
  weekdayName: string;
  startTime: string;
  endTime: string;
  teacherId: string;
  teacherName: string;
  teacherUsername: string | null;
  subjects: string[];
}

export interface FreeSlotsSnapshotResponse {
  updatedAt: string;
  from: string;
  to: string;
  totalFreeSlots: number;
  subjects: string[];
  slots: PublicFreeSlot[];
  byDate: Record<string, PublicFreeSlot[]>;
  byTeacher: {
    teacherId: string;
    teacherName: string;
    teacherUsername: string | null;
    subjects: string[];
    freeSlotsCount: number;
    slots: PublicFreeSlot[];
  }[];
  bySubject: Record<
    string,
    {
      subject: string;
      freeSlotsCount: number;
      dates: string[];
      teachersCount: number;
    }
  >;
}

const displayName = (u?: Partial<TgUser> | null): string =>
  u?.fullName || [u?.firstName, u?.lastName].filter(Boolean).join(' ') || u?.username || 'Без имени';

/**
 * Расписание, которое преподаватель ведёт на платформе.
 *
 * Пишет в те же коллекции, что мини-приложение в Telegram: база общая, копий
 * нет. Поэтому и правила здесь ровно те же, вплоть до формы записи — окно,
 * созданное на платформе, должно открываться в Telegram как своё.
 *
 * Расписание хранится как шаблон недели плюс исключения. Шаблон повторяет
 * только ВРЕМЯ и действует бесконечно вперёд, а статус, ученик и предмет —
 * свойства конкретной даты и живут в исключениях.
 */
@Injectable()
export class TeachingService {
  constructor(
    @InjectModel(TgSchedule.name) private slotModel: Model<TgScheduleDocument>,
    @InjectModel(TgScheduleTemplate.name) private templateModel: Model<TgScheduleTemplateDocument>,
    @InjectModel(TgUser.name) private tgUserModel: Model<TgUserDocument>,
    @InjectModel(TelegramLink.name) private linkModel: Model<TelegramLinkDocument>,
  ) {}

  /**
   * Кто этот преподаватель в Telegram. Расписание общее, и ссылки в нём ведут
   * на людей мини-приложения — иначе занятие, созданное здесь, там окажется
   * ничьим.
   */
  async requireTgTeacher(platformUserId: string): Promise<Types.ObjectId> {
    const link = await this.linkModel.findOne({ platformUserId: new Types.ObjectId(platformUserId) }).lean().exec();
    if (!link) {
      throw new ForbiddenException(
        'Ваш аккаунт не связан с Telegram. Попросите администратора привязать его в разделе «Расписание из Telegram».',
      );
    }
    return new Types.ObjectId(link.telegramUserId);
  }

  /** Действует ли шаблон на указанную дату. */
  private covers(tpl: TgScheduleTemplate, date: string): boolean {
    return tpl.startDate <= date && (!tpl.endDate || date <= tpl.endDate);
  }

  /**
   * Собирает неделю: шаблоны разворачиваются в даты, поверх ложатся
   * исключения. Виртуальные окна получают составной id `t:<шаблон>:<дата>` —
   * запись в базе появится только когда преподаватель что-то изменит.
   */
  async buildWeek(teacherId: Types.ObjectId, monday: string): Promise<WeekSlot[]> {
    const dates = weekDates(monday);
    const sunday = dates[6];

    const [templates, overrides] = await Promise.all([
      this.templateModel
        .find({
          teacherId,
          startDate: { $lte: sunday },
          $or: [{ endDate: null }, { endDate: { $gte: monday } }],
        })
        .lean()
        .exec(),
      this.slotModel.find({ teacherId, date: { $gte: monday, $lte: sunday } }).lean().exec(),
    ]);

    // Имена учеников подтягиваем одним запросом: занятий на неделе немного,
    // но запрос на каждое превратил бы открытие расписания в десяток обращений.
    const studentIds = overrides.map((o) => o.studentId).filter(Boolean) as Types.ObjectId[];
    const students = studentIds.length
      ? await this.tgUserModel.find({ _id: { $in: studentIds } }).lean().exec()
      : [];
    const nameById = new Map(students.map((s) => [String(s._id), displayName(s)]));

    const byTemplate = new Map<string, (typeof overrides)[number]>();
    const standalone: typeof overrides = [];
    overrides.forEach((o) => {
      if (o.templateId) byTemplate.set(`${o.templateId}:${o.date}`, o);
      else standalone.push(o);
    });

    const shape = (o: (typeof overrides)[number], repeating: boolean): WeekSlot => ({
      id: String(o._id),
      templateId: o.templateId ? String(o.templateId) : null,
      date: o.date,
      startTime: o.startTime,
      endTime: o.endTime,
      status: o.status,
      studentId: o.studentId ? String(o.studentId) : null,
      studentName: o.studentId
        ? (nameById.get(String(o.studentId)) ?? (o.studentName || 'Без имени'))
        : (o.studentName || null),
      subject: o.subject ?? null,
      topic: o.topic ?? '',
      comment: o.comment ?? '',
      homework: { text: o.homework?.text ?? '', updatedAt: o.homework?.updatedAt ?? null },
      repeating,
      virtual: false,
    });

    const slots: WeekSlot[] = [];

    templates.forEach((tpl) => {
      const date = dates[tpl.weekday];
      if (!this.covers(tpl, date)) return;

      const override = byTemplate.get(`${tpl._id}:${date}`);
      if (override?.deleted) return;

      slots.push(
        override
          ? { ...shape(override, true), templateId: String(tpl._id) }
          : {
              // Записи ещё нет — окно живёт только как развёртка шаблона.
              id: `t:${tpl._id}:${date}`,
              templateId: String(tpl._id),
              date,
              startTime: tpl.startTime,
              endTime: tpl.endTime,
              status: 'free',
              studentId: null,
              studentName: null,
              subject: null,
              topic: '',
              comment: '',
              homework: { text: '', updatedAt: null },
              repeating: true,
              virtual: true,
            },
      );
    });

    standalone.filter((o) => !o.deleted).forEach((o) => slots.push(shape(o, false)));

    return slots.sort(
      (a, b) => a.date.localeCompare(b.date) || toMinutes(a.startTime) - toMinutes(b.startTime),
    );
  }

  /** Список всех преподавателей из Telegram */
  async listAllTeachers(): Promise<{ id: string; name: string; username: string | null; subjects: string[] }[]> {
    const teachers = await this.tgUserModel.find({ role: 'teacher' }).lean().exec();
    return teachers
      .map((t) => ({
        id: String(t._id),
        name: displayName(t),
        username: t.username ?? null,
        subjects: t.subjects ?? [],
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }

  /** Сводная неделя всех преподавателей школы для администратора */
  async buildAllTeachersWeek(monday: string) {
    const teachers = await this.listAllTeachers();
    const weeks = await Promise.all(
      teachers.map(async (t) => ({
        teacherId: t.id,
        teacherName: t.name,
        username: t.username,
        subjects: t.subjects,
        slots: await this.buildWeek(new Types.ObjectId(t.id), monday),
      })),
    );
    return {
      monday,
      dates: weekDates(monday),
      teachers: weeks,
    };
  }

  /**
   * Ученики Telegram-дневника с выделением закреплённых за преподавателем.
   * onlyLinked — только закреплённые: учителю чужие ученики (имена, ники,
   * предметы) показывать нельзя, админу список нужен целиком.
   */
  async allStudentsForTeacher(teacherId?: Types.ObjectId, onlyLinked = false) {
    const students = await this.tgUserModel.find({ role: 'student' }).lean().exec();
    const formatted = students.map((s) => {
      const isLinked = teacherId
        ? (s.links ?? []).some((l) => String(l.teacherId) === String(teacherId))
        : false;
      const linkedSubjects = (s.links ?? [])
        .filter((l) => !teacherId || String(l.teacherId) === String(teacherId))
        .map((l) => l.subject);

      return {
        id: String(s._id),
        name: displayName(s),
        username: s.username ?? null,
        isLinked,
        subjects: linkedSubjects.length ? linkedSubjects : (s.subjects ?? []),
      };
    });

    return (onlyLinked ? formatted.filter((s) => s.isLinked) : formatted).sort((a, b) => {
      if (a.isLinked && !b.isLinked) return -1;
      if (!a.isLinked && b.isLinked) return 1;
      return a.name.localeCompare(b.name, 'ru');
    });
  }

  private readonly freeSlotsCache = new Map<string, { data: FreeSlotsSnapshotResponse; cachedAt: number }>();
  private readonly CACHE_TTL_MS = 60_000;

  /** Мгновенная инвалидация кэша слепка свободных окон */
  invalidateFreeSlotsCache(): void {
    this.freeSlotsCache.clear();
  }

  /**
   * Получение слепка свободных окон всех преподавателей (для внешних калькуляторов Тильды).
   * Отдаёт исключительно публичные данные: даты, время, имена преподавателей и их предметы.
   * Конфиденциальные данные учеников строго исключены.
   */
  async getFreeSlotsSnapshot(params: {
    subject?: string;
    from?: string;
    to?: string;
    days?: number;
    teacherId?: string;
  }): Promise<FreeSlotsSnapshotResponse> {
    const from = params.from && isDate(params.from) ? params.from : todayISO();
    const daysCount = Math.min(60, Math.max(1, params.days ? Number(params.days) : 30));
    let to = params.to && isDate(params.to) ? params.to : addDays(from, daysCount - 1);
    if (to < from) to = from;

    const cacheKey = `${from}:${to}:${params.subject || ''}:${params.teacherId || ''}`;
    const cached = this.freeSlotsCache.get(cacheKey);
    if (cached && Date.now() - cached.cachedAt < this.CACHE_TTL_MS) {
      return cached.data;
    }

    // Собираем все понедельники в диапазоне
    const mondays: string[] = [];
    let curMonday = mondayOf(from);
    const endMonday = mondayOf(to);
    while (curMonday <= endMonday) {
      mondays.push(curMonday);
      curMonday = addDays(curMonday, 7);
    }

    // Получаем преподавателей
    let teachers = await this.listAllTeachers();
    if (params.teacherId) {
      teachers = teachers.filter((t) => t.id === params.teacherId);
    }
    if (params.subject) {
      teachers = teachers.filter((t) => t.subjects.includes(params.subject as never));
    }

    const WEEKDAY_NAMES = [
      'Понедельник',
      'Вторник',
      'Среда',
      'Четверг',
      'Пятница',
      'Суббота',
      'Воскресенье',
    ];

    // Собираем недели для каждого преподавателя
    const allSlots: PublicFreeSlot[] = [];

    await Promise.all(
      teachers.map(async (teacher) => {
        const teacherObjId = new Types.ObjectId(teacher.id);
        const weeks = await Promise.all(
          mondays.map((m) => this.buildWeek(teacherObjId, m)),
        );

        for (const weekSlots of weeks) {
          for (const s of weekSlots) {
            if (s.status === 'free' && s.date >= from && s.date <= to) {
              const wd = weekdayOf(s.date);
              allSlots.push({
                date: s.date,
                weekday: wd,
                weekdayName: WEEKDAY_NAMES[wd] ?? '',
                startTime: s.startTime,
                endTime: s.endTime,
                teacherId: teacher.id,
                teacherName: teacher.name,
                teacherUsername: teacher.username,
                subjects: teacher.subjects,
              });
            }
          }
        }
      }),
    );

    // Сортировка слотов: по дате, времени начала и имени учителя
    allSlots.sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        toMinutes(a.startTime) - toMinutes(b.startTime) ||
        a.teacherName.localeCompare(b.teacherName, 'ru'),
    );

    // Группировка по датам
    const byDate: Record<string, PublicFreeSlot[]> = {};
    for (const slot of allSlots) {
      if (!byDate[slot.date]) byDate[slot.date] = [];
      byDate[slot.date].push(slot);
    }

    // Группировка по преподавателям
    const byTeacher = teachers
      .map((t) => {
        const tSlots = allSlots.filter((s) => s.teacherId === t.id);
        return {
          teacherId: t.id,
          teacherName: t.name,
          teacherUsername: t.username,
          subjects: t.subjects,
          freeSlotsCount: tSlots.length,
          slots: tSlots,
        };
      })
      .filter((t) => t.freeSlotsCount > 0);

    // Группировка по предметам
    const bySubject: Record<
      string,
      { subject: string; freeSlotsCount: number; dates: string[]; teachersCount: number }
    > = {};

    for (const slot of allSlots) {
      for (const sub of slot.subjects) {
        if (!bySubject[sub]) {
          bySubject[sub] = { subject: sub, freeSlotsCount: 0, dates: [], teachersCount: 0 };
        }
        bySubject[sub].freeSlotsCount += 1;
        if (!bySubject[sub].dates.includes(slot.date)) {
          bySubject[sub].dates.push(slot.date);
        }
      }
    }

    // Подсчет уникальных учителей по предметам
    for (const sub of Object.keys(bySubject)) {
      const teachersForSub = new Set(
        allSlots.filter((s) => s.subjects.includes(sub)).map((s) => s.teacherId),
      );
      bySubject[sub].teachersCount = teachersForSub.size;
      bySubject[sub].dates.sort();
    }

    const uniqueSubjects = Array.from(
      new Set(allSlots.flatMap((s) => s.subjects)),
    ).sort();

    const response: FreeSlotsSnapshotResponse = {
      updatedAt: new Date().toISOString(),
      from,
      to,
      totalFreeSlots: allSlots.length,
      subjects: uniqueSubjects,
      slots: allSlots,
      byDate,
      byTeacher,
      bySubject,
    };

    this.freeSlotsCache.set(cacheKey, { data: response, cachedAt: Date.now() });
    return response;
  }

  /** Не наложится ли новое время на уже занятое в этот день. */
  private async findClash(
    teacherId: Types.ObjectId,
    date: string,
    times: { startTime: string; endTime: string },
    ignore: { id?: string; templateId?: string | null } = {},
  ): Promise<WeekSlot | null> {
    const week = await this.buildWeek(teacherId, mondayOf(date));
    return (
      week.find((s) => {
        if (s.date !== date) return false;
        // Само редактируемое окно с собой не конфликтует.
        if (ignore.id && String(s.id) === String(ignore.id)) return false;
        if (ignore.templateId && String(s.templateId ?? '') === String(ignore.templateId)) return false;
        return overlaps(s, times);
      }) ?? null
    );
  }

  private validateTimes(startTime: string, endTime: string) {
    if (!isTime(startTime) || !isTime(endTime)) {
      throw new BadRequestException('Время должно быть в формате ЧЧ:ММ');
    }
    if (toMinutes(endTime) <= toMinutes(startTime)) {
      throw new BadRequestException('Конец должен быть позже начала');
    }
  }

  /** Поля занятия имеют смысл только вместе со статусом «занятие». */
  private lessonFields(dto: {
    status?: string;
    studentId?: string;
    studentName?: string;
    subject?: string;
    topic?: string;
    comment?: string;
    homework?: string;
  }) {
    const status = (SLOT_STATUSES as readonly string[]).includes(dto.status ?? '')
      ? (dto.status as SlotStatus)
      : 'free';

    if (status !== 'lesson') return { status };

    if (dto.subject && !ALL_SUBJECTS.includes(dto.subject as never)) {
      throw new BadRequestException('Неизвестный предмет');
    }

    const homework = (dto.homework ?? '').trim().slice(0, 2000);
    const studentName = dto.studentId ? '' : (dto.studentName ?? '').trim().slice(0, 200);
    return {
      status,
      studentId: dto.studentId ? new Types.ObjectId(dto.studentId) : null,
      ...(studentName ? { studentName } : {}),
      subject: dto.subject || null,
      topic: (dto.topic ?? '').trim().slice(0, 200),
      comment: (dto.comment ?? '').trim().slice(0, 1000),
      homework: { text: homework, updatedAt: homework ? new Date() : null },
    };
  }

  /**
   * Создание окна. По умолчанию время повторяется каждую неделю бесконечно
   * (заводится шаблон); once делает разовое окно на одну дату.
   */
  async createSlot(teacherId: Types.ObjectId, dto: CreateSlotDto) {
    if (!isDate(dto.date)) throw new BadRequestException('Неверная дата');
    this.validateTimes(dto.startTime, dto.endTime);

    const clash = await this.findClash(teacherId, dto.date, dto);
    if (clash) throw new ConflictException(`Пересекается с ${clash.startTime}–${clash.endTime}`);

    const lesson = this.lessonFields(dto);

    if (dto.once) {
      const slot = await this.slotModel.create({
        teacherId,
        date: dto.date,
        startTime: dto.startTime,
        endTime: dto.endTime,
        ...lesson,
      });
      this.invalidateFreeSlotsCache();
      return { repeating: false, id: String(slot._id) };
    }

    const tpl = await this.templateModel.create({
      teacherId,
      weekday: weekdayOf(dto.date),
      startTime: dto.startTime,
      endTime: dto.endTime,
      startDate: dto.date,
    });

    // Повторяется только время. Всё остальное — свойство конкретной недели,
    // поэтому исключение заводим сразу, если преподаватель что-то указал.
    if (lesson.status !== 'free') {
      await this.slotModel.create({
        teacherId,
        templateId: tpl._id,
        date: dto.date,
        startTime: dto.startTime,
        endTime: dto.endTime,
        ...lesson,
      });
    }

    this.invalidateFreeSlotsCache();
    return { repeating: true, id: String(tpl._id) };
  }

  /** Разбирает id окна: реальная запись или развёртка шаблона. */
  private parseSlotId(id: string) {
    if (id.startsWith('t:')) {
      const [, templateId, date] = id.split(':');
      return { virtual: true as const, templateId, date };
    }
    return { virtual: false as const, id };
  }

  /** Находит или создаёт запись-исключение для конкретной даты. */
  private async materialize(teacherId: Types.ObjectId, rawId: string) {
    const parsed = this.parseSlotId(rawId);

    if (!parsed.virtual) {
      return this.slotModel.findOne({ _id: parsed.id, teacherId }).exec();
    }

    const tpl = await this.templateModel.findOne({ _id: parsed.templateId, teacherId }).exec();
    if (!tpl) return null;

    const existing = await this.slotModel
      .findOne({ teacherId, templateId: tpl._id, date: parsed.date })
      .exec();
    if (existing) return existing;

    return this.slotModel.create({
      teacherId,
      templateId: tpl._id,
      date: parsed.date,
      startTime: tpl.startTime,
      endTime: tpl.endTime,
      status: 'free',
    });
  }

  /**
   * Правка окна. Статус, ученик и предмет всегда касаются одной даты — это
   * свойства занятия, а не расписания вообще. Область спрашивается только
   * про время.
   */
  async updateSlot(teacherId: Types.ObjectId, rawId: string, dto: UpdateSlotDto) {
    const slot = await this.materialize(teacherId, rawId);
    if (!slot) throw new NotFoundException('Окно не найдено');

    const times = {
      startTime: dto.startTime || slot.startTime,
      endTime: dto.endTime || slot.endTime,
    };
    const timeChanged = times.startTime !== slot.startTime || times.endTime !== slot.endTime;

    if (timeChanged) {
      this.validateTimes(times.startTime, times.endTime);
      const clash = await this.findClash(teacherId, slot.date, times, {
        id: String(slot._id),
        templateId: slot.templateId ? String(slot.templateId) : null,
      });
      if (clash) throw new ConflictException(`Пересекается с ${clash.startTime}–${clash.endTime}`);
    }

    if (dto.status !== undefined) {
      if (!(SLOT_STATUSES as readonly string[]).includes(dto.status)) {
        throw new BadRequestException('Неизвестный статус');
      }
      slot.status = dto.status as SlotStatus;
      // Ученик и предмет имеют смысл только у занятия.
      if (slot.status !== 'lesson') {
        slot.studentId = null;
        slot.studentIds = [];
        slot.studentName = '';
        slot.subject = null;
        slot.topic = '';
        slot.comment = '';
        slot.homework = { text: '', updatedAt: null };
      }
    }

    if (dto.topic !== undefined) slot.topic = dto.topic.trim().slice(0, 200);
    if (dto.comment !== undefined) slot.comment = dto.comment.trim().slice(0, 1000);
    if (dto.homework !== undefined) {
      const text = dto.homework.trim().slice(0, 2000);
      slot.homework = { text, updatedAt: text ? new Date() : null };
    }
    if (dto.studentId !== undefined) {
      const sOid = dto.studentId ? new Types.ObjectId(dto.studentId) : null;
      slot.studentId = sOid;
      slot.studentIds = sOid ? [sOid] : [];
      if (dto.studentId && dto.studentName === undefined) {
        slot.studentName = '';
      }
    }
    if (dto.studentName !== undefined) {
      slot.studentName = slot.studentId ? '' : dto.studentName.trim().slice(0, 200);
      if (!slot.studentId) {
        slot.studentIds = [];
      }
    }
    if (dto.subject !== undefined) {
      if (dto.subject && !ALL_SUBJECTS.includes(dto.subject as never)) {
        throw new BadRequestException('Неизвестный предмет');
      }
      slot.subject = dto.subject || null;
    }

    // Перенос времени на все будущие недели: закрываем старый шаблон
    // вчерашним днём и заводим новый — прошлые недели не переписываются.
    if (timeChanged && dto.scope === 'future' && slot.templateId) {
      const tpl = await this.templateModel.findOne({ _id: slot.templateId, teacherId }).exec();
      if (tpl) {
        const fresh = await this.templateModel.create({
          teacherId,
          weekday: tpl.weekday,
          startTime: times.startTime,
          endTime: times.endTime,
          startDate: slot.date,
          endDate: tpl.endDate,
        });

        if (tpl.startDate >= slot.date) await tpl.deleteOne();
        else {
          tpl.endDate = addDays(slot.date, -1);
          await tpl.save();
        }

        // Занятия будущих недель переезжают вместе со временем.
        await this.slotModel.updateMany(
          { teacherId, templateId: tpl._id, date: { $gte: slot.date } },
          { templateId: fresh._id, startTime: times.startTime, endTime: times.endTime },
        );
        slot.templateId = fresh._id as Types.ObjectId;
      }
    }

    slot.startTime = times.startTime;
    slot.endTime = times.endTime;
    await slot.save();

    this.invalidateFreeSlotsCache();
    return { ok: true };
  }

  async removeSlot(teacherId: Types.ObjectId, rawId: string, scope: 'single' | 'future') {
    const parsed = this.parseSlotId(rawId);

    const existing = parsed.virtual
      ? null
      : await this.slotModel.findOne({ _id: parsed.id, teacherId }).exec();

    const templateId = parsed.virtual ? parsed.templateId : existing?.templateId;
    const date = parsed.virtual ? parsed.date : existing?.date;
    if (!date) throw new NotFoundException('Окно не найдено');

    if (scope === 'future' && templateId) {
      const tpl = await this.templateModel.findOne({ _id: templateId, teacherId }).exec();
      if (tpl) {
        if (tpl.startDate >= date) await tpl.deleteOne();
        else {
          tpl.endDate = addDays(date, -1);
          await tpl.save();
        }
        await this.slotModel.deleteMany({ teacherId, templateId: tpl._id, date: { $gte: date } });
      }
      this.invalidateFreeSlotsCache();
      return { message: 'Окно убрано со всех будущих недель' };
    }

    if (parsed.virtual) {
      // Шаблон цел — на этой неделе ставим пометку «убрано».
      await this.slotModel.findOneAndUpdate(
        { teacherId, templateId, date },
        { teacherId, templateId, date, deleted: true, startTime: '00:00', endTime: '00:01' },
        { upsert: true },
      );
      this.invalidateFreeSlotsCache();
      return { message: 'Окно убрано на этой неделе' };
    }

    if (existing!.templateId) {
      existing!.deleted = true;
      existing!.studentId = null;
      await existing!.save();
    } else {
      await existing!.deleteOne();
    }
    this.invalidateFreeSlotsCache();
    return { message: 'Окно удалено' };
  }
}
