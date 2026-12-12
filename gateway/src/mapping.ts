import type { ToolMapping } from './config.js';

export interface DecisionRequest {
  tool: string;
  params: Record<string, unknown>;
  // What the tool exposes, when the config says. Absent when it does not.
  exposes?: ToolMapping['exposes'];
}

// Turns a real MCP call into what policy sees. Every argument is passed as a
// param, then mapped params are added on top, so a policy can name an
// amount `amount_minor` whatever the tool calls it.
export function toDecisionRequest(
  name: string,
  args: Record<string, unknown>,
  mapping: ToolMapping | undefined,
): DecisionRequest {
  const params: Record<string, unknown> = { ...args };
  for (const [param, path] of Object.entries(mapping?.params ?? {})) {
    const value = readPath(args, path);
    if (value !== undefined) params[param] = value;
  }
  return {
    tool: mapping?.tool ?? name,
    params,
    ...(mapping?.exposes ? { exposes: mapping.exposes } : {}),
  };
}

function readPath(source: Record<string, unknown>, path: string): unknown {
  let current: unknown = source;
  for (const key of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}
