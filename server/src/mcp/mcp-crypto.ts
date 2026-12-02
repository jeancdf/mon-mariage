import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const CONFIRMATION_VALIDITY_MS = 5 * 60 * 1000;

export const generateToken = (): string => `mmcp_${randomBytes(32).toString('base64url')}`;

export const hashToken = (token: string, pepper: string): string =>
  createHmac('sha256', pepper).update(token).digest('hex');

export const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex');

export const safeEqualHex = (a: string, b: string): boolean => {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length % 2 !== 0) return false;
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  if (left.length !== right.length || left.length === 0) return false;
  return timingSafeEqual(left, right);
};

const canonicalize = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record).sort().filter(key => record[key] !== undefined).map(key => [key, canonicalize(record[key])]),
    );
  }
  return value;
};

export const canonicalArgsHash = (args: unknown): string => {
  const { confirmation_token: _confirmation, idempotency_key: _key, ...rest } = (args ?? {}) as Record<string, unknown>;
  return sha256Hex(JSON.stringify(canonicalize(rest)));
};

const confirmationKey = (pepper: string): Buffer => createHmac('sha256', pepper).update('mcp-confirmation').digest();

export interface ConfirmationPayload { tool: string; argsHash: string; tokenId: string; expiresAt: number }

export const signConfirmation = (payload: ConfirmationPayload, pepper: string): string => {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = createHmac('sha256', confirmationKey(pepper)).update(body).digest('base64url');
  return `${body}.${mac}`;
};

export const verifyConfirmation = (
  token: string,
  expected: { tool: string; argsHash: string; tokenId: string; now: number },
  pepper: string,
): boolean => {
  try {
    const [body, mac, extra] = String(token).split('.');
    if (!body || !mac || extra !== undefined) return false;
    const good = createHmac('sha256', confirmationKey(pepper)).update(body).digest();
    const given = Buffer.from(mac, 'base64url');
    if (given.length !== good.length || !timingSafeEqual(given, good)) return false;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as ConfirmationPayload;
    return payload.tool === expected.tool
      && payload.argsHash === expected.argsHash
      && payload.tokenId === expected.tokenId
      && typeof payload.expiresAt === 'number'
      && payload.expiresAt > expected.now;
  } catch {
    return false;
  }
};
