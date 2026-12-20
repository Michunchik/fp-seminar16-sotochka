import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  generateTBankToken,
  normalizePhoneForTBank,
  verifyTBankToken,
} from '../src/modules/payments/tbank.utils';
import {
  buildReceiptItems,
  calculateTariffPrice,
  mergeTariffRates,
} from '../src/common/payments.constants';

describe('T-Bank EACQ cryptography & helpers', () => {
  const password = 'test-terminal-password';

  it('generates and verifies SHA-256 Token ignoring nested objects and Token itself', () => {
    const payload = {
      TerminalKey: 'TESTTERMINALDEMO',
      Amount: 535000,
      OrderId: 'ST-PL-261114-AB12',
      Description: 'Оплата обучения',
      Success: true,
      DATA: { Phone: '+79991234567' },
      Receipt: { Taxation: 'usn_income', Items: [] },
    };

    const token = generateTBankToken(payload, password);
    assert.equal(token.length, 64);
    assert.match(token, /^[0-9a-f]{64}$/);

    const webhookPayload = { ...payload, Token: token };
    assert.equal(verifyTBankToken(webhookPayload, password), true);
    assert.equal(verifyTBankToken({ ...webhookPayload, Amount: 100 }, password), false);
    assert.equal(verifyTBankToken({ ...webhookPayload, Token: 'deadbeef' }, password), false);
  });

  it('normalizes Russian phones to E.164', () => {
    assert.equal(normalizePhoneForTBank('8 (999) 123-45-67'), '+79991234567');
    assert.equal(normalizePhoneForTBank('9991234567'), '+79991234567');
    assert.equal(normalizePhoneForTBank('+7 999 123 45 67'), '+79991234567');
    assert.equal(normalizePhoneForTBank(''), '+79990000000');
  });
});

describe('Tariff pricing & 54-FZ receipt balancing', () => {
  it('calculates base monthly rates for all 4 tariffs', () => {
    assert.equal(calculateTariffPrice({ tariffId: 'self', subjectsCount: 1, callsPerMonth: 0 }).totalRub, 2999);
    assert.equal(calculateTariffPrice({ tariffId: 'self', subjectsCount: 1, callsPerMonth: 1 }).totalRub, 3990);
    assert.equal(calculateTariffPrice({ tariffId: 'self', subjectsCount: 1, callsPerMonth: 2 }).totalRub, 3999);
    assert.equal(calculateTariffPrice({ tariffId: 'self', subjectsCount: 1, callsPerMonth: 3 }).totalRub, 4690);
    assert.equal(calculateTariffPrice({ tariffId: 'group', subjectsCount: 1, lessonsPerWeek: 1 }).totalRub, 5350);
    assert.equal(calculateTariffPrice({ tariffId: 'personal', subjectsCount: 1, durationMinutes: 60, lessonsPerWeek: 1 }).totalRub, 7990);
    assert.equal(calculateTariffPrice({ tariffId: 'intensive', subjectsCount: 1, durationMinutes: 90, lessonsPerWeek: 2 }).totalRub, 35990);

    const custom = mergeTariffRates({ self: { '0': 2990 }, individual: { '60': { '1': 8500 } } });
    assert.equal(calculateTariffPrice({ tariffId: 'self', subjectsCount: 1, callsPerMonth: 0, ratesOverride: custom }).totalRub, 2990);
    assert.equal(calculateTariffPrice({ tariffId: 'personal', subjectsCount: 1, durationMinutes: 60, lessonsPerWeek: 1, ratesOverride: custom }).totalRub, 8500);
  });

  it('applies 5% multi-subject discount and balances receipt kopecks exactly', () => {
    // 2 предмета -> скидка 5%, групповой 5350 * 2 = 10700 -> -5% = 10165 ₽
    const calc = calculateTariffPrice({ tariffId: 'group', subjectsCount: 2, lessonsPerWeek: 1 });
    assert.equal(calc.discountPercent, 5);
    assert.equal(calc.totalRub, 10165);

    const items = buildReceiptItems(['Русский язык', 'Математика', 'Обществознание'], 'Групповое', 10001, '1 мес.');
    const sum = items.reduce((acc, it) => acc + it.Amount, 0);
    assert.equal(sum, 10001);
    assert.equal(items.length, 3);
  });
});
