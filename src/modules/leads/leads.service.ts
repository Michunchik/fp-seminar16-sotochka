import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { request } from 'undici';
import { CreateLeadDto } from './dto/create-lead.dto';

/**
 * Заявки с калькулятора на лендинге идут прямиком в Telegram, в обход форм
 * Тильды. Та форма годится, когда человек готов сам заново вписать имя и
 * телефон, — Тильда требует эти два поля вводить настоящим нажатием клавиш
 * и не принимает значение, подставленное кодом. Для оплаты это лишний шаг
 * задваивает то, что человек уже ввёл в калькуляторе, поэтому здесь бэкенд
 * просто пересылает то, что пришло, в чат ботом — без второй формы.
 */
@Injectable()
export class LeadsService {
  private readonly logger = new Logger(LeadsService.name);
  private readonly botToken: string | null;
  private readonly chatId: string | null;

  constructor(private config: ConfigService) {
    this.botToken = this.config.get<string>('LEADS_TELEGRAM_BOT_TOKEN') || null;
    this.chatId = this.config.get<string>('LEADS_TELEGRAM_CHAT_ID') || null;
  }

  get enabled(): boolean {
    return Boolean(this.botToken && this.chatId);
  }

  async send(dto: CreateLeadDto): Promise<{ delivered: boolean }> {
    return this.notifyManagers(this.buildMessage(dto));
  }

  /** Отправить готовый HTML-текст в чат менеджеров. Ошибки не пробрасываем: регистрация и кнопки от этого не страдают. */
  async notifyManagers(text: string): Promise<{ delivered: boolean }> {
    if (!this.enabled) {
      this.logger.warn(`Бот заявок не настроен, сообщение осталось только в логе:\n${text}`);
      return { delivered: false };
    }

    const url = `https://api.telegram.org/bot${this.botToken}/sendMessage`;
    try {
      const response = await request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: this.chatId, text, parse_mode: 'HTML' }),
        signal: AbortSignal.timeout(10_000),
      });

      if (response.statusCode >= 400) {
        const body = await response.body.text();
        this.logger.warn(`Telegram ответил ${response.statusCode} на отправку заявки: ${body}`);
        return { delivered: false };
      }

      return { delivered: true };
    } catch (error) {
      this.logger.warn(`Не удалось отправить заявку в Telegram: ${error instanceof Error ? error.message : error}`);
      return { delivered: false };
    }
  }

  private buildMessage(dto: CreateLeadDto): string {
    const esc = (v: string) =>
      v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const line = (label: string, value?: string | number) =>
      value === undefined || value === null || value === '' ? '' : `<b>${label}:</b> ${esc(String(value))}\n`;

    let text = '💳 <b>Заявка с оплатой — лендинг</b>\n\n';
    text += line('Имя', dto.name);
    text += line('Телефон', dto.phone);
    text += line('Email', dto.email);
    text += line('Предметы', dto.subjects);
    text += line('Период', dto.period);
    text += line('Скидка', dto.discount);
    text += line('Сумма', dto.total !== undefined ? `${dto.total} ₽` : undefined);
    text += line('Номер заказа', dto.order_id);
    text += line('Статус', dto.status);
    if (dto.details) text += `\n${esc(dto.details)}\n`;

    return text.trim();
  }
}
