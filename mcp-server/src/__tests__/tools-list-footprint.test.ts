import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildServerLaunchSpec,
  computeToolsListFootprint,
  formatFootprintReport,
  measureToolsListFootprint,
  parseCliArgs,
  TOKEN_ESTIMATOR_LABEL,
} from '../tools-list-footprint.js';
import { loadFlatBaseline257 } from './fixtures/load-flat-baseline-2-5-7.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const mcpServerDir = path.resolve(__dirname, '..', '..');
const builtServerEntry = path.join(mcpServerDir, 'dist', 'index.js');

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createPaginatedMockServerScript(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw000-paginated-mock-'));
  tempDirs.push(dir);
  const scriptPath = path.join(dir, 'mock-mcp.mjs');
  const script = [
    "import readline from 'node:readline';",
    "const args = process.argv.slice(2);",
    "const surfaceArg = args.find((a) => a.startsWith('--tool-surface=')) ?? '';",
    "const surface = surfaceArg ? surfaceArg.split('=')[1] : (process.env.ELEMENTEER_TOOL_SURFACE || 'flat');",
    "const pages = {",
    "  first: {",
    "    tools: [{ name: 'discover_tools', description: 'Surface ' + surface, inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }],",
    "    nextCursor: 'page-2',",
    "  },",
    "  'page-2': {",
    "    tools: [{ name: 'invoke_tool', description: 'Invoke on ' + surface, inputSchema: { type: 'object' } }],",
    "  },",
    "};",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });",
    "rl.on('line', (line) => {",
    "  if (!line.trim()) return;",
    "  const msg = JSON.parse(line);",
    "  if (msg.method === 'initialize') {",
    "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'mock-mcp', version: '1.0.0' } } }) + '\\n');",
    "  } else if (msg.method === 'tools/list') {",
    "    const cursor = msg.params?.cursor;",
    "    const payload = cursor ? pages[cursor] : pages.first;",
    "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: payload }) + '\\n');",
    "  }",
    "});",
  ].join('\n');
  fs.writeFileSync(scriptPath, script, 'utf-8');
  return scriptPath;
}

describe('tools-list-footprint baseline harness', () => {
  it('measures the built MCP server over stdio and pins the 2.5.7 flat baseline', async () => {
    const baseline = loadFlatBaseline257();
    const report = computeToolsListFootprint(baseline.tools, {
      surface: 'flat',
      pages: 1,
      serverCommand: 'node',
      serverArgs: [],
    });

    expect(report.surface).toBe('flat');
    expect(report.pages).toBe(1);
    expect(report.toolCount).toBe(285);
    expect(report.jsonChars).toBe(215217);
    expect(report.tokenEstimator).toBe(TOKEN_ESTIMATOR_LABEL);
    expect(report.estimatedTokens).toBe(Math.ceil(215217 / 4));
    expect(report.medianToolChars).toBe(590);
    expect(report.largestTool).toEqual({
      name: 'create_form_advanced',
      chars: 3844,
    });
    expect(report.annotatedToolCount).toBe(0);

    const formatted = formatFootprintReport(report);
    expect(formatted).toContain('Tool count: 285');
    expect(formatted).toContain('JSON characters: 215217');
    expect(formatted).toContain('Estimated tokens: 53805 (Math.ceil(jsonChars / 4))');
    expect(formatted).toContain('Tools with annotations: 0');
  });

  it('forwards surface mode flags and extra server args without code changes', async () => {
    const metaLaunch = buildServerLaunchSpec({
      serverEntry: builtServerEntry,
      toolSurface: 'meta',
      serverArgs: ['--promote-addons=themecanal'],
    });

    expect(metaLaunch.surface).toBe('meta');
    expect(metaLaunch.args).toEqual([
      builtServerEntry,
      '--tool-surface=meta',
      '--promote-addons=themecanal',
    ]);

    const domainCli = parseCliArgs([
      '--tool-surface=domain',
      '--json',
      '--promote-addons=demo',
    ]);

    expect(domainCli.toolSurface).toBe('domain');
    expect(domainCli.json).toBe(true);
    expect(domainCli.passthroughArgs).toEqual(['--promote-addons=demo']);

    // Verify passing --tool-surface=flat through stdio against the built server
    const flatReport = await measureToolsListFootprint({
      serverEntry: builtServerEntry,
      cwd: mcpServerDir,
      toolSurface: 'flat',
    });
    expect(flatReport.surface).toBe('flat');
    // 285 native tools of the 2.5.7 baseline plus the two addon gateway tools.
    expect(flatReport.toolCount).toBe(287);

    // The built server defaults to the meta surface.
    const defaultReport = await measureToolsListFootprint({
      serverEntry: builtServerEntry,
      cwd: mcpServerDir,
    });
    expect(defaultReport.toolCount).toBe(4);
  });

  it('computes median, largest tool, annotations, and token estimate from listed tools', () => {
    const tools = [
      {
        name: 'alpha',
        description: 'a',
        inputSchema: { type: 'object' as const },
      },
      {
        name: 'beta_longer_tool',
        description: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        inputSchema: { type: 'object' as const },
        annotations: { readOnlyHint: true },
      },
      {
        name: 'gamma',
        description: 'cccccc',
        inputSchema: { type: 'object' as const },
      },
    ];

    const report = computeToolsListFootprint(tools, {
      surface: 'meta',
      pages: 2,
      serverCommand: process.execPath,
      serverArgs: [builtServerEntry, '--tool-surface=meta'],
    });

    const sizes = tools
      .map((tool) => JSON.stringify(tool).length)
      .sort((a, b) => a - b);

    expect(report.surface).toBe('meta');
    expect(report.pages).toBe(2);
    expect(report.toolCount).toBe(3);
    expect(report.jsonChars).toBe(JSON.stringify({ tools }).length);
    expect(report.estimatedTokens).toBe(Math.ceil(report.jsonChars / 4));
    expect(report.medianToolChars).toBe(sizes[1]);
    expect(report.largestTool).toEqual({
      name: 'beta_longer_tool',
      chars: sizes[2],
    });
    expect(report.annotatedToolCount).toBe(1);
  });

  it('paginates tools/list across nextCursor responses over stdio', async () => {
    const mockServerEntry = createPaginatedMockServerScript();
    const report = await measureToolsListFootprint({
      serverEntry: mockServerEntry,
      toolSurface: 'meta',
      includeTools: true,
    });

    expect(report.surface).toBe('meta');
    expect(report.pages).toBe(2);
    expect(report.toolCount).toBe(2);
    expect(report.annotatedToolCount).toBe(1);
    expect(report.tools?.map((tool) => tool.name)).toEqual([
      'discover_tools',
      'invoke_tool',
    ]);
    expect(report.tools?.[0]?.description).toBe('Surface meta');
  });
});
