/**
 * Business Timezone Helpers (Africa/Johannesburg default)
 */

export function getBusinessTimezone(): string {
  return process.env.CRON_TIMEZONE || 'Africa/Johannesburg';
}

export function businessDateStr(d: Date = new Date(), tz = getBusinessTimezone()): string {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return fmt.format(d);
}

export function businessNow(tz = getBusinessTimezone()): {
  dateStr: string;
  timeStr: string;
  hour: number;
  minute: number;
} {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = fmt.formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const rawHour = parseInt(get('hour'), 10) % 24;
  const minute = parseInt(get('minute'), 10);
  const hourStr = String(rawHour).padStart(2, '0');
  const minStr = String(minute).padStart(2, '0');
  return {
    dateStr: `${year}-${month}-${day}`,
    timeStr: `${hourStr}:${minStr}`,
    hour: rawHour,
    minute,
  };
}

/**
 * Converts a business-local date (YYYY-MM-DD) + time (HH:mm) into a UTC epoch (ms)
 * for the configured business timezone. Uses a two-pass Intl correction, which
 * converges exactly for fixed-offset zones such as Africa/Johannesburg (UTC+2).
 */
export function businessTimeToEpoch(
  dateStr: string,
  timeStr: string,
  tz = getBusinessTimezone(),
): number {
  const target = Date.parse(`${dateStr}T${timeStr}:00Z`);
  if (Number.isNaN(target)) return NaN;
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  let ts = target;
  for (let i = 0; i < 2; i += 1) {
    const parts = fmt.formatToParts(new Date(ts));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value || '0');
    const asUtc = Date.UTC(
      get('year'),
      get('month') - 1,
      get('day'),
      get('hour') % 24,
      get('minute'),
      get('second'),
    );
    ts += target - asUtc;
  }
  return ts;
}
