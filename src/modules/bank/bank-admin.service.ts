import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { randomBytes } from 'crypto';
import { BankTask, BankTaskDocument } from '../../schemas/bank-task.schema';
import { BankTopic, BankTopicDocument } from '../../schemas/bank-topic.schema';
import { BankAuditLog, BankAuditLogDocument } from '../../schemas/bank-audit-log.schema';
import { TestSnapshot, TestSnapshotDocument } from '../../schemas/test-snapshot.schema';
import { ALL_SUBJECTS } from '../../schemas/subject.enum';
import {
  AdminAuditQueryDto,
  AdminBulkActionDto,
  AdminCreateTaskDto,
  AdminDismissDuplicateDto,
  AdminDuplicatesQueryDto,
  AdminImportTasksDto,
  AdminMergeDuplicatesDto,
  AdminSearchTasksDto,
  AdminSyncSnapshotsDto,
  AdminUpdateTaskDto,
} from './dto/admin-bank.dto';
import {
  cleanTheme,
  computeContentHash,
  computeShingleSignature,
  exactShingleJaccard,
  sanitizeExamTaskType,
  smartEnrichMerge,
} from './bank-dedup.util';
import {
  andFilter,
  formatCompositeAnswer,
  naturalSortBank,
  normalizeAnswerText,
  notDeletedFilter,
  sha256Hex,
} from './bank-shared.util';

export interface AdminActor {
  userId: string;
  email: string;
}

const AUDIT_SNAPSHOT_FIELDS = [
  '_id',
  'guid',
  'subject',
  'exam_type',
  'exam_task_type',
  'theme',
  'source',
  'source_id',
  'sources',
  'external_ids',
  'answer_type',
  'answer',
  'answers',
  'answer_files',
  'is_detailed_answer',
  'verified_answer',
  'answer_verified',
  'condition',
  'condition_images',
  'solution',
  'solution_images',
  'level',
  'points',
  'options',
  'topic_ids',
  'deletedAt',
  'deletedBy',
] as const;

function pickAuditState(doc: Record<string, any> | null | undefined): Record<string, any> | null {
  if (!doc) return null;
  const out: Record<string, any> = {};
  for (const k of AUDIT_SNAPSHOT_FIELDS) {
    if (doc[k] !== undefined) out[k] = doc[k];
  }
  return out;
}

function normalizeLevel(raw: unknown, sourceId?: string | null): string | null {
  if (typeof raw === 'string' && raw.trim()) {
    const clean = raw.trim().toUpperCase();
    if (['A', 'B', 'C', 'А', 'В', 'С'].includes(clean)) {
      return clean === 'А' ? 'A' : clean === 'В' ? 'B' : clean === 'С' ? 'C' : clean;
    }
  }
  if (sourceId && sourceId !== '0') {
    const m = sourceId.match(/([ABCАВС])$/i);
    if (m) {
      const l = m[1].toUpperCase();
      return l === 'А' ? 'A' : l === 'В' ? 'B' : l === 'С' ? 'C' : l;
    }
  }
  return null;
}

@Injectable()
export class BankAdminService {
  constructor(
    @InjectModel(BankTask.name) private taskModel: Model<BankTaskDocument>,
    @InjectModel(BankTopic.name) private topicModel: Model<BankTopicDocument>,
    @InjectModel(BankAuditLog.name) private auditModel: Model<BankAuditLogDocument>,
    @InjectModel(TestSnapshot.name) private testSnapshotModel: Model<TestSnapshotDocument>,
  ) {}

  private async registerCodifierTopic(
    themeStr: string,
    subject: string,
    examType: string,
    source: string,
  ): Promise<{ topicId: string; code: string; section: number } | null> {
    const match = themeStr.match(/^(\d+)\.(\d+)\s*(.*)$/);
    if (!match) return null;
    const section = Number(match[1]);
    const number = Number(match[2]);
    const code = `${section}.${number}`;
    const topicId = `${examType}:${subject}:${code}`;
    const title = (match[3] || themeStr).trim() || code;
    await this.topicModel
      .updateOne(
        { _id: topicId },
        {
          $set: {
            _id: topicId,
            code,
            title,
            section,
            number,
            order: section * 1000 + number,
            subject,
            exam_type: examType,
            source,
          },
        },
        { upsert: true },
      )
      .exec();
    return { topicId, code, section };
  }

  private async findTaskByIdOrGuid(idOrGuid: string): Promise<BankTaskDocument> {
    const doc = await this.taskModel
      .findOne({ $or: [{ _id: idOrGuid }, { guid: idOrGuid }] })
      .exec();
    if (!doc) {
      throw new NotFoundException(`Задание «${idOrGuid}» не найдено`);
    }
    return doc;
  }

  private toSnapshotTaskPayload(t: Record<string, any>) {
    const { answer, answers } = formatCompositeAnswer(t.answers, t.answer);
    const rawAnswer = (answer || '').trim();
    const hasAnswer =
      rawAnswer.length > 0 || (Array.isArray(answers) && answers.length > 0);
    return {
      _id: t._id,
      guid: t.guid,
      condition: t.condition || '',
      condition_images: t.condition_images || [],
      answer_type: t.answer_type || 'Краткий ответ',
      answer: rawAnswer,
      answers,
      answer_files: t.answer_files || [],
      solution: t.solution || null,
      solution_images: t.solution_images || [],
      is_detailed_answer:
        t.is_detailed_answer ?? t.answer_type === 'Развернутый ответ',
      verified_answer: Boolean(t.verified_answer ?? t.answer_verified),
      subject: t.subject,
      source: t.source,
      exam_task_type: t.exam_task_type || null,
      theme: t.theme || 'Общая тема',
      level: t.level || null,
      points: t.points || (t.answer_type === 'Развернутый ответ' ? 2 : 1),
      options: t.options || [],
      checkable: hasAnswer,
      answer_hash: hasAnswer ? sha256Hex(normalizeAnswerText(rawAnswer || 'answer')) : null,
    };
  }

