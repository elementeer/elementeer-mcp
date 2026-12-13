/**
 * C257-043 / ELM-HASH-001: patch_composed_page and the composition manifest use
 * the plugin's page content_hash (decision D1), not the deprecated
 * computeContentHash (no post id).
 *
 * The read responses below are the plugin responses recorded for C257-024 (see
 * content-hash-contract.test.ts): PLUGIN_READ_SAMPLE is GET /pages/4242/data from
 * ElementorDocument::contentHash() (canonical form v1), PLUGIN_READ_LEGACY_MD5 is
 * the same page from a plugin before v1 (md5, no content_hash_spec).
 *
 * The fake client enforces the plugin's write guard: PATCH /pages/{id}/widgets/{wid}
 * is refused with 409 target_changed unless content_hash equals the hash the plugin
 * itself returns for the page, and it answers with new_hash.
 */
import { describe, expect, it, vi } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ElementeerClient } from '../client.js';
import { computeContentHash, computePageContentHash } from '../editability-gate.js';
import {
  applyGranularPatch,
  composeLibraryPage,
  LibraryComponentRegistry,
  type CompositionManifest,
  type ElementorElementNode,
} from '../library-composer.js';
import { registerLibraryCompositionTools } from '../tools/library-composition.js';

const SAMPLE_ELEMENTS = [
  {
    id: 'c1',
    elType: 'container',
    settings: { content_width: 'boxed', flex_direction: 'column' },
    elements: [
      {
        id: 'w1',
        elType: 'widget',
        widgetType: 'heading',
        settings: { title: 'Hello / Grüße' },
        elements: [],
      },
    ],
  },
];

const PLUGIN_READ_SAMPLE = {
  post_id: 4242,
  elementor_data: SAMPLE_ELEMENTS,
  content_hash: '17641d55842e1da2c657829ef9f7d0bb880c955ab04530e7759b33252061dd01',
  content_hash_spec: { algorithm: 'sha256', length: 64, canonical_form: 'v1' },
};

const PLUGIN_READ_LEGACY_MD5 = {
  post_id: 4242,
  elementor_data: SAMPLE_ELEMENTS,
  content_hash: '06ff34d4b66bbd9aa158e49dfd2f2367',
};

type PluginRead = { post_id: number; elementor_data: unknown[]; content_hash: string; content_hash_spec?: unknown };

class PluginConflictError extends Error {
  readonly status = 409;
  readonly code = 'target_changed';
}

/** Fake plugin: serves one recorded read response and enforces the hash guard on writes. */
function createPluginFake(recorded: PluginRead, nextHash: (elements: unknown[]) => string) {
  let page: PluginRead = JSON.parse(JSON.stringify(recorded));
  const patchCalls: Array<{ id: number; widgetId: string; content_hash: string; dry_run?: boolean }> = [];

  const client = {
    patchCalls,
    page: () => page,
    async getPageData({ id }: { id: number }) {
      if (id !== page.post_id) throw new Error(`Page ${id} not found`);
      return JSON.parse(JSON.stringify(page));
    },
    async patchWidget(
      id: number,
      widgetId: string,
      params: { settings: Record<string, unknown>; content_hash: string; dry_run?: boolean },
    ) {
      patchCalls.push({ id, widgetId, content_hash: params.content_hash, dry_run: params.dry_run });
      if (params.content_hash !== page.content_hash) {
        throw new PluginConflictError('The page was modified by another request. Reload and try again.');
      }
      const elements = JSON.parse(JSON.stringify(page.elementor_data)) as Array<Record<string, unknown>>;
      const apply = (nodes: Array<Record<string, unknown>>): boolean => {
        for (const node of nodes) {
          if (node.id === widgetId) {
            node.settings = { ...((node.settings as Record<string, unknown>) ?? {}), ...params.settings };
            return true;
          }
          if (Array.isArray(node.elements) && apply(node.elements as Array<Record<string, unknown>>)) return true;
        }
        return false;
      };
      apply(elements);
      page = { ...page, elementor_data: elements, content_hash: nextHash(elements) };
      return { post_id: id, widget_id: widgetId, path: '0.0', updated: true, new_hash: page.content_hash };
    },
  };
  return client;
}

