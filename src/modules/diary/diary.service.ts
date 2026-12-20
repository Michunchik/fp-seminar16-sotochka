import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { isRestrictedDemo } from '../../common/demo-access';
import { msk } from '../../common/msk';
import { refMatch } from '../../common/ref-match';
import { Attempt, AttemptDocument, AttemptStatus } from '../../schemas/attempt.schema';
import { Homework, HomeworkDocument } from '../../schemas/homework.schema';
import { HomeworkSubmission, HomeworkSubmissionDocument } from '../../schemas/homework-submission.schema';
import { TestAttempt, TestAttemptDocument } from '../../schemas/test-attempt.schema';
import { TestSnapshot, TestSnapshotDocument } from '../../schemas/test-snapshot.schema';
import { User, UserDocument, UserRole } from '../../schemas/user.schema';
import { hasRealWork } from '../homework/homework-work';
import { IntegrationService } from '../integration/integration.service';

const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

const ymd = (d: Date) => msk(d).date;
const shift = (days: number) => ymd(new Date(Date.now() + days * 86_400_000));

export type DiaryEntry =
  | {
      kind: 'lesson';
      id: string;
      date: string;
      time: string;
      endTime: string;
      subject: string | null;
      topic: string;
      comment: string;
      homework: string;
      teacher: string;
      past: boolean;
      /** Идёт прямо сейчас (по Москве). */
      live: boolean;
    }
  | {
      kind: 'homework';
      id: string;
      date: string;
      time: string;
      title: string;
      description: string;
      teacher: string;
      overdue: boolean;
      state: 'todo' | 'submitted' | 'graded';
      grade: number | null;
    }
  | {
      kind: 'result';
      id: string;
      date: string;
      time: string;
      title: string;
      score: number;
      maxScore: number;
      /** null — в тесте только развёрнутые ответы, их ещё проверяет преподаватель */
      percent: number | null;
    };

/**
 * Дневник ученика: занятия из Telegram, домашние задания платформы и
 * результаты тестов — одной лентой по дням и со сводкой за период.
 *
 * Сами данные лежат в трёх местах и остаются там: сюда они только сшиваются
 * на чтение. Доступ жёсткий — ученик видит своё, преподаватель только
 * привязанных к нему учеников (те же два источника, что для выдачи ДЗ).
 */
@Injectable()
export class DiaryService {
  constructor(
    @InjectModel(Homework.name) private homeworkModel: Model<HomeworkDocument>,
    @InjectModel(HomeworkSubmission.name) private submissionModel: Model<HomeworkSubmissionDocument>,
    @InjectModel(Attempt.name) private attemptModel: Model<AttemptDocument>,
    @InjectModel(TestAttempt.name) private testAttemptModel: Model<TestAttemptDocument>,
    @InjectModel(TestSnapshot.name) private snapshotModel: Model<TestSnapshotDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    private integration: IntegrationService,
  ) {}

  /** Чей дневник открывается и можно ли его показывать этому пользователю. */
  private async resolveStudent(user: UserDocument, studentId?: string): Promise<string> {
    if (user.role === UserRole.STUDENT) {
      if (isRestrictedDemo(user.studentProfile)) {
        throw new ForbiddenException('Дневник доступен на полном доступе');
      }
      return String(user._id);
    }
    if (!studentId || !Types.ObjectId.isValid(studentId)) {
      throw new BadRequestException('Укажите ученика');
    }
    if (user.role === UserRole.TEACHER) {
      const bound = await this.integration.boundStudentIds(user);
      if (!bound.has(String(studentId))) throw new ForbiddenException('Это не ваш ученик');
    }
    return studentId;
  }

