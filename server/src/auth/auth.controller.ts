import {
  Body,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Post,
  Req,
  Res,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { AccountsService, normalizeEmail } from './accounts.service';
import { Public } from './auth.decorators';
import type { AuthenticatedRequest, CookieResponse } from './auth.types';

interface PublicRequest {
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
}

interface AuthResponse extends CookieResponse {
  setHeader?(name: string, value: string): void;
}

class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number,
  ) {}

  consume(key: string, now = Date.now()): { allowed: boolean; retryAfterSeconds: number } {
    const cutoff = now - this.windowMs;
    const existing = (this.hits.get(key) ?? []).filter(ts => ts > cutoff);
    if (existing.length >= this.maxRequests) {
      const oldest = existing[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.hits.set(key, existing);
      return { allowed: false, retryAfterSeconds };
    }
    existing.push(now);
    this.hits.set(key, existing);
    if (this.hits.size > 5000) {
      this.prune(cutoff);
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }

  private prune(cutoff: number): void {
    for (const [key, timestamps] of this.hits.entries()) {
      const kept = timestamps.filter(ts => ts > cutoff);
      if (kept.length === 0) {
        this.hits.delete(key);
      } else {
        this.hits.set(key, kept);
      }
    }
  }
}

@Controller('auth')
export class AuthController {
  private readonly loginIpLimiter = new SlidingWindowRateLimiter(15, 60_000);
  private readonly loginEmailLimiter = new SlidingWindowRateLimiter(10, 60_000);
  private readonly invitationIpLimiter = new SlidingWindowRateLimiter(20, 60_000);

  constructor(private readonly accountsService: AccountsService) {}

  @Public()
  @Post('login')
  async login(
    @Body() body: { email?: string; password?: string } | null | undefined,
    @Req() request: PublicRequest,
    @Res({ passthrough: true }) response: AuthResponse,
  ): Promise<Record<string, unknown>> {
    this.assertJsonContentType(request);
    const ip = request?.ip || 'unknown';
    this.enforceRateLimit(this.loginIpLimiter, ip, response);

    const payload = body && typeof body === 'object' ? body : {};
    const email = normalizeEmail(payload.email);
    if (email) {
      this.enforceRateLimit(this.loginEmailLimiter, email, response);
    }

    const password = typeof payload.password === 'string' ? payload.password : '';
    const account = await this.accountsService.login(payload.email, password, request?.ip ?? '');
    const { csrfToken } = await this.accountsService.createSession(
      account,
      response,
      String(request?.headers?.['user-agent'] ?? ''),
    );
    const hydrated = await this.accountsService.loadAccountForResponse(account.id);
    return { account: this.accountsService.serializeAccount(hydrated), csrfToken };
  }

  @Public()
  @Get('setup')
  setupStatus(): Promise<{ configured: boolean }> {
    return this.accountsService.setupStatus();
  }

  @Public()
  @Post('invitation/verify')
  verifyInvitation(
    @Body() body: { token?: string } | null | undefined,
    @Req() request?: PublicRequest,
    @Res({ passthrough: true }) response?: AuthResponse,
  ): Promise<{ valid: true }> {
    this.enforceRateLimit(this.invitationIpLimiter, request?.ip || 'unknown', response);
    const payload = body && typeof body === 'object' ? body : {};
    const token = typeof payload.token === 'string' ? payload.token : '';
    return this.accountsService.verifyInvitation(token);
  }

  @Public()
  @Post('invitation/accept')
  async acceptInvitation(
    @Body() body: { token?: string; password?: string } | null | undefined,
    @Req() request?: PublicRequest,
    @Res({ passthrough: true }) response?: AuthResponse,
  ): Promise<{ success: true }> {
    this.enforceRateLimit(this.invitationIpLimiter, request?.ip || 'unknown', response);
    const payload = body && typeof body === 'object' ? body : {};
    const token = typeof payload.token === 'string' ? payload.token : '';
    const password = typeof payload.password === 'string' ? payload.password : '';
    await this.accountsService.acceptInvitation(token, password);
    return { success: true };
  }

  @Get('me')
  async me(@Req() request: AuthenticatedRequest): Promise<Record<string, unknown>> {
    const csrfToken = await this.accountsService.rotateCsrfToken(request.session);
    return { account: this.accountsService.serializeAccount(request.account), csrfToken };
  }

  @Post('logout')
  async logout(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: CookieResponse,
  ): Promise<{ success: true }> {
    await this.accountsService.logout(request.session, response);
    return { success: true };
  }

  @Post('password')
  async changePassword(
    @Req() request: AuthenticatedRequest,
    @Body() body: { currentPassword?: string; newPassword?: string } | null | undefined,
    @Res({ passthrough: true }) response: CookieResponse,
  ): Promise<{ success: true }> {
    const payload = body && typeof body === 'object' ? body : {};
    const currentPassword = typeof payload.currentPassword === 'string' ? payload.currentPassword : '';
    const newPassword = typeof payload.newPassword === 'string' ? payload.newPassword : '';
    await this.accountsService.changePassword(request.account.id, currentPassword, newPassword);
    this.accountsService.clearCookie(response);
    return { success: true };
  }

  private assertJsonContentType(request?: PublicRequest): void {
    const rawContentType = request?.headers?.['content-type'];
    const contentType = Array.isArray(rawContentType) ? rawContentType[0] : rawContentType;
    if (typeof contentType !== 'string' || !contentType.trim()) {
      return;
    }
    const mimeType = contentType.split(';')[0].trim().toLowerCase();
    if (mimeType !== 'application/json' && !mimeType.endsWith('+json')) {
      throw new UnsupportedMediaTypeException('Content-Type application/json requis.');
    }
  }

  private enforceRateLimit(
    limiter: SlidingWindowRateLimiter,
    key: string,
    response?: AuthResponse,
  ): void {
    const result = limiter.consume(key);
    if (!result.allowed) {
      response?.setHeader?.('Retry-After', String(result.retryAfterSeconds));
      throw new HttpException('Trop de tentatives. Réessayez plus tard.', HttpStatus.TOO_MANY_REQUESTS);
    }
  }
}
