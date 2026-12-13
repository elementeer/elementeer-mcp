/**
 * C257-045: MD5 transition for expected_content_hash and the operator override hash.
 *
 * Measured on the joint gate (register B16, G10): the 64-character schema of C257-024
 * refused every 32-character MD5 value with -32602 against plugin 2.5.2, so an MCP
 * updated before the plugin could not publish with an expected hash. The schema now
 * accepts 32 or 64 lowercase hex characters and the plugin's own declaration
 * (content_hash_spec) decides at use time.
 *
 * Unlike content-hash-contract.test.ts, these tests go through a real McpServer and
 * Client, so the Zod input schemas are exercised (B16: direct handler calls bypass Zod).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { ElementeerClient } from '../client.js';
import { computePageContentHash, EditabilityGateStore } from '../editability-gate.js';
import { ContentHashSchema, registerEditabilityTools } from '../tools/editability.js';
import { registerPageTools } from '../tools/pages.js';

const ELEMENTS = [
  {
    id: 'c1',
    elType: 'container',
    settings: { content_width: 'boxed', flex_direction: 'column' },
    elements: [
      { id: 'w1', elType: 'widget', widgetType: 'heading', settings: { title: 'Hello / Grüße' }, elements: [] },
    ],
  },
];

/** Plugin with canonical form v1 (C257-013): sha256, 64 hex, content_hash_spec. */
const PLUGIN_V1 = {
  post_id: 4242,
  elementor_data: ELEMENTS,
  content_hash: '17641d55842e1da2c657829ef9f7d0bb880c955ab04530e7759b33252061dd01',
  content_hash_spec: { algorithm: 'sha256', length: 64, canonical_form: 'v1' },
};

/** Plugin 2.5.2 and older: md5(wp_json_encode(data)), no content_hash_spec. */
const PLUGIN_LEGACY_MD5 = {
  post_id: 4242,
  elementor_data: ELEMENTS,
  content_hash: '06ff34d4b66bbd9aa158e49dfd2f2367',
};

const MD5 = PLUGIN_LEGACY_MD5.content_hash;
const SHA = PLUGIN_V1.content_hash;

const override = (contentHash: string) => ({
  operator: 'ops@example.test',
  reason: 'c257-045 test',
  pageId: 4242,
  contentHash,
  scope: 'page-4242',
  createdAt: '2026-12-12T10:00:00Z',
});

type ToolResult = { isError?: boolean; content: Array<{ type: string; text: string }> };

