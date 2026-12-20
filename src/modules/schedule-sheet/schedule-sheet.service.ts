import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { isDate, mondayOf, overlaps, todayISO, toMinutes, weekDates } from '../../common/week';
import { TgUser, TgUserDocument } from '../../schemas/tg-user.schema';
import { TeachingService, WeekSlot } from '../teaching/teaching.service';
import { GoogleSheetsClient } from './google-sheets.client';

const STEP_MIN = 30;
// Если на неделе вообще ничего не стоит — не показывать пустой лист.
const FALLBACK_START_MIN = 9 * 60;
const FALLBACK_END_MIN = 20 * 60;
const DAY_NAMES = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];

const HEADER_ROWS = 3; // заголовок + дни + имена, внутри общей сетки
const TIME_COL = 1;

// Верхний блок листа — живой поиск по одному преподавателю (выпадающий
// список + результат формулой). Он выше общей сетки, которая начинается
// только с этой строки. Отдельная зона, в неё общая выгрузка не пишет
// никогда, кроме заголовков и самой формулы, — ячейку с выбором
// преподаватель меняет руками, и синхронизация не должна её затирать.
const PANEL_ROWS = 50;
const PANEL_TEACHER_COL = 1; // B1 — сам выпадающий список

// Плоская таблица-источник для формулы ПОИСКА, вынесена далеко вправо,
// чтобы не пересекаться с общей сеткой при любом числе преподавателей.
const RAW_LIST_COL = 249; // список имён — источник выпадающего списка
const RAW_START_COL = 250; // Преподаватель | Дата | День | Время | Статус | Кто/предмет
const RAW_MAX_ROW = 3000;

const COLOR = {
  white: { red: 1, green: 1, blue: 1 },
  title: { red: 0.16, green: 0.24, blue: 0.35 },
  day: { red: 0.85, green: 0.87, blue: 0.9 },
  teacher: { red: 0.93, green: 0.93, blue: 0.95 },
  time: { red: 0.97, green: 0.97, blue: 0.97 },
  lesson: { red: 0.8, green: 0.88, blue: 0.98 },
  busy: { red: 0.88, green: 0.88, blue: 0.88 },
  free: { red: 0.91, green: 0.96, blue: 0.91 },
  border: { red: 0.82, green: 0.82, blue: 0.82 },
  panel: { red: 0.98, green: 0.98, blue: 0.96 },
};

const displayName = (u: Pick<TgUser, 'fullName' | 'firstName' | 'lastName' | 'username'>): string =>
  u.fullName || [u.firstName, u.lastName].filter(Boolean).join(' ') || u.username || 'Без имени';

const pad = (n: number) => String(n).padStart(2, '0');
const fmt = (m: number) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
const snapDown = (m: number) => Math.floor(m / STEP_MIN) * STEP_MIN;
const snapUp = (m: number) => Math.ceil(m / STEP_MIN) * STEP_MIN;

/** Номер колонки (с 0) → буква A1-нотации, для текста формул. */
const colLetter = (index0: number): string => {
  let n = index0 + 1;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
};

const border = { style: 'SOLID', width: 1, color: COLOR.border };
const allBorders = { top: border, bottom: border, left: border, right: border };

/**
 * Живая выгрузка расписания всех преподавателей на один лист Google-таблицы
 * (адресуется числовым gid, см. GoogleSheetsClient — другие вкладки задеть
 * нельзя даже случайно). Источник тот же, что у платформы и мини-приложения:
 * TeachingService.buildWeek читает общую базу напрямую, копий нет.
 *
 * Сверху — живой поиск по одному преподавателю: выпадающий список в B1 и
 * результат формулой QUERY под ним, обновляется самим Google Sheets, без
 * Apps Script и всплывающих панелей (были — отказались, синхронизация
 * никогда не трогает саму ячейку выбора, только источник списка и текст
 * формулы). Ниже — общая сетка всех преподавателей на неделю: дни идут
 * блоками колонок, а не строк вниз, часы показываются только те, в которые
 * кто-то реально работает, подряд идущие занятия схлопываются в один блок.
 */
@Injectable()
export class ScheduleSheetService {
  private readonly logger = new Logger(ScheduleSheetService.name);
  private client: GoogleSheetsClient | null = null;
  private syncing = false;

  constructor(
    private readonly config: ConfigService,
    private readonly teaching: TeachingService,
    @InjectModel(TgUser.name) private readonly tgUserModel: Model<TgUserDocument>,
  ) {}

