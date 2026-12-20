import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { refMatch } from '../../common/ref-match';
import { TopicProgress, TopicProgressDocument, TopicProgressStatus } from '../../schemas/topic-progress.schema';
import { Topic, TopicDocument } from '../../schemas/topic.schema';
import { Lesson, LessonDocument } from '../../schemas/lesson.schema';
import { TestAttempt, TestAttemptDocument } from '../../schemas/test-attempt.schema';
import { User, UserDocument } from '../../schemas/user.schema';
import { ContentAccessService } from '../content/content-access.service';

const TEST_ID_RE = /t_[a-f0-9]{6,16}/i;

@Injectable()
export class ProgressService {
  constructor(
    @InjectModel(TopicProgress.name) private progressModel: Model<TopicProgressDocument>,
    @InjectModel(Topic.name) private topicModel: Model<TopicDocument>,
    @InjectModel(Lesson.name) private lessonModel: Model<LessonDocument>,
    @InjectModel(TestAttempt.name) private testAttemptModel: Model<TestAttemptDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    private access: ContentAccessService,
  ) {}

  // чтение — через refMatch (ссылки в базе двух форм); фильтры upsert'ов ниже
  // намеренно оставлены точными: с $in документ не создать
  findForStudent(studentId: string) {
    return this.progressModel
      .find({ studentId: refMatch(studentId) })
      .populate('topicId', 'title courseId')
      .exec();
  }

  async setStatus(studentId: string, topicId: string, status: TopicProgressStatus, masteryScore?: number) {
    return this.progressModel.findOneAndUpdate(
      { studentId, topicId },
      { status, masteryScore: masteryScore ?? null, updatedAt: new Date() },
      { upsert: true, new: true },
    );
  }

  /**
   * Пересчёт AVAILABLE/LOCKED по графу зависимостей (DAG): тема доступна,
   * когда все depends_on темы уже MASTERED. Вызывается по требованию
   * (POST /students/:id/progress/recompute), а не на каждый рендер —
   * дёшево при десятках тем на ученика.
   *
   * Автоматическая простановка MASTERED по результатам тестов/ДЗ — следующий
   * шаг (не входит в этот MVP-проход): сюда нужно будет добавить вызов после
   * grading в AttemptsService/HomeworkService.
   */
  async recompute(studentId: string) {
    const topics = await this.topicModel.find().exec();
    const progressDocs = await this.progressModel.find({ studentId }).exec();
    const statusByTopic = new Map(progressDocs.map((p) => [p.topicId.toString(), p.status]));

    for (const topic of topics) {
      const topicId = (topic as any)._id.toString();
      if (statusByTopic.get(topicId) === TopicProgressStatus.MASTERED) continue;

      const deps = topic.dependencies.map((d) => d.toString());
      const allDepsMastered = deps.every((d) => statusByTopic.get(d) === TopicProgressStatus.MASTERED);
      const nextStatus = allDepsMastered ? TopicProgressStatus.AVAILABLE : TopicProgressStatus.LOCKED;

      if (statusByTopic.get(topicId) !== nextStatus) {
        await this.progressModel.findOneAndUpdate(
          { studentId, topicId },
          { status: nextStatus, updatedAt: new Date() },
          { upsert: true },
        );
      }
    }

    return this.findForStudent(studentId);
  }

