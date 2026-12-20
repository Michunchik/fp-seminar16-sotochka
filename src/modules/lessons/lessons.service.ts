import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { refMatch } from '../../common/ref-match';
import { BlockType, Lesson, LessonDocument } from '../../schemas/lesson.schema';
import { Topic, TopicDocument } from '../../schemas/topic.schema';
import { UserDocument, UserRole } from '../../schemas/user.schema';
import { ContentAccessService } from '../content/content-access.service';
import { CreateLessonDto, ReorderLessonsDto, UpdateLessonDto } from './dto/lesson.dto';

@Injectable()
export class LessonsService {
  constructor(
    @InjectModel(Lesson.name) private lessonModel: Model<LessonDocument>,
    @InjectModel(Topic.name) private topicModel: Model<TopicDocument>,
    private access: ContentAccessService,
  ) {}

  async create(user: UserDocument, dto: CreateLessonDto) {
    const topic = await this.access.assertTopic(user, dto.topicId);
    const orderIndex = dto.orderIndex ?? (await this.nextOrderIndex(topic));
    return this.lessonModel.create({ ...dto, orderIndex, blocks: this.normalizeBlocks(dto.blocks) });
  }

  /**
   * Следующая позиция урока в теме.
   *
   * Счётчик двигается атомарным $inc на самой теме. Прежний способ — прочитать
   * максимум и записать «максимум + 1» — при параллельном создании выдаёт всем
   * запросам одно и то же число: две вкладки учителя, два преподавателя на одном
   * курсе или импорт складывают уроки на одну позицию, и порядок в дереве
   * становится произвольным.
   *
   * Уникальный индекс с повтором при конфликте здесь не годится: перестановка
   * мышью пишет позиции пачкой (bulkWrite), и на промежуточных состояниях две
   * записи законно делят номер — такой индекс ронял бы легальную операцию.
   */
  private async nextOrderIndex(topic: TopicDocument): Promise<number> {
    // Тема уже прочитана проверкой прав, поэтому в обычном случае остаётся
    // ровно один запрос — сам $inc. Разгон счётчика нужен только тому, что
    // заведено до его появления, и случается на теме один раз за всё время.
    if (topic.lessonSeq === undefined || topic.lessonSeq === null) {
      const last = await this.lessonModel
        .findOne({ topicId: refMatch(topic._id) })
        .sort({ orderIndex: -1 })
        .select('orderIndex')
        .lean()
        .exec();
      // условие $exists обязательно: два параллельных создания на такой теме
      // дойдут сюда оба, и без него второе сбросило бы уже разогнанный счётчик
      await this.topicModel
        .updateOne(
          { _id: topic._id, lessonSeq: { $exists: false } },
          { $set: { lessonSeq: (last?.orderIndex ?? -1) + 1 } },
        )
        .exec();
    }

    const updated = await this.topicModel
      .findByIdAndUpdate(topic._id, { $inc: { lessonSeq: 1 } }, { new: true, projection: 'lessonSeq' })
      .exec();
    return (updated?.lessonSeq ?? 1) - 1;
  }

  /**
   * Ученику черновики не отдаём: пока учитель пишет урок, для ученика его как
   * будто нет. Раньше незаконченные уроки появлялись в списке темы сразу.
   */
  async findByTopic(topicId: string, user?: UserDocument) {
    let scope: Set<string> | null = null;
    let testCap: number | null = null;
    let allowlist: Set<string> | null = null;
    if (user) {
      const topic = await this.topicModel.findById(topicId).exec();
      if (!topic) throw new NotFoundException('Тема не найдена');
      // курс-черновик закрыт целиком, вместе с содержимым своих тем
      await this.access.assertCourseVisible(user, topic.courseId.toString());
      // тема вне демо-охвата — как будто в ней нет уроков
      scope = await this.access.demoScopeIfNeeded(user, topic.courseId.toString());
      if (scope && !scope.has(topicId)) return [];
      testCap = this.access.demoTestsPerLessonCap(user, topic.courseId.toString());
      allowlist = this.access.demoLessonAllowlist(user, topic.courseId.toString(), topicId);
    }
    const filter: Record<string, unknown> = { topicId: refMatch(topicId) };
    if (user?.role === UserRole.STUDENT) filter.isPublished = true;
    let lessons = await this.lessonModel.find(filter).sort({ orderIndex: 1, _id: 1 }).exec();
    if (allowlist) lessons = lessons.filter((l) => allowlist!.has(l._id.toString()));
    return this.applyTestCap(lessons, testCap);
  }

