import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AccessProfileKey, SectionKey } from '../auth/auth.types';

export interface AdminAccount {
  id: string;
  guestId: string | null;
  email: string;
  status: 'pending' | 'active' | 'disabled';
  hasPassword: boolean;
  invitationSentAt: string | null;
  invitationExpiresAt: string | null;
  profileKey: AccessProfileKey;
  isOrganizer: boolean;
  lastLoginAt: string | null;
  name: string;
}

export interface AdminProfile {
  key: AccessProfileKey;
  name: string;
  permissions: Array<{ id: string; section: SectionKey; canView: boolean; canEdit: boolean }>;
}

export interface MailStatus {
  host: string;
  port: number;
  user: string;
  from: string;
  applicationUrl: string;
  passwordConfigured: boolean;
  passwordLength: number;
}

export type McpTokenAccess = 'all' | 'read-only';

/** An MCP token as the server describes it; the secret itself is only returned once, on creation. */
export interface McpToken {
  id: string;
  label: string;
  access: McpTokenAccess | 'custom';
  state: 'active' | 'expired' | 'revoked';
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

@Injectable({ providedIn: 'root' })
export class AdminApiService {
  private readonly http = inject(HttpClient);
  listAccounts(): Promise<AdminAccount[]> { return firstValueFrom(this.http.get<AdminAccount[]>('/api/admin/accounts')); }
  listProfiles(): Promise<AdminProfile[]> { return firstValueFrom(this.http.get<AdminProfile[]>('/api/admin/profiles')); }
  async enableGuest(guestId: string): Promise<void> {
    await firstValueFrom(this.http.post(`/api/admin/accounts/guests/${guestId}`, {}));
  }

  async createOrganizer(input: {
    displayName: string;
    email: string;
    password: string;
  }): Promise<void> {
    await firstValueFrom(this.http.post('/api/admin/accounts/organizers', input));
  }

  async setStatus(accountId: string, status: 'active' | 'disabled'): Promise<void> {
    await firstValueFrom(this.http.patch(`/api/admin/accounts/${accountId}/status`, { status }));
  }
  async invite(accountId: string): Promise<void> {
    await firstValueFrom(this.http.post(`/api/admin/accounts/${accountId}/invite`, {}));
  }
  async cancelInvitation(accountId: string): Promise<void> {
    await firstValueFrom(this.http.post(`/api/admin/accounts/${accountId}/cancel-invitation`, {}));
  }
  async deleteAccount(accountId: string): Promise<void> {
    await firstValueFrom(this.http.delete(`/api/admin/accounts/${accountId}`));
  }
  async sendTestEmail(): Promise<{ success: true; email: string }> {
    return firstValueFrom(this.http.post<{ success: true; email: string }>('/api/admin/mail/test', {}));
  }
  mailStatus(): Promise<MailStatus> {
    return firstValueFrom(this.http.get<MailStatus>('/api/admin/mail/status'));
  }
  listMcpTokens(): Promise<McpToken[]> {
    return firstValueFrom(this.http.get<McpToken[]>('/api/admin/mcp-tokens'));
  }
  createMcpToken(input: { label: string; access: McpTokenAccess; expiresInDays: number }): Promise<{ token: string; tokens: McpToken[] }> {
    return firstValueFrom(this.http.post<{ token: string; tokens: McpToken[] }>('/api/admin/mcp-tokens', input));
  }
  revokeMcpToken(id: string): Promise<McpToken[]> {
    return firstValueFrom(this.http.delete<McpToken[]>(`/api/admin/mcp-tokens/${id}`));
  }
  async saveProfile(profile: AdminProfile): Promise<AdminProfile> {
    const permissions = Object.fromEntries(profile.permissions.map(permission => [permission.section, {
      canView: permission.canView, canEdit: permission.canEdit,
    }]));
    return firstValueFrom(this.http.patch<AdminProfile>(`/api/admin/profiles/${profile.key}`, { name: profile.name, permissions }));
  }
}

