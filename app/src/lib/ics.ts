const pad = (n: number) => String(n).padStart(2, '0');
const local = (d: Date) =>
  `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
const utc = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');

/** RFC 5545 §3.1: lines longer than 75 octets are folded (CRLF + space), never inside a UTF-8 character. */
function fold(line: string): string {
  const enc = new TextEncoder();
  const parts: string[] = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (bytes + n > (parts.length ? 74 : 75)) {
      parts.push(cur);
      cur = '';
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  parts.push(cur);
  return parts.join('\r\n ');
}

/**
 * Downloads a recurring calendar event (works in Google Calendar, Apple Calendar, Outlook…)
 * reminding the owner to ping. Weekly for short periods, monthly otherwise.
 * With `deadline` (unix seconds), adds a one-off event at the current deadline, with alarms
 * 7 days and 1 day before: a ping moves the deadline, so the file is downloaded again after one.
 */
export function downloadReminder(opts: {
  title: string;
  description: string;
  url: string;
  intervalDays: number;
  deadline?: number;
  deadlineTitle?: string;
}) {
  const start = new Date(Date.now() + 86_400_000);
  start.setHours(10, 0, 0, 0);
  const freq = opts.intervalDays < 90 ? 'WEEKLY' : 'MONTHLY';
  const deadline = opts.deadline && opts.deadline * 1000 > Date.now() ? new Date(opts.deadline * 1000) : undefined;
  const deadlineEvent = deadline
    ? [
        'BEGIN:VEVENT',
        `UID:${crypto.randomUUID()}@eredo`,
        `DTSTAMP:${utc(new Date())}`,
        `DTSTART:${utc(deadline)}`,
        'DURATION:PT15M',
        `SUMMARY:${esc(opts.deadlineTitle ?? opts.title)}`,
        `DESCRIPTION:${esc(opts.description)}`,
        `URL:${opts.url}`,
        ...['-P7D', '-P1D'].flatMap((trigger) => [
          'BEGIN:VALARM',
          'ACTION:DISPLAY',
          `DESCRIPTION:${esc(opts.deadlineTitle ?? opts.title)}`,
          `TRIGGER:${trigger}`,
          'END:VALARM',
        ]),
        'END:VEVENT',
      ]
    : [];

  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//eredo//inheritance-vault//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${crypto.randomUUID()}@eredo`,
    `DTSTAMP:${utc(new Date())}`,
    `DTSTART:${local(start)}`,
    'DURATION:PT15M',
    `RRULE:FREQ=${freq}`,
    `SUMMARY:${esc(opts.title)}`,
    `DESCRIPTION:${esc(opts.description)}`,
    `URL:${opts.url}`,
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${esc(opts.title)}`,
    'TRIGGER:PT0M',
    'END:VALARM',
    'END:VEVENT',
    ...deadlineEvent,
    'END:VCALENDAR',
  ]
    .map(fold)
    .join('\r\n');

  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
  a.download = 'eredo-reminder.ics';
  a.click();
  URL.revokeObjectURL(a.href);
}
