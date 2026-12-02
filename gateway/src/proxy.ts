import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  ToolListChangedNotificationSchema,
  type CallToolResult,
  type ServerCapabilities,
} from '@modelcontextprotocol/sdk/types.js';
import {
  createRiskbound,
  RiskboundApprovalTimeoutError,
  RiskboundBlockedError,
  RiskboundRequestError,
  RiskboundUnavailableError,
} from '@riskbound/sdk';
import type { GatewayConfig } from './config.js';
import { toDecisionRequest } from './mapping.js';

export interface GatewayOptions {
  config: GatewayConfig;
  // An open client to the real MCP server.
  upstream: Client;
  // The gateway's own Riskbound key, with the gateway role. Decisions are
  // made with it, which is what lets Riskbound trust that they came through
  // the gateway (ADR 0012).
  apiKey: string;
  // The agent name decisions are made for. Defaults to config.agent.
  agent?: string;
  // The only tools this agent sees and may call. Defaults to
  // config.allowedTools. Undefined means every tool.
  allowedTools?: string[];
  // Set when several gateway servers share one upstream client. The caller
  // then forwards the upstream's tool list changes to each of them.
  sharedUpstream?: boolean;
  // For tests.
  fetch?: typeof fetch;
  // Called with timings for each checked call, in milliseconds.
  onTiming?: (timing: { tool: string; decisionMs: number; outcome: string }) => void;
  log?: (message: string) => void;
}

// A tool error from the real server. Thrown inside the guard so the decision
// is reported as failed, then turned back into the tool's own result.
class UpstreamToolError extends Error {
  constructor(readonly result: CallToolResult) {
    super(firstText(result) ?? 'the tool returned an error');
  }
}

const refused = (text: string): CallToolResult => ({
  isError: true,
  content: [{ type: 'text', text }],
});

