import { Controller, Delete, Get, HttpCode, NotFoundException, Post, Req, Res, UseGuards } from '@nestjs/common';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { Public } from '../auth/auth.decorators';
import { McpServerFactory } from './mcp-server.factory';
import { McpTokenGuard, type McpRequestContext } from './mcp-token.guard';
import { McpConfigService } from './mcp.config';

@Public()
@Controller('mcp')
export class McpController {
  constructor(
    private readonly factory: McpServerFactory,
    private readonly config: McpConfigService,
  ) {}

  @Post()
  @HttpCode(200)
  @UseGuards(McpTokenGuard)
  async handle(@Req() req: any, @Res() res: any): Promise<void> {
    const server = this.factory.create(req.mcp as McpRequestContext);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  }

  @Get()
  methodNotAllowedGet(@Res() res: any): void {
    this.methodNotAllowed(res);
  }

  @Delete()
  methodNotAllowedDelete(@Res() res: any): void {
    this.methodNotAllowed(res);
  }

  private methodNotAllowed(res: any): void {
    if (!this.config.enabled) throw new NotFoundException();
    res.status(405).set('Allow', 'POST').json({ message: 'Méthode non autorisée. Utilisez POST.' });
  }
}
