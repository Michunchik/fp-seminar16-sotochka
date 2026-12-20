import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { DemoLifecycleService } from '../src/modules/users/demo-lifecycle.service';

const H = 60 * 60 * 1000;
const pick = (regAgoH: number, leftH: number) => {
  const now = Date.now();
  return DemoLifecycleService.pickStage(new Date(now - regAgoH * H), new Date(now + leftH * H), now);
};

test('первые сутки напоминаний нет', () => assert.equal(pick(2, 70), null));
test('через сутки после регистрации', () => assert.equal(pick(25, 47), 'day1'));
test('за сутки до конца', () => assert.equal(pick(50, 20), 'ending'));
test('после окончания', () => assert.equal(pick(80, -5), 'expired'));
test('через три дня после окончания', () => assert.equal(pick(160, -80), 'expired_d3'));
