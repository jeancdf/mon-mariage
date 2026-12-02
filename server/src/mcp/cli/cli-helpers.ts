import 'reflect-metadata';
import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../../app.module';

export const parseArgs = (argv: string[]): Record<string, string> => {
  const args: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') || argv[i + 1] === undefined ? '' : argv[++i];
  }
  return args;
};

export const runCli = async (
  action: (args: Record<string, string>, app: INestApplicationContext) => Promise<void>,
): Promise<void> => {
  // AppModule loads McpModule only when the endpoint is enabled.
  if (process.env.MCP_ENABLED !== 'true') {
    console.error('MCP_ENABLED=true est requis pour gérer les jetons MCP.');
    process.exitCode = 1;
    return;
  }
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    await action(parseArgs(process.argv.slice(2)), app);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    await app.close();
  }
};