  get isConfigured(): boolean {
    return Boolean(
      this.config.get<string>('GOOGLE_SHEETS_CLIENT_EMAIL') &&
        this.config.get<string>('GOOGLE_SHEETS_PRIVATE_KEY') &&
        this.config.get<string>('GOOGLE_SHEETS_SPREADSHEET_ID') &&
        this.config.get<string>('GOOGLE_SHEETS_TAB_GID'),
    );
  }

  private getClient(): GoogleSheetsClient {
    if (this.client) return this.client;
    const clientEmail = this.config.get<string>('GOOGLE_SHEETS_CLIENT_EMAIL')!;
    // В .env ключ живёт в одну строку, переносы приходят как literal \n.
    const privateKey = this.config.get<string>('GOOGLE_SHEETS_PRIVATE_KEY')!.replace(/\\n/g, '\n');
    const spreadsheetId = this.config.get<string>('GOOGLE_SHEETS_SPREADSHEET_ID')!;
    this.client = new GoogleSheetsClient(clientEmail, privateKey, spreadsheetId);
    return this.client;
  }

  private get sheetId(): number {
    return Number(this.config.get<string>('GOOGLE_SHEETS_TAB_GID'));
  }

  /** Список преподавателей — использовался боковой панелью Apps Script (сейчас не нужна, оставлено для внешних интеграций). */
  async listTeachers(): Promise<{ id: string; name: string }[]> {
    const teachers = await this.tgUserModel.find({ role: 'teacher' }).lean().exec();
    return teachers
      .map((t) => ({ id: String(t._id), name: displayName(t) }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }

  /** Неделя одного преподавателя — тот же случай. */
  async getTeacherWeek(teacherId: string, monday?: string) {
    const teacher = await this.tgUserModel.findById(teacherId).lean().exec();
    if (!teacher) return null;

    const week = monday && isDate(monday) ? monday : mondayOf(todayISO());
    const dates = weekDates(week);
    const slots = await this.teaching.buildWeek(teacher._id, week);

    return { teacherId: String(teacher._id), teacherName: displayName(teacher), monday: week, dates, slots };
  }

  async sync(): Promise<void> {
    if (this.syncing) return;
    this.syncing = true;
    try {
      const teachers = await this.tgUserModel.find({ role: 'teacher' }).lean().exec();
      teachers.sort((a, b) => displayName(a).localeCompare(displayName(b), 'ru'));

      const monday = mondayOf(todayISO());
      const dates = weekDates(monday);
      const weeks = await Promise.all(teachers.map((t) => this.teaching.buildWeek(t._id, monday)));

      const requests = this.buildRequests(
        teachers.map((t) => displayName(t)),
        dates,
        weeks,
      );
      await this.getClient().batchUpdate(requests);
      this.logger.log(`Расписание выгружено в Google Sheets: ${teachers.length} преподавателей`);
    } catch (err) {
      this.logger.error(`Синхронизация с Google Sheets не удалась: ${(err as Error).message}`);
    } finally {
      this.syncing = false;
    }
  }

  /** Диапазон часов, за которые реально есть хоть одно окно на неделе. */
  private timeRange(weeks: WeekSlot[][]): { startMin: number; endMin: number } {
    let startMin = Infinity;
    let endMin = -Infinity;
    for (const week of weeks) {
      for (const s of week) {
        startMin = Math.min(startMin, toMinutes(s.startTime));
        endMin = Math.max(endMin, toMinutes(s.endTime));
      }
    }
    if (!Number.isFinite(startMin) || !Number.isFinite(endMin)) {
      return { startMin: FALLBACK_START_MIN, endMin: FALLBACK_END_MIN };
    }
    return { startMin: Math.min(snapDown(startMin), FALLBACK_START_MIN), endMin: Math.max(snapUp(endMin), FALLBACK_END_MIN) };
  }

  private cell(
    text: string,
    bg: { red: number; green: number; blue: number },
    opts: { bold?: boolean; color?: { red: number; green: number; blue: number }; center?: boolean; formula?: boolean } = {},
  ) {
    return {
      userEnteredValue: opts.formula ? { formulaValue: text } : { stringValue: text },
      userEnteredFormat: {
        backgroundColor: bg,
        textFormat: { bold: !!opts.bold, foregroundColor: opts.color },
        wrapStrategy: 'WRAP',
        horizontalAlignment: opts.center ? 'CENTER' : undefined,
        verticalAlignment: 'MIDDLE',
        borders: allBorders,
      },
    };
  }

  /**
   * Верхний блок — живой поиск по одному преподавателю. B1 (ячейка выбора)
   * тут нарочно не встречается: её пишет только сам пользователь, кликая
   * по выпадающему списку, синхронизация её не трогает никогда.
   */
  private buildPanelRequests(sheetId: number): unknown[] {
    const rawTeacherCol = colLetter(RAW_START_COL);
    const rawDateCol = colLetter(RAW_START_COL + 1);
    const rawDayCol = colLetter(RAW_START_COL + 2);
    const rawTimeCol = colLetter(RAW_START_COL + 3);
    const rawStatusCol = colLetter(RAW_START_COL + 4);
    const rawWhoCol = colLetter(RAW_START_COL + 5);
    const listCol = colLetter(RAW_LIST_COL);

    const range = `$${rawTeacherCol}$52:$${rawWhoCol}$${RAW_MAX_ROW}`;
    const query =
      `select ${rawDayCol}, ${rawTimeCol}, ${rawStatusCol}, ${rawWhoCol} ` +
      `where ${rawTeacherCol} = '"&B1&"' order by ${rawDateCol}, ${rawTimeCol}`;
    // У таблицы русская локаль — разделитель аргументов в формулах «;», а не
    // «,» (запятые внутри самой строки запроса — часть синтаксиса Query
    // Language, локали не касаются, их не трогаем).
    const formula = `=IFERROR(QUERY(${range};"${query}";0);"Выбери преподавателя из списка выше")`;

    return [
      // A1 — только подпись, B1 (сама ячейка выбора) нарочно не пишем.
      { updateCells: { range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 1 }, rows: [{ values: [this.cell('Преподаватель:', COLOR.panel, { bold: true })] }], fields: 'userEnteredValue,userEnteredFormat' } },
      {
        setDataValidation: {
          range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: PANEL_TEACHER_COL, endColumnIndex: PANEL_TEACHER_COL + 1 },
          rule: {
            condition: { type: 'ONE_OF_RANGE', values: [{ userEnteredValue: `=$${listCol}$52:$${listCol}$${RAW_MAX_ROW}` }] },
            showCustomUi: true,
            strict: false,
          },
        },
      },
      {
        updateCells: {
          range: { sheetId, startRowIndex: 2, endRowIndex: 3, startColumnIndex: 0, endColumnIndex: 4 },
          rows: [{ values: [this.cell('День', COLOR.teacher, { bold: true }), this.cell('Время', COLOR.teacher, { bold: true }), this.cell('Статус', COLOR.teacher, { bold: true }), this.cell('Кто / предмет', COLOR.teacher, { bold: true })] }],
          fields: 'userEnteredValue,userEnteredFormat',
        },
      },
      {
        updateCells: {
          range: { sheetId, startRowIndex: 3, endRowIndex: 4, startColumnIndex: 0, endColumnIndex: 1 },
          rows: [{ values: [this.cell(formula, COLOR.white, { formula: true })] }],
          fields: 'userEnteredValue,userEnteredFormat',
        },
      },
    ];
  }

