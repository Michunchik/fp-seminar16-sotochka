# Семинар 16: функциональные инструменты в коде платформы «Соточка»

Домашнее задание по курсу «Введение в функциональное программирование»: применить функциональные инструменты к собственному существующему коду.

Это бэкенд (NestJS, TypeScript) платформы онлайн-школы «Соточка». Первый коммит — исходный код до изменений. Каждый следующий коммит — отдельный этап рефакторинга.

## Презентация

- [presentation/seminar16.pdf](presentation/seminar16.pdf), HTML-версия [presentation/index.html](presentation/index.html)
- графы вызовов: [до](presentation/graph-before.svg) и [после](presentation/graph-after.svg)

## Что сделано

| Функция | Инструменты | Что заменено | Где вызывается |
|---|---|---|---|
| `freeSlotsOfTeacher` | flat (concat), filter, map | 2 вложенных for + push | `getFreeSlotsSnapshot` ← `GET /v1/public/schedule/free-slots` |
| `summarizeBySubject` | flatMap (concatMap), groupBy, mapValues, pluck, uniq | 3 цикла с ручным накопителем | `getFreeSlotsSnapshot` |
| `summarize` | filter, **sumBy**, frequenciesBy | for + 6 изменяемых счётчиков | `forTeacher`, `adminOverview`, `adminTeacher` ← `GET /payroll/*` |

Свои обобщённые инструменты: **`sumBy`** (свёртка-сумма по ключевой функции, родня `maxKey`) и **`iterateWhile`** (обобщение `range` с произвольным шагом, применён в `weekStartsBetween`).

## Где смотреть

- [src/common/fp.ts](src/common/fp.ts) — инструменты
- [src/modules/teaching/free-slots.ts](src/modules/teaching/free-slots.ts) — функции 1 и 2
- [src/modules/payroll/payroll-calc.ts](src/modules/payroll/payroll-calc.ts) — функция 3
- [test/free-slots.test.ts](test/free-slots.test.ts), [test/payroll-summarize-legacy.test.ts](test/payroll-summarize-legacy.test.ts) — старый код как эталон, сравнение с новым
- [test/fp.test.ts](test/fp.test.ts) — тесты инструментов

## Запуск тестов

```bash
npm ci
npm test
```

Для публикации из снимка убраны сиды с тестовыми учётками и запасной ключ внешнего сервиса. Остальной код совпадает с исходным.
