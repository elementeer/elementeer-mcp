import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerTranslationFreeTools } from '../tools/translation.js';
import type { ElementeerClient, TranslationCoverageAnalysis } from '../client.js';

/**
 * Contract test for analyze_translation_coverage against a response recorded from the
 * plugin (includes/Api/Translation.php). Provenance is stored in the fixture itself.
 */
const fixturePath = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'plugin-translation-coverage.json');
const recorded = JSON.parse(readFileSync(fixturePath, 'utf8')) as {
  _provenance: { plugin_commit: string };
  mixed: TranslationCoverageAnalysis;
  unknown_only: TranslationCoverageAnalysis;
};

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text: string }> }>;

function run(response: TranslationCoverageAnalysis, args: Record<string, unknown> = {}): Promise<string> {
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  const handlers = new Map<string, Handler>();
  vi.spyOn(server, 'tool').mockImplementation((...a: unknown[]) => {
    handlers.set(a[0] as string, a[a.length - 1] as Handler);
    return server as never;
  });
  const client = { getTranslationCoverage: vi.fn().mockResolvedValue(response) } as unknown as ElementeerClient;
  registerTranslationFreeTools(server, () => client);
  const handler = handlers.get('analyze_translation_coverage');
  if (!handler) throw new Error('analyze_translation_coverage not registered');
  return handler({ include_summary: true, ...args }).then(r => r.content[0].text);
}

function matrixRow(text: string, postId: number): string {
  const row = text.split('\n').find(l => l.startsWith(`| ${postId} |`));
  if (!row) throw new Error(`no matrix row for post ${postId}`);
  return row;
}

describe('analyze_translation_coverage — recorded plugin response', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('fixture is the additive 2.5.7 shape recorded from the reviewed plugin commit', () => {
    expect(recorded._provenance.plugin_commit).toMatch(/^[0-9a-f]{40}$/);
    const summary = recorded.mixed.summary as TranslationCoverageAnalysis['summary'] & { total_unknown: number };
    expect(Object.keys(summary).sort()).toEqual(
      ['coverage_percent', 'total_missing', 'total_outdated', 'total_posts', 'total_translated', 'total_unknown'],
    );
    expect(summary.total_outdated).toBe(0);
    const statuses = recorded.mixed.coverage_matrix.flatMap(r => r.translations.map(t => t.status as string));
    expect(new Set(statuses)).toEqual(new Set(['translated', 'missing', 'unknown']));
  });

  it('reports the per-post status the plugin sent, not unknown for every row', async () => {
    const text = await run(recorded.mixed);

    expect(matrixRow(text, 10)).toContain('| translated |');
    expect(matrixRow(text, 10)).toContain('de: translated (#20)');
    expect(matrixRow(text, 10)).toContain('fr: translated (#21)');
    expect(matrixRow(text, 11)).toContain('| missing |');
    expect(matrixRow(text, 11)).toContain('de: missing');
    expect(matrixRow(text, 12)).toContain('| unknown |');
  });

  it('keeps unknown cells out of the missing figure', async () => {
    const text = await run(recorded.mixed);

    expect(matrixRow(text, 12)).toContain('de: unknown');
    expect(matrixRow(text, 12)).not.toContain('missing');
    expect(text).toContain('- **Missing translations**: 2\n');
    expect(text).toContain('- **Unknown status**: 2 ');
    expect(text).toMatch(/Unknown status\*\*: 2 translations could not be determined/);
  });

  it('shows the plugin coverage figure over decided cells', async () => {
    const text = await run(recorded.mixed);
    expect(text).toContain('- **Coverage**: 50.0% of decided cells (2 unknown cells excluded)');
  });

  it('does not present outdated = 0 as a measured result', async () => {
    const text = await run(recorded.mixed);
    expect(text).not.toContain('**Outdated translations**: 0');
    expect(text).toContain('**Outdated translations**: not detected');
    expect(text).not.toMatch(/Recommendations[\s\S]*Outdated translations/);
  });

  it('does not report 0% coverage when every cell is unknown', async () => {
    const text = await run(recorded.unknown_only);
    expect(recorded.unknown_only.summary.coverage_percent).toBe(0);
    expect(text).not.toContain('0.0%');
    expect(text).toContain('- **Coverage**: not determinable (all 2 cells are unknown)');
    expect(text).not.toContain('Missing translations**: 2');
  });

  it('still renders a pre-2.5.7 response without total_unknown', async () => {
    const legacy = structuredClone(recorded.mixed);
    delete (legacy.summary as Partial<typeof legacy.summary & { total_unknown: number }>).total_unknown;
    legacy.coverage_matrix = legacy.coverage_matrix.slice(0, 2);
    const text = await run(legacy);
    expect(text).not.toContain('Unknown status');
    expect(text).toContain('- **Coverage**: 50.0%\n');
  });
});
