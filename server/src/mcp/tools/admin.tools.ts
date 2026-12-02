import { z } from 'zod';
import { SECTION_KEYS } from '../../auth/auth.types';
import { paginate, zCursor, zLimit } from './tool-helpers';
import type { McpToolDefinition, McpToolDeps } from './tool.types';

const iso = (value: unknown): string | null => {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
};

export const adminTools = (deps: McpToolDeps): McpToolDefinition[] => [
  {
    name: 'admin_list_accounts',
    title: 'Lister les comptes',
    description: "Liste les comptes (organisateurs et invités ayant un accès) : nom, e-mail, statut (pending, active, disabled), profil, dates d'invitation et de dernière connexion, et si un mot de passe est défini. Aucun secret (mot de passe, jeton, session) n'est renvoyé. Ne modifie rien.",
    toolset: 'admin',
    mode: 'R',
    access: ['admin_read'],
    idempotent: true,
    input: z.object({
      status: z.enum(['pending', 'active', 'disabled']).optional(),
      limit: zLimit,
      cursor: zCursor,
    }),
    handler: async ({ status, limit, cursor }) => {
      const accounts = (await deps.accounts.listAccounts())
        .filter(account => !status || account.status === status)
        .map(account => ({
          id: account.id,
          guest_id: account.guestId ?? null,
          name: account.name,
          email: account.email,
          status: account.status,
          profile_key: account.profileKey,
          is_organizer: Boolean(account.isOrganizer),
          has_password: Boolean(account.hasPassword),
          invitation_sent_at: iso(account.invitationSentAt),
          invitation_expires_at: iso(account.invitationExpiresAt),
          last_login_at: iso(account.lastLoginAt),
        }));
      const page = paginate(accounts, limit, cursor);
      return { accounts: page.items, total: page.total, next_cursor: page.next_cursor };
    },
  },
  {
    name: 'admin_list_profiles',
    title: "Lister les profils d'accès",
    description: "Liste les profils d'accès (organisateur, parent, témoin…) avec, pour chaque section, les droits de consultation et de modification. Ne modifie rien ; à croiser avec admin_list_accounts.",
    toolset: 'admin',
    mode: 'R',
    access: ['admin_read'],
    idempotent: true,
    input: z.object({}),
    handler: async () => {
      const profiles = await deps.accounts.listProfiles();
      return {
        profiles: profiles.map(profile => ({
          key: profile.key,
          name: profile.name,
          permissions: SECTION_KEYS.map(section => {
            const permission = (profile.permissions ?? []).find(item => item.section === section);
            return { section, can_view: Boolean(permission?.canView), can_edit: Boolean(permission?.canEdit) };
          }),
        })),
      };
    },
  },
];