  /**
   * Сводная аналитика по базе заданий (активные, корзина, покрытие решениями/ответами).
   */
  async getStats() {
    const [byGroup, totalTrash, missingHashCount] = await Promise.all([
      this.taskModel
        .aggregate([
          { $match: notDeletedFilter() },
          {
            $group: {
              _id: {
                subject: { $ifNull: ['$subject', 'Без предмета'] },
                exam_type: { $ifNull: ['$exam_type', 'ЕГЭ'] },
                source: { $ifNull: ['$source', 'Не указан'] },
              },
              total: { $sum: 1 },
              verified: {
                $sum: {
                  $cond: [
                    {
                      $or: [
                        { $eq: ['$verified_answer', true] },
                        { $eq: ['$answer_verified', true] },
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
              withAnswer: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        { $ne: ['$answer', ''] },
                        { $ne: ['$answer', null] },
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
              withSolution: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        { $ne: ['$solution', ''] },
                        { $ne: ['$solution', null] },
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
              missingExamType: {
                $sum: {
                  $cond: [
                    {
                      $or: [
                        { $eq: ['$exam_task_type', null] },
                        { $eq: ['$exam_task_type', ''] },
                        { $eq: ['$exam_task_type', 'Undefined'] },
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
              multiSource: {
                $sum: {
                  $cond: [
                    { $gt: [{ $size: { $ifNull: ['$sources', []] } }, 1] },
                    1,
                    0,
                  ],
                },
              },
            },
          },
          { $sort: { '_id.subject': 1, '_id.exam_type': 1, total: -1 } },
        ])
        .exec(),
      this.taskModel.countDocuments({ deletedAt: { $ne: null } }).exec(),
      this.taskModel
        .countDocuments({
          ...notDeletedFilter(),
          $or: [{ content_hash: null }, { content_hash: { $exists: false } }],
        })
        .exec(),
    ]);

    let totalActive = 0;
    let verifiedCount = 0;
    let withAnswerCount = 0;
    let withSolutionCount = 0;
    let missingExamTaskTypeCount = 0;
    let multiSourceCount = 0;

    const bySubjectExamSource = byGroup.map((row: any) => {
      totalActive += row.total;
      verifiedCount += row.verified;
      withAnswerCount += row.withAnswer;
      withSolutionCount += row.withSolution;
      missingExamTaskTypeCount += row.missingExamType;
      multiSourceCount += row.multiSource;
      return {
        subject: row._id.subject,
        exam_type: row._id.exam_type,
        source: row._id.source,
        total: row.total,
        verified: row.verified,
        withAnswer: row.withAnswer,
        withSolution: row.withSolution,
        missingExamType: row.missingExamType,
      };
    });

    return {
      totalActive,
      totalTrash,
      verifiedCount,
      withAnswerCount,
      withSolutionCount,
      missingExamTaskTypeCount,
      multiSourceCount,
      missingHashCount,
      bySubjectExamSource,
    };
  }

  /**
   * Серверная пагинация и фильтрация базы для админ-обозревателя Упаковщика.
   */
  async listTasks(dto: AdminSearchTasksDto) {
    const match: Record<string, any> = dto.only_deleted
      ? { deletedAt: { $ne: null } }
      : notDeletedFilter();

    if (dto.subject && dto.subject !== 'all') {
      match.subject = dto.subject;
    }

    if (dto.exam_type && dto.exam_type !== 'all') {
      if (dto.exam_type === 'ЕГЭ') {
        andFilter(match, {
          $or: [{ exam_type: 'ЕГЭ' }, { exam_type: null }, { exam_type: { $exists: false } }],
        });
      } else {
        match.exam_type = dto.exam_type;
      }
    }

    if (dto.source && dto.source !== 'all') {
      andFilter(match, {
        $or: [{ source: dto.source }, { sources: dto.source }],
      });
    }

    if (dto.missing_exam_type) {
      andFilter(match, {
        $or: [
          { exam_task_type: null },
          { exam_task_type: '' },
          { exam_task_type: 'Undefined' },
          { exam_task_type: { $exists: false } },
        ],
      });
    } else if (dto.exam_task_type && dto.exam_task_type !== 'all') {
      match.exam_task_type = dto.exam_task_type;
    }

    if (dto.theme && dto.theme !== 'all') {
      match.theme = dto.theme;
    }

    if (dto.answer_type && dto.answer_type !== 'all') {
      match.answer_type = dto.answer_type;
    }

    if (dto.verified === 'yes') {
      andFilter(match, {
        $or: [{ verified_answer: true }, { answer_verified: true }],
      });
    } else if (dto.verified === 'no') {
      andFilter(match, {
        $and: [
          { $or: [{ verified_answer: false }, { verified_answer: null }, { verified_answer: { $exists: false } }] },
          { $or: [{ answer_verified: false }, { answer_verified: null }, { answer_verified: { $exists: false } }] },
        ],
      });
    }

    if (dto.has_answer === 'yes') {
      andFilter(match, { answer: { $nin: ['', null] } });
    } else if (dto.has_answer === 'no') {
      andFilter(match, { $or: [{ answer: '' }, { answer: null }, { answer: { $exists: false } }] });
    }

    if (dto.has_solution === 'yes') {
      andFilter(match, { solution: { $nin: ['', null] } });
    } else if (dto.has_solution === 'no') {
      andFilter(match, { $or: [{ solution: '' }, { solution: null }, { solution: { $exists: false } }] });
    }

    if (dto.q && dto.q.trim()) {
      const escaped = dto.q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = { $regex: escaped, $options: 'i' };
      andFilter(match, {
        $or: [
          { _id: regex },
          { guid: regex },
          { source_id: regex },
          { condition: regex },
          { theme: regex },
          { answer: regex },
        ],
      });
    }

    const page = Math.max(1, Number(dto.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(dto.limit) || 30));
    const skip = (page - 1) * limit;

    const sortDir = dto.sortDir === 'asc' ? 1 : -1;
    const sortField = dto.sortBy || 'updatedAt';
    const sortSpec: Record<string, 1 | -1> =
      sortField === 'updatedAt'
        ? { updatedAt: sortDir, _id: -1 }
        : { [sortField]: sortDir, _id: 1 };

    // Фасеты для фильтров (по текущему subject/exam_type и статусу корзины)
    const facetScope: Record<string, any> = dto.only_deleted
      ? { deletedAt: { $ne: null } }
      : notDeletedFilter();
    if (dto.subject && dto.subject !== 'all') facetScope.subject = dto.subject;
    if (dto.exam_type && dto.exam_type !== 'all') {
      if (dto.exam_type === 'ЕГЭ') {
        andFilter(facetScope, {
          $or: [{ exam_type: 'ЕГЭ' }, { exam_type: null }, { exam_type: { $exists: false } }],
        });
      } else {
        facetScope.exam_type = dto.exam_type;
      }
    }

    const [total, items, subjectsRaw, examTypesRaw, sourcesRaw, examTaskTypesRaw, themesRaw] =
      await Promise.all([
        this.taskModel.countDocuments(match).exec(),
        this.taskModel.find(match).sort(sortSpec).skip(skip).limit(limit).lean().exec(),
        this.taskModel.distinct('subject', notDeletedFilter()).exec(),
        this.taskModel.distinct('exam_type', notDeletedFilter()).exec(),
        this.taskModel.distinct('source', facetScope).exec(),
        this.taskModel.distinct('exam_task_type', facetScope).exec(),
        dto.subject && dto.subject !== 'all'
          ? this.taskModel.distinct('theme', facetScope).exec()
          : Promise.resolve([]),
      ]);

    const subjects = Array.from(
      new Set([...ALL_SUBJECTS, ...(subjectsRaw as string[]).filter(Boolean)]),
    ).sort((a, b) => a.localeCompare(b, 'ru'));

    const examTypes = Array.from(
      new Set(['ЕГЭ', 'ОГЭ', 'Другое', ...(examTypesRaw as string[]).filter(Boolean)]),
    );

    const sources = (sourcesRaw as string[]).filter(Boolean).sort((a, b) => a.localeCompare(b, 'ru'));
    const examTaskTypes = (examTaskTypesRaw as string[])
      .filter((v) => v && v !== 'Undefined')
      .sort(naturalSortBank);
    const themes = (themesRaw as string[])
      .filter(Boolean)
      .sort(naturalSortBank)
      .slice(0, 300);

    return {
      total,
      page,
      limit,
      pages: Math.max(1, Math.ceil(total / limit)),
      items: items.map((t: any) => ({
        ...t,
        verified_answer: Boolean(t.verified_answer ?? t.answer_verified),
      })),
      facets: {
        subjects,
        examTypes,
        sources,
        examTaskTypes,
        themes,
      },
    };
  }

  /**
   * Полная карточка + список test_snapshots, где она используется + история аудита.
   */
  async getTaskDetail(idOrGuid: string) {
    const taskDoc = await this.findTaskByIdOrGuid(idOrGuid);
    const task = taskDoc.toObject();

    const [snapshots, recentAudit] = await Promise.all([
      this.testSnapshotModel
        .find({
          $or: [{ 'tasks._id': task._id }, { 'tasks.guid': task.guid }],
        })
        .select('testId title subject courseId lessonId createdAt settings')
        .sort({ createdAt: -1 })
        .limit(100)
        .lean()
        .exec(),
      this.auditModel
        .find({ $or: [{ taskId: task._id }, { taskGuid: task.guid }] })
        .sort({ createdAt: -1 })
        .limit(15)
        .lean()
        .exec(),
    ]);

    return {
      task: {
        ...task,
        verified_answer: Boolean(task.verified_answer ?? task.answer_verified),
      },
      snapshots,
      snapshotsCount: snapshots.length,
      recentAudit,
    };
  }

  /**
   * Создание нового задания с проверкой дубликата по content_hash.
   */
  async createTask(dto: AdminCreateTaskDto, actor: AdminActor) {
    const condition = (dto.condition || '').trim();
    if (!condition) {
      throw new BadRequestException('Условие задания (condition) не может быть пустым');
    }

    const condImgs = Array.isArray(dto.condition_images) ? dto.condition_images : [];
    const contentHash = computeContentHash(condition, condImgs);
    const shingleHashes = computeShingleSignature(condition);
    const examType = (dto.exam_type || 'ЕГЭ').trim();
    const subject = dto.subject.trim();
    const source = (dto.source || 'Ручной ввод').trim();

    if (!dto.forceCreate) {
      const dup = await this.taskModel
        .findOne({
          ...notDeletedFilter(),
          subject,
          content_hash: contentHash,
        })
        .select('_id guid theme')
        .lean()
        .exec();
      if (dup) {
        throw new ConflictException({
          message: `В базе уже есть задание с таким же условием (${dup._id})`,
          existingTaskId: dup._id,
          existingGuid: dup.guid,
        });
      }
    }

    const guid = (dto.guid || randomBytes(16).toString('hex')).trim();
    const sourceId = dto.source_id ? String(dto.source_id).trim() : null;
    const { examTaskType, extractedSourceId } = sanitizeExamTaskType(dto.exam_task_type, source);
    const finalSourceId = sourceId || extractedSourceId;
    const docId = `${source}:${guid}`;

    const { answer, answers } = formatCompositeAnswer(dto.answers, dto.answer);
    const isDetailed = Boolean(
      dto.is_detailed_answer || dto.answer_type === 'Развернутый ответ',
    );
    const answerType =
      dto.answer_type || (isDetailed ? 'Развернутый ответ' : 'Краткий ответ');
    const verified = Boolean(dto.verified_answer);
    const themeStr = cleanTheme(dto.theme || '');

    const topicIds: string[] = [];
    let resolvedExamTaskType = examTaskType;
    if (themeStr) {
      const reg = await this.registerCodifierTopic(themeStr, subject, examType, source);
      if (reg) {
        topicIds.push(reg.topicId, reg.code);
        if (!resolvedExamTaskType) resolvedExamTaskType = String(reg.section);
      }
    }

    const now = new Date();
    const created = await this.taskModel.create({
      _id: docId,
      guid,
      subject,
      exam_type: examType,
      source,
      source_id: finalSourceId,
      sources: [source],
      external_ids: finalSourceId ? [{ source, id: finalSourceId, guid }] : [],
      exam_task_type: resolvedExamTaskType,
      theme: themeStr || null,
      topic_ids: topicIds,
      answer_type: answerType,
      answer,
      answers,
      answer_files: Array.isArray(dto.answer_files) ? dto.answer_files : [],
      solution: dto.solution ?? null,
      solution_images: Array.isArray(dto.solution_images) ? dto.solution_images : [],
      condition,
      condition_images: condImgs,
      is_detailed_answer: isDetailed,
      verified_answer: verified,
      answer_verified: verified,
      level: normalizeLevel(dto.level, finalSourceId),
      points: dto.points ?? (isDetailed ? 2 : 1),
      options: Array.isArray(dto.options) ? dto.options : [],
      content_hash: contentHash,
      shingle_hashes: shingleHashes,
      deletedAt: null,
      deletedBy: null,
      createdAt: now,
      updatedAt: now,
      updatedBy: actor.email,
    });

    await this.auditModel.create({
      action: 'create',
      actorId: actor.userId,
      actorEmail: actor.email,
      taskId: created._id,
      taskGuid: created.guid,
      affectedCount: 1,
      summary: `Создано задание ${created._id} (${subject}, ${examType})`,
      before: null,
      after: pickAuditState(created.toObject()),
      createdAt: now,
    });

    return created.toObject();
  }

  /**
   * Редактирование карточки с пересчётом хэшей, историей (before/after) и подсчётом test_snapshots.
   */
  async updateTask(idOrGuid: string, dto: AdminUpdateTaskDto, actor: AdminActor) {
    const existing = await this.findTaskByIdOrGuid(idOrGuid);
    const beforeObj = existing.toObject();
    const beforeAudit = pickAuditState(beforeObj);

    const patch: Record<string, any> = {};

    if (dto.condition !== undefined) patch.condition = dto.condition.trim();
    if (dto.subject !== undefined) patch.subject = dto.subject.trim();
    if (dto.exam_type !== undefined) patch.exam_type = dto.exam_type.trim();
    if (dto.source !== undefined) {
      patch.source = dto.source.trim();
      const prevSources = Array.isArray(beforeObj.sources) ? beforeObj.sources : [];
      if (!prevSources.includes(patch.source)) {
        patch.sources = Array.from(new Set([patch.source, ...prevSources]));
      }
    }
    if (dto.source_id !== undefined) patch.source_id = dto.source_id;
    if (dto.exam_task_type !== undefined) {
      const { examTaskType } = sanitizeExamTaskType(
        dto.exam_task_type,
        dto.source ?? beforeObj.source,
      );
      patch.exam_task_type = examTaskType;
    }
    if (dto.theme !== undefined) {
      patch.theme = cleanTheme(dto.theme || '') || null;
    }
    if (dto.condition_images !== undefined) patch.condition_images = dto.condition_images;
    if (dto.solution_images !== undefined) patch.solution_images = dto.solution_images;
    if (dto.answer_files !== undefined) patch.answer_files = dto.answer_files;
    if (dto.solution !== undefined) patch.solution = dto.solution;
    if (dto.options !== undefined) patch.options = dto.options;
    if (dto.level !== undefined) patch.level = normalizeLevel(dto.level);
    if (dto.points !== undefined) patch.points = dto.points;

    if (dto.answer !== undefined || dto.answers !== undefined) {
      const { answer, answers } = formatCompositeAnswer(
        dto.answers !== undefined ? dto.answers : beforeObj.answers,
        dto.answer !== undefined ? dto.answer : beforeObj.answer,
      );
      patch.answer = answer;
      patch.answers = answers;
    }

    if (dto.answer_type !== undefined) {
      patch.answer_type = dto.answer_type;
      if (dto.is_detailed_answer === undefined) {
        patch.is_detailed_answer = dto.answer_type === 'Развернутый ответ';
      }
    }
    if (dto.is_detailed_answer !== undefined) {
      patch.is_detailed_answer = dto.is_detailed_answer;
      if (dto.answer_type === undefined) {
        patch.answer_type = dto.is_detailed_answer ? 'Развернутый ответ' : 'Краткий ответ';
      }
    }
    if (dto.verified_answer !== undefined) {
      patch.verified_answer = Boolean(dto.verified_answer);
      patch.answer_verified = Boolean(dto.verified_answer);
    }

    const nextCondition = patch.condition ?? beforeObj.condition ?? '';
    const nextImages = patch.condition_images ?? beforeObj.condition_images ?? [];
    patch.content_hash = computeContentHash(nextCondition, nextImages);
    patch.shingle_hashes = computeShingleSignature(nextCondition);
    patch.updatedAt = new Date();
    patch.updatedBy = actor.email;

    const nextTheme = patch.theme !== undefined ? patch.theme : beforeObj.theme;
    const nextSubject = patch.subject ?? beforeObj.subject;
    const nextExamType = patch.exam_type ?? beforeObj.exam_type ?? 'ЕГЭ';
    const nextSource = patch.source ?? beforeObj.source;
    if (nextTheme) {
      const reg = await this.registerCodifierTopic(
        nextTheme,
        nextSubject,
        nextExamType,
        nextSource,
      );
      if (reg) {
        const prevTopics = Array.isArray(beforeObj.topic_ids) ? beforeObj.topic_ids : [];
        patch.topic_ids = Array.from(new Set([...prevTopics, reg.topicId, reg.code]));
      }
    }

    const updated = await this.taskModel
      .findByIdAndUpdate(existing._id, { $set: patch }, { new: true })
      .lean()
      .exec();

    const snapshotsCount = await this.testSnapshotModel
      .countDocuments({
        $or: [{ 'tasks._id': existing._id }, { 'tasks.guid': existing.guid }],
      })
      .exec();

    await this.auditModel.create({
      action: 'update',
      actorId: actor.userId,
      actorEmail: actor.email,
      taskId: existing._id,
      taskGuid: existing.guid,
      affectedCount: 1,
      summary: `Обновлено задание ${existing._id}`,
      before: beforeAudit,
      after: pickAuditState(updated),
      createdAt: new Date(),
    });

    return {
      task: {
        ...updated,
        verified_answer: Boolean(updated?.verified_answer ?? updated?.answer_verified),
      },
      snapshotsCount,
    };
  }

  /**
   * Ручная синхронизация актуального задания из bank_tasks в выбранные test_snapshots.
   */
  async syncSnapshots(idOrGuid: string, dto: AdminSyncSnapshotsDto, actor: AdminActor) {
    const taskDoc = await this.findTaskByIdOrGuid(idOrGuid);
    const taskObj = taskDoc.toObject();
    const payload = this.toSnapshotTaskPayload(taskObj);

    const filter: Record<string, any> = {
      $or: [{ 'tasks._id': taskObj._id }, { 'tasks.guid': taskObj.guid }],
    };
    if (dto.snapshotIds && dto.snapshotIds.length > 0) {
      filter.testId = { $in: dto.snapshotIds };
    }

    const snapshots = await this.testSnapshotModel.find(filter).exec();
    const updatedTestIds: string[] = [];

    for (const snap of snapshots) {
      let touched = false;
      const nextTasks = (snap.tasks || []).map((st: any) => {
        if (String(st._id) === String(taskObj._id) || String(st.guid) === String(taskObj.guid)) {
          touched = true;
          return { ...st, ...payload };
        }
        return st;
      });
      if (touched) {
        snap.tasks = nextTasks;
        snap.markModified('tasks');
        await snap.save();
        updatedTestIds.push(snap.testId);
      }
    }

    await this.auditModel.create({
      action: 'sync_snapshots',
      actorId: actor.userId,
      actorEmail: actor.email,
      taskId: taskObj._id,
      taskGuid: taskObj.guid,
      affectedCount: updatedTestIds.length,
      summary: `Синхронизировано задание ${taskObj._id} в ${updatedTestIds.length} тест(ах)`,
      meta: { snapshotIds: updatedTestIds },
      createdAt: new Date(),
    });

    return { syncedCount: updatedTestIds.length, snapshotIds: updatedTestIds };
  }

  async deleteTask(idOrGuid: string, hard: boolean, actor: AdminActor) {
    const existing = await this.findTaskByIdOrGuid(idOrGuid);
    const beforeAudit = pickAuditState(existing.toObject());

    if (hard) {
      if (!existing.deletedAt) {
        throw new BadRequestException(
          'Окончательное удаление разрешено только для заданий, уже находящихся в Корзине',
        );
      }
      await this.taskModel.deleteOne({ _id: existing._id }).exec();
      await this.auditModel.create({
        action: 'hard_delete',
        actorId: actor.userId,
        actorEmail: actor.email,
        taskId: existing._id,
        taskGuid: existing.guid,
        affectedCount: 1,
        summary: `Окончательно удалено задание ${existing._id} из Корзины`,
        before: beforeAudit,
        after: null,
        createdAt: new Date(),
      });
      return { success: true, hard: true, id: existing._id };
    }

    const now = new Date();
    const updated = await this.taskModel
      .findByIdAndUpdate(
        existing._id,
        { $set: { deletedAt: now, deletedBy: actor.email, updatedAt: now, updatedBy: actor.email } },
        { new: true },
      )
      .lean()
      .exec();

    await this.auditModel.create({
      action: 'soft_delete',
      actorId: actor.userId,
      actorEmail: actor.email,
      taskId: existing._id,
      taskGuid: existing.guid,
      affectedCount: 1,
      summary: `Задание ${existing._id} перемещено в Корзину`,
      before: beforeAudit,
      after: pickAuditState(updated),
      createdAt: now,
    });

    return { success: true, hard: false, id: existing._id };
  }

  async restoreTask(idOrGuid: string, actor: AdminActor) {
    const existing = await this.findTaskByIdOrGuid(idOrGuid);
    const beforeAudit = pickAuditState(existing.toObject());
    const now = new Date();
    const updated = await this.taskModel
      .findByIdAndUpdate(
        existing._id,
        { $set: { deletedAt: null, deletedBy: null, updatedAt: now, updatedBy: actor.email } },
        { new: true },
      )
      .lean()
      .exec();

    await this.auditModel.create({
      action: 'restore',
      actorId: actor.userId,
      actorEmail: actor.email,
      taskId: existing._id,
      taskGuid: existing.guid,
      affectedCount: 1,
      summary: `Задание ${existing._id} восстановлено из Корзины`,
      before: beforeAudit,
      after: pickAuditState(updated),
      createdAt: now,
    });

    return { success: true, task: updated };
  }

  async bulkAction(dto: AdminBulkActionDto, actor: AdminActor) {
    if (!dto.ids || dto.ids.length === 0) {
      throw new BadRequestException('Не выбрано ни одного задания');
    }
    const now = new Date();

    if (dto.action === 'soft_delete') {
      const res = await this.taskModel
        .updateMany(
          { _id: { $in: dto.ids } },
          { $set: { deletedAt: now, deletedBy: actor.email, updatedAt: now, updatedBy: actor.email } },
        )
        .exec();
      await this.auditModel.create({
        action: 'bulk_update',
        actorId: actor.userId,
        actorEmail: actor.email,
        affectedCount: res.modifiedCount,
        summary: `Массовое перемещение в Корзину (${res.modifiedCount} зад.)`,
        meta: { action: dto.action, ids: dto.ids },
        createdAt: now,
      });
      return { success: true, modified: res.modifiedCount };
    }

    if (dto.action === 'restore') {
      const res = await this.taskModel
        .updateMany(
          { _id: { $in: dto.ids } },
          { $set: { deletedAt: null, deletedBy: null, updatedAt: now, updatedBy: actor.email } },
        )
        .exec();
      await this.auditModel.create({
        action: 'bulk_update',
        actorId: actor.userId,
        actorEmail: actor.email,
        affectedCount: res.modifiedCount,
        summary: `Массовое восстановление из Корзины (${res.modifiedCount} зад.)`,
        meta: { action: dto.action, ids: dto.ids },
        createdAt: now,
      });
      return { success: true, modified: res.modifiedCount };
    }

    if (dto.action === 'hard_delete') {
      const res = await this.taskModel
        .deleteMany({ _id: { $in: dto.ids }, deletedAt: { $ne: null } })
        .exec();
      await this.auditModel.create({
        action: 'hard_delete',
        actorId: actor.userId,
        actorEmail: actor.email,
        affectedCount: res.deletedCount,
        summary: `Массовое окончательное удаление из Корзины (${res.deletedCount} зад.)`,
        meta: { action: dto.action, ids: dto.ids },
        createdAt: now,
      });
      return { success: true, deleted: res.deletedCount };
    }

    // set_meta
    const patch: Record<string, any> = { updatedAt: now, updatedBy: actor.email };
    if (dto.patch) {
      if (dto.patch.subject !== undefined) patch.subject = dto.patch.subject;
      if (dto.patch.exam_type !== undefined) patch.exam_type = dto.patch.exam_type;
      if (dto.patch.exam_task_type !== undefined) {
        const { examTaskType } = sanitizeExamTaskType(dto.patch.exam_task_type);
        patch.exam_task_type = examTaskType;
      }
      if (dto.patch.theme !== undefined) patch.theme = cleanTheme(dto.patch.theme) || null;
      if (dto.patch.source !== undefined) patch.source = dto.patch.source;
      if (dto.patch.level !== undefined) patch.level = normalizeLevel(dto.patch.level);
      if (dto.patch.answer_type !== undefined) {
        patch.answer_type = dto.patch.answer_type;
        patch.is_detailed_answer = dto.patch.answer_type === 'Развернутый ответ';
      }
      if (dto.patch.verified_answer !== undefined) {
        patch.verified_answer = dto.patch.verified_answer;
        patch.answer_verified = dto.patch.verified_answer;
      }
    }

    const res = await this.taskModel.updateMany({ _id: { $in: dto.ids } }, { $set: patch }).exec();
    await this.auditModel.create({
      action: 'bulk_update',
      actorId: actor.userId,
      actorEmail: actor.email,
      affectedCount: res.modifiedCount,
      summary: `Массовое изменение метаданных (${res.modifiedCount} зад.)`,
      meta: { action: dto.action, ids: dto.ids, patch: dto.patch },
      createdAt: now,
    });
    return { success: true, modified: res.modifiedCount };
  }

  /**
   * Пакетный импорт с Dry-Run, Smart Enrich, санитизацией hex exam_task_type и 2-уровневой сверкой.
   */
  async importBatch(dto: AdminImportTasksDto, actor?: AdminActor) {
    const list = Array.isArray(dto.tasks) ? dto.tasks : [];
    if (list.length === 0) {
      throw new BadRequestException('Передан пустой массив заданий для импорта');
    }

    const defaultSubject = dto.defaultSubject || 'Математика';
    const defaultSource = dto.defaultSource || 'ФИПИ';
    const defaultExamType = dto.defaultExamType || 'ЕГЭ';
    const mergePolicy = dto.mergePolicy || 'smart_enrich';
    const dryRun = Boolean(dto.dryRun);

    let sanitizedExamTypes = 0;
    const errors: string[] = [];

    interface NormalizedIncoming {
      index: number;
      docId: string;
      guid: string;
      source: string;
      sourceId: string | null;
      subject: string;
      examType: string;
      contentHash: string;
      shingleHashes: number[];
      doc: Record<string, any>;
      topicMeta: { topicId: string; code: string; title: string; section: number; number: number; subject: string; exam_type: string; source: string } | null;
    }

    const normalizedList: NormalizedIncoming[] = [];
    const seenInBatchGuids = new Set<string>();
    const seenInBatchHashes = new Set<string>();
    let skippedInBatch = 0;

    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      try {
        const condition = String(item?.condition || item?.text || '').trim();
        if (!condition) {
          errors.push(`Задание #${i + 1}: отсутствует условие (condition)`);
          continue;
        }

        const source = String(item.source || defaultSource).trim();
        const subject = String(item.subject || defaultSubject).trim();
        const examType = String(item.exam_type || defaultExamType || 'ЕГЭ').trim();

        const rawId = item.id !== undefined && item.id !== null ? String(item.id).trim() : '';
        const guid = String(item.guid || rawId || randomBytes(16).toString('hex')).trim();
        const docId = item.guid
          ? (String(item.guid).includes(':') ? String(item.guid) : `${source}:${guid}`)
          : (item._id && String(item._id).length > 6 ? String(item._id) : `${source}:${guid}`);

        const { examTaskType: cleanEt, extractedSourceId } = sanitizeExamTaskType(
          item.exam_task_type,
          source,
        );
        if (item.exam_task_type && !cleanEt && extractedSourceId) {
          sanitizedExamTypes++;
        }

        let examTaskType = cleanEt;
        const sourceId = item.source_id
          ? String(item.source_id).trim()
          : extractedSourceId || (rawId && rawId !== '0' ? rawId : null);

        if (!examTaskType && rawId && /^\d{1,2}$/.test(rawId)) {
          const n = Number(rawId);
          if (n >= 1 && n <= 40) examTaskType = rawId;
        }

        const condImgs = Array.isArray(item.condition_images) ? item.condition_images : [];
        const contentHash = computeContentHash(condition, condImgs);
        const batchHashKey = `${subject}:${examType}:${contentHash}`;

        if (seenInBatchGuids.has(guid) || seenInBatchHashes.has(batchHashKey)) {
          skippedInBatch++;
          continue;
        }
        seenInBatchGuids.add(guid);
        seenInBatchHashes.add(batchHashKey);

        const shingleHashes = computeShingleSignature(condition);
        const { answer: rawAnswer, answers } = formatCompositeAnswer(item.answers, item.answer);
        const answerType =
          item.answer_type || (item.is_detailed_answer ? 'Развернутый ответ' : 'Краткий ответ');
        const isDetailed = Boolean(item.is_detailed_answer || answerType === 'Развернутый ответ');
        const verified = Boolean(item.verified_answer || item.answer_verified);
        const level = normalizeLevel(item.level, rawId);

        const themeStr = cleanTheme(item.theme || '');
        const topicIds: string[] = Array.isArray(item.topic_ids) ? item.topic_ids.map(String) : [];
        let topicMeta: NormalizedIncoming['topicMeta'] = null;

        if (themeStr) {
          const codifierMatch = themeStr.match(/^(\d+)\.(\d+)\s*(.*)$/);
          if (codifierMatch) {
            const section = Number(codifierMatch[1]);
            const number = Number(codifierMatch[2]);
            const code = `${section}.${number}`;
            const topicId = `${examType}:${subject}:${code}`;
            const title = (codifierMatch[3] || themeStr).trim() || code;
            if (!topicIds.includes(topicId)) topicIds.push(topicId);
            if (!topicIds.includes(code)) topicIds.push(code);
            if (!examTaskType && !source.toLowerCase().includes('фипи')) {
              examTaskType = String(section);
            }
            topicMeta = {
              topicId,
              code,
              title,
              section,
              number,
              subject,
              exam_type: examType,
              source,
            };
          }
        }

        const doc: Record<string, any> = {
          _id: docId,
          guid,
          order: Number(item.order) || i,
          theme: themeStr || null,
          topic_ids: topicIds,
          exam_type: examType,
          answer_type: answerType,
          answer: String(rawAnswer),
          answers,
          answer_files: Array.isArray(item.answer_files) ? item.answer_files : [],
          solution: item.solution ? String(item.solution) : null,
          answer_verified: verified,
          is_detailed_answer: isDetailed,
          verified_answer: verified,
          condition,
          condition_images: condImgs,
          solution_images: Array.isArray(item.solution_images) ? item.solution_images : [],
          subject,
          source,
          source_id: sourceId,
          sources: [source],
          external_ids: [{ source, id: sourceId || rawId || guid, guid }],
          exam_task_type: examTaskType || null,
          level,
          points: Number(item.points) || (isDetailed ? 2 : 1),
          options: Array.isArray(item.options) ? item.options : [],
          content_hash: contentHash,
          shingle_hashes: shingleHashes,
          deletedAt: null,
          deletedBy: null,
        };

        normalizedList.push({
          index: i,
          docId,
          guid,
          source,
          sourceId,
          subject,
          examType,
          contentHash,
          shingleHashes,
          doc,
          topicMeta,
        });
      } catch (err: any) {
        errors.push(`Задание #${i + 1}: ${err.message}`);
      }
    }

    if (normalizedList.length === 0) {
      return {
        success: errors.length === 0,
        dryRun,
        total: list.length,
        inserted: 0,
        updated: 0,
        enriched: 0,
        skipped: skippedInBatch,
        conflictsCount: 0,
        sanitizedExamTypes,
        errorsCount: errors.length,
        errors: errors.slice(0, 20),
        sampleEnrichments: [],
        sampleConflicts: [],
      };
    }

    // Двумя быстрыми batch-запросами находим существующие совпадения по guid И по content_hash
    const guids = normalizedList.map((n) => n.guid);
    const hashes = Array.from(new Set(normalizedList.map((n) => n.contentHash)));
    const subjects = Array.from(new Set(normalizedList.map((n) => n.subject)));

    const [byGuidDocs, byHashDocs] = await Promise.all([
      this.taskModel.find({ guid: { $in: guids } }).lean().exec(),
      this.taskModel
        .find({
          ...notDeletedFilter(),
          subject: { $in: subjects },
          content_hash: { $in: hashes },
        })
        .lean()
        .exec(),
    ]);

    const byGuidMap = new Map<string, any>(byGuidDocs.map((d: any) => [String(d.guid), d]));
    const byHashMap = new Map<string, any>();
    for (const d of byHashDocs as any[]) {
      const k = `${d.subject}:${d.exam_type || 'ЕГЭ'}:${d.content_hash}`;
      if (!byHashMap.has(k)) byHashMap.set(k, d);
    }

    let inserted = 0;
    let enriched = 0;
    let updated = 0;
    let skipped = skippedInBatch;
    const sampleEnrichments: Array<{ existingId: string; changedFields: string[]; source: string }> = [];
    const sampleConflicts: Array<{
      existingId: string;
      incomingGuid: string;
      field: string;
      existingValue: any;
      incomingValue: any;
    }> = [];
    let conflictsCount = 0;

    const bulkTaskOps: any[] = [];
    const topicsToUpsert = new Map<string, NonNullable<NormalizedIncoming['topicMeta']>>();
    const now = new Date();

    for (const item of normalizedList) {
      if (item.topicMeta) {
        topicsToUpsert.set(item.topicMeta.topicId, item.topicMeta);
      }

      const hashKey = `${item.subject}:${item.examType}:${item.contentHash}`;
      const existing = byGuidMap.get(item.guid) || byHashMap.get(hashKey);

      if (!existing) {
        inserted++;
        if (!dryRun) {
          bulkTaskOps.push({
            updateOne: {
              filter: { _id: item.doc._id },
              update: {
                $setOnInsert: { ...item.doc, createdAt: now, updatedAt: now, updatedBy: actor?.email || 'import' },
              },
              upsert: true,
            },
          });
        }
        continue;
      }

      if (mergePolicy === 'skip') {
        skipped++;
        continue;
      }

      if (mergePolicy === 'overwrite') {
        updated++;
        if (!dryRun) {
          const { _id: _, ...setFields } = item.doc;
          bulkTaskOps.push({
            updateOne: {
              filter: { _id: existing._id },
              update: {
                $set: { ...setFields, updatedAt: now, updatedBy: actor?.email || 'import' },
              },
            },
          });
        }
        continue;
      }

      // smart_enrich
      const { mergedFields, changedFields, conflicts } = smartEnrichMerge(existing, item.doc);
      if (conflicts.length > 0) {
        conflictsCount += conflicts.length;
        for (const c of conflicts) {
          if (sampleConflicts.length < 25) {
            sampleConflicts.push({
              existingId: String(existing._id),
              incomingGuid: item.guid,
              field: c.field,
              existingValue: c.existing,
              incomingValue: c.incoming,
            });
          }
        }
      }

      if (Object.keys(mergedFields).length === 0) {
        skipped++;
        continue;
      }

      if (changedFields.length > 0) {
        enriched++;
        if (sampleEnrichments.length < 15) {
          sampleEnrichments.push({
            existingId: String(existing._id),
            changedFields,
            source: item.source,
          });
        }
      } else {
        // Только дозаполнение метаданных (sources/external_ids/hashes)
        skipped++;
      }

      if (!dryRun) {
        bulkTaskOps.push({
          updateOne: {
            filter: { _id: existing._id },
            update: {
              $set: { ...mergedFields, updatedAt: now, updatedBy: actor?.email || 'import' },
            },
          },
        });
      }
    }

    if (!dryRun) {
      if (bulkTaskOps.length > 0) {
        await this.taskModel.bulkWrite(bulkTaskOps, { ordered: false });
      }

      if (topicsToUpsert.size > 0) {
        const topicOps = Array.from(topicsToUpsert.values()).map((tm) => ({
          updateOne: {
            filter: { _id: tm.topicId },
            update: {
              $set: {
                code: tm.code,
                title: tm.title,
                section: tm.section,
                number: tm.number,
                order: tm.section * 1000 + tm.number,
                subject: tm.subject,
                exam_type: tm.exam_type,
                source: tm.source,
              },
              $setOnInsert: { _id: tm.topicId },
            },
            upsert: true,
          },
        }));
        await this.topicModel.bulkWrite(topicOps as any, { ordered: false });
      }

      if (actor) {
        await this.auditModel.create({
          action: 'import',
          actorId: actor.userId,
          actorEmail: actor.email,
          affectedCount: inserted + enriched + updated,
          summary: `Импорт (${dto.batchLabel || defaultSource}): +${inserted} новых, ~${enriched} обогащено, =${skipped} пропущено`,
          meta: {
            batchLabel: dto.batchLabel || null,
            defaultSubject,
            defaultSource,
            defaultExamType,
            mergePolicy,
            inserted,
            enriched,
            updated,
            skipped,
            conflictsCount,
            sanitizedExamTypes,
          },
          createdAt: now,
        });
      }
    }

    return {
      success: true,
      dryRun,
      total: list.length,
      inserted,
      updated: updated + enriched,
      enriched,
      skipped,
      conflictsCount,
      sanitizedExamTypes,
      errorsCount: errors.length,
      errors: errors.slice(0, 20),
      sampleEnrichments,
      sampleConflicts,
    };
  }

  /**
   * Поиск точных (content_hash) и похожих (>= threshold по Jaccard) дубликатов внутри предмета/экзамена.
   */
  async findDuplicates(dto: AdminDuplicatesQueryDto) {
    const baseMatch: Record<string, any> = {
      ...notDeletedFilter(),
      subject: dto.subject,
    };
    if (dto.exam_type && dto.exam_type !== 'all') {
      if (dto.exam_type === 'ЕГЭ') {
        andFilter(baseMatch, {
          $or: [{ exam_type: 'ЕГЭ' }, { exam_type: null }, { exam_type: { $exists: false } }],
        });
      } else {
        baseMatch.exam_type = dto.exam_type;
      }
    }

    const limit = Math.max(1, Math.min(100, Number(dto.limit) || 40));
    const threshold = Math.max(0.5, Math.min(1, Number(dto.threshold) || 0.85));
    const mode = dto.mode || 'all';

    const groups: Array<{
      id: string;
      kind: 'exact' | 'near';
      similarity: number;
      tasks: any[];
    }> = [];

    const seenPairKeys = new Set<string>();

    // 1. Точные совпадения по content_hash
    if (mode === 'all' || mode === 'exact') {
      const exactAgg = await this.taskModel
        .aggregate([
          { $match: { ...baseMatch, content_hash: { $nin: [null, ''] } } },
          {
            $group: {
              _id: '$content_hash',
              ids: { $push: '$_id' },
              count: { $sum: 1 },
            },
          },
          { $match: { count: { $gt: 1 } } },
          { $limit: limit },
        ])
        .exec();

      if (exactAgg.length > 0) {
        const allIds = exactAgg.flatMap((g: any) => g.ids);
        const docs = await this.taskModel.find({ _id: { $in: allIds } }).lean().exec();
        const docMap = new Map(docs.map((d: any) => [String(d._id), d]));

        for (const g of exactAgg) {
          const groupTasks = (g.ids as string[]).map((id) => docMap.get(String(id))).filter(Boolean);
          if (groupTasks.length < 2) continue;
          // Проверяем notDuplicateIds между первыми двумя
          const [a, b] = groupTasks;
          if (
            Array.isArray(a.notDuplicateIds) &&
            a.notDuplicateIds.includes(String(b._id))
          ) {
            continue;
          }
          const pairKey = [String(a._id), String(b._id)].sort().join('::');
          seenPairKeys.add(pairKey);
          groups.push({
            id: `exact_${g._id}`,
            kind: 'exact',
            similarity: 1,
            tasks: groupTasks,
          });
        }
      }
    }

    // 2. Похожие (LSH по 8 полосам × 4 MinHash значения -> точный Jaccard >= threshold)
    if ((mode === 'all' || mode === 'near') && groups.length < limit) {
      const rows = await this.taskModel
        .find(baseMatch)
        .select('_id guid condition shingle_hashes notDuplicateIds')
        .lean()
        .exec();

      const buckets = new Map<string, number[]>();
      const sigs: number[][] = rows.map((r: any) =>
        Array.isArray(r.shingle_hashes) && r.shingle_hashes.length === 32
          ? r.shingle_hashes
          : computeShingleSignature(r.condition),
      );

      for (let idx = 0; idx < rows.length; idx++) {
        const sig = sigs[idx];
        if (!sig.length) continue;
        for (let band = 0; band < 8; band++) {
          const off = band * 4;
          const bKey = `${band}:${sig[off]}_${sig[off + 1]}_${sig[off + 2]}_${sig[off + 3]}`;
          let arr = buckets.get(bKey);
          if (!arr) {
            arr = [];
            buckets.set(bKey, arr);
          }
          arr.push(idx);
        }
      }

      const candidatePairs: Array<{ i: number; j: number; sim: number }> = [];
      for (const bucket of buckets.values()) {
        if (bucket.length < 2 || bucket.length > 60) continue;
        for (let a = 0; a < bucket.length; a++) {
          for (let b = a + 1; b < bucket.length; b++) {
            const i = bucket[a];
            const j = bucket[b];
            const idA = String(rows[i]._id);
            const idB = String(rows[j]._id);
            const pairKey = idA < idB ? `${idA}::${idB}` : `${idB}::${idA}`;
            if (seenPairKeys.has(pairKey)) continue;
            seenPairKeys.add(pairKey);

            const dismissedA = Array.isArray((rows[i] as any).notDuplicateIds)
              ? (rows[i] as any).notDuplicateIds
              : [];
            if (dismissedA.includes(idB)) continue;

            const sim = exactShingleJaccard(rows[i].condition, rows[j].condition);
            if (sim >= threshold) {
              candidatePairs.push({ i, j, sim });
            }
          }
        }
      }

      candidatePairs.sort((a, b) => b.sim - a.sim);
      const topPairs = candidatePairs.slice(0, limit - groups.length);

      if (topPairs.length > 0) {
        const neededIds = Array.from(
          new Set(topPairs.flatMap((p) => [String(rows[p.i]._id), String(rows[p.j]._id)])),
        );
        const fullDocs = await this.taskModel.find({ _id: { $in: neededIds } }).lean().exec();
        const fullMap = new Map(fullDocs.map((d: any) => [String(d._id), d]));

        for (const p of topPairs) {
          const docA = fullMap.get(String(rows[p.i]._id));
          const docB = fullMap.get(String(rows[p.j]._id));
          if (!docA || !docB) continue;
          groups.push({
            id: `near_${docA._id}_${docB._id}`,
            kind: 'near',
            similarity: Number(p.sim.toFixed(3)),
            tasks: [docA, docB],
          });
        }
      }
    }

    return {
      subject: dto.subject,
      exam_type: dto.exam_type || 'all',
      threshold,
      groupsCount: groups.length,
      groups,
    };
  }

  /**
   * Слияние дубликатов в одну каноническую карточку с мягким удалением дублей.
   */
  async mergeDuplicates(dto: AdminMergeDuplicatesDto, actor: AdminActor) {
    const primary = await this.findTaskByIdOrGuid(dto.primaryId);
    const dupDocs = await this.taskModel
      .find({ _id: { $in: dto.duplicateIds.filter((id) => id !== primary._id) } })
      .exec();

    if (dupDocs.length === 0) {
      throw new BadRequestException('Не найдено дубликатов для слияния');
    }

    const beforePrimary = pickAuditState(primary.toObject());
    let working = primary.toObject();
    const mergedIds: string[] = [];

    for (const d of dupDocs) {
      const dObj = d.toObject();
      mergedIds.push(String(dObj._id));
      const { mergedFields } = smartEnrichMerge(working, dObj);
      working = { ...working, ...mergedFields };
    }

    if (dto.fieldOverrides) {
      Object.assign(working, dto.fieldOverrides);
      if (dto.fieldOverrides.answer !== undefined || dto.fieldOverrides.answers !== undefined) {
        const { answer, answers } = formatCompositeAnswer(
          dto.fieldOverrides.answers ?? working.answers,
          dto.fieldOverrides.answer ?? working.answer,
        );
        working.answer = answer;
        working.answers = answers;
      }
    }

    const now = new Date();
    working.content_hash = computeContentHash(working.condition, working.condition_images);
    working.shingle_hashes = computeShingleSignature(working.condition);
    working.updatedAt = now;
    working.updatedBy = actor.email;

    const { _id: _, ...setPrimary } = working;
    const updatedPrimary = await this.taskModel
      .findByIdAndUpdate(primary._id, { $set: setPrimary }, { new: true })
      .lean()
      .exec();

    await this.taskModel
      .updateMany(
        { _id: { $in: mergedIds } },
        { $set: { deletedAt: now, deletedBy: actor.email, updatedAt: now, updatedBy: actor.email } },
      )
      .exec();

    let syncedSnapshots = 0;
    if (dto.syncSnapshots !== false && updatedPrimary) {
      const payload = this.toSnapshotTaskPayload(updatedPrimary);
      const dupGuids = dupDocs.map((d) => String(d.guid));
      const snaps = await this.testSnapshotModel
        .find({
          $or: [
            { 'tasks._id': { $in: mergedIds } },
            { 'tasks.guid': { $in: dupGuids } },
          ],
        })
        .exec();

      for (const snap of snaps) {
        let changed = false;
        snap.tasks = (snap.tasks || []).map((st: any) => {
          if (mergedIds.includes(String(st._id)) || dupGuids.includes(String(st.guid))) {
            changed = true;
            return { ...st, ...payload };
          }
          return st;
        });
        if (changed) {
          snap.markModified('tasks');
          await snap.save();
          syncedSnapshots++;
        }
      }
    }

    await this.auditModel.create({
      action: 'merge',
      actorId: actor.userId,
      actorEmail: actor.email,
      taskId: primary._id,
      taskGuid: primary.guid,
      affectedCount: 1 + mergedIds.length,
      summary: `Слияние дубликатов [${mergedIds.join(', ')}] → ${primary._id}`,
      before: beforePrimary,
      after: pickAuditState(updatedPrimary),
      meta: { mergedIds, syncedSnapshots },
      createdAt: now,
    });

    return {
      success: true,
      primary: updatedPrimary,
      mergedIds,
      syncedSnapshots,
    };
  }

  async dismissDuplicate(dto: AdminDismissDuplicateDto) {
    if (dto.taskIdA === dto.taskIdB) {
      throw new BadRequestException('Идентификаторы совпадают');
    }
    await Promise.all([
      this.taskModel.updateOne({ _id: dto.taskIdA }, { $addToSet: { notDuplicateIds: dto.taskIdB } }).exec(),
      this.taskModel.updateOne({ _id: dto.taskIdB }, { $addToSet: { notDuplicateIds: dto.taskIdA } }).exec(),
    ]);
    return { success: true };
  }

  async listAudit(dto: AdminAuditQueryDto) {
    const match: Record<string, any> = {};
    if (dto.action && dto.action !== 'all') match.action = dto.action;
    if (dto.taskId) match.$or = [{ taskId: dto.taskId }, { taskGuid: dto.taskId }];
    if (dto.q && dto.q.trim()) {
      const escaped = dto.q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = { $regex: escaped, $options: 'i' };
      andFilter(match, {
        $or: [{ summary: regex }, { actorEmail: regex }, { taskId: regex }],
      });
    }

    const page = Math.max(1, Number(dto.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(dto.limit) || 30));
    const skip = (page - 1) * limit;

    const [total, items] = await Promise.all([
      this.auditModel.countDocuments(match).exec(),
      this.auditModel.find(match).sort({ createdAt: -1 }).skip(skip).limit(limit).lean().exec(),
    ]);

    return {
      total,
      page,
      limit,
      pages: Math.max(1, Math.ceil(total / limit)),
      items,
    };
  }

  async rollbackAudit(logId: string, actor: AdminActor) {
    const log = await this.auditModel.findById(logId).lean().exec();
    if (!log) throw new NotFoundException('Запись аудита не найдена');
    if (!log.taskId || !log.before) {
      throw new BadRequestException('Эту операцию нельзя откатить автоматически (нет снимка before)');
    }

    const current = await this.taskModel.findById(log.taskId).lean().exec();
    const { _id: _, ...restoreFields } = log.before;
    const now = new Date();
    restoreFields.updatedAt = now;
    restoreFields.updatedBy = actor.email;
    if (restoreFields.condition !== undefined) {
      restoreFields.content_hash = computeContentHash(
        restoreFields.condition,
        restoreFields.condition_images,
      );
      restoreFields.shingle_hashes = computeShingleSignature(restoreFields.condition);
    }

    const restored = await this.taskModel
      .findByIdAndUpdate(log.taskId, { $set: restoreFields }, { new: true, upsert: true })
      .lean()
      .exec();

    // Если откатываем слияние дубликатов — восстанавливаем и слитые карточки из Корзины
    if (log.action === 'merge' && Array.isArray(log.meta?.mergedIds) && log.meta.mergedIds.length) {
      await this.taskModel
        .updateMany(
          { _id: { $in: log.meta.mergedIds } },
          { $set: { deletedAt: null, deletedBy: null, updatedAt: now, updatedBy: actor.email } },
        )
        .exec();
    }

    await this.auditModel.create({
      action: 'rollback',
      actorId: actor.userId,
      actorEmail: actor.email,
      taskId: log.taskId,
      taskGuid: log.taskGuid,
      affectedCount: 1,
      summary: `Откат операции «${log.action}» (${log._id}) для задания ${log.taskId}`,
      before: pickAuditState(current),
      after: pickAuditState(restored),
      meta: { rolledBackLogId: String(log._id) },
      createdAt: now,
    });

    return { success: true, task: restored };
  }

  /**
   * Создаёт оптимальные индексы и батчами проставляет content_hash / shingle_hashes / deletedAt: null
   * для всех исторических заданий в БД.
   */
  async backfillHashes(batchSize = 2000) {
    // Гарантируем нужные индексы (идемпотентно)
    await Promise.all([
      this.taskModel.collection.createIndex({ deletedAt: 1, subject: 1, exam_type: 1, exam_task_type: 1 }),
      this.taskModel.collection.createIndex({ content_hash: 1, subject: 1, exam_type: 1 }),
      this.taskModel.collection.createIndex({ guid: 1 }),
    ]);

    const filter = {
      $or: [
        { content_hash: null },
        { content_hash: { $exists: false } },
        { shingle_hashes: { $exists: false } },
      ],
    };

    const batch = await this.taskModel
      .find(filter)
      .select('_id condition condition_images source sources exam_task_type theme deletedAt')
      .limit(batchSize)
      .lean()
      .exec();

    if (batch.length > 0) {
      const ops = batch.map((doc: any) => {
        const setPayload: Record<string, any> = {
          content_hash: computeContentHash(doc.condition, doc.condition_images),
          shingle_hashes: computeShingleSignature(doc.condition),
        };
        if (doc.deletedAt === undefined) setPayload.deletedAt = null;
        if (!Array.isArray(doc.sources) || doc.sources.length === 0) {
          if (doc.source) setPayload.sources = [doc.source];
        }
        if (doc.exam_task_type) {
          const { examTaskType, extractedSourceId } = sanitizeExamTaskType(
            doc.exam_task_type,
            doc.source,
          );
          if (examTaskType !== doc.exam_task_type) {
            setPayload.exam_task_type = examTaskType;
            if (extractedSourceId && !doc.source_id) {
              setPayload.source_id = extractedSourceId;
            }
          }
        }
        if (typeof doc.theme === 'string' && doc.theme.includes('\u00ad')) {
          setPayload.theme = cleanTheme(doc.theme);
        }
        return {
          updateOne: {
            filter: { _id: doc._id },
            update: { $set: setPayload },
          },
        };
      });
      await this.taskModel.bulkWrite(ops, { ordered: false });
    }

    const remaining = await this.taskModel.countDocuments(filter).exec();
    return {
      processed: batch.length,
      remaining,
    };
  }
}
