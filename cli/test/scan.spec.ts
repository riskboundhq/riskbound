import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.ts';
import { scan, scanFolder } from '../src/commands/scan.ts';
import { fake } from './fakes.ts';

// riskbound scan reads a folder and says which tool servers and agent code
// have Riskbound in front. It reads files only.

function folder(files: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), 'riskbound-scan-'));
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content));
  }
  return root;
}

// Made up, and put together here so that no scanner takes it for a real key.
const PLAIN = ['sk', 'live', 'x'.repeat(24)].join('_');

describe('scan', () => {
  it('finds tool servers and says which are behind the gateway', () => {
    const root = folder({
      '.mcp.json': {
        mcpServers: {
          payments: { command: 'npx', args: ['-y', '@riskbound/gateway', '--config', 'gw.json'] },
          files: { command: '/usr/local/bin/files-server', args: ['--root', '/data'] },
          search: { url: 'https://search.example.com/mcp' },
          crm: { url: 'https://gateway.acme.example/mcp' },
        },
      },
    });
    const result = scanFolder(root, ['gateway.acme.example']);
    const by = Object.fromEntries(result.toolServers.map((s) => [s.name, s]));
    expect(by.payments).toMatchObject({ kind: 'command', target: 'npx', riskbound: 'behind' });
    expect(by.files).toMatchObject({ kind: 'command', target: 'files-server', riskbound: 'direct' });
    // An address is not known to be the gateway unless its host is named.
    expect(by.search).toMatchObject({ kind: 'url', target: 'search.example.com', riskbound: 'unknown' });
    expect(by.crm).toMatchObject({ riskbound: 'behind' });
  });

  it('reads the editor and desktop config files too', () => {
    const root = folder({
      '.cursor/mcp.json': { mcpServers: { a: { command: 'a-server' } } },
      '.vscode/mcp.json': { servers: { b: { command: 'b-server' } } },
      'claude_desktop_config.json': { mcpServers: { c: { command: 'c-server' } } },
      '.claude/settings.json': { mcpServers: { d: { command: 'riskbound-gateway' } } },
      // A file of the same name with no tool servers is nothing.
      'app/settings.json': { theme: 'dark' },
    });
    const names = scanFolder(root).toolServers.map((s) => `${s.name}:${s.riskbound}`).sort();
    expect(names).toEqual(['a:direct', 'b:direct', 'c:direct', 'd:behind']);
  });

  it('says a secret is written in the file, and never prints it', () => {
    const root = folder({
      '.mcp.json': {
        mcpServers: {
          payments: {
            command: 'pay-server',
            env: { PAYMENTS_API_KEY: PLAIN, REGION: 'eu', GITHUB_TOKEN: '${GITHUB_TOKEN}' },
          },
          hosted: { url: 'https://tools.example.com/mcp', headers: { Authorization: `Bearer ${PLAIN}` } },
        },
      },
    });
    const f = fake();
    scan(f.ctx, { folder: root });
    const out = f.out.join('\n');
    expect(out).toContain('holds a secret in plain text: PAYMENTS_API_KEY');
    expect(out).toContain('holds a secret in plain text: Authorization');
    // The placeholder is not a secret, and an ordinary setting is not one.
    expect(out).not.toContain('GITHUB_TOKEN');
    expect(out).not.toContain('REGION');
    expect(out).not.toContain(PLAIN);
    scan(f.ctx, { folder: root, json: true });
    expect(f.out.join('\n')).not.toContain(PLAIN);
  });

  it('finds code that uses an agent framework, and whether it has the Riskbound SDK', () => {
    const root = folder({
      'support/package.json': { dependencies: { '@openai/agents': '^1', '@riskbound/sdk': '^0.16.0' } },
      'research/package.json': { dependencies: { langchain: '^1', '@langchain/langgraph': '^1' } },
      'web/package.json': { dependencies: { react: '^19' } },
      'ops/requirements.txt': 'crewai>=0.80\nrequests==2.32\n# a comment\n',
      'billing/pyproject.toml': '[project]\ndependencies = [\n  "pydantic-ai>=1.0",\n  "riskbound>=0.16",\n]\n',
      // The SDK installed from a folder beside it, as an example does.
      'example/requirements.txt': '# uses the Riskbound SDK\nlanggraph==1.2\n-e ../sdk-python\n',
      'sdk-python/pyproject.toml': '[project]\nname = "riskbound"\ndependencies = []\nkeywords = ["mcp", "openai"]\n',
      // A comment that names a framework is not a dependency on it.
      'notes/requirements.txt': '# we looked at crewai and langchain\nrequests==2.32\n',
      'poetry/pyproject.toml': '[tool.poetry.dependencies]\npython = "^3.12"\nautogen = "^0.4"\n',
      // Other people's code is not read.
      'node_modules/thing/package.json': { dependencies: { langchain: '^1' } },
    });
    const by = Object.fromEntries(scanFolder(root).projects.map((p) => [p.file, p]));
    expect(Object.keys(by).sort()).toEqual([
      'billing/pyproject.toml',
      'example/requirements.txt',
      'ops/requirements.txt',
      'poetry/pyproject.toml',
      'research/package.json',
      'support/package.json',
    ]);
    expect(by['support/package.json']).toMatchObject({ uses: ['OpenAI Agents SDK'], riskbound: true });
    expect(by['research/package.json']).toMatchObject({ uses: ['LangChain', 'LangGraph'], riskbound: false });
    expect(by['ops/requirements.txt']).toMatchObject({ uses: ['CrewAI'], riskbound: false });
    expect(by['billing/pyproject.toml']).toMatchObject({ uses: ['Pydantic AI'], riskbound: true });
    expect(by['example/requirements.txt']).toMatchObject({ uses: ['LangGraph'], riskbound: true });
    expect(by['poetry/pyproject.toml']).toMatchObject({ uses: ['AutoGen'], riskbound: false });
  });

  it('says what is not covered, and fails with --fail-on-uncovered only then', async () => {
    const open = folder({ '.mcp.json': { mcpServers: { files: { command: 'files-server' } } } });
    const f = fake();
    expect(scan(f.ctx, { folder: open })).toBe(false);
    expect(f.out.join('\n')).toContain('1 tool server is reached with nothing in front.');
    expect(f.out.join('\n')).toContain('sends nothing anywhere');
    expect(await runCli(['scan', open], fake().ctx)).toBe(0);
    expect(await runCli(['scan', open, '--fail-on-uncovered'], fake().ctx)).toBe(1);

    const closed = folder({
      '.mcp.json': { mcpServers: { files: { command: 'riskbound-gateway', args: ['--config', 'gw.json'] } } },
    });
    const g = fake();
    expect(scan(g.ctx, { folder: closed })).toBe(true);
    expect(g.out.join('\n')).toContain('Everything found here has Riskbound in front of it.');
    expect(await runCli(['scan', closed, '--fail-on-uncovered'], fake().ctx)).toBe(0);
  });

  it('says so when there is nothing, survives a broken file, and does not follow links out', () => {
    const empty = folder({ 'README.md': 'hello' });
    const f = fake();
    expect(scan(f.ctx, { folder: empty })).toBe(true);
    expect(f.out.join('\n')).toContain('Nothing found.');

    const outside = folder({ '.mcp.json': { mcpServers: { secret: { command: 'outside-server' } } } });
    const root = folder({ '.mcp.json': '{ this is not json', 'package.json': '{ nor this' });
    symlinkSync(outside, join(root, 'link'));
    expect(scanFolder(root).toolServers).toEqual([]);

    expect(() => scanFolder(join(empty, 'no-such-folder'))).toThrow(/not a folder/);
  });
});
