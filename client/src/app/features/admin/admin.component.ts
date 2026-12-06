import { DOCUMENT, DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../../auth/auth.service';
import {
  AdminAccount, AdminApiService, AdminProfile, MailStatus, McpToken, McpTokenAccess,
} from '../../data/admin-api.service';
import { WeddingStore } from '../../data/store';
import { Guest } from '../../data/types';
import { ConfirmDialogComponent } from '../../shared/confirm-dialog.component';
import { IconComponent } from '../../shared/icon.component';
import { ToastService } from '../../shared/toast.service';

@Component({
  selector: 'app-admin',
  standalone: true,
  imports: [FormsModule, DatePipe, ConfirmDialogComponent, IconComponent],
  templateUrl: './admin.component.html',
})
export class AdminComponent {
  private readonly api = inject(AdminApiService);
  private readonly toast = inject(ToastService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  readonly store = inject(WeddingStore);
  readonly accounts = signal<AdminAccount[]>([]);
  readonly profiles = signal<AdminProfile[]>([]);
  readonly loading = signal(true);
  readonly mailTestPending = signal(false);
  readonly mailStatus = signal<MailStatus | null>(null);
  readonly mailTestError = signal<string | null>(null);
  readonly organizerEmail = computed(() => this.auth.account()?.email ?? '');
  readonly partnerBusy = signal(false);
  readonly invitationPendingIds = signal(new Set<string>());
  accountPendingAction: { account: AdminAccount; kind: 'delete' | 'cancel' } | null = null;
  currentPassword = '';
  newPassword = '';

  partnerName = '';
  partnerEmail = '';
  partnerPassword = '';
  partnerPasswordConfirm = '';

  readonly mcpEndpoint = `${inject(DOCUMENT).location.origin}/api/mcp`;
  readonly mcpTokens = signal<McpToken[]>([]);
  readonly mcpState = signal<'loading' | 'ready' | 'disabled' | 'error'>('loading');
  readonly mcpBusy = signal(false);
  readonly mcpCreated = signal<{ label: string; token: string; config: string } | null>(null);
  readonly activeMcpTokens = computed(() => this.mcpTokens().filter(token => token.state === 'active'));
  readonly inactiveMcpTokens = computed(() => this.mcpTokens().filter(token => token.state !== 'active'));
  readonly mcpValidityOptions = [
    { days: 30, label: '30 jours' }, { days: 60, label: '60 jours' },
    { days: 90, label: '3 mois' }, { days: 365, label: '1 an' },
  ];
  mcpLabel = '';
  mcpAccess: McpTokenAccess = 'all';
  mcpDays = 90;
  mcpTokenPendingRevoke: McpToken | null = null;

  profileLabel(account: AdminAccount): string {
    if (account.isOrganizer) return 'Organisateur';
    return this.profiles().find(profile => profile.key === account.profileKey)?.name ?? account.profileKey;
  }

  readonly sections = [
    { key: 'dashboard', label: 'Tableau de bord' }, { key: 'guests', label: 'Invités' },
    { key: 'vendors', label: 'Prestataires' }, { key: 'housing', label: 'Hébergement' },
    { key: 'seating', label: 'Plan de table' }, { key: 'budget', label: 'Budget' },
    { key: 'todos', label: 'À faire' }, { key: 'final_weeks', label: 'Dernières semaines' },
    { key: 'ideas', label: 'Idées' },
  ] as const;

  constructor() {
    void this.reload();
    void this.loadMailStatus();
    void this.loadMcpTokens();
  }

  canCreatePartner(): boolean {
    return Boolean(
      this.partnerName.trim()
      && this.partnerEmail.trim()
      && this.partnerPassword.length >= 12
      && this.partnerPassword === this.partnerPasswordConfirm,
    );
  }

  async reload(options?: { silent?: boolean }): Promise<void> {
    if (!options?.silent) this.loading.set(true);
    try {
      const [accounts, profiles] = await Promise.all([this.api.listAccounts(), this.api.listProfiles()]);
      this.accounts.set(accounts);
      this.profiles.set(profiles);
    } catch { this.toast.error("Impossible de charger l'administration."); }
    finally { this.loading.set(false); }
  }

  async loadMailStatus(): Promise<void> {
    try { this.mailStatus.set(await this.api.mailStatus()); }
    catch { this.mailStatus.set(null); }
  }

  permission(profile: AdminProfile, section: typeof this.sections[number]['key']) {
    return profile.permissions.find(permission => permission.section === section)!;
  }

  setProfileView(right: { canView: boolean; canEdit: boolean }, canView: boolean): void {
    right.canView = canView;
    if (!canView) right.canEdit = false;
  }

  isInvitationPending(id: string): boolean {
    return this.invitationPendingIds().has(id);
  }

  private setInvitationPending(id: string, pending: boolean): void {
    this.invitationPendingIds.update(current => {
      const next = new Set(current);
      if (pending) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async saveProfile(profile: AdminProfile): Promise<void> {
    try {
      const saved = await this.api.saveProfile(profile);
      this.profiles.update(profiles => profiles.map(item => item.key === saved.key ? saved : item));
      this.toast.success(`Profil « ${saved.name} » enregistré.`);
    } catch { this.toast.error("Impossible d'enregistrer ce profil."); }
  }

  async createPartner(): Promise<void> {
    if (!this.canCreatePartner() || this.partnerBusy()) return;
    this.partnerBusy.set(true);
    try {
      await this.api.createOrganizer({
        displayName: this.partnerName.trim(),
        email: this.partnerEmail.trim(),
        password: this.partnerPassword,
      });
      this.partnerName = '';
      this.partnerEmail = '';
      this.partnerPassword = '';
      this.partnerPasswordConfirm = '';
      await this.reload({ silent: true });
      this.toast.success('Compte organisateur créé. Elle peut se connecter.');
    } catch (error: unknown) {
      this.toast.error(this.messageOf(error, 'Impossible de créer ce compte.'));
    } finally {
      this.partnerBusy.set(false);
    }
  }

  async inviteGuest(guest: Guest): Promise<void> {
    if (this.isInvitationPending(guest.id)) return;
    this.setInvitationPending(guest.id, true);
    try {
      await this.api.enableGuest(guest.id);
      this.toast.success(`Compte créé et invitation envoyée à ${guest.email}.`);
    } catch (error: unknown) {
      this.toast.error(this.messageOf(error, "Impossible d'envoyer l'invitation."));
    } finally {
      await this.reload({ silent: true });
      this.setInvitationPending(guest.id, false);
    }
  }

  async inviteAccount(account: AdminAccount): Promise<void> {
    if (this.isInvitationPending(account.id)) return;
    this.setInvitationPending(account.id, true);
    try {
      await this.api.invite(account.id);
      await this.reload({ silent: true });
      this.toast.success(`Invitation envoyée à ${account.email}.`);
    } catch (error: unknown) {
      this.toast.error(this.messageOf(error, "Impossible d'envoyer l'invitation."));
    } finally {
      this.setInvitationPending(account.id, false);
    }
  }

  async setStatus(account: AdminAccount, status: 'active' | 'disabled', select?: HTMLSelectElement): Promise<void> {
    if (account.status === status) return;
    try {
      await this.api.setStatus(account.id, status);
      await this.reload({ silent: true });
    } catch (error: unknown) {
      if (select) select.value = account.status;
      this.toast.error(this.messageOf(error, 'Impossible de modifier ce compte.'));
    }
  }

  hasAccount(guestId: string): boolean { return this.accounts().some(account => account.guestId === guestId); }

  isCurrentAccount(account: AdminAccount): boolean {
    return account.id === this.auth.account()?.id;
  }

  canInvite(account: AdminAccount): boolean {
    return !this.isCurrentAccount(account) && account.status !== 'disabled';
  }

  canCancelInvitation(account: AdminAccount): boolean {
    if (this.isCurrentAccount(account)) return false;
    return account.status === 'pending' || Boolean(account.invitationSentAt);
  }

  canDeleteAccount(account: AdminAccount): boolean {
    if (this.isCurrentAccount(account)) return false;
    if (account.status === 'pending') return false;
    if (account.isOrganizer && this.accounts().filter(item => item.isOrganizer).length <= 1) return false;
    return true;
  }

  requestCancelInvitation(account: AdminAccount): void {
    this.accountPendingAction = { account, kind: 'cancel' };
  }

  requestDeleteAccount(account: AdminAccount): void {
    this.accountPendingAction = { account, kind: 'delete' };
  }

  cancelAccountAction(): void {
    this.accountPendingAction = null;
  }

  async confirmAccountAction(): Promise<void> {
    const pending = this.accountPendingAction;
    if (!pending) return;
    this.accountPendingAction = null;
    try {
      if (pending.kind === 'cancel') {
        await this.api.cancelInvitation(pending.account.id);
        this.toast.success(`Invitation annulée pour ${pending.account.email}.`);
      } else {
        await this.api.deleteAccount(pending.account.id);
        this.toast.success(`Compte supprimé : ${pending.account.email}.`);
      }
      await this.reload({ silent: true });
    } catch (error: unknown) {
      this.toast.error(this.messageOf(error, 'Impossible de modifier ce compte.'));
    }
  }

  async sendTestEmail(): Promise<void> {
    this.mailTestPending.set(true);
    this.mailTestError.set(null);
    try {
      const result = await this.api.sendTestEmail();
      this.toast.success(`E-mail de test envoyé à ${result.email}. Vérifiez aussi les spams.`);
    } catch (error: unknown) {
      const message = this.messageOf(error, "Impossible d'envoyer l'e-mail de test.");
      this.mailTestError.set(message);
      this.toast.error(message);
    } finally {
      this.mailTestPending.set(false);
    }
  }

  async loadMcpTokens(): Promise<void> {
    try {
      this.mcpTokens.set(await this.api.listMcpTokens());
      this.mcpState.set('ready');
    } catch (error: unknown) {
      this.mcpState.set(error instanceof HttpErrorResponse && error.status === 404 ? 'disabled' : 'error');
    }
  }

  mcpAccessLabel(token: McpToken): string {
    if (token.access === 'all') return 'Lecture et écriture';
    if (token.access === 'read-only') return 'Lecture seule';
    return 'Accès personnalisé';
  }

  mcpStateLabel(token: McpToken): string {
    return token.state === 'revoked' ? 'Révoqué' : token.state === 'expired' ? 'Expiré' : 'Actif';
  }

  async createMcpToken(): Promise<void> {
    const label = this.mcpLabel.trim();
    if (!label || this.mcpBusy()) return;
    this.mcpBusy.set(true);
    try {
      const { token, tokens } = await this.api.createMcpToken({ label, access: this.mcpAccess, expiresInDays: this.mcpDays });
      this.mcpTokens.set(tokens);
      this.mcpCreated.set({ label, token, config: this.mcpClientConfig(token) });
      this.mcpLabel = '';
    } catch (error: unknown) {
      this.toast.error(this.messageOf(error, 'Impossible de créer ce jeton.'));
    } finally {
      this.mcpBusy.set(false);
    }
  }

  async copy(text: string, success: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.toast.success(success);
    } catch {
      this.toast.error('Copie impossible : sélectionnez le texte et copiez-le à la main.');
    }
  }

  requestRevokeMcpToken(token: McpToken): void {
    this.mcpTokenPendingRevoke = token;
  }

  cancelRevokeMcpToken(): void {
    this.mcpTokenPendingRevoke = null;
  }

  async confirmRevokeMcpToken(): Promise<void> {
    const token = this.mcpTokenPendingRevoke;
    if (!token) return;
    this.mcpTokenPendingRevoke = null;
    try {
      this.mcpTokens.set(await this.api.revokeMcpToken(token.id));
      this.toast.success(`Jeton « ${token.label} » révoqué.`);
    } catch (error: unknown) {
      this.toast.error(this.messageOf(error, 'Impossible de révoquer ce jeton.'));
    }
  }

  private mcpClientConfig(token: string): string {
    const server = { type: 'http', url: this.mcpEndpoint, headers: { Authorization: `Bearer ${token}` } };
    return JSON.stringify({ mcpServers: { 'mon-mariage': server } }, null, 2);
  }

  async changePassword(): Promise<void> {
    try {
      await this.auth.changePassword(this.currentPassword, this.newPassword);
      await this.router.navigateByUrl('/connexion');
    } catch (error: unknown) {
      this.toast.error(this.messageOf(error, 'Impossible de changer le mot de passe.'));
    }
  }

  private messageOf(error: unknown, fallback: string): string {
    const response = error as { error?: { message?: string } };
    return response.error?.message ?? fallback;
  }
}