  /**
   * Прогресс по тестам курса — единственная опора прогресс-бара на странице курса.
   * Намеренно НЕ учитывает открытие уроков/материалов: открыл — не значит прошёл.
   * Процент — прямая пропорция «пройдено тестов / всего тестов в курсе».
   *
   * «Тест в курсе» — блок урока type=test с непустым url: сам блок ссылается на
   * снапшот варианта тренажёра (testId вида t_xxxxxx) по ссылке или прямому ID.
   * test_snapshots.courseId/lessonId для этого не годится — тренажёр создаёт
   * вариант без привязки к уроку, привязка появляется только когда его
   * вставляют блоком в конкретный урок.
   */
  async courseTestProgress(courseId: string, studentId: string) {
    // студент нужен целиком, а не только id — demoScopeIfNeeded смотрит его
    // studentProfile.isDemo/demoCourseIds, чтобы демо-ученику прогресс-бар
    // не считал тесты за пределами открытых ему тем
    const student = await this.userModel.findById(studentId).exec();
    const paid = student ? this.access.paidCourseScope(student) : null;
    const demoScope =
      paid && !paid.has(String(courseId))
        ? new Set<string>() // курс не оплачен — прогресс по нему пуст
        : student
          ? await this.access.demoScopeIfNeeded(student, courseId)
          : null;

    const topics = await this.topicModel
      .find({ courseId: refMatch(courseId) })
      .select('title orderIndex parentId')
      .sort({ orderIndex: 1 })
      .lean()
      .exec();
    const topicIds = topics.map((t) => t._id);
    const topicById = new Map(topics.map((t) => [String(t._id), t]));

    // «Задание N» верхнего уровня для темы: сама тема, если у неё нет родителя,
    // иначе родитель. Глубже одного уровня подтем схема курса не допускает.
    const topLevelOf = (topicId: string): { id: string; title: string; order: number } | null => {
      const t = topicById.get(topicId);
      if (!t) return null;
      if (!t.parentId) return { id: String(t._id), title: t.title, order: t.orderIndex };
      const parent = topicById.get(String(t.parentId));
      if (!parent) return { id: String(t._id), title: t.title, order: t.orderIndex };
      return { id: String(parent._id), title: parent.title, order: parent.orderIndex };
    };

    const lessons = await this.lessonModel
      .find({ topicId: refMatch(topicIds), isPublished: true })
      .select('topicId title orderIndex blocks')
      .sort({ orderIndex: 1 })
      .lean()
      .exec();

    // Группируем по уроку (один урок = одна тема, блоки-тесты внутри — её части),
    // а уроки — по разделу курса верхнего уровня («Задание N»), в порядке программы.
    // Заголовок теста в блоке (content) не заполняется при массовой генерации,
    // поэтому вместо «названия теста» отдаём позицию части — фронт подписывает
    // «часть N» сам, без обращения к пустому полю.
    const topicGroups = new Map<
      string,
      { topicId: string; topicTitle: string; order: number; lessons: { lessonId: string; lessonTitle: string; tests: { testId: string; partIndex: number }[] }[] }
    >();
    const seenTestIds = new Set<string>();
    let totalTests = 0;

    const testCap = student ? this.access.demoTestsPerLessonCap(student, courseId) : null;

    for (const lesson of lessons) {
      // демо-ученику — только темы, к которым реально есть доступ; иначе счётчик
      // «X из 530» считал бы весь курс, а видно ему только пару его тем
      if (demoScope && !demoScope.has(String((lesson as any).topicId))) continue;

      if (student) {
        const allowlist = this.access.demoLessonAllowlist(student, courseId, String((lesson as any).topicId));
        if (allowlist && !allowlist.has(String((lesson as any)._id))) continue;
      }

      const lessonTests: { testId: string; partIndex: number }[] = [];
      for (const block of lesson.blocks ?? []) {
        if (testCap !== null && lessonTests.length >= testCap) break;
        if (block.type !== 'test' || !block.url) continue;
        const match = block.url.match(TEST_ID_RE);
        const testId = match?.[0];
        if (!testId || seenTestIds.has(testId)) continue;
        seenTestIds.add(testId);
        lessonTests.push({ testId, partIndex: lessonTests.length });
      }
      if (lessonTests.length === 0) continue;

      const top = topLevelOf(String((lesson as any).topicId));
      if (!top) continue;

      if (!topicGroups.has(top.id)) {
        topicGroups.set(top.id, { topicId: top.id, topicTitle: top.title, order: top.order, lessons: [] });
      }
      topicGroups.get(top.id)!.lessons.push({
        lessonId: String((lesson as any)._id),
        lessonTitle: lesson.title,
        tests: lessonTests,
      });
      totalTests += lessonTests.length;
    }

    if (totalTests === 0) {
      return { totalTests: 0, completedTests: 0, percent: 0, topics: [] };
    }

    const attempts = await this.testAttemptModel
      .find({ userId: studentId, testId: { $in: [...seenTestIds] } })
      .sort({ createdAt: -1 })
      .select('testId score maxScore percentage createdAt')
      .lean()
      .exec();

    const latestByTestId = new Map<string, (typeof attempts)[number]>();
    for (const attempt of attempts) {
      if (!latestByTestId.has(attempt.testId)) latestByTestId.set(attempt.testId, attempt);
    }

    let completedTests = 0;
    const enrichedTopics = [...topicGroups.values()]
      .sort((a, b) => a.order - b.order)
      .map((group) => {
        const lessons = group.lessons.map((lg) => {
          const tests = lg.tests.map((t) => {
            const attempt = latestByTestId.get(t.testId);
            if (attempt) completedTests += 1;
            return {
              testId: t.testId,
              partIndex: t.partIndex,
              completed: !!attempt,
              score: attempt?.score ?? null,
              maxScore: attempt?.maxScore ?? null,
              percentage: attempt?.percentage ?? null,
              attemptedAt: attempt?.createdAt ?? null,
            };
          });
          return {
            lessonId: lg.lessonId,
            lessonTitle: lg.lessonTitle,
            totalTests: tests.length,
            completedTests: tests.filter((t) => t.completed).length,
            tests,
          };
        });
        const topicTotal = lessons.reduce((n, l) => n + l.totalTests, 0);
        const topicCompleted = lessons.reduce((n, l) => n + l.completedTests, 0);
        return {
          topicId: group.topicId,
          topicTitle: group.topicTitle,
          totalTests: topicTotal,
          completedTests: topicCompleted,
          lessons,
        };
      });

    return {
      totalTests,
      completedTests,
      percent: Math.round((completedTests / totalTests) * 100),
      topics: enrichedTopics,
    };
  }
}
