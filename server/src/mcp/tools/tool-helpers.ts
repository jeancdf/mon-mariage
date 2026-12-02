import { z } from 'zod';

export class McpToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpToolError';
  }
}

export const zId = z.string().min(1).max(120).regex(/^[A-Za-z0-9_-]+$/, 'identifiant invalide');

const isRealDate = (value: string): boolean => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};

export const zDate = z.string().refine(isRealDate, 'date attendue au format AAAA-MM-JJ');

const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?$/i;

const parisOffsetMs = (instant: number): number => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Paris', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(instant));
  const get = (type: string) => Number(parts.find(part => part.type === type)?.value);
  const local = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return local - Math.floor(instant / 1000) * 1000;
};

/** Parses an ISO 8601 date-time; without an explicit offset the wall time is read as Europe/Paris. */
export const parseParisDateTime = (value: string): Date => {
  const match = DATE_TIME.exec(value.trim());
  if (!match) throw new McpToolError('Date et heure invalides : utilisez le format ISO 8601.');
  const [hour, minute, second] = [Number(match[4]), Number(match[5]), Number(match[6] ?? 0)];
  if (!isRealDate(`${match[1]}-${match[2]}-${match[3]}`) || hour > 23 || minute > 59 || second > 59) {
    throw new McpToolError('Date et heure invalides : utilisez le format ISO 8601.');
  }
  if (match[7]) {
    const date = new Date(value.trim());
    if (Number.isNaN(date.getTime())) throw new McpToolError('Date et heure invalides : utilisez le format ISO 8601.');
    return date;
  }
  const wall = Date.UTC(+match[1], +match[2] - 1, +match[3], hour, minute, second);
  let utc = wall - parisOffsetMs(wall);
  utc = wall - parisOffsetMs(utc);
  return new Date(utc);
};

export const zDateTime = z.string().refine(value => {
  try {
    parseParisDateTime(value);
    return true;
  } catch {
    return false;
  }
}, 'date et heure attendues au format ISO 8601 (heure de Paris sans décalage)');

export const zEuros = z.number().min(0).max(10_000_000)
  .refine(value => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, 'au plus 2 décimales');

export const zText = (max: number) => z.string().trim().max(max);

export const zLimit = z.number().int().min(1).max(200).default(50);

export const zCursor = z.string().max(64).optional();

export const paginate = <T>(items: T[], limit: number, cursor?: string): { items: T[]; total: number; next_cursor: string | null } => {
  let offset = 0;
  if (cursor) {
    const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
    if (!/^\d+$/.test(decoded)) throw new McpToolError('Curseur invalide.');
    offset = Number(decoded);
  }
  const page = items.slice(offset, offset + limit);
  const next = offset + limit < items.length ? Buffer.from(String(offset + limit)).toString('base64url') : null;
  return { items: page, total: items.length, next_cursor: next };
};

export const newIdsAfter = (before: { id: string }[], after: { id: string }[]): string[] => {
  const known = new Set(before.map(item => item.id));
  return after.filter(item => !known.has(item.id)).map(item => item.id);
};
