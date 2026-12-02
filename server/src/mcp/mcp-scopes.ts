import { SECTION_KEYS } from '../auth/auth.types';
import type { PermissionLevel, SectionKey } from '../auth/auth.types';

export type McpScopes = Partial<Record<SectionKey, PermissionLevel>> & { admin_read?: boolean };

export const parseScopeSpec = (spec: string): McpScopes => {
  const value = String(spec ?? '').trim();
  if (value === 'all' || value === 'read-only') {
    const level: PermissionLevel = value === 'all' ? 'edit' : 'view';
    const scopes: McpScopes = { admin_read: true };
    for (const section of SECTION_KEYS) scopes[section] = level;
    return scopes;
  }
  const scopes: McpScopes = {};
  for (const part of value.split(',').map(item => item.trim()).filter(Boolean)) {
    if (part === 'admin_read') {
      scopes.admin_read = true;
      continue;
    }
    const [section, level, extra] = part.split(':');
    if (extra !== undefined || !(SECTION_KEYS as readonly string[]).includes(section)) {
      throw new Error(`Portée MCP inconnue : ${part}.`);
    }
    if (level !== 'view' && level !== 'edit') throw new Error(`Niveau MCP inconnu pour ${section} : ${level ?? '(vide)'}.`);
    const key = section as SectionKey;
    if (scopes[key] !== 'edit') scopes[key] = level;
  }
  if (!Object.keys(scopes).length) throw new Error('Aucune portée MCP indiquée.');
  return scopes;
};

export const hasScope = (scopes: McpScopes, section: SectionKey, level: PermissionLevel): boolean => {
  const granted = scopes[section];
  if (!granted) return false;
  return level === 'view' ? true : granted === 'edit';
};
