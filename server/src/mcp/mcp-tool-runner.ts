import { HttpException } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { z } from 'zod';
import { CONFIRMATION_VALIDITY_MS, canonicalArgsHash, signConfirmation, verifyConfirmation } from './mcp-crypto';
import type { McpIdempotencyService } from './mcp-idempotency.service';
import { redactString } from './mcp-redact';
import { McpToolError } from './tools/tool-helpers';
import type { McpCallContext, McpToolDefinition, McpToolset } from './tools/tool.types';

export interface McpAuditEntry {
  tokenId: string | null;
  tool: string;
  args: unknown;
  status: 'ok' | 'refused' | 'error';
  entityIds?: string[];
  before?: unknown;
  after?: unknown;
  error?: string | null;
  durationMs: number;
  ip: string;
}

export interface McpToolResult {
  [key: string]: unknown;
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}

export interface McpToolRunnerOptions {
  tools: McpToolDefinition[];
  config: { toolsets: McpToolset[]; readOnly: boolean; pepper: string };
  audit: { record(entry: McpAuditEntry): Promise<void> | void };
  idempotency: Pick<McpIdempotencyService, 'claim' | 'complete' | 'release'>;
  logger?: { error(message: string): void };
  now?: () => number;
}

const INTERNAL_ERROR = 'Erreur interne. Consultez les journaux du serveur.';
const CLIENT_PG_CODES = new Set(['22P02', '22003', '22007', '22008']);

const stackFrames = (stack?: string): string => {
  if (!stack) return '';
  const match = /\n\s+at\s/.exec(stack);
  return match ? stack.slice(match.index) : '';
};

export class McpToolRunner {
  private readonly byName = new Map<string, McpToolDefinition>();
  private readonly schemas = new Map<string, z.ZodObject<any>>();
  private readonly consumedConfirmations = new Map<string, number>();
  private readonly now: () => number;

  constructor(private readonly options: McpToolRunnerOptions) {
    this.now = options.now ?? Date.now;
    for (const tool of options.tools) {
      this.byName.set(tool.name, tool);
      let schema = tool.input;
      if (tool.mode === 'D') schema = schema.extend({ confirmation_token: z.string().max(1024).optional() });
      if (tool.idempotencyKey) schema = schema.extend({ idempotency_key: z.string().min(8).max(128).optional() });
      this.schemas.set(tool.name, schema.strict());
    }
  }

  listTools(ctx: McpCallContext) {
    return this.options.tools.filter(tool => this.isEnabled(tool) && this.isAllowedMode(tool) && this.missingAccess(tool, ctx) === null)
      .map(tool => ({
        name: tool.name,
        title: tool.title,
        description: tool.description,
        inputSchema: z.toJSONSchema(this.schemas.get(tool.name)!, { io: 'input', unrepresentable: 'any' }) as { type: 'object'; [key: string]: unknown },
        annotations: {
          readOnlyHint: tool.mode === 'R',
          destructiveHint: tool.mode === 'D',
          idempotentHint: tool.idempotent ?? tool.mode === 'R',
          openWorldHint: false,
        },
      }));
  }