  /** Плоская таблица-источник для формулы поиска — вне видимой части листа. */
  private buildRawTableRequests(sheetId: number, teacherNames: string[], dates: string[], weeks: WeekSlot[][]): unknown[] {
    const statusLabel: Record<string, string> = { lesson: 'Занятие', busy: 'Занято', free: 'Свободно' };

    const listRows: unknown[] = [{ values: [this.cell('Преподаватели', COLOR.teacher, { bold: true })] }];
    teacherNames.forEach((name) => listRows.push({ values: [this.cell(name, COLOR.white)] }));

    const dataRows: unknown[] = [
      { values: ['Преподаватель', 'Дата', 'День', 'Время', 'Статус', 'Кто / предмет'].map((h) => this.cell(h, COLOR.teacher, { bold: true })) },
    ];
    teacherNames.forEach((name, wi) => {
      weeks[wi].forEach((s) => {
        const di = dates.indexOf(s.date);
        const day = di >= 0 ? `${DAY_NAMES[di]}, ${s.date.slice(8, 10)}.${s.date.slice(5, 7)}` : s.date;
        const who = s.status === 'lesson' ? [s.studentName, s.subject].filter(Boolean).join(' — ') : '';
        dataRows.push({
          values: [
            this.cell(name, COLOR.white),
            this.cell(s.date, COLOR.white),
            this.cell(day, COLOR.white),
            this.cell(`${s.startTime}–${s.endTime}`, COLOR.white),
            this.cell(statusLabel[s.status] ?? s.status, COLOR.white),
            this.cell(who, COLOR.white),
          ],
        });
      });
    });

    // endColumnIndex/endRowIndex — обязательно явно: без них updateCells
    // затирает пробелами всю ширину листа для затронутых строк, а не только
    // переданные колонки (наступили на это — соседний блок стирал этот).
    return [
      {
        updateCells: {
          range: { sheetId, startRowIndex: PANEL_ROWS, endRowIndex: PANEL_ROWS + listRows.length, startColumnIndex: RAW_LIST_COL, endColumnIndex: RAW_LIST_COL + 1 },
          rows: listRows,
          fields: 'userEnteredValue,userEnteredFormat',
        },
      },
      {
        updateCells: {
          range: { sheetId, startRowIndex: PANEL_ROWS, endRowIndex: PANEL_ROWS + dataRows.length, startColumnIndex: RAW_START_COL, endColumnIndex: RAW_START_COL + 6 },
          rows: dataRows,
          fields: 'userEnteredValue,userEnteredFormat',
        },
      },
    ];
  }

