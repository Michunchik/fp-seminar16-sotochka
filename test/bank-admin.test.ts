import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { BankService } from '../src/modules/bank/bank.service';
import { BankAdminService } from '../src/modules/bank/bank-admin.service';

function makeInMemoryModel(initialDocs: any[] = []) {
  const docs = initialDocs.map((d) => ({ ...d }));

  const getPathValues = (obj: any, path: string): any[] => {
    const parts = path.split('.');
    let current = [obj];
    for (const part of parts) {
      const next: any[] = [];
      for (const item of current) {
        if (item == null) continue;
        if (Array.isArray(item)) {
          for (const el of item) {
            if (el && typeof el === 'object') next.push(el[part]);
          }
        } else {
          next.push(item[part]);
        }
      }
      current = next;
    }
    return current;
  };

  const matchesFilter = (doc: any, filter: Record<string, any>): boolean => {
    if (!filter || Object.keys(filter).length === 0) return true;
    for (const [k, v] of Object.entries(filter)) {
      if (k === '$or') {
        if (!(v as any[]).some((sub) => matchesFilter(doc, sub))) return false;
      } else if (k === '$and') {
        if (!(v as any[]).every((sub) => matchesFilter(doc, sub))) return false;
      } else {
        const vals = k.includes('.') ? getPathValues(doc, k) : [doc[k]];
        const matchSingle = (val: any) => {
          if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof RegExp)) {
            if ('$ne' in v && val === v.$ne) return false;
            if ('$in' in v && !v.$in.includes(val)) return false;
            if ('$nin' in v && v.$nin.includes(val)) return false;
            if ('$exists' in v && (v.$exists ? val === undefined : val !== undefined)) return false;
            return true;
          }
          return val === v;
        };
        if (!vals.some(matchSingle)) return false;
      }
    }
    return true;
  };

  return {
    docs,
    find(filter: any = {}) {
      let rows = docs.filter((d) => matchesFilter(d, filter));
      let isLean = false;
      const chain: any = {
        sort() { return chain; },
        skip(n: number) { rows = rows.slice(n); return chain; },
        limit(n: number) { rows = rows.slice(0, n); return chain; },
        select() { return chain; },
        lean() { isLean = true; return chain; },
        async exec() { return isLean ? rows.map((r) => ({ ...r })) : rows; },
      };
      return chain;
    },
    findById(id: string) {
      return this.findOne({ _id: id });
    },
    findOne(filter: any = {}) {
      const row = docs.find((d) => matchesFilter(d, filter)) || null;
      const chain: any = {
        select() { return chain; },
        lean() { return chain; },
        async exec() {
          if (!row) return null;
          return { ...row, toObject: () => ({ ...row }) };
        },
      };
      return chain;
    },
    countDocuments(filter: any = {}) {
      return {
        async exec() {
          return docs.filter((d) => matchesFilter(d, filter)).length;
        },
      };
    },
    distinct(field: string, filter: any = {}) {
      return {
        async exec() {
          return Array.from(new Set(docs.filter((d) => matchesFilter(d, filter)).map((d) => d[field])));
        },
      };
    },
    async create(doc: any) {
      const copy = { ...doc, _id: doc._id || `id_${docs.length + 1}` };
      docs.push(copy);
      return { ...copy, toObject: () => ({ ...copy }) };
    },
    findByIdAndUpdate(id: string, update: any) {
      const idx = docs.findIndex((d) => d._id === id);
      if (idx !== -1 && update.$set) {
        docs[idx] = { ...docs[idx], ...update.$set };
      }
      const row = idx !== -1 ? { ...docs[idx] } : null;
      const chain: any = {
        lean() { return chain; },
        async exec() { return row; },
      };
      return chain;
    },
    deleteOne(filter: any) {
      return {
        async exec() {
          const idx = docs.findIndex((d) => matchesFilter(d, filter));
          if (idx !== -1) docs.splice(idx, 1);
          return { deletedCount: idx !== -1 ? 1 : 0 };
        },
      };
    },
    aggregate() {
      return { async exec() { return []; } };
    },
  };
}

