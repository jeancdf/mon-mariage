import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { AuthService } from '../../auth/auth.service';
import { AdminApiService, McpToken } from '../../data/admin-api.service';
import { WeddingStore } from '../../data/store';
import { ToastService } from '../../shared/toast.service';
import { AdminComponent } from './admin.component';

const token = (id: string, state: McpToken['state'], label = id): McpToken => ({
  id, label, access: 'all', state,
  createdAt: '2026-11-01T10:00:00Z', expiresAt: '2027-01-30T10:00:00Z', lastUsedAt: null, revokedAt: state === 'revoked' ? '2026-11-20T10:00:00Z' : null,
});

describe('Administration: MCP tokens', () => {
  let api: Record<string, ReturnType<typeof vi.fn>>;
  let toast: { success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };

  const create = async (): Promise<AdminComponent> => {
    TestBed.configureTestingModule({ providers: [
      { provide: AdminApiService, useValue: api },
      { provide: AuthService, useValue: { account: () => ({ id: 'me', email: 'me@exemple.fr' }) } },
      { provide: ToastService, useValue: toast },
      { provide: Router, useValue: { navigateByUrl: vi.fn() } },
      { provide: WeddingStore, useValue: { guests: () => [] } },
    ] });
    const component = TestBed.runInInjectionContext(() => new AdminComponent());
    await Promise.resolve();
    await Promise.resolve();
    return component;
  };

  beforeEach(() => {
    api = {
      listAccounts: vi.fn().mockResolvedValue([]),
      listProfiles: vi.fn().mockResolvedValue([]),
      mailStatus: vi.fn().mockResolvedValue(null),
      listMcpTokens: vi.fn().mockResolvedValue([token('a', 'active'), token('b', 'revoked'), token('c', 'expired')]),
      createMcpToken: vi.fn(),
      revokeMcpToken: vi.fn(),
    };
    toast = { success: vi.fn(), error: vi.fn() };
  });

  it('separates active tokens from revoked or expired ones', async () => {
    const component = await create();
    expect(component.mcpState()).toBe('ready');
    expect(component.activeMcpTokens().map(item => item.id)).toEqual(['a']);
    expect(component.inactiveMcpTokens().map(item => item.id)).toEqual(['b', 'c']);
    expect(component.mcpStateLabel(component.inactiveMcpTokens()[0])).toBe('Révoqué');
  });

  it('says MCP is off when the server does not know the route', async () => {
    api['listMcpTokens'].mockRejectedValue(new HttpErrorResponse({ status: 404 }));
    const component = await create();
    expect(component.mcpState()).toBe('disabled');
  });

  it('creates a token and shows it once with a ready-made client configuration', async () => {
    api['createMcpToken'].mockResolvedValue({ token: 'mmcp_secret', tokens: [token('n', 'active', 'Claude'), token('a', 'active')] });
    const component = await create();
    component.mcpLabel = '  Claude  ';
    component.mcpAccess = 'read-only';
    expect(component.mcpValidityOptions.map(option => option.label)).toEqual(['30 jours', '60 jours', '3 mois', '1 an']);
    component.mcpDays = 365;
    await component.createMcpToken();
    expect(api['createMcpToken']).toHaveBeenCalledWith({ label: 'Claude', access: 'read-only', expiresInDays: 365 });
    const created = component.mcpCreated();
    expect(created?.token).toBe('mmcp_secret');
    expect(JSON.parse(created!.config).mcpServers['mon-mariage']).toEqual({
      type: 'http', url: component.mcpEndpoint, headers: { Authorization: 'Bearer mmcp_secret' },
    });
    expect(component.mcpEndpoint.endsWith('/api/mcp')).toBe(true);
    expect(component.mcpLabel).toBe('');
    expect(component.activeMcpTokens()).toHaveLength(2);
  });

  it('revokes a token only after confirmation', async () => {
    api['revokeMcpToken'].mockResolvedValue([token('a', 'revoked'), token('b', 'revoked'), token('c', 'expired')]);
    const component = await create();
    component.requestRevokeMcpToken(component.activeMcpTokens()[0]);
    expect(api['revokeMcpToken']).not.toHaveBeenCalled();
    await component.confirmRevokeMcpToken();
    expect(api['revokeMcpToken']).toHaveBeenCalledWith('a');
    expect(component.activeMcpTokens()).toEqual([]);
    expect(component.mcpTokenPendingRevoke).toBeNull();
    expect(toast.success).toHaveBeenCalledWith('Jeton « a » révoqué.');
  });
});
