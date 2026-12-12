import { createHash, randomUUID } from 'node:crypto';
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
  type Run,
  type StepHandle,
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
  // For a session opened on a passport (ADR 0041): the passport as it is
  // now, sent with every decision so Riskbound checks it again and the
  // policy can read it. Such a session never fails open.
  passport?: () => { token: string; audience: string };
  // Set when several gateway servers share one upstream client. The caller
  // then forwards the upstream's tool list changes to each of them.
  sharedUpstream?: boolean;
  // How long recorded steps wait before they are sent, in milliseconds.
  // Short enough that a reviewer sees a call soon after it happens.
  traceFlushMs?: number;
  // How many steps one trace holds before a session goes on in a new one.
  // For tests.
  traceStepsPerRun?: number;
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

// A value as JSON with its keys in order, so the same definition always
// gives the same text whatever order a server sends its fields in.
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

// The hash of what a model reads about a tool: its name, its description
// and its schemas. A change to any of them changes the hash.
export function toolFingerprint(tool: {
  name: string;
  description?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  annotations?: unknown;
  title?: string;
}): string {
  return createHash('sha256')
    .update(
      stable({
        name: tool.name,
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        annotations: tool.annotations,
      }),
    )
    .digest('hex');
}

// How long the gateway goes on what Riskbound last said about the tools
// before it asks again, so an approval reaches a running session.
const TOOLS_FRESH_MS = 60_000;

// The most text one result check takes: 8 texts of 50,000 characters (the
// API's limits). Parts overlap a little, so wording that falls across a cut
// is still read whole in one of them.
const RESULT_PART_CHARS = 50_000;
const RESULT_PARTS = 8;
const RESULT_OVERLAP = 500;

// The text of a tool's result, cut into parts the API takes. Pictures and
// other binary content are not read. `truncated` says the result was longer
// than what fits.
export function resultTexts(result: CallToolResult): {
  text: Record<string, string>;
  truncated: boolean;
} {
  const pieces: string[] = [];
  for (const item of result.content ?? []) {
    if (item.type === 'text') pieces.push(item.text);
    else if (item.type === 'resource' && 'text' in item.resource) {
      pieces.push(String(item.resource.text));
    }
  }
  if (result.structuredContent !== undefined)
    pieces.push(asText(result.structuredContent));
  const whole = pieces.filter((p) => p.length > 0).join('\n');
  const text: Record<string, string> = {};
  let at = 0;
  let part = 0;
  while (at < whole.length && part < RESULT_PARTS) {
    part += 1;
    text[`part_${part}`] = whole.slice(at, at + RESULT_PART_CHARS);
    at += RESULT_PART_CHARS - RESULT_OVERLAP;
  }
  // The last part read up to at + overlap; anything past that was not sent.
  const read = part === 0 ? 0 : at + RESULT_OVERLAP;
  return { text, truncated: read < whole.length };
}

// A trace holds at most 2,000 steps. A long session goes on in a new trace
// before it gets there, so no step is refused.
const STEPS_PER_RUN = 1500;
// The longest name a step may have (the API's limit).
const STEP_NAME_MAX = 120;

// The trace of each gateway server, so whoever closes the server can end
// it. A gateway server is one session over HTTP, or the process over stdio.
const traces = new WeakMap<Server, { end(): Promise<void> }>();

// Ends the trace of a gateway server and sends what is waiting. Call it
// when the session or the process ends. Never throws.
export async function endGatewayTrace(server: Server): Promise<void> {
  await traces
    .get(server)
    ?.end()
    .catch(() => undefined);
}

