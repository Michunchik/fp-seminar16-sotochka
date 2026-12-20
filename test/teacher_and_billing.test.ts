import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { Types } from 'mongoose';
import { verifyTeacherInviteToken } from '../src/common/pay-token.helper';
import { PaymentsService } from '../src/modules/payments/payments.service';
import { ExamType } from '../src/schemas/user.schema';
import { Subject } from '../src/schemas/subject.enum';

describe('Teacher invite token verification', () => {
  it('verifies timing-safe teacher invite token and rejects invalid signatures', async () => {
    const validDoc = {
      _id: 'abcd1234ef567890',
      shortId: 'abcd1234ef567890',
      sig: '0123456789abcdef01234567',
      tgUserId: 'teacher_tg_oid_1',
      fullName: 'Смирнова Екатерина',
      subjects: ['Математика', 'Физика'],
      redeemedBy: null,
    };

    const fakeConn = {
      collection: (name: string) => {
        assert.equal(name, 'teacher_invite_tokens');
        return {
          findOne: async (query: any) => (query._id === validDoc._id ? validDoc : null),
        };
      },
    } as any;

    const ok = await verifyTeacherInviteToken(fakeConn, `${validDoc.shortId}.${validDoc.sig}`);
    assert.ok(ok);
    assert.deepEqual(ok?.subjects, ['Математика', 'Физика']);

    const badSig = await verifyTeacherInviteToken(fakeConn, `${validDoc.shortId}.ffffffffffffffffffffffff`);
    assert.equal(badSig, null);

    const malformed = await verifyTeacherInviteToken(fakeConn, 'no-dot-token');
    assert.equal(malformed, null);
  });
});

describe('PaymentsService.getMyTariff live 3-mode calculation', () => {
  it('computes negative debt for lessons and overdue days/calls for self tariffs', async () => {
    const userId = new Types.ObjectId();
    const tgId = new Types.ObjectId();
    const fakeNowMinus5d = new Date(Date.now() - 5 * 86400000).toISOString().slice(0, 10);

    const fakeUserDoc = {
      _id: userId,
      email: 'student@example.com',
      createdAt: new Date(Date.now() - 40 * 86400000),
      studentProfile: {
        examType: ExamType.EGE,
        isDemo: false,
        restrictToCourses: false,
        teacherIds: [],
        interestedSubjects: [Subject.MATH, Subject.RUSSIAN],
        subscription: {
          tariffId: 'personal',
          tariffName: 'Индивидуальный',
          billingMode: 'lessons',
          paidAt: new Date(Date.now() - 20 * 86400000),
          expiresAt: new Date(Date.now() + 10 * 86400000),
          lessonsPerWeek: 2,
          durationMinutes: 60,
        },
      },
    };

    const fakeTgDoc = {
      _id: tgId,
      platformUserId: userId,
      email: 'student@example.com',
      enrollmentDate: '2026-01-01',
      links: [],
      packages: [
        {
          subject: 'Математика',
          format: 'individual',
          billingMode: 'lessons',
          lessonsPerPackage: 8,
          totalLessons: 8,
          paidAt: '2026-01-01',
          baselineDate: '2026-01-01',
          customPrice: 10000,
        },
        {
          subject: 'Русский язык',
          format: 'self',
          billingMode: 'days_and_calls',
          callsPerMonth: 2,
          totalCalls: 4,
          expiresAt: fakeNowMinus5d,
          paidAt: '2026-01-01',
          baselineDate: '2026-01-01',
          customPrice: 3990,
        },
      ],
    };

    // 10 conducted math lessons -> -2 debt (2500 ₽), 1 conducted Russian call -> 3 calls remaining but 5+ days overdue
    const conductedSlots = [
      ...Array.from({ length: 10 }, () => ({ subject: 'Математика', date: '2026-02-01' })),
      { subject: 'Русский язык', date: '2026-02-01' },
    ];

    const fakeCollections: Record<string, any> = {
      tgusers: {
        findOne: async () => fakeTgDoc,
        find: () => ({ toArray: async () => [] }),
      },
      clients: {
        findOne: async () => ({
          tariffs: [
            { subject: 'Математика', format: 'individual', billingMode: 'lessons', lessonsPerPackage: 8, priceRub: 10000 },
            { subject: 'Русский язык', format: 'self', billingMode: 'days_and_calls', callsPerMonth: 2, priceRub: 3990, expiresAt: fakeNowMinus5d },
          ],
        }),
      },
      schedules: {
        find: () => ({ toArray: async () => conductedSlots }),
      },
    };

    const mockUserModel: any = {
      findById: () => ({ lean: () => ({ exec: async () => fakeUserDoc }) }),
      find: () => ({ select: () => ({ lean: () => ({ exec: async () => [] }) }) }),
      db: {
        collection: (name: string) => fakeCollections[name] || { findOne: async () => null, find: () => ({ toArray: async () => [] }) },
      },
    };
    const mockCourseModel: any = {
      find: () => ({ select: () => ({ lean: () => ({ exec: async () => [] }) }) }),
    };
    const mockPaymentModel: any = {
      find: () => ({ sort: () => ({ limit: () => ({ lean: () => ({ exec: async () => [] }) }) }) }),
    };
    const mockTgLinkModel: any = {
      findOne: () => ({ lean: () => ({ exec: async () => null }) }),
    };
    const mockConfig: any = {
      get: (k: string) => (k === 'TBANK_TERMINAL_KEY' ? 'TESTDEMO' : ''),
    };

    const svc = new PaymentsService(
      mockPaymentModel,
      mockUserModel,
      mockCourseModel,
      mockTgLinkModel,
      mockConfig,
      {} as any,
      {} as any,
    );

    const tariff = await svc.getMyTariff(String(userId));
    assert.equal(tariff.summary.hasDebt, true);
    assert.equal(tariff.summary.debtLessons, 2);
    assert.equal(tariff.summary.debtRub, 2500 + 3990);

    const mathRow = tariff.subjectComparisons.find((s: any) => s.subject === 'Математика');
    assert.ok(mathRow);
    assert.equal(mathRow.paidInfo.rawBalance, -2);
    assert.equal(mathRow.paidInfo.debtLessons, 2);
    assert.equal(mathRow.paidInfo.debtRub, 2500);
    assert.equal(mathRow.paidInfo.isDebt, true);

    const rusRow = tariff.subjectComparisons.find((s: any) => s.subject === 'Русский язык');
    assert.ok(rusRow);
    assert.equal(rusRow.paidInfo.billingMode, 'days_and_calls');
    assert.equal(rusRow.paidInfo.callsRemaining, 3);
    assert.ok(rusRow.paidInfo.overdueDays >= 4);
    assert.equal(rusRow.paidInfo.isDebt, true);
  });
});
