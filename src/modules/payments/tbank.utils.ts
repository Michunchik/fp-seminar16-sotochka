import { createHash, timingSafeEqual } from 'crypto';
import * as tls from 'tls';
import { Agent } from 'undici';

/**
 * Корневой сертификат НУЦ Минцифры РФ (Russian Trusted Root CA).
 * Серверы Т-Банка (securepay.tinkoff.ru) используют цепочку НУЦ Минцифры,
 * которой нет во встроенном Mozilla CA store Node.js/undici.
 */
const RUSSIAN_TRUSTED_ROOT_CA_PEM = `-----BEGIN CERTIFICATE-----
MIIFwjCCA6qgAwIBAgICEAAwDQYJKoZIhvcNAQELBQAwcDELMAkGA1UEBhMCUlUx
PzA9BgNVBAoMNlRoZSBNaW5pc3RyeSBvZiBEaWdpdGFsIERldmVsb3BtZW50IGFu
ZCBDb21tdW5pY2F0aW9uczEgMB4GA1UEAwwXUnVzc2lhbiBUcnVzdGVkIFJvb3Qg
Q0EwHhcNMjIwMzAxMjEwNDE1WhcNMzIwMjI3MjEwNDE1WjBwMQswCQYDVQQGEwJS
VTE/MD0GA1UECgw2VGhlIE1pbmlzdHJ5IG9mIERpZ2l0YWwgRGV2ZWxvcG1lbnQg
YW5kIENvbW11bmljYXRpb25zMSAwHgYDVQQDDBdSdXNzaWFuIFRydXN0ZWQgUm9v
dCBDQTCCAiIwDQYJKoZIhvcNAQEBBQADggIPADCCAgoCggIBAMfFOZ8pUAL3+r2n
qqE0Zp52selXsKGFYoG0GM5bwz1bSFtCt+AZQMhkWQheI3poZAToYJu69pHLKS6Q
XBiwBC1cvzYmUYKMYZC7jE5YhEU2bSL0mX7NaMxMDmH2/NwuOVRj8OImVa5s1F4U
zn4Kv3PFlDBjjSjXKVY9kmjUBsXQrIHeaqmUIsPIlNWUnimXS0I0abExqkbdrXbX
YwCOXhOO2pDUx3ckmJlCMUGacUTnylyQW2VsJIyIGA8V0xzdaeUXg0VZ6ZmNUr5Y
Ber/EAOLPb8NYpsAhJe2mXjMB/J9HNsoFMBFJ0lLOT/+dQvjbdRZoOT8eqJpWnVD
U+QL/qEZnz57N88OWM3rabJkRNdU/Z7x5SFIM9FrqtN8xewsiBWBI0K6XFuOBOTD
4V08o4TzJ8+Ccq5XlCUW2L48pZNCYuBDfBh7FxkB7qDgGDiaftEkZZfApRg2E+M9
G8wkNKTPLDc4wH0FDTijhgxR3Y4PiS1HL2Zhw7bD3CbslmEGgfnnZojNkJtcLeBH
BLa52/dSwNU4WWLubaYSiAmA9IUMX1/RpfpxOxd4Ykmhz97oFbUaDJFipIggx5sX
ePAlkTdWnv+RWBxlJwMQ25oEHmRguNYf4Zr/Rxr9cS93Y+mdXIZaBEE0KS2iLRqa
OiWBki9IMQU4phqPOBAaG7A+eP8PAgMBAAGjZjBkMB0GA1UdDgQWBBTh0YHlzlpf
BKrS6badZrHF+qwshzAfBgNVHSMEGDAWgBTh0YHlzlpfBKrS6badZrHF+qwshzAS
BgNVHRMBAf8ECDAGAQH/AgEEMA4GA1UdDwEB/wQEAwIBhjANBgkqhkiG9w0BAQsF
AAOCAgEAALIY1wkilt/urfEVM5vKzr6utOeDWCUczmWX/RX4ljpRdgF+5fAIS4vH
tmXkqpSCOVeWUrJV9QvZn6L227ZwuE15cWi8DCDal3Ue90WgAJJZMfTshN4OI8cq
W9E4EG9wglbEtMnObHlms8F3CHmrw3k6KmUkWGoa+/ENmcVl68u/cMRl1JbW2bM+
/3A+SAg2c6iPDlehczKx2oa95QW0SkPPWGuNA/CE8CpyANIhu9XFrj3RQ3EqeRcS
AQQod1RNuHpfETLU/A2gMmvn/w/sx7TB3W5BPs6rprOA37tutPq9u6FTZOcG1Oqj
C/B7yTqgI7rbyvox7DEXoX7rIiEqyNNUguTk/u3SZ4VXE2kmxdmSh3TQvybfbnXV
4JbCZVaqiZraqc7oZMnRoWrXRG3ztbnbes/9qhRGI7PqXqeKJBztxRTEVj8ONs1d
WN5szTwaPIvhkhO3CO5ErU2rVdUr89wKpNXbBODFKRtgxUT70YpmJ46VVaqdAhOZ
D9EUUn4YaeLaS8AjSF/h7UkjOibNc4qVDiPP+rkehFWM66PVnP1Msh93tc+taIfC
EYVMxjh8zNbFuoc7fzvvrFILLe7ifvEIUqSVIC/AzplM/Jxw7buXFeGP1qVCBEHq
391d/9RAfaZ12zkwFsl+IKwE/OZxW8AHa9i1p4GO0YSNuczzEm4=
-----END CERTIFICATE-----`;

