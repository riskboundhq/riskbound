import { closeSync, fstatSync, openSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { CliError, type Context } from '../context.ts';

// riskbound scan: finds the tool servers and agent code in a folder, and
// says which of them Riskbound stands in front of.
//
// It reads files on this machine and nothing else. It needs no account and
// sends nothing anywhere. It reads configuration, not behaviour: it can say
// a tool server is reached through the gateway, not that every action an
// agent takes is checked.

// Folders that hold other people's code or build output.
const SKIP = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  '.next',
  '.venv',
  'venv',
  '__pycache__',
  'target',
  'vendor',
  '.turbo',
  '.cache',
  // Checkouts a coding agent keeps beside the real one.
  'worktrees',
]);
const MAX_DEPTH = 20;
const MAX_FILES = 50_000;
const MAX_BYTES = 2_000_000;

// Files that list MCP tool servers, by name. Any JSON file with an
// "mcpServers" object is read too when it has one of these names.
const MCP_FILES = new Set([
  '.mcp.json',
  'mcp.json',
  'mcp_config.json',
  'claude_desktop_config.json',
  '.claude.json',
  'settings.json',
  'settings.local.json',
  'cline_mcp_settings.json',
]);

// Agent frameworks and model SDKs, by the package that brings them in.
const JS_FRAMEWORKS: Record<string, string> = {
  '@modelcontextprotocol/sdk': 'MCP SDK',
  '@anthropic-ai/claude-agent-sdk': 'Claude Agent SDK',
  '@anthropic-ai/sdk': 'Anthropic SDK',
  '@openai/agents': 'OpenAI Agents SDK',
  openai: 'OpenAI SDK',
  langchain: 'LangChain',
  '@langchain/core': 'LangChain',
  '@langchain/langgraph': 'LangGraph',
  '@mastra/core': 'Mastra',
  ai: 'Vercel AI SDK',
  llamaindex: 'LlamaIndex',
  '@google/genai': 'Google Gen AI SDK',
};
const PY_FRAMEWORKS: Record<string, string> = {
  mcp: 'MCP SDK',
  anthropic: 'Anthropic SDK',
  'claude-agent-sdk': 'Claude Agent SDK',
  openai: 'OpenAI SDK',
  'openai-agents': 'OpenAI Agents SDK',
  langchain: 'LangChain',
  langgraph: 'LangGraph',
  crewai: 'CrewAI',
  autogen: 'AutoGen',
  'pyautogen': 'AutoGen',
  'autogen-agentchat': 'AutoGen',
  'pydantic-ai': 'Pydantic AI',
  'llama-index': 'LlamaIndex',
  'google-adk': 'Google ADK',
  'google-genai': 'Google Gen AI SDK',
  smolagents: 'smolagents',
};
const RISKBOUND_JS = ['@riskbound/sdk', '@riskbound/gateway'];
const RISKBOUND_PY = ['riskbound'];

// A name that says the value is a credential.
const SECRET_NAME = /(key|token|secret|password|passwd|credential|auth)/i;
// A value that is filled in elsewhere, so nothing secret is in the file.
const PLACEHOLDER = /^\s*(\$\{[^}]+\}|\$[A-Z_][A-Z0-9_]*|<[^>]+>|%[A-Z_]+%|)\s*$/i;

export interface ToolServer {
  // The file that lists it, from the folder that was scanned.
  file: string;
  name: string;
  // How it is reached: a command that is started, or an address.
  kind: 'command' | 'url';
  // The command's program, or the address's host. Never arguments or
  // values, which can hold secrets.
  target: string;
  // behind: started through, or pointed at, the Riskbound gateway.
  // direct: reached with nothing in front. unknown: an address we cannot
  // tell about from here.
  riskbound: 'behind' | 'direct' | 'unknown';
  // Names of settings whose value looks like a secret written in the file.
  plainSecrets: string[];
}

export interface AgentProject {
  file: string;
  // The frameworks and model SDKs it depends on.
  uses: string[];
  // Whether it also depends on a Riskbound SDK.
  riskbound: boolean;
}

export interface ScanResult {
  folder: string;
  filesRead: number;
  // True when the scan stopped early at its limits.
  truncated: boolean;
  toolServers: ToolServer[];
  projects: AgentProject[];
}

const isGateway = (text: string) => /riskbound[-_/]?gateway|@riskbound\/gateway/i.test(text);

// Reads a file that is small enough, or null. The size is checked on the
// open file and the same open file is read, so it cannot be swapped for
// another one between the check and the read.
function readText(path: string): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    if (fstatSync(fd).size > MAX_BYTES) return null;
    return readFileSync(fd, 'utf8');
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

function readJson(path: string): unknown {
  const text = readText(path);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'an address that does not parse';
  }
}

