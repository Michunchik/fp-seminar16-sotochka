import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { refMatch } from '../../common/ref-match';
import { Test, TestDocument, QuestionType } from '../../schemas/test.schema';
import { Course, CourseDocument } from '../../schemas/course.schema';
import { Topic, TopicDocument } from '../../schemas/topic.schema';
import { Lesson, LessonDocument } from '../../schemas/lesson.schema';
import { UserDocument, UserRole } from '../../schemas/user.schema';
import { ContentAccessService } from '../content/content-access.service';
import { CreateTestDto, UpdateTestDto } from './dto/test.dto';

@Injectable()
export class TestsService {
  constructor(
    @InjectModel(Test.name) private testModel: Model<TestDocument>,
    @InjectModel(Course.name) private courseModel: Model<CourseDocument>,
    @InjectModel(Topic.name) private topicModel: Model<TopicDocument>,
    @InjectModel(Lesson.name) private lessonModel: Model<LessonDocument>,
    private access: ContentAccessService,
  ) {}

  /**
   * Тесты для прикрепления к домашнему заданию — не «все тесты школы», а
   * только по предметам этого учителя (plus те, что завёл он сам — даже если
   * subject почему-то не проставился). Раньше предмет искали цепочкой
   * урок → тема → курс на чтении — но lessonId части тестов уже осиротел
   * (урок пересобрали или удалили), и такой join на реальных данных молча
   * возвращал пусто. Теперь subject — поле самого теста, простановленное
   * один раз при создании (см. create), а не вычисляемое каждый раз заново.
   */
  async findAssignable(user: UserDocument) {
    if (user.role === UserRole.ADMIN) {
      return this.testModel.find({}).sort({ createdAt: -1 }).exec();
    }

    const subjects = user.teacherProfile?.subjects ?? [];
    return this.testModel
      .find({ $or: [{ subject: { $in: subjects } }, { createdBy: user._id }] })
      .sort({ createdAt: -1 })
      .exec();
  }

  /**
   * Предмет теста — на записи, не на чтении (см. findAssignable). Явно
   * указанный в dto приоритетнее: у урока предмет один (курс), а тест мог
   * когда-то переехать между курсами разных предметов, и dto.subject даёт
   * автору поправить это руками, не трогая lessonId.
   */
  async create(dto: CreateTestDto, user: UserDocument) {
    const subject = dto.subject ?? (dto.lessonId ? await this.subjectOfLesson(dto.lessonId) : null);
    // учитель заводит тесты только по своим предметам (и в своих уроках)
    if (subject) this.access.assertSubject(user, subject as never);
    return this.testModel.create({
      ...dto,
      subject,
      createdBy: user._id,
      maxScore: sumPoints(dto.questions),
    });
  }

  private async subjectOfLesson(lessonId: string): Promise<string | null> {
    const lesson = await this.lessonModel.findById(lessonId).select('topicId').lean().exec();
    if (!lesson) return null;
    const topic = await this.topicModel.findById(lesson.topicId).select('courseId').lean().exec();
    if (!topic) return null;
    const course = await this.courseModel.findById(topic.courseId).select('subject').lean().exec();
    return course?.subject ?? null;
  }

  /**
   * Тесты урока. Ссылка сверяется через refMatch, а не сырым значением:
   * ссылочные поля лежат в базе и строкой, и ObjectId (см. common/ref-match.ts).
   * Сырой фильтр находил только то, что легло строкой, — тест, сохранённый с
   * настоящим ObjectId, в своём уроке молча не показывался.
   *
   * Ученику ключи не отдаём: этот же список обслуживает страницу урока.
   */
  async findAll(user?: UserDocument, lessonId?: string) {
    const filter = lessonId ? { lessonId: refMatch(lessonId) } : {};
    if (user?.role === UserRole.STUDENT) {
      // без урока ученику список не отдаём (раньше отдавались вопросы всех
      // тестов школы); по уроку — только если ему разрешён сам урок
      if (!lessonId || !(await this.access.studentMayUseLesson(user, lessonId))) return [];
    }
    const tests = await this.testModel.find(filter).sort({ createdAt: -1 }).exec();
    if (user?.role === UserRole.STUDENT) return tests.map((test) => this.sanitizeForStudent(test));
    return tests;
  }

