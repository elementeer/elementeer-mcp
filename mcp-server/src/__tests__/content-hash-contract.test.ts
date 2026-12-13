/**
 * C257-024 / ELM-RENDER-002, decision D1: one page content_hash, defined by the
 * plugin (SHA-256 over canonical form v1, 64 hex characters).
 *
 * The fixtures below are read responses (GET /pages/{id}/data) produced by the
 * plugin's ElementorDocument::contentHash() and contentHashSpec() on branch
 * c257/c257-013-sha256-content-hash (2a88788). `PLUGIN_READ_SAMPLE` carries the
 * same RECORDED_HASH as the plugin's tests/ContentHashTest.php. `PLUGIN_READ_LEGACY_MD5`
 * is what a plugin before canonical form v1 returns: md5(wp_json_encode(data)),
 * no content_hash_spec. Re-record all three when the canonical form is versioned.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ElementeerClient } from '../client.js';
import {
  assertPublishOrHomepageAllowed,
  computePageContentHash,
  CONTENT_HASH_SPEC_V1,
  contentHashContractViolations,
  EditabilityGateStore,
  evaluateAndRecordEditability,
  resolvePluginContentHash,
} from '../editability-gate.js';
import { ContentHashSchema, registerEditabilityTools } from '../tools/editability.js';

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

const PLUGIN_READ_STRESS = {
  post_id: 17,
  elementor_data: [
    {
      elType: 'container',
      id: 's1',
      settings: {
        z: 1,
        a: 0.5,
        m: true,
        b: null,
        html: '<a href="https://x.test/p?q=1&r=2">Ö € 😀</a>\nline\ttab "q" \\ back',
        arr: ['x', 'y'],
        nested: { B: '2', A: '1', _c: '3' },
      },
      elements: [],
    },
  ],
  content_hash: 'c9aee5caab5a80f7491e16ad22e7ce3d8ed88fe87402a59fa09b5474ccecce48',
  content_hash_spec: { algorithm: 'sha256', length: 64, canonical_form: 'v1' },
};

const PLUGIN_READ_LEGACY_MD5 = {
  post_id: 4242,
  elementor_data: SAMPLE_ELEMENTS,
  content_hash: '06ff34d4b66bbd9aa158e49dfd2f2367',
};

describe('C257-024: plugin content_hash contract (canonical form v1)', () => {
  it('recorded plugin responses satisfy the contract: 64 characters, sha256, canonical form v1', () => {
    expect(PLUGIN_READ_SAMPLE.content_hash).toHaveLength(64);
    expect(PLUGIN_READ_SAMPLE.content_hash_spec).toEqual(CONTENT_HASH_SPEC_V1);
    expect(contentHashContractViolations(PLUGIN_READ_SAMPLE)).toEqual([]);
    expect(contentHashContractViolations(PLUGIN_READ_STRESS)).toEqual([]);
  });

  it('cross-test: the MCP canonical form v1 returns the plugin value for the same page', () => {
    expect(computePageContentHash(PLUGIN_READ_SAMPLE.post_id, PLUGIN_READ_SAMPLE.elementor_data)).toBe(
      PLUGIN_READ_SAMPLE.content_hash,
    );
    expect(computePageContentHash(PLUGIN_READ_STRESS.post_id, PLUGIN_READ_STRESS.elementor_data)).toBe(
      PLUGIN_READ_STRESS.content_hash,
    );
  });

  it('fails on a length mismatch', () => {
    const truncated = { ...PLUGIN_READ_SAMPLE, content_hash: PLUGIN_READ_SAMPLE.content_hash.slice(0, 63) };
    expect(contentHashContractViolations(truncated)).toContain('length');
  });

  it('fails on an algorithm mismatch (legacy MD5 plugin, or a spec naming another algorithm)', () => {
    const legacy = contentHashContractViolations(PLUGIN_READ_LEGACY_MD5);
    expect(legacy).toEqual(expect.arrayContaining(['length', 'algorithm', 'canonical_form']));

    const otherAlgorithm = {
      ...PLUGIN_READ_SAMPLE,
      content_hash_spec: { algorithm: 'sha512', length: 64, canonical_form: 'v1' },
    };
    expect(contentHashContractViolations(otherAlgorithm)).toContain('algorithm');
  });

  it('fails when the canonical form differs (another page id or other elements)', () => {
    expect(contentHashContractViolations({ ...PLUGIN_READ_SAMPLE, post_id: 4243 })).toContain('canonical_form');
    expect(
      contentHashContractViolations({ ...PLUGIN_READ_SAMPLE, content_hash_spec: { ...CONTENT_HASH_SPEC_V1, canonical_form: 'v2' } }),
    ).toContain('canonical_form');
  });

  it('takes the plugin value unchanged and does not compute a second one (D1)', () => {
    const resolved = resolvePluginContentHash(4242, PLUGIN_READ_SAMPLE);
    expect(resolved).toEqual({ contentHash: PLUGIN_READ_SAMPLE.content_hash, source: 'plugin' });

    // Even a value the MCP would not derive is passed through: the plugin owns the definition.
    const foreign = 'a'.repeat(64);
    expect(resolvePluginContentHash(4242, { ...PLUGIN_READ_SAMPLE, content_hash: foreign }).contentHash).toBe(foreign);
  });

  it('names the deviation of an older MD5 plugin instead of failing', () => {
    const resolved = resolvePluginContentHash(4242, PLUGIN_READ_LEGACY_MD5);
    expect(resolved.contentHash).toBe(PLUGIN_READ_LEGACY_MD5.content_hash);
    expect(resolved.source).toBe('plugin');
    expect(resolved.mismatch?.code).toBe('CONTENT_HASH_CONTRACT_MISMATCH');
    expect(resolved.mismatch?.severity).toBe('warning');
    expect(resolved.mismatch?.message).toMatch(/32 characters/);
    expect(resolved.mismatch?.message).toMatch(/no content_hash_spec/);
    expect(resolved.mismatch?.message).toMatch(/MD5/);
  });

  it('the schema accepts the plugin hash and (since C257-045) the MD5 form; the plugin decides at use time', () => {
    expect(ContentHashSchema.safeParse(PLUGIN_READ_SAMPLE.content_hash).success).toBe(true);
    expect(ContentHashSchema.safeParse(PLUGIN_READ_LEGACY_MD5.content_hash).success).toBe(true);
    expect(ContentHashSchema.safeParse(PLUGIN_READ_SAMPLE.content_hash.toUpperCase()).success).toBe(false);
  });
});

describe('C257-024: editability gate uses the plugin content_hash', () => {
  type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;
  let handlers: Map<string, Handler>;
  let client: ElementeerClient;
  let store: EditabilityGateStore;
  let pageResponse: Record<string, unknown>;

  const call = async (name: string, args: Record<string, unknown>) => {
    const h = handlers.get(name);
    if (!h) throw new Error(`tool ${name} not registered`);
    return h(args);
  };

  beforeEach(() => {
    handlers = new Map();
    const server = {
      tool: (name: string, _d: string, _s: unknown, handler: Handler) => {
        handlers.set(name, handler);
      },
    } as unknown as McpServer;
    pageResponse = { ...PLUGIN_READ_SAMPLE };
    client = {
      getPageData: vi.fn(async () => pageResponse),
      publishPage: vi.fn(async () => ({ status: 'publish' })),
      updateSiteSettings: vi.fn(async () => ({})),
    } as unknown as ElementeerClient;
    store = new EditabilityGateStore();
    registerEditabilityTools(server, () => client, store);
  });

  it('evaluate_page_editability reports the plugin hash and publish_page accepts it as expected_content_hash', async () => {
    const evalRes = await call('evaluate_page_editability', { page_id: 4242, mode: 'native-elementor', environment: 'production' });
    const report = JSON.parse(evalRes.content[0]!.text);
    expect(report.contentHash).toBe(PLUGIN_READ_SAMPLE.content_hash);
    expect(report.contentHashSource).toBe('plugin');
    expect(report.typedReasons.some((r: { code: string }) => r.code === 'CONTENT_HASH_CONTRACT_MISMATCH')).toBe(false);

    const pub = await call('publish_page', { page_id: 4242, expected_content_hash: PLUGIN_READ_SAMPLE.content_hash });
    expect(pub.isError).toBeUndefined();
    expect(JSON.parse(pub.content[0]!.text).contentHash).toBe(PLUGIN_READ_SAMPLE.content_hash);
  });

  it('a report over caller-supplied elements binds to the same value the plugin returns for that page', async () => {
    const report = evaluateAndRecordEditability({ pageId: 4242, elements: SAMPLE_ELEMENTS }, store);
    expect(report.contentHashSource).toBe('mcp-canonical-v1');
    expect(report.contentHash).toBe(PLUGIN_READ_SAMPLE.content_hash);

    const ok = await assertPublishOrHomepageAllowed({ client, pageId: 4242, store });
    expect(ok.contentHash).toBe(PLUGIN_READ_SAMPLE.content_hash);
    expect(ok.contentHashMismatch).toBeUndefined();
  });

  it('older MD5 plugin: no crash, the gate works on the returned value and names the deviation', async () => {
    pageResponse = { ...PLUGIN_READ_LEGACY_MD5 };

    const evalRes = await call('evaluate_page_editability', { page_id: 4242 });
    expect(evalRes.isError).toBeUndefined();
    const report = JSON.parse(evalRes.content[0]!.text);
    expect(report.contentHash).toBe(PLUGIN_READ_LEGACY_MD5.content_hash);
    const warning = report.typedReasons.find((r: { code: string }) => r.code === 'CONTENT_HASH_CONTRACT_MISMATCH');
    expect(warning?.severity).toBe('warning');
    expect(report.publishGateDecision).toBe('allow');

    const pub = await call('publish_page', { page_id: 4242 });
    expect(pub.isError).toBeUndefined();
    const pubBody = JSON.parse(pub.content[0]!.text);
    expect(pubBody.contentHash).toBe(PLUGIN_READ_LEGACY_MD5.content_hash);
    expect(pubBody.contentHashWarning.code).toBe('CONTENT_HASH_CONTRACT_MISMATCH');

    const home = await call('set_homepage', { page_id: 4242 });
    expect(home.isError).toBeUndefined();
    expect(JSON.parse(home.content[0]!.text).contentHashWarning.code).toBe('CONTENT_HASH_CONTRACT_MISMATCH');
  });

  it('older MD5 plugin: a stale-hash refusal names the deviation', async () => {
    evaluateAndRecordEditability({ pageId: 4242, elements: SAMPLE_ELEMENTS }, store);
    pageResponse = { ...PLUGIN_READ_LEGACY_MD5 };

    await expect(assertPublishOrHomepageAllowed({ client, pageId: 4242, store })).rejects.toMatchObject({
      code: 'EDITABILITY_GATE_STALE_HASH',
      message: expect.stringMatching(/CONTENT_HASH|32 characters/),
    });
  });
});
