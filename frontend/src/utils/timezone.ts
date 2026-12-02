/** Secure, zero-permission browser timezone detection & IANA offset helpers. */

export interface TimezoneOption {
  value: string; // 'auto' or IANA zone e.g. 'Europe/Berlin'
  label: string;
}

export const COMMON_TIMEZONES: TimezoneOption[] = [
  { value: 'auto', label: 'Auto (Browser Local)' },
  { value: 'UTC', label: 'UTC (GMT+0)' },
  { value: 'Europe/London', label: 'London (UK · GMT/BST)' },
  { value: 'Europe/Berlin', label: 'Central Europe (CET/CEST)' },
  { value: 'Europe/Amsterdam', label: 'Amsterdam (CET/CEST)' },
  { value: 'Europe/Helsinki', label: 'Eastern Europe (EET/EEST)' },
  { value: 'America/New_York', label: 'US East (EST/EDT)' },
  { value: 'America/Chicago', label: 'US Central (CST/CDT)' },
  { value: 'America/Denver', label: 'US Mountain (MST/MDT)' },
  { value: 'America/Los_Angeles', label: 'US West (PST/PDT)' },
  { value: 'America/Sao_Paulo', label: 'São Paulo (BRT)' },
  { value: 'Asia/Singapore', label: 'Singapore (SGT)' },
  { value: 'Asia/Tokyo', label: 'Tokyo (JST)' },
  { value: 'Australia/Perth', label: 'Perth (AWST)' },
  { value: 'Australia/Sydney', label: 'Sydney (AEST/AEDT)' },
];

export function detectBrowserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function resolveEffectiveTimezone(setting: string | null | undefined): string {
  if (!setting || setting === 'auto') {
    return detectBrowserTimezone();
  }
  return setting;
}

/**
 * Compute exact current UTC offset in minutes for any IANA timezone (DST-accurate).
 * Positive values are east of UTC (e.g., CET = +60, CEST = +120, EST = -300).
 */
export function getTimezoneOffsetMinutes(ianaTz: string, now: Date = new Date()): number {
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: ianaTz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    const parts = fmt.formatToParts(now);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value || '0');
    const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
    const utcTrunc = Math.floor(now.getTime() / 1000) * 1000;
    return Math.round((asUtc - utcTrunc) / 60000);
  } catch {
    return -now.getTimezoneOffset();
  }
}

export function getTimezoneShortLabel(ianaTz: string, now: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: ianaTz,
      timeZoneName: 'short',
    }).formatToParts(now);
    const tzName = parts.find((p) => p.type === 'timeZoneName')?.value;
    if (tzName) return tzName;
  } catch {
    // fallback
  }
  const off = getTimezoneOffsetMinutes(ianaTz, now);
  const sign = off >= 0 ? '+' : '-';
  const hrs = Math.floor(Math.abs(off) / 60);
  return `UTC${sign}${hrs}`;
}

export function formatHour24(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  return `${String(h).padStart(2, '0')}:00`;
}
