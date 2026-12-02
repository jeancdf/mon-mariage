const SECRET_KEY = /token|password|secret|hash|pepper|smtp/i;
const PHONE_KEY = /phone|telephone|tel$/i;
const EMAIL = /^([^@\s])[^@\s]*@([^@\s.])[^@\s]*\.([^@\s.]+)$/;
const MAX_STRING = 500;

const maskPhone = (value: string): string => {
  const digits = value.replace(/\D/g, '');
  return digits.length > 2 ? `******${digits.slice(-2)}` : '******';
};

export const maskEmail = (value: string): string => value.replace(EMAIL, '$1***@$2***.$3');

const redactString = (value: string): string => {
  const masked = EMAIL.test(value.trim()) ? maskEmail(value.trim()) : value;
  return masked.length > MAX_STRING ? `${masked.slice(0, MAX_STRING)}…` : masked;
};

export const redact = (value: unknown, key = ''): unknown => {
  if (value === null || value === undefined) return value;
  if (SECRET_KEY.test(key)) return '[expurgé]';
  if (typeof value === 'string') return PHONE_KEY.test(key) && value ? maskPhone(value) : redactString(value);
  if (Array.isArray(value)) return value.map(item => redact(item, key));
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, redact(v, k)]));
  }
  return value;
};

export const truncateJson = (value: unknown, maxChars = 2000): unknown => {
  if (value === undefined) return null;
  const json = JSON.stringify(value);
  if (json === undefined || json.length <= maxChars) return value;
  return { truncated: true, preview: json.slice(0, maxChars) };
};