function registerTools(client: unknown) {
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  const handlers = new Map<
    string,
    (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>
  >();
  vi.spyOn(server, 'tool').mockImplementation((...args: Parameters<typeof server.tool>) => {
    handlers.set(args[0] as string, args[args.length - 1] as never);
    return server as never;
  });
  registerLibraryCompositionTools(server, () => client as unknown as ElementeerClient, new LibraryComponentRegistry());
  return async (name: string, args: Record<string, unknown>) => {
    const h = handlers.get(name);
    if (!h) throw new Error(`Missing tool ${name}`);
    const res = await h(args);
    return { isError: res.isError, payload: JSON.parse(res.content[0]!.text) };
  };
}

const v1 = (elements: unknown[]) => computePageContentHash(4242, elements);

describe('C257-043: patch_composed_page sends the plugin content_hash', () => {
  it('a non-dry-run patch with the hash get_page_data returns is accepted and written', async () => {
    const plugin = createPluginFake(PLUGIN_READ_SAMPLE, v1);
    const call = registerTools(plugin);

    const res = await call('patch_composed_page', {
      page_id: 4242,
      target_element_id: 'w1',
      settings_patch: { title: 'Patched' },
      expected_page_content_hash: PLUGIN_READ_SAMPLE.content_hash,
      dry_run: false,
    });

    expect(res.isError).toBeUndefined();
    expect(res.payload.ok).toBe(true);
    expect(plugin.patchCalls).toEqual([
      { id: 4242, widgetId: 'w1', content_hash: PLUGIN_READ_SAMPLE.content_hash, dry_run: false },
    ]);
    expect(res.payload.previousPageContentHash).toBe(PLUGIN_READ_SAMPLE.content_hash);
    // The returned hash is the plugin's new_hash, so the next patch can chain on it.
    expect(res.payload.pageContentHash).toBe(plugin.page().content_hash);
    expect(res.payload.manifest.pageContentHash).toBe(plugin.page().content_hash);
    expect(res.payload.contentHashWarning).toBeUndefined();

    const second = await call('patch_composed_page', {
      page_id: 4242,
      target_element_id: 'w1',
      settings_patch: { title: 'Patched twice' },
      expected_page_content_hash: res.payload.pageContentHash,
    });
    expect(second.payload.ok).toBe(true);
    expect(plugin.patchCalls).toHaveLength(2);
  });

  it('a changed page is refused with the named stale-hash error before any write', async () => {
    const plugin = createPluginFake(PLUGIN_READ_SAMPLE, v1);
    const call = registerTools(plugin);
    const stale = computePageContentHash(4242, []);

    const res = await call('patch_composed_page', {
      page_id: 4242,
      target_element_id: 'w1',
      settings_patch: { title: 'Patched' },
      expected_page_content_hash: stale,
    });

    expect(res.isError).toBe(true);
    expect(res.payload.code).toBe('STALE_PAGE_CONTENT_HASH');
    expect(res.payload.details.currentPageContentHash).toBe(PLUGIN_READ_SAMPLE.content_hash);
    expect(plugin.patchCalls).toHaveLength(0);
  });

  it('the deprecated legacy hash is no longer accepted as the page hash', async () => {
    const plugin = createPluginFake(PLUGIN_READ_SAMPLE, v1);
    const call = registerTools(plugin);

    const res = await call('patch_composed_page', {
      page_id: 4242,
      target_element_id: 'w1',
      settings_patch: { title: 'Patched' },
      expected_page_content_hash: computeContentHash(SAMPLE_ELEMENTS),
    });

    expect(res.payload.code).toBe('STALE_PAGE_CONTENT_HASH');
    expect(plugin.patchCalls).toHaveLength(0);
  });

  it('old plugin (MD5, no content_hash_spec): patch works with the plugin value and names the deviation', async () => {
    const md5Next = () => 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const plugin = createPluginFake(PLUGIN_READ_LEGACY_MD5, md5Next);
    const call = registerTools(plugin);

    const res = await call('patch_composed_page', {
      page_id: 4242,
      target_element_id: 'w1',
      settings_patch: { title: 'Patched' },
      expected_page_content_hash: PLUGIN_READ_LEGACY_MD5.content_hash,
    });

    expect(res.isError).toBeUndefined();
    expect(res.payload.ok).toBe(true);
    expect(plugin.patchCalls[0]!.content_hash).toBe(PLUGIN_READ_LEGACY_MD5.content_hash);
    expect(res.payload.pageContentHash).toBe(md5Next());
    expect(res.payload.contentHashWarning.code).toBe('CONTENT_HASH_CONTRACT_MISMATCH');
    expect(res.payload.contentHashWarning.message).toContain('MD5');
  });

  it('dry run does not write and predicts canonical form v1 for the patched elements', async () => {
    const plugin = createPluginFake(PLUGIN_READ_SAMPLE, v1);
    const call = registerTools(plugin);

    const res = await call('patch_composed_page', {
      page_id: 4242,
      target_element_id: 'w1',
      settings_patch: { title: 'Patched' },
      expected_page_content_hash: PLUGIN_READ_SAMPLE.content_hash,
      dry_run: true,
    });

    expect(res.payload.ok).toBe(true);
    expect(plugin.patchCalls).toHaveLength(0);
    const patched = JSON.parse(JSON.stringify(SAMPLE_ELEMENTS));
    patched[0].elements[0].settings.title = 'Patched';
    expect(res.payload.pageContentHash).toBe(computePageContentHash(4242, patched));
  });
});

describe('C257-043: composition manifest carries the page content_hash (canonical form v1)', () => {
  it('composeLibraryPage and applyGranularPatch without a plugin read use canonical form v1 with the page id', async () => {
    const registry = new LibraryComponentRegistry();
    let nextId = 900;
    const client = {
      async listTemplates() {
        return { templates: [], total: 0 };
      },
      async getTemplateData() {
        return { elementor_data: [] };
      },
      async createTemplate() {
        nextId += 1;
        return { id: nextId };
      },
      async updateTemplateData(id: number) {
        return { id, updated: true as const };
      },
      async updateTemplate() {
        return {};
      },
    };
    const composed = await composeLibraryPage(
      client as never,
      {
        pageId: 4242,
        writeToPage: false,
        components: [
          {
            componentKey: 'c257/hash',
            componentVersion: '1.0.0',
            templateTitle: 'SECTION_C257_Hash_v1',
            templateType: 'container',
            slotKey: 'slot-0',
            elements: JSON.parse(JSON.stringify(SAMPLE_ELEMENTS)),
          },
        ],
      },
      registry,
    );

    expect(composed.pageContentHash).toBe(PLUGIN_READ_SAMPLE.content_hash);
    expect(composed.manifest.pageContentHash).toBe(PLUGIN_READ_SAMPLE.content_hash);

    const patched = await applyGranularPatch({
      pageId: 4242,
      elements: composed.composedElements as ElementorElementNode[],
      manifest: composed.manifest as CompositionManifest,
      patch: {
        targetElementId: 'w1',
        settingsPatch: { title: 'X' },
        expectedPageContentHash: composed.pageContentHash,
        dryRun: true,
      },
    });
    expect(patched.previousPageContentHash).toBe(PLUGIN_READ_SAMPLE.content_hash);
    expect(patched.pageContentHash).toBe(computePageContentHash(4242, patched.elements));
  });
});