  private buildRequests(teacherNames: string[], dates: string[], weeks: WeekSlot[][]): unknown[] {
    const sheetId = this.sheetId;
    const n = teacherNames.length;

    const cell = this.cell.bind(this);

    // Размер листа фиксирован (по умолчанию 26 колонок) и не растёт сам —
    // при росте числа преподавателей или ширины служебной таблицы запись
    // за границей сетки падает 400-й. Держим лист крупнее, чем когда-либо
    // понадобится, с запасом.
    const resize = {
      updateSheetProperties: {
        properties: { sheetId, gridProperties: { columnCount: 400, rowCount: RAW_MAX_ROW + 10 } },
        fields: 'gridProperties.columnCount,gridProperties.rowCount',
      },
    };

    // Верхний блок (строки 0..PANEL_ROWS-1) — зона живого поиска, синхронизация
    // её не очищает: там же B1, ячейка выбора преподавателя, её трогать нельзя.
    const unmerge = {
      unmergeCells: { range: { sheetId, startRowIndex: PANEL_ROWS, endRowIndex: RAW_MAX_ROW + 10, startColumnIndex: 0, endColumnIndex: 400 } },
    };
    const clear = {
      repeatCell: {
        range: { sheetId, startRowIndex: PANEL_ROWS, endRowIndex: RAW_MAX_ROW + 10, startColumnIndex: 0, endColumnIndex: 400 },
        cell: { userEnteredValue: {}, userEnteredFormat: { backgroundColor: COLOR.white, borders: undefined } },
        fields: 'userEnteredValue,userEnteredFormat.backgroundColor,userEnteredFormat.borders',
      },
    };

    const panel = this.buildPanelRequests(sheetId);
    const rawTable = this.buildRawTableRequests(sheetId, teacherNames, dates, weeks);

    if (n === 0) {
      const rows = [
        { values: [cell('Нет ни одного преподавателя, привязанного к Telegram', COLOR.title, { bold: true, color: COLOR.white })] },
      ];
      return [
        resize,
        unmerge,
        clear,
        ...panel,
        ...rawTable,
        { updateCells: { range: { sheetId, startRowIndex: PANEL_ROWS, endRowIndex: PANEL_ROWS + 1, startColumnIndex: 0, endColumnIndex: 1 }, rows, fields: 'userEnteredValue,userEnteredFormat' } },
      ];
    }

    const { startMin, endMin } = this.timeRange(weeks);
    const slotStarts: number[] = [];
    for (let m = startMin; m < endMin; m += STEP_MIN) slotStarts.push(m);
    const totalCols = TIME_COL + dates.length * n;

    const merges: unknown[] = [];

    // Заголовок сетки — на всю ширину, кроме первой колонки: она закреплена
    // при прокрутке, а замороженную колонку нельзя резать серединой merge.
    const titleRow = {
      values: [
        cell('', COLOR.title),
        cell(`Обновлено ${new Date().toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })}`, COLOR.title, { bold: true, color: COLOR.white }),
      ],
    };
    merges.push({ mergeCells: { range: { sheetId, startRowIndex: PANEL_ROWS, endRowIndex: PANEL_ROWS + 1, startColumnIndex: TIME_COL, endColumnIndex: totalCols }, mergeType: 'MERGE_ALL' } });

    // Дни — заголовок-блок на n колонок каждый.
    const dayRow: unknown[] = [cell('', COLOR.day)];
    dates.forEach((date, di) => {
      const label = `${DAY_NAMES[di]}, ${date.slice(8, 10)}.${date.slice(5, 7)}`;
      const startCol = TIME_COL + di * n;
      dayRow.push(cell(label, COLOR.day, { bold: true, center: true }));
      for (let i = 1; i < n; i++) dayRow.push(cell('', COLOR.day));
      merges.push({
        mergeCells: { range: { sheetId, startRowIndex: PANEL_ROWS + 1, endRowIndex: PANEL_ROWS + 2, startColumnIndex: startCol, endColumnIndex: startCol + n }, mergeType: 'MERGE_ALL' },
      });
    });

    // Имена преподавателей — повторяются под каждым днём, чтобы не листать
    // вбок до самого первого столбца, чтобы вспомнить, кто есть кто.
    const namesRow: unknown[] = [cell('Время', COLOR.teacher, { bold: true, center: true })];
    dates.forEach(() => teacherNames.forEach((name) => namesRow.push(cell(name, COLOR.teacher, { bold: true, center: true }))));

    const rows: unknown[] = [titleRow, { values: dayRow }, { values: namesRow }];

    // slotId по колонке — для склейки подряд идущих одинаковых окон в один блок.
    const runStart: (number | null)[] = new Array(dates.length * n).fill(null);
    const runKey: (string | null)[] = new Array(dates.length * n).fill(null);

    const flushRun = (col: number, ri: number) => {
      if (runStart[col] === null) return;
      const start = runStart[col]!;
      if (ri - start > 1) {
        merges.push({
          mergeCells: {
            range: { sheetId, startRowIndex: PANEL_ROWS + HEADER_ROWS + start, endRowIndex: PANEL_ROWS + HEADER_ROWS + ri, startColumnIndex: TIME_COL + col, endColumnIndex: TIME_COL + col + 1 },
            mergeType: 'MERGE_ALL',
          },
        });
      }
      runStart[col] = null;
      runKey[col] = null;
    };

    slotStarts.forEach((m, ri) => {
      const startTime = fmt(m);
      const endTime = fmt(Math.min(endMin, m + STEP_MIN));
      const rowCells: unknown[] = [cell(startTime, COLOR.time, { center: true })];

      dates.forEach((date, di) => {
        teacherNames.forEach((_, wi) => {
          const col = di * n + wi;
          const slot = weeks[wi].find((s) => s.date === date && overlaps(s, { startTime, endTime }));
          const key = slot ? slot.id : null;

          let text = '';
          let bg = COLOR.white;
          if (slot?.status === 'lesson') {
            text = [slot.studentName, slot.subject].filter(Boolean).join('\n') || 'Занятие';
            bg = COLOR.lesson;
          } else if (slot?.status === 'busy') {
            text = 'Занято';
            bg = COLOR.busy;
          } else if (slot?.status === 'free') {
            text = 'своб.';
            bg = COLOR.free;
          }

          rowCells.push(cell(text, bg));

          if (key && runKey[col] === key) {
            // продолжение того же окна — ничего не пишем, объединим при закрытии серии
          } else {
            flushRun(col, ri);
            if (key) {
              runStart[col] = ri;
              runKey[col] = key;
            }
          }
        });
      });

      rows.push({ values: rowCells });
    });

    dates.forEach((_, di) => teacherNames.forEach((__, wi) => flushRun(di * n + wi, slotStarts.length)));

    return [
      resize,
      unmerge,
      clear,
      ...panel,
      ...rawTable,
      {
        updateCells: {
          range: { sheetId, startRowIndex: PANEL_ROWS, endRowIndex: PANEL_ROWS + rows.length, startColumnIndex: 0, endColumnIndex: totalCols },
          rows,
          fields: 'userEnteredValue,userEnteredFormat',
        },
      },
      ...merges,
      {
        updateSheetProperties: {
          properties: { sheetId, gridProperties: { frozenRowCount: PANEL_ROWS + HEADER_ROWS, frozenColumnCount: TIME_COL } },
          fields: 'gridProperties.frozenRowCount,gridProperties.frozenColumnCount',
        },
      },
      {
        updateDimensionProperties: {
          range: { sheetId, dimension: 'COLUMNS', startIndex: 0, endIndex: TIME_COL },
          properties: { pixelSize: 60 },
          fields: 'pixelSize',
        },
      },
      {
        updateDimensionProperties: {
          range: { sheetId, dimension: 'COLUMNS', startIndex: TIME_COL, endIndex: totalCols },
          properties: { pixelSize: 120 },
          fields: 'pixelSize',
        },
      },
    ];
  }
}
