import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { request } from 'undici';
import * as nodemailer from 'nodemailer';

/**
 * Отправка почты. Пока письмо ровно одно — восстановление пароля.
 *
 * Два способа доставки, и выбор между ними не про удобство, а про то, что
 * вообще проходит с нашего сервера.
 *
 * Хостер 91.218.114.150 режет исходящие SMTP-порты: 25, 465, 587 и 2525
 * закрыты ко всем проверенным провайдерам, при том что OUTPUT в iptables —
 * ACCEPT, а 443 работает. Это обычная защита от спама на VPS. Значит ни
 * почтовый сервер на самой машине, ни релей через чужой SMTP оттуда не
 * доставят ничего: письма просто лягут в очередь навсегда.
 *
 * Поэтому основной путь — HTTP-API поверх 443 (`MAIL_API_*`). SMTP оставлен
 * рабочим для локальной разработки и на случай, если хостер снимет запрет
 * по заявке.
 *
 * Без настроек сервис не падает и не мешает запуску: он пишет ссылку в лог
 * и сообщает вызывающему, что письмо не ушло. Локально это единственный
 * удобный способ пройти сценарий целиком, а на сервере строка в логе —
 * понятный сигнал, что почту ещё не подключили.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private transporter: nodemailer.Transporter | null = null;
  private readonly apiUrl: string | null;
  private readonly apiToken: string | null;
  private readonly from: string;
  readonly enabled: boolean;

  constructor(private config: ConfigService) {
    this.from = this.config.get<string>('MAIL_FROM', 'Соточка <no-reply@sotochka.online>');

    this.apiUrl = this.config.get<string>('MAIL_API_URL') || null;
    this.apiToken = this.config.get<string>('MAIL_API_TOKEN') || null;

    const host = this.config.get<string>('SMTP_HOST');
    const user = this.config.get<string>('SMTP_USER');
    const pass = this.config.get<string>('SMTP_PASS');
    const port = Number(this.config.get<string>('SMTP_PORT', '587'));

    if (this.apiUrl && this.apiToken) {
      this.enabled = true;
      this.logger.log(`Почта отправляется через HTTP-API: ${new URL(this.apiUrl).host}`);
      return;
    }

    if (host) {
      this.transporter = nodemailer.createTransport({
        host,
        port,
        // 465 — соединение шифруется сразу, 587 — STARTTLS уже внутри сессии.
        // Провайдеры дают оба, и перепутанный флаг даёт «connection timeout»
        // без внятной причины, поэтому выводим его из порта, а не из догадки.
        secure: this.config.get<string>('SMTP_SECURE', port === 465 ? 'true' : 'false') === 'true',
        // Логин нужен не всегда: релей на localhost принимает без него, и
        // требовать пару user/pass значило бы не пускать такую настройку вовсе.
        ...(user && pass ? { auth: { user, pass } } : {}),
        pool: true,
      });
      this.enabled = true;
      this.logger.log(`Почта отправляется через SMTP ${host}:${port}`);
      return;
    }

    this.enabled = false;
    this.logger.warn(
      'Почта не настроена (нужны MAIL_API_URL + MAIL_API_TOKEN либо SMTP_HOST). ' +
        'Письма восстановления пароля отправляться не будут — ссылка пойдёт в лог.',
    );
  }

  /** Обычное письмо ученику (напоминания о демо). true — ушло; false — почта не настроена или не принята. */
  async sendMessage(to: string, subject: string, text: string, ctaUrl?: string, ctaLabel?: string): Promise<boolean> {
    if (!this.enabled) return false;
    const paragraphs = text.split('\n\n').map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('');
    const button = ctaUrl
      ? `<p><a href="${escapeHtml(ctaUrl)}" style="display:inline-block;background:#7E0F1A;color:#fff;padding:10px 20px;border-radius:999px;text-decoration:none;font-weight:700">${escapeHtml(ctaLabel ?? 'Открыть кабинет')}</a></p>`
      : '';
    const html = `<div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:#14263B">${paragraphs}${button}</div>`;
    try {
      if (this.apiUrl && this.apiToken) {
        await this.sendViaApi({ to, subject, text: ctaUrl ? `${text}\n\n${ctaUrl}` : text, html });
      } else {
        await this.transporter!.sendMail({ from: this.from, to, subject, text: ctaUrl ? `${text}\n\n${ctaUrl}` : text, html });
      }
      return true;
    } catch (error) {
      this.logger.error(`Не удалось отправить письмо на ${to}: ${(error as Error).message}`);
      return false;
    }
  }

  /** true — письмо ушло; false — почта не настроена или адресат не принял */
  async sendPasswordReset(to: string, fullName: string, link: string, ttlMinutes: number): Promise<boolean> {
    const name = fullName?.trim() || 'здравствуйте';
    const subject = 'Восстановление пароля — Соточка';
    const text = [
      `${name}, вы запросили смену пароля в кабинете Соточки.`,
      '',
      `Ссылка действует ${ttlMinutes} минут и сработает один раз:`,
      link,
      '',
      'Если вы этого не запрашивали, письмо можно не читать: пароль останется прежним.',
    ].join('\n');
    const html = resetHtml(name, link, ttlMinutes);

    if (!this.enabled) {
      this.logger.warn(`Письмо для ${to} не отправлено (почта не настроена). Ссылка: ${link}`);
      return false;
    }

    try {
      if (this.apiUrl && this.apiToken) {
        await this.sendViaApi({ to, subject, text, html });
      } else {
        await this.transporter!.sendMail({ from: this.from, to, subject, text, html });
      }
      return true;
    } catch (error) {
      // Наружу ошибку не выносим: ответ на запрос восстановления одинаков в
      // любом случае, иначе по нему можно перебирать существующие адреса.
      this.logger.error(`Не удалось отправить письмо на ${to}: ${(error as Error).message}`);
      return false;
    }
  }

  /**
   * Отправка через HTTP-API. Тело — как у Resend: `{ from, to, subject, text,
   * html }` с токеном в Authorization. Тот же формат принимают несколько
   * сервисов; если выбранный ждёт другой — меняется только это тело.
   */
  private async sendViaApi(msg: { to: string; subject: string; text: string; html: string }) {
    const res = await request(this.apiUrl!, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: this.from,
        to: [msg.to],
        subject: msg.subject,
        text: msg.text,
        html: msg.html,
      }),
      // Сервис отвечает быстро; висеть на нём дольше нельзя — запрос
      // восстановления ждёт человек перед формой.
      headersTimeout: 10_000,
      bodyTimeout: 10_000,
    });

    if (res.statusCode >= 300) {
      const body = await res.body.text();
      throw new Error(`${res.statusCode}: ${body.slice(0, 300)}`);
    }
    // Тело ответа нужно прочитать, иначе соединение не вернётся в пул
    await res.body.text();
  }
}

function resetHtml(name: string, link: string, ttlMinutes: number): string {
  return `
<div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:#14263B">
  <p>${escapeHtml(name)}, вы запросили смену пароля в кабинете Соточки.</p>
  <p>
    <a href="${escapeHtml(link)}"
       style="display:inline-block;background:#14263B;color:#F7F5F0;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:700">
      Задать новый пароль
    </a>
  </p>
  <p style="color:#5b6b7d;font-size:13px">
    Ссылка действует ${ttlMinutes} минут и сработает один раз.<br>
    Если вы этого не запрашивали, письмо можно не читать: пароль останется прежним.
  </p>
</div>`.trim();
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
