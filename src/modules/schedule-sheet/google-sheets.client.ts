import { createSign } from 'crypto';

interface TokenCache {
  token: string;
  expiresAt: number;
}

const base64url = (input: string): string => Buffer.from(input).toString('base64url');

/**
 * Клиент к Sheets API без пакета googleapis: сервисному аккаунту нужны
 * только два вызова (получить токен, отправить batchUpdate), а весь пакет —
 * это лишние десятки мегабайт в образе ради них.
 */
export class GoogleSheetsClient {
  private cache: TokenCache | null = null;

  constructor(
    private readonly clientEmail: string,
    private readonly privateKey: string,
    private readonly spreadsheetId: string,
  ) {}

  private async getAccessToken(): Promise<string> {
    if (this.cache && this.cache.expiresAt > Date.now() + 30_000) return this.cache.token;

    const now = Math.floor(Date.now() / 1000);
    const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claim = base64url(
      JSON.stringify({
        iss: this.clientEmail,
        scope: 'https://www.googleapis.com/auth/spreadsheets',
        aud: 'https://oauth2.googleapis.com/token',
        iat: now,
        exp: now + 3600,
      }),
    );
    const unsigned = `${header}.${claim}`;
    const signature = createSign('RSA-SHA256').update(unsigned).sign(this.privateKey, 'base64url');
    const jwt = `${unsigned}.${signature}`;

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: jwt,
      }),
    });
    if (!res.ok) {
      throw new Error(`Google OAuth: ${res.status} ${await res.text()}`);
    }
    const data = (await res.json()) as { access_token: string; expires_in: number };
    this.cache = { token: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
    return data.access_token;
  }

  /**
   * Единственный метод записи. batchUpdate, а не values.update, — потому что
   * requests адресуются числовым sheetId (это и есть gid), а не заголовком
   * листа. Промахнуться по вкладке здесь физически нельзя.
   */
  async batchUpdate(requests: unknown[]): Promise<void> {
    const token = await this.getAccessToken();
    const res = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${this.spreadsheetId}:batchUpdate`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ requests }),
      },
    );
    if (!res.ok) {
      throw new Error(`Google Sheets batchUpdate: ${res.status} ${await res.text()}`);
    }
  }
}