// What a tool was sent or what it answered, as text, for hashing. The
// same value always gives the same text.
function asText(value: unknown): string {
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}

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

  // What a tool sent back is checked before the agent reads it
  // (docs/adr/0037). The gateway only carries out the answer. A result that
  // could not be checked is withheld, unless this gateway fails open.
  const checker = createRiskbound({
    apiKey: options.apiKey,
    baseUrl: config.riskbound.baseUrl,
    timeoutMs: config.riskbound.timeoutMs,
    fetch: options.fetch,
    via: 'gateway',
  });
  let checkingResults = config.results.check;
  const checked = async (
    tool: string,
    result: CallToolResult,
    decisionId?: string | null,
  ): Promise<CallToolResult> => {
    if (!checkingResults) return result;
    const { text, truncated } = resultTexts(result);
    if (Object.keys(text).length === 0) return result;
    try {
      const answer = await checker.checkResult({
        agent,
        tool,
        ...(decisionId ? { decisionId } : {}),
        text,
        truncated,
      });
      if (answer.outcome === 'deliver') return result;
      log(
        `withheld the result of "${tool}" from agent "${agent}": ${answer.reasons.join(', ')}`,
      );
      return refused(
        `Riskbound withheld the result of this tool (${answer.reasons.join(', ')}). The tool was called, and what it did stands.`,
      );
    } catch (err) {
      // A Riskbound from before result checks has no such route. Say so
      // once and go on as before: it cannot check, and refusing every
      // result would break a gateway that was upgraded first.
      if (
        err instanceof RiskboundRequestError &&
        err.status === 404 &&
        !(err.body && typeof err.body === 'object' && 'code' in err.body)
      ) {
        checkingResults = false;
        log('result checks turned off: this Riskbound does not have them yet');
        return result;
      }
      if (
        err instanceof RiskboundUnavailableError &&
        config.riskbound.failMode === 'open'
      ) {
        log(`Riskbound unreachable, result of "${tool}" delivered unchecked`);
        return result;
      }
      log(`the result of "${tool}" could not be checked: ${String(err)}`);
      return refused(
        'Riskbound could not check the result of this tool, so it was withheld. The tool was called, and what it did stands.',
      );
    }
  };

  // Which tools a person approved (docs/adr/0038). The gateway reports a
  // hash of each tool's definition and is told each tool's standing, and
  // whether the organisation accepts approved tools only. It hides and
  // refuses the rest only then.
  let reportingTools = config.approvedTools.report;
  let toolStanding: { approvedOnly: boolean; status: Map<string, string> } | null = null;
  let toolsAskedAt = 0;
  let toolsAsking: Promise<void> | null = null;
  const refreshTools = async (force: boolean): Promise<void> => {
    if (!reportingTools) return;
    if (!force && toolsAskedAt && Date.now() - toolsAskedAt < TOOLS_FRESH_MS) return;
    toolsAsking ??= (async () => {
      try {
        const tools = [];
        let cursor: string | undefined;
        for (let page = 0; page < 20; page += 1) {
          const listed = await upstream.listTools(cursor ? { cursor } : undefined);
          tools.push(...listed.tools);
          cursor = listed.nextCursor;
          if (!cursor) break;
        }
        const standing = await checker.reportTools({
          agent,
          server: info.name.slice(0, 200),
          tools: tools.slice(0, 300).map((t) => ({
            name: t.name,
            hash: toolFingerprint(t),
            ...(t.description ? { description: t.description.slice(0, 8000) } : {}),
          })),
        });
        toolStanding = {
          approvedOnly: standing.approvedOnly === true,
          status: new Map(standing.tools.map((t) => [t.name, t.status])),
        };
        toolsAskedAt = Date.now();
      } catch (err) {
        // A Riskbound from before approved tools has no such route. Say so
        // once and report nothing more.
        if (
          err instanceof RiskboundRequestError &&
          err.status === 404 &&
          !(err.body && typeof err.body === 'object' && 'code' in err.body)
        ) {
          reportingTools = false;
          log('tools are not reported: this Riskbound does not keep them yet');
          return;
        }
        // What was last known stands. A gateway that never heard goes on
        // without it: every call is still checked by its decision.
        log(`tools could not be reported: ${String(err)}`);
        toolsAskedAt = Date.now();
      } finally {
        toolsAsking = null;
      }
    })();
    await toolsAsking;
  };
  // Why a tool may not be used, or null when it may.
  const notApproved = (name: string): string | null => {
    if (!toolStanding?.approvedOnly) return null;
    const status = toolStanding.status.get(name);
    if (status === 'approved') return null;
    return status === 'changed'
      ? 'changed after it was approved'
      : 'has not been approved';
  };

  // The run every decision of this server is counted in: one session over
  // HTTP, or the process over stdio. It is what a run budget and a run stop
  // go by (docs/adr/0033), so it is made here, once, and never depends on
  // whether a trace is kept or can be sent.
  const sessionRunId = randomUUID();

  // The trace of this server's tool calls. It is a record and nothing
  // more: every use of it below is written so that a failure to record
  // cannot change, delay or stop a call.
  let run: Run | null = null;
  let stepsInRun = 0;
  let traceParts = 0;
  const stepsPerRun = options.traceStepsPerRun ?? STEPS_PER_RUN;
  let tracing = config.traces.enabled;
  const tracer = tracing
    ? createRiskbound({
        apiKey: options.apiKey,
        baseUrl: config.riskbound.baseUrl,
        timeoutMs: config.riskbound.timeoutMs,
        fetch: options.fetch,
        via: 'gateway',
        onError: (err) => {
          // A Riskbound that refuses the steps, such as one from before
          // traces, will refuse them all. Stop sending, and say so once.
          // Too many requests is not a refusal: the next batch may go.
          if (err instanceof RiskboundRequestError && err.status !== 429 && tracing) {
            tracing = false;
            run = null;
            log(`traces turned off for this session: ${err.message}`);
          }
        },
      })
    : null;
  const currentRun = (): Run | null => {
    if (!tracing || !tracer) return null;
    if (run && stepsInRun >= stepsPerRun) {
      void run.end().catch(() => undefined);
      run = null;
    }
    if (!run) {
      traceParts += 1;
      run = tracer.run({
        // The first trace is the session's own run, so its steps sit beside
        // the decisions made in it. A session that outgrows one trace goes
        // on in a new one; its decisions stay with the session's run.
        ...(traceParts === 1 ? { id: sessionRunId } : {}),
        agent,
        name:
          traceParts === 1
            ? `gateway: ${info.name}`
            : `gateway: ${info.name} (part ${traceParts})`,
        content: config.traces.content,
      });
      stepsInRun = 0;
    }
    stepsInRun += 1;
    return run;
  };
  // Steps are sent a moment after a call, in one request for a burst of
  // calls. Without this they would wait for fifty to gather, or for the
  // session to end.
  let flushTimer: NodeJS.Timeout | null = null;
  const flushSoon = () => {
    if (flushTimer || !run) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void run?.flush().catch(() => undefined);
    }, options.traceFlushMs ?? 2000);
    flushTimer.unref();
  };
  // Records one tool call as a step around `call`. With tracing off, it is
  // `call` and nothing else.
  const traced = async <T>(
    tool: string,
    args: unknown,
    call: (step: (StepHandle & { runId: string }) | null) => Promise<T>,
  ): Promise<T> => {
    let active: Run | null = null;
    try {
      active = currentRun();
    } catch {
      active = null;
    }
    if (!active) return call(null);
    try {
      return await record(active, tool, args, call);
    } finally {
      flushSoon();
    }
  };
  const record = <T>(
    active: Run,
    tool: string,
    args: unknown,
    call: (step: (StepHandle & { runId: string }) | null) => Promise<T>,
  ): Promise<T> =>
    active.step('tool', tool.slice(0, STEP_NAME_MAX), async (step) => {
      try {
        step.set({ tool });
        step.io({ arguments: asText(args) });
      } catch {
        // Recording is best effort.
      }
      // The run this step belongs to, which a later call may have replaced.
      const result = await call(Object.assign(step, { runId: active.id }));
      try {
        step.io({ result: asText(result) });
      } catch {
        // Recording is best effort.
      }
      return result;
    });
  traces.set(server, {
    async end() {
      if (flushTimer) clearTimeout(flushTimer);
      flushTimer = null;
      const last = run;
      run = null;
      tracing = false;
      await last?.end();
    },
  });

  if (upstreamCaps.tools) {
    server.setRequestHandler(ListToolsRequestSchema, async (req) => {
      const page = await upstream.listTools(req.params);
      // The first page of a listing is when the agent looks at its tools,
      // so that is when Riskbound is told what they are.
      await refreshTools(!req.params?.cursor);
      return {
        ...page,
        tools: page.tools.filter(
          (t) => (!allowed || allowed.has(t.name)) && notApproved(t.name) === null,
        ),
      };
    });
    if (!options.sharedUpstream) {
      upstream.setNotificationHandler(ToolListChangedNotificationSchema, () => {
        // The definitions may have changed: ask again before the next call.
        toolsAskedAt = 0;
        return server.sendToolListChanged();
      });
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

      // Where the organisation accepts approved tools only, a tool that
      // nobody approved, or that changed since, is not called at all.
      await refreshTools(false);
      const why = notApproved(name);
      if (why) {
        log(`refused "${name}" for agent "${agent}": it ${why}`);
        return refused(
          `The tool "${name}" ${why}, and this organisation accepts approved tools only. The tool was not called.`,
        );
      }

      // A read-only tool's call is not checked, but it is still recorded,
      // and what it sends back is checked like any other result.
      if (readOnly.has(name)) {
        const result = (await traced(name, args, () =>
          upstream.callTool(req.params, undefined, { signal: extra.signal }),
        )) as CallToolResult;
        return checked(name, result);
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
        // An outside agent is never let through unchecked.
        failMode: options.passport ? 'closed' : config.riskbound.failMode,
        passport: options.passport,
        // What the config says this tool exposes. Left out, Riskbound reads
        // it from the tool's name.
        exposes: decision.exposes,
      });

      const started = performance.now();
      let decidedAt: number | null = null;
      let decisionId: string | null = null;
      try {
        // The step is recorded around the whole check, and the decision
        // names it, so the trace shows what Riskbound decided for the call.
        const result = await traced(name, args, async (step) => {
          // The exact arguments that were checked are the ones forwarded.
          const outcome = await guarded(
            decision.params,
            async () => {
              decidedAt = performance.now();
              const result = (await upstream.callTool(
                { ...req.params, arguments: args },
                undefined,
                { signal: extra.signal },
              )) as CallToolResult;
              if (result.isError) throw new UpstreamToolError(result);
              return result;
            },
            // Always the session's run, traced or not, so a budget or a
            // stop for the run applies to this call. The step is named
            // only when it was recorded in that same run.
            {
              trace: {
                runId: sessionRunId,
                ...(step && step.runId === sessionRunId ? { stepId: step.id } : {}),
              },
            },
          );
          options.onTiming?.({
            tool: name,
            decisionMs: (decidedAt ?? performance.now()) - started,
            outcome: outcome.outcome,
          });
          decisionId = outcome.decisionId;
          return outcome.value;
        });
        return await checked(decision.tool, result, decisionId);
      } catch (err) {
        // The tool ran and answered with an error. That text reaches the
        // agent too, so it is checked like a result.
        if (err instanceof UpstreamToolError) return checked(decision.tool, err.result);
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