describe('C257-045: MD5 transition (through the MCP protocol, Zod included)', () => {
  let mcpClient: Client;
  let server: McpServer;
  let wp: ElementeerClient;
  let store: EditabilityGateStore;
  let pageResponse: Record<string, unknown>;

  /** Returns the tool result; a protocol-level rejection (thrown McpError) is folded into the same shape. */
  const call = async (name: string, args: Record<string, unknown>): Promise<ToolResult & { protocolCode?: number }> => {
    try {
      return (await mcpClient.callTool({ name, arguments: args })) as ToolResult;
    } catch (err) {
      const e = err as { code?: number; message?: string };
      return { isError: true, protocolCode: e.code, content: [{ type: 'text', text: String(e.message) }] };
    }
  };
  const text = (r: ToolResult) => r.content.map((c) => c.text).join('\n');
  const body = (r: ToolResult) => JSON.parse(r.content[0]!.text);
  const isZodRefusal = (r: ToolResult & { protocolCode?: number }) =>
    r.protocolCode === -32602 || /-32602|Invalid arguments|Input validation error/i.test(text(r));

  beforeEach(async () => {
    pageResponse = { ...PLUGIN_V1 };
    wp = {
      getPageData: vi.fn(async () => pageResponse),
      publishPage: vi.fn(async () => ({ status: 'publish' })),
      updateSiteSettings: vi.fn(async () => ({})),
      updatePageData: vi.fn(async () => ({ ok: true })),
      supportsChangeQueue: () => false,
    } as unknown as ElementeerClient;
    store = new EditabilityGateStore();
    server = new McpServer({ name: 'c257-045-test', version: '0.0.0' });
    registerEditabilityTools(server, () => wp, store);
    registerPageTools(server, () => wp);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    mcpClient = new Client({ name: 'c257-045-client', version: '0.0.0' });
    await mcpClient.connect(clientTransport);
  });

  afterEach(async () => {
    await mcpClient.close();
    await server.close();
  });

  describe('AC1: schema accepts 32 or 64 lowercase hex, refuses everything else by name', () => {
    it('ContentHashSchema', () => {
      expect(ContentHashSchema.safeParse(SHA).success).toBe(true);
      expect(ContentHashSchema.safeParse(MD5).success).toBe(true);
      for (const bad of ['a'.repeat(31), 'a'.repeat(33), 'a'.repeat(40), 'a'.repeat(63), 'a'.repeat(65), '', MD5.toUpperCase(), SHA.toUpperCase(), 'g'.repeat(32)]) {
        const res = ContentHashSchema.safeParse(bad);
        expect(res.success, bad).toBe(false);
        expect(res.success ? '' : res.error.issues[0]!.message).toMatch(/^INVALID_CONTENT_HASH_FORMAT/);
      }
    });

    it.each([
      ['publish_page', (h: string) => ({ page_id: 4242, expected_content_hash: h })],
      ['set_homepage', (h: string) => ({ page_id: 4242, expected_content_hash: h })],
      ['evaluate_page_editability', (h: string) => ({ page_id: 4242, operator_override: override(h) })],
      ['update_page_data', (h: string) => ({ id: 4242, elementor_data: ELEMENTS, consent: true, operator_override: override(h) })],
    ])('%s: 32 hex passes the schema, 40 hex is refused with INVALID_CONTENT_HASH_FORMAT', async (tool, args) => {
      pageResponse = { ...PLUGIN_LEGACY_MD5 };
      const md5 = await call(tool, args(MD5));
      expect(isZodRefusal(md5), text(md5)).toBe(false);

      const bad = await call(tool, args('a'.repeat(40)));
      expect(bad.isError).toBe(true);
      expect(text(bad)).toMatch(/INVALID_CONTENT_HASH_FORMAT/);
    });
  });

  describe('AC2: the plugin declaration decides at use time', () => {
    it('plugin without content_hash_spec: publish_page and set_homepage use the 32-character hash with the warning', async () => {
      pageResponse = { ...PLUGIN_LEGACY_MD5 };
      const report = body(await call('evaluate_page_editability', { page_id: 4242 }));
      expect(report.contentHash).toBe(MD5);

      const pub = await call('publish_page', { page_id: 4242, expected_content_hash: MD5 });
      expect(pub.isError, text(pub)).toBeFalsy();
      expect(body(pub).contentHash).toBe(MD5);
      expect(body(pub).contentHashWarning.code).toBe('CONTENT_HASH_CONTRACT_MISMATCH');
      expect(wp.publishPage).toHaveBeenCalledTimes(1);

      const home = await call('set_homepage', { page_id: 4242, expected_content_hash: MD5 });
      expect(home.isError, text(home)).toBeFalsy();
      expect(body(home).contentHashWarning.code).toBe('CONTENT_HASH_CONTRACT_MISMATCH');

      // A wrong 32-character value is an ordinary stale hash, still naming the deviation.
      const stale = await call('publish_page', { page_id: 4242, expected_content_hash: 'b'.repeat(32) });
      expect(body(stale).code).toBe('EDITABILITY_GATE_STALE_HASH');
      expect(body(stale).reasons[0].code).toBe('CONTENT_HASH_CONTRACT_MISMATCH');
    });

    it('plugin without content_hash_spec: a matching 32-character override is valid, with the warning', async () => {
      pageResponse = { ...PLUGIN_LEGACY_MD5 };
      const report = body(await call('evaluate_page_editability', { page_id: 4242, operator_override: override(MD5) }));
      expect(report.override?.contentHash).toBe(MD5);
      const codes = report.typedReasons.map((r: { code: string }) => r.code);
      expect(codes).toContain('CONTENT_HASH_CONTRACT_MISMATCH');
      expect(codes).not.toContain('CONTENT_HASH_STALE_FORMAT');
      expect(codes).not.toContain('OVERRIDE_HASH_OR_PAGE_MISMATCH');
      expect(report.publishGateDecision).toBe('allow');
    });

    it('plugin with sha256 spec: a 32-character expected_content_hash is a named stale-format error, not -32602', async () => {
      await call('evaluate_page_editability', { page_id: 4242 });
      for (const tool of ['publish_page', 'set_homepage']) {
        const res = await call(tool, { page_id: 4242, expected_content_hash: MD5 });
        expect(isZodRefusal(res), text(res)).toBe(false);
        expect(res.isError).toBe(true);
        const b = body(res);
        expect(b.code).toBe('CONTENT_HASH_STALE_FORMAT');
        expect(b.message).toMatch(/Re-read the hash with get_page_data or evaluate_page_editability/);
        expect(b.contentHash).toBe(SHA);
      }
      expect(wp.publishPage).not.toHaveBeenCalled();
      expect(wp.updateSiteSettings).not.toHaveBeenCalled();
    });

    it('plugin with sha256 spec: a 32-character override is a named stale-format error', async () => {
      const report = body(await call('evaluate_page_editability', { page_id: 4242, operator_override: override(MD5) }));
      const reason = report.typedReasons.find((r: { code: string }) => r.code === 'CONTENT_HASH_STALE_FORMAT');
      expect(reason?.severity).toBe('error');
      expect(reason?.message).toMatch(/Re-read the hash/);
      expect(report.publishGateDecision).toBe('block');

      const write = await call('update_page_data', { id: 4242, elementor_data: ELEMENTS, consent: true, operator_override: override(MD5) });
      expect(isZodRefusal(write), text(write)).toBe(false);
      expect(write.isError).toBe(true);
      expect(body(write).code).toBe('CONTENT_HASH_STALE_FORMAT');
      expect(wp.updatePageData).not.toHaveBeenCalled();
    });

    it('64-character behaviour is unchanged', async () => {
      await call('evaluate_page_editability', { page_id: 4242 });
      const ok = await call('publish_page', { page_id: 4242, expected_content_hash: SHA });
      expect(ok.isError, text(ok)).toBeFalsy();
      expect(body(ok).contentHash).toBe(SHA);
      expect(body(ok).contentHashWarning).toBeUndefined();

      const stale = await call('publish_page', { page_id: 4242, expected_content_hash: 'c'.repeat(64) });
      expect(body(stale).code).toBe('EDITABILITY_GATE_STALE_HASH');

      const overrideOk = body(await call('evaluate_page_editability', { page_id: 4242, operator_override: override(SHA) }));
      expect(overrideOk.override?.contentHash).toBe(SHA);
      expect(overrideOk.publishGateDecision).toBe('allow');

      const wrongOverride = body(await call('evaluate_page_editability', { page_id: 4242, operator_override: override('d'.repeat(64)) }));
      expect(wrongOverride.typedReasons.map((r: { code: string }) => r.code)).toContain('OVERRIDE_HASH_OR_PAGE_MISMATCH');

      const write = await call('update_page_data', {
        id: 4242,
        elementor_data: ELEMENTS,
        consent: true,
        operator_override: override(computePageContentHash(4242, ELEMENTS)),
      });
      expect(write.isError, text(write)).toBeFalsy();
      expect(wp.updatePageData).toHaveBeenCalledTimes(1);
    });
  });
});