test('BankService excludes soft-deleted tasks from search and stats', async () => {
  const taskModel = makeInMemoryModel([
    {
      _id: 't1',
      guid: 'g1',
      subject: 'Математика',
      exam_type: 'ЕГЭ',
      exam_task_type: '1',
      condition: 'Активная задача',
      answer_type: 'Краткий ответ',
      answer: '5',
      answers: [['5']],
      source: 'ФИПИ',
      deletedAt: null,
    },
    {
      _id: 't2',
      guid: 'g2',
      subject: 'Математика',
      exam_type: 'ЕГЭ',
      exam_task_type: '1',
      condition: 'Удалённая в корзину задача',
      answer_type: 'Краткий ответ',
      answer: '7',
      answers: [['7']],
      source: 'ФИПИ',
      deletedAt: new Date(),
    },
  ]);

  const emptyModel = makeInMemoryModel([]);
  const adminSvc = new BankAdminService(
    taskModel as any,
    emptyModel as any,
    emptyModel as any,
    emptyModel as any,
  );
  const bankSvc = new BankService(
    taskModel as any,
    emptyModel as any,
    emptyModel as any,
    emptyModel as any,
    emptyModel as any,
    adminSvc,
  );

  const stats = await bankSvc.publicStats();
  assert.equal(stats.tasksTotal, 1);

  const searchRes = await bankSvc.searchTasks({ subject: 'Математика', exam_type: 'ЕГЭ' });
  assert.equal(searchRes.total, 1);
  assert.equal(searchRes.tasks[0]._id, 't1');
});

test('BankAdminService soft_delete -> restore -> syncSnapshots -> audit rollback works', async () => {
  const taskModel = makeInMemoryModel([
    {
      _id: 'ФИПИ:g1',
      guid: 'g1',
      subject: 'Математика',
      exam_type: 'ЕГЭ',
      exam_task_type: '1',
      condition: 'Старое условие',
      answer_type: 'Краткий ответ',
      answer: '5',
      answers: [['5']],
      source: 'ФИПИ',
      deletedAt: null,
    },
  ]);
  const auditModel = makeInMemoryModel([]);
  const snapshotModel = makeInMemoryModel([
    {
      testId: 't_snap1',
      title: 'Тест 1',
      tasks: [{ _id: 'ФИПИ:g1', guid: 'g1', condition: 'Старое условие', answer: '5' }],
      markModified() {},
      async save() {},
    },
  ]);
  const topicModel = makeInMemoryModel([]);

  const adminSvc = new BankAdminService(
    taskModel as any,
    topicModel as any,
    auditModel as any,
    snapshotModel as any,
  );
  const actor = { userId: 'u1', email: 'admin@sotochka.ru' };

  // Update & check snapshot sync
  const upd = await adminSvc.updateTask('ФИПИ:g1', { condition: 'Новое условие', answer: '10' }, actor);
  assert.equal(upd.task.condition, 'Новое условие');
  assert.equal(upd.snapshotsCount, 1);

  const syncRes = await adminSvc.syncSnapshots('ФИПИ:g1', {}, actor);
  assert.equal(syncRes.syncedCount, 1);
  assert.equal(snapshotModel.docs[0].tasks[0].condition, 'Новое условие');
  assert.equal(snapshotModel.docs[0].tasks[0].answer, '10');

  // Hard delete blocked before soft delete
  await assert.rejects(() => adminSvc.deleteTask('ФИПИ:g1', true, actor));

  // Soft delete & restore
  await adminSvc.deleteTask('ФИПИ:g1', false, actor);
  assert.ok(taskModel.docs[0].deletedAt);
  await adminSvc.restoreTask('ФИПИ:g1', actor);
  assert.equal(taskModel.docs[0].deletedAt, null);

  // Audit log rollback to 'Старое условие'
  const updateLog = auditModel.docs.find((l) => l.action === 'update');
  assert.ok(updateLog);
  const rb = await adminSvc.rollbackAudit(updateLog._id, actor);
  assert.equal(rb.task.condition, 'Старое условие');
});