  /** Ученики учителя для выбора в дневнике: закреплённые и связанные через Telegram, без демо. */
  async boundStudents(user: UserDocument) {
    const ids = [...(await this.integration.boundStudentIds(user))];
    if (ids.length === 0) return [];
    const users = await this.userModel
      .find({ _id: { $in: ids.map((i) => new Types.ObjectId(i)) }, role: UserRole.STUDENT, isActive: { $ne: false } })
      .select('fullName studentProfile')
      .lean()
      .exec();
    return users
      .filter((u) => !isRestrictedDemo(u.studentProfile))
      .map((u) => ({ id: String(u._id), name: u.fullName }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }

  async get(user: UserDocument, studentId?: string, fromRaw?: string, toRaw?: string) {
    const sid = await this.resolveStudent(user, studentId);
    const student = await this.userModel.findById(sid).select('fullName role').lean().exec();
    if (!student || student.role !== UserRole.STUDENT) throw new NotFoundException('Ученик не найден');

    const from = isDate(fromRaw) ? fromRaw : shift(-30);
    const to = isDate(toRaw) ? toRaw : shift(14);
    if (from > to) throw new BadRequestException('Начало периода позже конца');
    const { date: nowDate, time: nowTime } = msk(new Date());

    const [lessons, homework, attempts, testAttempts] = await Promise.all([
      this.integration.findLessonsForStudent(sid, from, to),
      this.homeworkModel.find({ studentIds: refMatch(sid) }).sort({ createdAt: -1 }).limit(300).lean().exec(),
      this.attemptModel
        .find({
          studentId: refMatch(sid),
          status: AttemptStatus.COMPLETED,
          submittedAt: { $gte: new Date(`${from}T00:00:00+03:00`), $lte: new Date(`${to}T23:59:59+03:00`) },
        })
        .populate('testId', 'title maxScore')
        .limit(300)
        .lean()
        .exec(),
      this.testAttemptModel
        .find({
          userId: { $in: [sid, new Types.ObjectId(sid)] },
          createdAt: { $gte: new Date(`${from}T00:00:00+03:00`), $lte: new Date(`${to}T23:59:59+03:00`) },
        })
        .limit(300)
        .lean()
        .exec(),
    ]);

    // подписи: учителя ДЗ, работы по ДЗ, названия вариантов тренажёра
    const teacherIds = [...new Set(homework.map((h) => String(h.teacherId)))];
    const teachers = await this.userModel.find({ _id: { $in: teacherIds } }).select('fullName').lean().exec();
    const teacherName = new Map(teachers.map((t) => [String(t._id), t.fullName]));
    const subs = await this.submissionModel
      .find({ homeworkId: refMatch(homework.map((h) => h._id)), studentId: refMatch(sid) })
      .lean()
      .exec();
    const subByHw = new Map(subs.map((s) => [String(s.homeworkId), s]));
    // Прикреплённый к ДЗ тест (курсовой или свой вариант) - такая же работа,
    // как текст; ищем ту же пару «тест + ученик», что и в списке ДЗ ученика,
    // без привязки к периоду дневника.
    const hwTestIds = homework
      .map((h) => (h.testId as { _id?: unknown } | null)?._id ?? h.testId)
      .filter(Boolean);
    const hwSnapshotIds = [...new Set(homework.map((h) => h.snapshotId).filter(Boolean))] as string[];
    const [hwAttempts, hwSnapshotAttempts] = await Promise.all([
      hwTestIds.length
        ? this.attemptModel
            .find({ testId: refMatch(hwTestIds), studentId: refMatch(sid), status: AttemptStatus.COMPLETED })
            .select('testId')
            .lean()
            .exec()
        : [],
      hwSnapshotIds.length
        ? this.testAttemptModel
            .find({ testId: { $in: hwSnapshotIds }, userId: { $in: [sid, new Types.ObjectId(sid)] } })
            .select('testId')
            .lean()
            .exec()
        : [],
    ]);
    const doneTests = new Set([
      ...hwAttempts.map((a) => String(a.testId)),
      ...hwSnapshotAttempts.map((a) => String(a.testId)),
    ]);
    const snapIds = [...new Set(testAttempts.map((a) => a.testId))];
    const snaps = snapIds.length
      ? await this.snapshotModel.find({ testId: { $in: snapIds } }).select('testId title').lean().exec()
      : [];
    const snapTitle = new Map(snaps.map((s) => [s.testId, s.title]));

    const entries: DiaryEntry[] = [];
    // ДЗ с настоящей работой (сдача или пройденный тест): оценка без работы не в счёт
    const withWork = new Set<string>();

    for (const l of lessons) {
      entries.push({
        kind: 'lesson',
        id: String(l._id),
        date: l.date,
        time: l.startTime,
        endTime: l.endTime,
        subject: l.subject,
        topic: l.topic ?? '',
        comment: l.comment ?? '',
        homework: l.homeworkText ?? '',
        teacher: l.teacherName ?? '',
        past: l.date < nowDate || (l.date === nowDate && l.endTime <= nowTime),
        live: l.date === nowDate && l.startTime <= nowTime && nowTime < l.endTime,
      });
    }

    for (const h of homework) {
      // на ленте ДЗ стоит в день срока, а без срока — в день выдачи
      const when = h.dueDate ?? (h as { createdAt?: Date }).createdAt ?? new Date();
      const date = ymd(new Date(when));
      if (date < from || date > to) continue;
      const sub = subByHw.get(String(h._id));
      const testId = String((h.testId as { _id?: unknown } | null)?._id ?? h.testId ?? '');
      const testDone = (Boolean(testId) && doneTests.has(testId)) || (Boolean(h.snapshotId) && doneTests.has(h.snapshotId as string));
      const real = hasRealWork(sub, testDone);
      if (real) withWork.add(String(h._id));
      const graded = sub?.grade !== null && sub?.grade !== undefined;
      const state = graded ? 'graded' : real ? 'submitted' : 'todo';
      entries.push({
        kind: 'homework',
        id: String(h._id),
        date,
        time: '',
        title: h.title,
        description: h.description ?? '',
        teacher: teacherName.get(String(h.teacherId)) ?? '',
        // оценка важнее срока: оценённое без работы не «просрочено»
        overdue: !real && !graded && Boolean(h.dueDate) && date < nowDate,
        state,
        grade: sub?.grade ?? null,
      });
    }

    for (const a of attempts) {
      const test = a.testId as unknown as { title?: string; maxScore?: number } | null;
      const max = test?.maxScore ?? 0;
      const score = a.score ?? 0;
      const at = a.submittedAt ?? new Date();
      entries.push({
        kind: 'result',
        id: String(a._id),
        date: ymd(at),
        time: msk(at).time,
        title: test?.title ?? 'Тест',
        score,
        maxScore: max,
        percent: max > 0 ? Math.round((score / max) * 100) : null,
      });
    }
    for (const a of testAttempts) {
      const at = (a as { createdAt?: Date }).createdAt ?? new Date();
      entries.push({
        kind: 'result',
        id: String(a._id),
        date: ymd(at),
        time: msk(at).time,
        title: snapTitle.get(a.testId) ?? 'Вариант',
        score: a.score,
        maxScore: a.maxScore,
        // Попытка из одних развёрнутых ответов: баллов за автопроверку нет
        // (maxScore 0), и раньше в дневник уходило «0%», будто тест провален.
        percent:
          a.maxScore > 0
            ? Math.round(a.percentage ?? (a.score / a.maxScore) * 100)
            : null,
      });
    }

    entries.sort((x, y) => (x.date === y.date ? x.time.localeCompare(y.time) : x.date.localeCompare(y.date)));

    const lessonEntries = entries.filter((e): e is Extract<DiaryEntry, { kind: 'lesson' }> => e.kind === 'lesson');
    const hwEntries = entries.filter((e): e is Extract<DiaryEntry, { kind: 'homework' }> => e.kind === 'homework');
    const resEntries = entries.filter((e): e is Extract<DiaryEntry, { kind: 'result' }> => e.kind === 'result');
    const grades = hwEntries.map((h) => h.grade).filter((g): g is number => g !== null);
    const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((s, x) => s + x, 0) / xs.length) * 10) / 10 : null);

    const subjects = [
      ...new Set(lessonEntries.map((l) => l.subject).filter((s): s is string => Boolean(s))),
    ].sort((a, b) => a.localeCompare(b, 'ru'));

    return {
      student: { id: String(sid), fullName: student.fullName },
      from,
      to,
      today: nowDate,
      subjects,
      entries,
      stats: {
        lessons: { total: lessonEntries.length, held: lessonEntries.filter((l) => l.past).length },
        homework: {
          total: hwEntries.length,
          submitted: hwEntries.filter((h) => withWork.has(h.id)).length,
          overdue: hwEntries.filter((h) => h.overdue).length,
          averageGrade: avg(grades),
        },
        results: { total: resEntries.length, averagePercent: avg(resEntries.map((r) => r.percent).filter((p): p is number => p !== null)) },
      },
    };
  }
}
