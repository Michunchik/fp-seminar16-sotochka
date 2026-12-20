// Занятия из Telegram хранятся датой и временем по Москве, а сервер живёт в
// UTC: без явной зоны «сегодня» и «проведено» ошибались бы на три часа.
const MSK = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Moscow',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Дата (YYYY-MM-DD) и время (HH:mm) момента по Москве. */
export function msk(d: Date): { date: string; time: string } {
  const p = Object.fromEntries(MSK.formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
