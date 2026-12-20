import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { buildPlatformFioUpdateForTgUser, hasMoreCompleteManualFio, splitFio } from '../src/common/tg-fio.helper';

test('splitFio делит ФИО на фамилию, имя и отчество', () => {
  assert.deepEqual(splitFio('Иванов Пётр Сергеевич'), { lastName: 'Иванов', firstName: 'Пётр', patronymic: 'Сергеевич' });
  assert.deepEqual(splitFio('Иванов Пётр'), { lastName: 'Иванов', firstName: 'Пётр', patronymic: '' });
  assert.deepEqual(splitFio(''), { lastName: '', firstName: '', patronymic: '' });
});

test('ФИО с Платформы заменяет ник Telegram и сохраняет имя TG отдельно', () => {
  const tg = { telegramId: '123456', username: 'ivan_nick', firstName: 'Vanya', lastName: '' };
  const upd = buildPlatformFioUpdateForTgUser(tg, { fullName: 'Иванов Иван Иванович', email: 'A@B.ru', phone: '+7999' });
  assert.equal(upd.fullName, 'Иванов Иван Иванович');
  assert.equal(upd.lastName, 'Иванов');
  assert.equal(upd.firstName, 'Иван');
  assert.equal(upd.patronymic, 'Иванович');
  assert.equal(upd.fioSource, 'platform');
  assert.equal(upd.tgDisplayName, 'Vanya');
  assert.equal(upd.tgFirstName, 'Vanya');
  assert.equal(upd.email, 'a@b.ru');
});

test('ручное ФИО (fioManual) Платформа не перезаписывает', () => {
  const tg = { telegramId: '1', fullName: 'Петров Пётр Петрович', fioManual: true };
  const upd = buildPlatformFioUpdateForTgUser(tg, { fullName: 'Петя' });
  assert.equal(upd.fullName, undefined);
  assert.equal(hasMoreCompleteManualFio(tg, 'Петя'), true);
});

test('более полное ФИО из 3 слов не заменяется двумя словами с Платформы', () => {
  const tg = { telegramId: '1', fullName: 'Сидоров Сидор Сидорович' };
  assert.equal(buildPlatformFioUpdateForTgUser(tg, { fullName: 'Сидоров Сидор' }).fullName, undefined);
});

test('пустое или @ФИО с Платформы игнорируется', () => {
  const tg = { telegramId: '1', firstName: 'Vanya' };
  assert.deepEqual(buildPlatformFioUpdateForTgUser(tg, { fullName: '@nick' }), {});
});
