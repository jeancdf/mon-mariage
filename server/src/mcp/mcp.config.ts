import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { parseScopeSpec } from './mcp-scopes';
import type { McpToolset } from './tools/tool.types';

export const MCP_TOOLSETS: readonly McpToolset[] = [
  'meta', 'overview', 'todos', 'guests', 'housing', 'civil', 'seating', 'budget', 'vendors', 'final_weeks', 'admin',
];

@Injectable()
export class McpConfigService implements OnModuleInit {
  constructor(private readonly config: ConfigService) {}

  get enabled(): boolean {
    return this.config.get<string>('MCP_ENABLED') === 'true';
  }

  get toolsets(): McpToolset[] {
    const raw = (this.config.get<string>('MCP_TOOLSETS') ?? '').trim();
    if (!raw) return [...MCP_TOOLSETS];
    return raw.split(',').map(item => item.trim()).filter(Boolean) as McpToolset[];
  }

  get readOnly(): boolean {
    return this.config.get<string>('MCP_READ_ONLY') === 'true';
  }

  get pepper(): string {
    return this.config.get<string>('MCP_TOKEN_PEPPER') ?? '';
  }

  get bootstrapHash(): string {
    return (this.config.get<string>('MCP_BOOTSTRAP_TOKEN_SHA256') ?? '').trim();
  }

  get bootstrapScopes(): string {
    return (this.config.get<string>('MCP_BOOTSTRAP_TOKEN_SCOPES') ?? '').trim() || 'read-only';
  }

  onModuleInit(): void {
    if (this.enabled) this.validate();
  }

  validate(): void {
    if (this.pepper.length < 32) {
      throw new Error('MCP_TOKEN_PEPPER doit contenir au moins 32 caractères quand MCP_ENABLED=true.');
    }
    if (this.pepper === this.config.get<string>('SESSION_SECRET')) {
      throw new Error('MCP_TOKEN_PEPPER doit être différent de SESSION_SECRET.');
    }
    const unknown = this.toolsets.filter(name => !MCP_TOOLSETS.includes(name));
    if (unknown.length) throw new Error(`MCP_TOOLSETS contient des ensembles d'outils inconnus : ${unknown.join(', ')}.`);
    if (this.bootstrapHash && !/^[0-9a-f]{64}$/.test(this.bootstrapHash)) {
      throw new Error('MCP_BOOTSTRAP_TOKEN_SHA256 doit être une empreinte SHA-256 de 64 caractères hexadécimaux en minuscules.');
    }
    parseScopeSpec(this.bootstrapScopes);
  }
}
