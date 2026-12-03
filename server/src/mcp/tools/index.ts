import { adminTools } from './admin.tools';
import { budgetTools } from './budget.tools';
import { budgetPaymentsTools } from './budget-payments.tools';
import { civilTools } from './civil.tools';
import { finalWeeksTools } from './final-weeks.tools';
import { guestsTools } from './guests.tools';
import { housingTools } from './housing.tools';
import { metaTools } from './meta.tools';
import { overviewTools } from './overview.tools';
import { seatingTools } from './seating.tools';
import type { McpToolDefinition, McpToolDeps } from './tool.types';
import { todosTools } from './todos.tools';
import { vendorsTools } from './vendors.tools';

export const buildTools = (deps: McpToolDeps): McpToolDefinition[] => {
  const tools = [
    metaTools, overviewTools, todosTools, guestsTools, housingTools, civilTools, seatingTools,
    budgetTools, budgetPaymentsTools, vendorsTools, finalWeeksTools, adminTools,
  ].flatMap(factory => factory(deps));
  const names = new Set<string>();
  for (const tool of tools) {
    if (names.has(tool.name)) throw new Error(`Outil MCP en double : ${tool.name}.`);
    names.add(tool.name);
    if (tool.mode === 'D' && !tool.preview) throw new Error(`L'outil MCP ${tool.name} (mode D) doit définir preview.`);
  }
  return tools;
};