// An MCP server that passes everything through to the real one, except that
// each tool call is checked with Riskbound first. See docs/adr/0006.
export function createGatewayServer(options: GatewayOptions): Server {
  const { config, upstream } = options;
  const log = options.log ?? ((m: string) => console.error(`[riskbound-gateway] ${m}`));
  const agent = options.agent ?? config.agent;
  if (!agent) throw new Error('createGatewayServer: no agent name');
  const readOnly = new Set(config.readOnlyTools);
  const allowedList = options.allowedTools ?? config.allowedTools;
  const allowed = allowedList ? new Set(allowedList) : null;
  const upstreamCaps = upstream.getServerCapabilities() ?? {};
  const info = upstream.getServerVersion() ?? { name: 'upstream', version: '0.0.0' };

  // Offer only what the real server offers, and only what is proxied here.
  const capabilities: ServerCapabilities = {};
  if (upstreamCaps.tools) capabilities.tools = { listChanged: true };
  if (upstreamCaps.resources) capabilities.resources = {};
  if (upstreamCaps.prompts) capabilities.prompts = {};

  // The agent sees the real server's name, so its configuration reads the same.
  const server = new Server(
    { name: info.name, version: info.version },
    { capabilities, instructions: upstream.getInstructions() },
  );

  if (upstreamCaps.tools) {
    server.setRequestHandler(ListToolsRequestSchema, async (req) => {
      const page = await upstream.listTools(req.params);
      if (!allowed) return page;
      return { ...page, tools: page.tools.filter((t) => allowed.has(t.name)) };
    });
    if (!options.sharedUpstream) {
      upstream.setNotificationHandler(ToolListChangedNotificationSchema, () =>
        server.sendToolListChanged(),
      );
    }

    server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
      const { name } = req.params;
      const args = req.params.arguments ?? {};

      // Checked before anything else, read-only tools included. Neither
      // Riskbound nor the tool hears about the call.
      if (allowed && !allowed.has(name)) {
        log(`refused "${name}" for agent "${agent}": not in allowedTools`);
        return refused(
          `The tool "${name}" is not available to this agent. The tool was not called.`,
        );
      }

      if (readOnly.has(name)) {
        return upstream.callTool(req.params, undefined, { signal: extra.signal });
      }

      const decision = toDecisionRequest(name, args, config.tools[name]);
      const progressToken = req.params._meta?.progressToken;
      let polls = 0;

      // A client per call, so waiting for approval can report progress to
      // this caller and stop when this caller cancels.
      const riskbound = createRiskbound({
        apiKey: options.apiKey,
        baseUrl: config.riskbound.baseUrl,
        timeoutMs: config.riskbound.timeoutMs,
        approval: {
          pollIntervalMs: config.riskbound.approvalPollMs,
          timeoutMs: config.riskbound.approvalTimeoutMs,
        },
        fetch: options.fetch,
        // Riskbound believes this only because the key is a gateway key
        // (ADR 0012). From any other key it blocks the request.
        via: 'gateway',
        // The agent is waiting. The report does not change its answer, so
        // it is sent after the agent has the result.
        reportResult: 'background',
        onError: (err) => log(`report failed: ${String(err)}`),
        sleep: async (ms) => {
          polls += 1;
          if (progressToken !== undefined) {
            await extra
              .sendNotification({
                method: 'notifications/progress',
                params: {
                  progressToken,
                  progress: polls,
                  message: 'Waiting for approval',
                },
              })
              .catch(() => undefined);
          }
          await abortableDelay(ms, extra.signal);
        },
      });

      const guarded = riskbound.guard(decision.tool, {
        agent,
        failMode: config.riskbound.failMode,
      });

      const started = performance.now();
      let decidedAt: number | null = null;
      try {
        // The exact arguments that were checked are the ones forwarded.
        const outcome = await guarded(decision.params, async () => {
          decidedAt = performance.now();
          const result = (await upstream.callTool(
            { ...req.params, arguments: args },
            undefined,
            { signal: extra.signal },
          )) as CallToolResult;
          if (result.isError) throw new UpstreamToolError(result);
          return result;
        });
        options.onTiming?.({
          tool: name,
          decisionMs: (decidedAt ?? performance.now()) - started,
          outcome: outcome.outcome,
        });
        return outcome.value;
      } catch (err) {
        if (err instanceof UpstreamToolError) return err.result;
        if (err instanceof RiskboundBlockedError) {
          return refused(
            `Riskbound blocked this action (${err.reasons.join(', ')}). The tool was not called.`,
          );
        }
        if (err instanceof RiskboundApprovalTimeoutError) {
          return refused('No one approved this action in time. The tool was not called.');
        }
        if (err instanceof RiskboundUnavailableError) {
          log(`Riskbound unreachable, call refused: ${err.message}`);
          return refused('Riskbound could not be reached, so the tool was not called.');
        }
        if (err instanceof RiskboundRequestError) {
          log(`Riskbound rejected the request (${err.status}): ${err.message}`);
          return refused(
            `Riskbound rejected the request (${err.status}). The tool was not called.`,
          );
        }
        if (extra.signal.aborted) {
          return refused(
            'The call was cancelled before it ran. The tool was not called.',
          );
        }
        throw err;
      }
    });
  }

  if (upstreamCaps.resources) {
    server.setRequestHandler(ListResourcesRequestSchema, (req) =>
      upstream.listResources(req.params),
    );
    server.setRequestHandler(ListResourceTemplatesRequestSchema, (req) =>
      upstream.listResourceTemplates(req.params),
    );
    server.setRequestHandler(ReadResourceRequestSchema, (req) =>
      upstream.readResource(req.params),
    );
  }

  if (upstreamCaps.prompts) {
    server.setRequestHandler(ListPromptsRequestSchema, (req) =>
      upstream.listPrompts(req.params),
    );
    server.setRequestHandler(GetPromptRequestSchema, (req) =>
      upstream.getPrompt(req.params),
    );
  }

  return server;
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason ?? new Error('aborted'));
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error('aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function firstText(result: CallToolResult): string | undefined {
  const item = result.content?.find((c) => c.type === 'text');
  return item && item.type === 'text' ? item.text : undefined;
}