  // Полная версия — для учителя/админа в конструкторе теста, с правильными ответами.
  async findOneFull(id: string): Promise<TestDocument> {
    const test = await this.testModel.findById(id).exec();
    if (!test) throw new NotFoundException('Тест не найден');
    return test;
  }

  /** Менять и удалять тест может автор, учитель предмета теста или админ. */
  private async assertCanEdit(id: string, user: UserDocument): Promise<void> {
    const test = await this.testModel.findById(id).select('subject createdBy lessonId').lean().exec();
    if (!test) throw new NotFoundException('Тест не найден');
    if (user.role === UserRole.ADMIN) return;
    if (test.createdBy && String(test.createdBy) === String(user._id)) return;
    const subject = test.subject ?? (test.lessonId ? await this.subjectOfLesson(String(test.lessonId)) : null);
    if (subject && this.access.canAuthorSubject(user, subject as never)) return;
    throw new ForbiddenException('Этот тест относится к предмету, который вы не ведёте');
  }

  async update(id: string, dto: UpdateTestDto, user: UserDocument) {
    await this.assertCanEdit(id, user);
    // maxScore пересчитываем только если вопросы реально пришли в патче —
    // иначе правка одного title молча обнулила бы сумму баллов.
    const patch = dto.questions ? { ...dto, maxScore: sumPoints(dto.questions) } : dto;
    const test = await this.testModel.findByIdAndUpdate(id, patch, { new: true }).exec();
    if (!test) throw new NotFoundException('Тест не найден');
    return test;
  }

  async remove(id: string, user: UserDocument) {
    await this.assertCanEdit(id, user);
    const result = await this.testModel.findByIdAndDelete(id).exec();
    if (!result) throw new NotFoundException('Тест не найден');
    return { deleted: true };
  }

  /**
   * Версия теста для ученика во время прохождения — без ключей ответов.
   * Критично для MATCHING: нельзя просто убрать isCorrect, потому что сам
   * порядок/связка option.text <-> option.matchKey уже раскрывает пару.
   * Поэтому для matching отдаём left-колонку (тексты) отдельно от
   * перемешанной right-колонки (уникальные matchKey), без связи между ними.
   */
  sanitizeForStudent(test: TestDocument) {
    return {
      _id: test._id,
      title: test.title,
      timeLimitMinutes: test.timeLimitMinutes,
      maxAttempts: test.maxAttempts,
      maxScore: test.maxScore,
      type: test.type,
      questions: test.questions
        .sort((a, b) => a.orderIndex - b.orderIndex)
        .map((q) => {
          const base = { _id: (q as any)._id, type: q.type, text: q.text, orderIndex: q.orderIndex, points: q.points };

          if (q.type === QuestionType.SINGLE || q.type === QuestionType.MULTIPLE) {
            return {
              ...base,
              options: q.options.map((o) => ({ _id: (o as any)._id, text: o.text })),
            };
          }

          if (q.type === QuestionType.MATCHING) {
            const leftItems = q.options.map((o) => ({ _id: (o as any)._id, text: o.text }));
            const rightItems = shuffle([...new Set(q.options.map((o) => o.matchKey))]);
            return { ...base, leftItems, rightItems };
          }

          // NUMERIC / ESSAY — никаких options/numericAnswer не отдаём вообще
          return base;
        }),
    };
  }
}

function sumPoints(questions: { points: number }[]): number {
  return questions.reduce((sum, q) => sum + (q.points || 0), 0);
}

function shuffle<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}
