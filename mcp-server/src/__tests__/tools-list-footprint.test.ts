import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildServerLaunchSpec,
  computeToolsListFootprint,
  formatFootprintReport,
  measureToolsListFootprint,
  parseCliArgs,
  TOKEN_ESTIMATOR_LABEL,
} from '../tools-list-footprint.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const mcpServerDir = path.resolve(__dirname, '..', '..');
const builtServerEntry = path.join(mcpServerDir, 'dist', 'index.js');

describe('tools-list-footprint baseline harness', () => {
  it('measures the built MCP server over stdio and pins the 2.5.7 flat baseline', async () => {
    const report = await measureToolsListFootprint({
      serverEntry: builtServerEntry,
      cwd: mcpServerDir,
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
    expect(flatReport.toolCount).toBe(285);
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
});