  /**
   * Все уроки курса разом. Дерево структуры иначе делало бы по запросу на
   * каждую тему — на курсе с 12 модулями это десятки запросов на один рендер.
   */
  async findByCourse(courseId: string, user?: UserDocument) {
    if (user) await this.access.assertCourseVisible(user, courseId);
    const topics = await this.topicModel.find({ courseId: refMatch(courseId) }).select('_id').lean().exec();
    let ids = topics.map((t) => t._id);
    let testCap: number | null = null;
    let allowlistByTopic: Map<string, Set<string>> | null = null;
    if (user) {
      const scope = await this.access.demoScopeIfNeeded(user, courseId);
      if (scope) ids = ids.filter((id) => scope.has(id.toString()));
      testCap = this.access.demoTestsPerLessonCap(user, courseId);

      // точечные ограничения по урокам проверяются только у тем, у которых
      // они вообще могут быть настроены — не гонять это правило по всем
      // темам курса, когда обычно оно не задано ни у одной из них
      for (const id of ids) {
        const allowed = this.access.demoLessonAllowlist(user, courseId, id.toString());
        if (allowed) {
          allowlistByTopic ??= new Map();
          allowlistByTopic.set(id.toString(), allowed);
        }
      }
    }
    const filter: Record<string, unknown> = { topicId: refMatch(ids) };
    if (user?.role === UserRole.STUDENT) filter.isPublished = true;
    let lessons = await this.lessonModel.find(filter).sort({ orderIndex: 1, _id: 1 }).exec();
    if (allowlistByTopic) {
      const map = allowlistByTopic;
      lessons = lessons.filter((l) => {
        const allowed = map.get(l.topicId.toString());
        return !allowed || allowed.has(l._id.toString());
      });
    }
    return this.applyTestCap(lessons, testCap);
  }

  async findOne(id: string, user?: UserDocument) {
    const lesson = await this.lessonModel.findById(id).exec();
    if (!lesson) throw new NotFoundException('Урок не найден');
    // черновик по прямой ссылке ученику тоже не открываем
    if (!lesson.isPublished && user?.role === UserRole.STUDENT) {
      throw new NotFoundException('Урок не найден');
    }
    // и урок внутри курса-черновика — тоже: 404, а не 403, чтобы по ответу
    // нельзя было пересчитать, какие материалы школа готовит
    if (user?.role === UserRole.STUDENT) {
      const topic = await this.topicModel.findById(lesson.topicId).select('courseId').lean().exec();
      const visible = topic && (await this.access.isCourseVisible(user, String(topic.courseId)));
      if (!visible) throw new NotFoundException('Урок не найден');

      // прямая ссылка на урок вне демо-охвата — тем же кодом ответа
      const scope = topic && (await this.access.demoScopeIfNeeded(user, String(topic.courseId)));
      if (scope && !scope.has(String(lesson.topicId))) throw new NotFoundException('Урок не найден');

      if (topic) {
        const allowlist = this.access.demoLessonAllowlist(user, String(topic.courseId), String(lesson.topicId));
        if (allowlist && !allowlist.has(String(lesson._id))) throw new NotFoundException('Урок не найден');

        const cap = this.access.demoTestsPerLessonCap(user, String(topic.courseId));
        this.applyTestCap([lesson], cap);
      }
    }
    return lesson;
  }

  async update(user: UserDocument, id: string, dto: UpdateLessonDto) {
    const lesson = await this.access.assertLesson(user, id);
    // перенос урока в другую тему (перетаскивание в дереве): право нужно и на
    // тему-приёмник, иначе урок можно переложить в чужой курс
    if (dto.topicId && dto.topicId !== lesson.topicId.toString()) {
      await this.access.assertTopic(user, dto.topicId);
    }
    const payload: Record<string, unknown> = { ...dto };
    // порядок блоков задаётся их позицией в массиве, а не полем order с клиента:
    // так перетаскивание в редакторе не требует пересчёта индексов на фронте
    if (dto.blocks) payload.blocks = this.normalizeBlocks(dto.blocks);
    return this.lessonModel.findByIdAndUpdate(id, payload, { new: true }).exec();
  }

  async remove(user: UserDocument, id: string) {
    await this.access.assertLesson(user, id);
    await this.lessonModel.findByIdAndDelete(id).exec();
    return { deleted: true };
  }

  async reorder(user: UserDocument, topicId: string, dto: ReorderLessonsDto) {
    await this.access.assertTopic(user, topicId);
    await this.lessonModel.bulkWrite(
      dto.ids.map((id, index) => ({
        updateOne: { filter: { _id: id, topicId: refMatch(topicId) }, update: { $set: { orderIndex: index } } },
      })),
    );
    return this.findByTopic(topicId, user);
  }

  private normalizeBlocks(blocks?: { order?: number }[]) {
    return (blocks ?? []).map((b, index) => ({ ...b, order: index }));
  }

  /**
   * Обрезка блоков-тестов демо-ученику до первых N (см.
   * ContentAccessService.demoTestsPerLessonCap) — теория и вебинары урока
   * остаются нетронутыми, ограничивается только банк тестов внутри него.
   * Правит документ в памяти без сохранения: ответ на чтение, в базу ничего
   * не пишем.
   */
  private applyTestCap(lessons: LessonDocument[], cap: number | null): LessonDocument[] {
    if (cap === null) return lessons;
    lessons.forEach((lesson) => {
      let seen = 0;
      lesson.blocks = lesson.blocks.filter((b) => {
        if (b.type !== BlockType.TEST) return true;
        seen++;
        return seen <= cap;
      }) as typeof lesson.blocks;
    });
    return lessons;
  }
}