// The tool servers one config file lists, under "mcpServers" or, for the
// VS Code form, "servers".
function serversIn(json: unknown, file: string, gatewayHosts: string[]): ToolServer[] {
  if (!json || typeof json !== 'object') return [];
  const root = json as Record<string, unknown>;
  const block =
    (root.mcpServers as unknown) ??
    (basename(file) === 'mcp.json' ? (root.servers as unknown) : undefined);
  if (!block || typeof block !== 'object' || Array.isArray(block)) return [];
  const out: ToolServer[] = [];
  for (const [name, raw] of Object.entries(block as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, unknown>;
    const env = { ...(entry.env as object), ...(entry.headers as object) } as Record<string, unknown>;
    const plainSecrets = Object.entries(env)
      .filter(
        ([k, v]) => SECRET_NAME.test(k) && typeof v === 'string' && !PLACEHOLDER.test(v),
      )
      .map(([k]) => k);
    if (typeof entry.url === 'string') {
      const host = hostOf(entry.url);
      const behind = isGateway(entry.url) || gatewayHosts.includes(host.toLowerCase());
      out.push({
        file,
        name,
        kind: 'url',
        target: host,
        riskbound: behind ? 'behind' : 'unknown',
        plainSecrets,
      });
      continue;
    }
    if (typeof entry.command === 'string') {
      const args = Array.isArray(entry.args) ? entry.args.filter((a) => typeof a === 'string') : [];
      const whole = [entry.command, ...args].join(' ');
      out.push({
        file,
        name,
        kind: 'command',
        target: basename(entry.command),
        riskbound: isGateway(whole) ? 'behind' : 'direct',
        plainSecrets,
      });
    }
  }
  return out;
}

function jsProject(json: unknown, file: string): AgentProject | null {
  if (!json || typeof json !== 'object') return null;
  const pkg = json as Record<string, Record<string, string> | undefined>;
  const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies };
  const uses = [...new Set(Object.keys(deps).flatMap((d) => (JS_FRAMEWORKS[d] ? [JS_FRAMEWORKS[d]] : [])))];
  if (uses.length === 0) return null;
  return { file, uses, riskbound: RISKBOUND_JS.some((d) => d in deps) };
}

// The name at the start of a requirement, such as "crewai" in "crewai>=0.80".
const requirementName = (line: string): string | null =>
  /^([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(line.trim())?.[1]?.toLowerCase().replace(/_/g, '-') ?? null;

// Whether a path a requirement installs from is the Riskbound SDK: its
// pyproject.toml names the package "riskbound".
function isRiskboundPath(fromFile: string, path: string): boolean {
  const text = readText(join(dirname(fromFile), path, 'pyproject.toml'));
  return text !== null && /^\s*name\s*=\s*["']riskbound["']/m.test(text);
}

// The packages a requirements file asks for, one a line. A comment is not
// a requirement.
function requirementsProject(text: string, file: string, path: string): AgentProject | null {
  const names = new Set<string>();
  let riskbound = false;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/(^|\s)#.*$/, '').trim();
    if (!line) continue;
    const local = /^(?:-e|--editable)\s+(\S+)/.exec(line)?.[1] ?? (/^[./]/.test(line) ? line : null);
    if (local) {
      if (/riskbound/i.test(local) || isRiskboundPath(path, local)) riskbound = true;
      continue;
    }
    if (line.startsWith('-')) continue;
    const name = requirementName(line);
    if (name) names.add(name);
  }
  return pythonProject(names, riskbound, file);
}

// The packages a pyproject.toml depends on: the strings in a
// "dependencies" list and under optional dependencies, and the names in a
// Poetry dependencies table. Nothing else in the file is a dependency.
function pyprojectProject(text: string, file: string): AgentProject | null {
  const names = new Set<string>();
  const strings = (block: string) => {
    for (const m of block.matchAll(/["']([^"']+)["']/g)) {
      const name = requirementName(m[1]!);
      if (name) names.add(name);
    }
  };
  for (const m of text.matchAll(/^\s*dependencies\s*=\s*\[([^\]]*)\]/gm)) strings(m[1]!);
  let section = '';
  for (const line of text.split('\n')) {
    const head = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (head) {
      section = head[1]!.trim();
      continue;
    }
    if (section === 'project.optional-dependencies' || section === 'dependency-groups') {
      strings(line);
    } else if (/^tool\.poetry\.(group\.[^.]+\.)?dependencies$/.test(section)) {
      const name = requirementName(line.split('=')[0] ?? '');
      if (name && name !== 'python') names.add(name);
    }
  }
  return pythonProject(names, false, file);
}

function pythonProject(names: Set<string>, riskbound: boolean, file: string): AgentProject | null {
  const uses = [...new Set([...names].flatMap((n) => (PY_FRAMEWORKS[n] ? [PY_FRAMEWORKS[n]] : [])))];
  if (uses.length === 0) return null;
  return { file, uses, riskbound: riskbound || RISKBOUND_PY.some((n) => names.has(n)) };
}

export function scanFolder(folder: string, gatewayHosts: string[] = []): ScanResult {
  const root = resolve(folder);
  try {
    if (!statSync(root).isDirectory()) throw new Error('not a folder');
  } catch {
    throw new CliError(`${folder} is not a folder.`, 2);
  }
  const hosts = gatewayHosts.map((h) => h.toLowerCase());
  const result: ScanResult = {
    folder: root,
    filesRead: 0,
    truncated: false,
    toolServers: [],
    projects: [],
  };
  let seen = 0;

  const walk = (dir: string, depth: number) => {
    if (depth > MAX_DEPTH) {
      result.truncated = true;
      return;
    }
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (seen >= MAX_FILES) {
        result.truncated = true;
        return;
      }
      const path = join(dir, entry.name);
      // A link is not followed: it can lead out of the folder or in a circle.
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!SKIP.has(entry.name)) walk(path, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      seen += 1;
      const file = relative(root, path) || entry.name;
      if (entry.name === 'package.json') {
        result.filesRead += 1;
        const project = jsProject(readJson(path), file);
        if (project) result.projects.push(project);
      } else if (/^requirements.*\.txt$/.test(entry.name) || entry.name === 'pyproject.toml') {
        result.filesRead += 1;
        const text = readText(path);
        const project = !text
          ? null
          : entry.name === 'pyproject.toml'
            ? pyprojectProject(text, file)
            : requirementsProject(text, file, path);
        if (project) result.projects.push(project);
      } else if (MCP_FILES.has(entry.name)) {
        result.filesRead += 1;
        result.toolServers.push(...serversIn(readJson(path), file, hosts));
      }
    }
  };
  walk(root, 0);
  return result;
}