let tbankDispatcher: Agent | null = null;

/** HTTP-диспетчер undici с добавленным корневым сертификатом НУЦ Минцифры РФ. */
export function getTBankDispatcher(): Agent {
  if (!tbankDispatcher) {
    tbankDispatcher = new Agent({
      connect: {
        ca: [...tls.rootCertificates, RUSSIAN_TRUSTED_ROOT_CA_PEM],
      },
    });
  }
  return tbankDispatcher;
}

/**
 * Формирование SHA-256 подписи `Token` согласно спецификации Т-Банка EACQ v2:
 * 1. Берём только корневые примитивные поля (исключая Token, DATA, Receipt, Shops, объекты и массивы).
 * 2. Булевы значения приводим к "true" / "false".
 * 3. Добавляем Password.
 * 4. Сортируем ключи по алфавиту и конкатенируем значения.
 * 5. Считаем SHA-256 в hex нижнего регистра.
 */
export function generateTBankToken(params: Record<string, unknown>, password: string): string {
  const filtered: Record<string, string> = {};

  for (const [k, v] of Object.entries(params)) {
    if (k === 'Token' || k === 'DATA' || k === 'Receipt' || k === 'Shops') continue;
    if (v === null || v === undefined) continue;
    if (typeof v === 'object') continue;
    filtered[k] = typeof v === 'boolean' ? (v ? 'true' : 'false') : String(v);
  }

  filtered['Password'] = password;

  const sortedKeys = Object.keys(filtered).sort();
  const raw = sortedKeys.map((k) => filtered[k]).join('');
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

/** Проверка подписи входящего вебхука от Т-Банка с защитой от timing-атак. */
export function verifyTBankToken(payload: Record<string, unknown>, password: string): boolean {
  const incoming = typeof payload?.Token === 'string' ? payload.Token.trim().toLowerCase() : '';
  if (!incoming) return false;
  const computed = generateTBankToken(payload, password).toLowerCase();
  const a = Buffer.from(incoming, 'utf8');
  const b = Buffer.from(computed, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Нормализация телефона в E.164 (+79XXXXXXXXX) для фискального чека Т-Банка. */
export function normalizePhoneForTBank(rawPhone?: string | null): string {
  let digits = (rawPhone || '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('8')) {
    digits = '7' + digits.slice(1);
  } else if (digits.length === 10 && digits.startsWith('9')) {
    digits = '7' + digits;
  }
  if (!digits) return '+79990000000';
  return `+${digits}`;
}