  async callTool(ctx: McpCallContext, name: string, rawArgs: unknown): Promise<McpToolResult> {
    const started = this.now();
    let auditedArgs: unknown = {};
    const finish = async (status: McpAuditEntry['status'], body: unknown, isError: boolean, error?: string): Promise<McpToolResult> => {
      await this.options.audit.record({
        tokenId: ctx.token.id,
        tool: name,
        args: auditedArgs,
        status,
        entityIds: ctx.audit.entityIds,
        before: ctx.audit.before,
        after: ctx.audit.after,
        error: error ?? null,
        durationMs: this.now() - started,
        ip: ctx.ip,
      });
      const text = typeof body === 'string' ? body : JSON.stringify(body);
      return isError ? { content: [{ type: 'text', text }], isError: true } : { content: [{ type: 'text', text }] };
    };
    const refuse = (message: string) => finish('refused', message, true, message);

    const tool = this.byName.get(name);
    if (!tool || !this.isEnabled(tool)) return refuse(`Outil inconnu ou désactivé : ${redactString(name)}.`);
    if (!this.isAllowedMode(tool)) return refuse('Serveur MCP en lecture seule.');
    const missing = this.missingAccess(tool, ctx);
    if (missing) return refuse(`Droit manquant : ${missing}.`);

    const parsed = this.schemas.get(name)!.safeParse(rawArgs ?? {});
    if (!parsed.success) {
      const message = redactString(`Paramètres invalides : ${parsed.error.issues
        .map(issue => `${issue.path.join('.') || 'racine'}: ${issue.code === 'unrecognized_keys' ? 'champ inconnu' : issue.message}`).join('; ')}`);
      return finish('error', message, true, message);
    }
    const args = parsed.data as Record<string, unknown>;
    auditedArgs = args;
    const argsHash = canonicalArgsHash(args);

    let claimId: string | undefined;
    try {
      if (tool.mode === 'D' && ((await tool.needsConfirmation?.(args)) ?? true)) {
        const confirmation = args.confirmation_token as string | undefined;
        if (!confirmation) {
          const preview = await tool.preview!(args, ctx);
          const expiresAt = this.now() + CONFIRMATION_VALIDITY_MS;
          ctx.audit.after = { preview: true };
          return finish('ok', {
            confirmation_required: true,
            summary: preview.summary,
            impact: preview.impact,
            confirmation_token: signConfirmation({ tool: name, argsHash, tokenId: ctx.token.id, expiresAt }, this.options.config.pepper),
            expires_at: new Date(expiresAt).toISOString(),
            instructions: "Aucune modification effectuée. Rappelez l'outil avec les mêmes paramètres et ce confirmation_token (valable 5 minutes) pour exécuter.",
          }, false);
        }
        const now = this.now();
        if (!verifyConfirmation(confirmation, { tool: name, argsHash, tokenId: ctx.token.id, now }, this.options.config.pepper)) {
          return refuse('Jeton de confirmation invalide, expiré ou émis pour d\'autres paramètres.');
        }
        this.pruneConsumedConfirmations(now);
        if (this.consumedConfirmations.has(confirmation)) {
          return refuse('Jeton de confirmation déjà utilisé.');
        }
        this.consumedConfirmations.set(confirmation, now + CONFIRMATION_VALIDITY_MS);
      }

      const key = tool.idempotencyKey ? args.idempotency_key as string | undefined : undefined;
      if (key) {
        const claim = await this.options.idempotency.claim(ctx.token.id, name, key, argsHash);
        if (claim.state === 'conflict') return refuse("Clé d'idempotence déjà utilisée avec d'autres paramètres.");
        if (claim.state === 'pending') return refuse("Appel en cours ou résultat indéterminé. Réessayez avec la même clé et vérifiez les données avant toute nouvelle écriture.");
        if (claim.state === 'replay') {
          const response = claim.response;
          const replay = response && typeof response === 'object' && !Array.isArray(response)
            ? { ...response, idempotent_replay: true }
            : { result: response, idempotent_replay: true };
          return finish('ok', replay, false);
        }
        claimId = claim.id;
      }

      const result = await tool.handler(args, ctx);
      if (claimId) await this.options.idempotency.complete(claimId, result);
      return finish('ok', result ?? { ok: true }, false);
    } catch (error) {
      // A refusal by the service wrote nothing: free the key. Unknown failures keep it reserved.
      if (claimId && this.isRefusal(error)) {
        try {
          await this.options.idempotency.release(claimId);
        } catch (releaseError) {
          this.options.logger?.error(`Libération de clé d'idempotence impossible : ${redactString(releaseError instanceof Error ? releaseError.message : String(releaseError))}`);
        }
      }
      const message = this.errorMessage(error, tool.name);
      return finish('error', message, true, message);
    }
  }

  private pruneConsumedConfirmations(now: number): void {
    for (const [token, expiresAt] of this.consumedConfirmations) {
      if (expiresAt <= now) this.consumedConfirmations.delete(token);
    }
  }

  private isClientQueryError(error: unknown): boolean {
    if (!(error instanceof QueryFailedError)) return false;
    const code = (error.driverError as { code?: unknown } | undefined)?.code;
    return typeof code === 'string' && CLIENT_PG_CODES.has(code);
  }

  private isRefusal(error: unknown): boolean {
    return error instanceof McpToolError
      || (error instanceof HttpException && error.getStatus() < 500)
      || this.isClientQueryError(error);
  }

  private isEnabled(tool: McpToolDefinition): boolean {
    return tool.toolset === 'meta' || this.options.config.toolsets.includes(tool.toolset);
  }

  private isAllowedMode(tool: McpToolDefinition): boolean {
    return !this.options.config.readOnly || tool.mode === 'R';
  }

  private missingAccess(tool: McpToolDefinition, ctx: McpCallContext): string | null {
    for (const access of tool.access) {
      if (access === 'admin_read') {
        if (!ctx.canAdminRead()) return 'admin_read';
      } else if (!ctx.can(access.section, access.level)) {
        return `${access.section}:${access.level}`;
      }
    }
    return null;
  }

  private errorMessage(error: unknown, tool: string): string {
    if (error instanceof McpToolError) return redactString(error.message);
    if (error instanceof HttpException && error.getStatus() < 500) {
      const response = error.getResponse();
      const message = typeof response === 'string' ? response : (response as { message?: string | string[] }).message;
      return redactString(Array.isArray(message) ? message.join(' ') : message || error.message);
    }
    if (this.isClientQueryError(error)) return 'Paramètre ou identifiant invalide.';
    // Keep the code location for debugging, but redact the message: it may quote SQL parameters.
    const rawDetail = error instanceof Error
      ? `${error.name}: ${error.message}${stackFrames(error.stack)}`
      : String(error);
    this.options.logger?.error(`Erreur interne lors de l'appel MCP à ${redactString(tool)} : ${redactString(rawDetail)}`);
    return INTERNAL_ERROR;
  }
}