const STANDING: Record<ToolServer['riskbound'], string> = {
  behind: 'behind Riskbound',
  direct: 'NOT behind Riskbound',
  unknown: 'cannot tell',
};

// Prints what was found. False when a tool server is reached with nothing
// in front of it, or agent code has no Riskbound SDK, so a script can stop
// on it with --fail-on-uncovered.
export function scan(
  ctx: Context,
  opts: { folder: string; json?: boolean; gatewayHosts?: string[] },
): boolean {
  const result = scanFolder(opts.folder, opts.gatewayHosts);
  const direct = result.toolServers.filter((s) => s.riskbound === 'direct');
  const unknown = result.toolServers.filter((s) => s.riskbound === 'unknown');
  const bare = result.projects.filter((p) => !p.riskbound);
  const covered = direct.length === 0 && bare.length === 0;
  if (opts.json) {
    ctx.io.out(JSON.stringify(result, null, 2));
    return covered;
  }

  ctx.io.out(`Scanned ${result.folder}`);
  ctx.io.out('');
  ctx.io.out(`Tool servers: ${result.toolServers.length}`);
  for (const s of result.toolServers) {
    ctx.io.out(`  ${STANDING[s.riskbound].padEnd(21)} ${s.name}  (${s.kind === 'url' ? s.target : `runs ${s.target}`})  ${s.file}`);
    if (s.plainSecrets.length) {
      ctx.io.out(`  ${''.padEnd(21)} holds a secret in plain text: ${s.plainSecrets.join(', ')}`);
    }
  }
  ctx.io.out('');
  ctx.io.out(`Code that uses an agent framework or a model SDK: ${result.projects.length}`);
  for (const p of result.projects) {
    ctx.io.out(`  ${(p.riskbound ? 'has the Riskbound SDK' : 'NO Riskbound SDK').padEnd(21)} ${p.file}  (${p.uses.join(', ')})`);
  }
  ctx.io.out('');
  if (result.toolServers.length === 0 && result.projects.length === 0) {
    ctx.io.out('Nothing found. No tool server config and no agent framework in this folder.');
  } else {
    if (direct.length) {
      ctx.io.out(`${direct.length} tool ${direct.length === 1 ? 'server is' : 'servers are'} reached with nothing in front. Put the Riskbound gateway in front of them (gateway/README.md in the Riskbound repository).`);
    }
    if (unknown.length) {
      ctx.io.out(`${unknown.length} ${unknown.length === 1 ? 'is an address' : 'are addresses'} this scan cannot tell about. If one is your gateway, name its host with --gateway-host.`);
    }
    if (bare.length) {
      ctx.io.out(`${bare.length} ${bare.length === 1 ? 'project uses' : 'projects use'} an agent framework with no Riskbound SDK.`);
    }
    if (covered && !unknown.length) ctx.io.out('Everything found here has Riskbound in front of it.');
  }
  if (result.truncated) ctx.io.out('The folder is large, so the scan stopped early. Scan a smaller folder for the rest.');
  ctx.io.out('');
  ctx.io.out('This reads configuration on this machine and sends nothing anywhere. It can say a tool');
  ctx.io.out('server is reached through the gateway. It cannot say every action an agent takes is checked.');
  return covered;
}
