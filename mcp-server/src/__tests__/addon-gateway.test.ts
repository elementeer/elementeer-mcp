import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  ElementeerApiError,
  ElementeerClient,
  type QueuedChange,
  type SiteInfo,
} from '../client.js';
import { parseAddonsDetailedResponse } from '../addons-parser.js';
import { computeToolsListFootprint, type ListedMcpTool } from '../tools-list-footprint.js';
import * as toolsIndex from '../tools/index.js';
import { registerChangeQueueTools } from '../tools/change-queue.js';

interface AddonDescriptorFixture {
  responses: {
    empty: unknown;
    legacy_without_tools: unknown;
    themecanal_ten_tools: unknown;
    out_of_scope_routes: unknown;
  };
}

const fixture = JSON.parse(
  readFileSync(fileURLToPath(new URL('./fixtures/addon-descriptors.json', import.meta.url)), 'utf8'),
) as AddonDescriptorFixture;

interface AddonGatewayModule {
  ADDON_GATEWAY_SCOPE: string;
  ADDON_L3_ENV_FLAG: string;
  ADDON_L3_CONFIG_KEY: string;
  validateAddonRoute: (
    slug: string,
    route: string,
  ) =>
    | { ok: true; relativePath: string }
    | { ok: false; code: 'addon_gateway_route_out_of_scope'; message: string };
  resolveAddonRoute: (
    slug: string,
    routeTemplate: string,
    args: Record<string, unknown>,
  ) =>
    | {
        ok: true;
        route: string;
        relativePath: string;
        remainingArgs: Record<string, unknown>;
        consumedParams: string[];
      }
    | {
        ok: false;
        code:
          | 'addon_gateway_route_out_of_scope'
          | 'addon_gateway_missing_route_param'
          | 'addon_gateway_invalid_route_param';
        message: string;
      };
  deriveAddonToolAnnotations: (descriptor: {
    risk_level: 'L1' | 'L2' | 'L3';
    read_only: boolean;
  }) => {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
  isAddonL3Enabled: (siteId?: string, env?: NodeJS.ProcessEnv) => boolean;
  hasAddonGatewayScope: (capabilities: readonly string[] | undefined) => boolean;
  executeApprovedAddonGatewayChange: (
    client: ElementeerClient,
    params: Record<string, unknown>,
  ) => Promise<unknown>;
  registerAddonGatewayTools: (
    server: McpServer,
    getClient: (siteId?: string) => ElementeerClient,
  ) => void;
}

async function importAddonGatewayModule(): Promise<AddonGatewayModule> {
  // Dynamic path prevents Vite static transform failure during red-proof runs
  // before src/tools/addon-gateway.ts exists.
  const modulePath = '../tools/addon-gateway.js';
  return (await import(modulePath)) as AddonGatewayModule;
}

type ToolHandler = (
  args: Record<string, unknown>,
) => Promise<{ content: Array<{ type: string; text: string }>; isError?: boolean }>;

function collectHandlers(
  register: (server: McpServer, getClient: (siteId?: string) => ElementeerClient) => void,
  client: ElementeerClient,
  getClientSpy?: (siteId?: string) => ElementeerClient,
): Map<string, ToolHandler> {
  const server = new McpServer({ name: 'gw005-test', version: '0.0.0-test' });
  const handlers = new Map<string, ToolHandler>();
  const registerFn = (name: string, ...rest: unknown[]) => {
    handlers.set(name, rest[rest.length - 1] as ToolHandler);
    return server;
  };
  vi.spyOn(server, 'tool').mockImplementation(registerFn as never);
  if (typeof server.registerTool === 'function') {
    vi.spyOn(server, 'registerTool').mockImplementation(
      ((name: string, _config: unknown, cb: ToolHandler) => {
        handlers.set(name, cb);
        return server;
      }) as never,
    );
  }
  register(server, getClientSpy ?? (() => client));
  return handlers;
}

async function listToolsInMemory(server: McpServer): Promise<ListedMcpTool[]> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'gw005-footprint-client', version: '1.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  try {
    const tools: ListedMcpTool[] = [];
    let cursor: string | undefined;
    do {
      const response = await client.listTools(cursor ? { cursor } : undefined);
      tools.push(...response.tools);
      cursor = response.nextCursor;
    } while (cursor);
    return tools;
  } finally {
    await Promise.allSettled([client.close(), server.close()]);
  }
}

function makeSiteInfo(capabilities: string[] = ['addon-gateway:invoke']): SiteInfo {
  return {
    name: 'Test WordPress Site',
    url: 'https://example.com',
    wp_version: '6.6.0',
    elementor_version: '3.24.0',
    elementor_pro: true,
    activation_mode: 'standalone-pro',
    template_count: 5,
    capabilities,
  };
}

function makeMockClient(options: {
  detailedResponse?: unknown;
  capabilities?: string[];
  supportsQueue?: boolean;
} = {}): {
  client: ElementeerClient;
  invokeAddonRoute: ReturnType<typeof vi.fn>;
  createChange: ReturnType<typeof vi.fn>;
  getChange: ReturnType<typeof vi.fn>;
  updateChangeStatus: ReturnType<typeof vi.fn>;
  getSiteInfo: ReturnType<typeof vi.fn>;
  listActiveAddonsDetailed: ReturnType<typeof vi.fn>;
} {
  const queueStore = new Map<string, QueuedChange>();
  let nextId = 1;

  const listActiveAddonsDetailed = vi.fn(async () =>
    parseAddonsDetailedResponse(
      options.detailedResponse ?? fixture.responses.themecanal_ten_tools,
    ),
  );
  const getSiteInfo = vi.fn(async () =>
    makeSiteInfo(options.capabilities ?? ['addon-gateway:invoke']),
  );
  const invokeAddonRoute = vi.fn(async (input: { method: string; route: string; params?: unknown; data?: unknown }) => ({
    ok: true,
    echoed: input,
  }));
  const createChange = vi.fn(
    async (input: {
      operation: string;
      params: Record<string, unknown>;
      note?: string;
    }): Promise<QueuedChange> => {
      const id = `chg_gw_${nextId++}`;
      const record: QueuedChange = {
        id,
        created_at: '2026-12-14T10:00:00+00:00',
        status: 'pending',
        operation: input.operation,
        params: input.params,
        note: input.note ?? null,
        before_state: null,
        reviewed_at: null,
        review_note: null,
        applied_at: null,
      };
      queueStore.set(id, record);
      return { ...record };
    },
  );
  const getChange = vi.fn(async (id: string): Promise<QueuedChange> => {
    const found = queueStore.get(id);
    if (!found) {
      throw new ElementeerApiError('not_found', `Change ${id} not found`, 404);
    }
    return { ...found };
  });
  const updateChangeStatus = vi.fn(
    async (id: string, status: 'approved' | 'rejected' | 'applied', note?: string): Promise<QueuedChange> => {
      const found = queueStore.get(id);
      if (!found) {
        throw new ElementeerApiError('not_found', `Change ${id} not found`, 404);
      }
      found.status = status;
      if (note !== undefined) found.review_note = note;
      if (status === 'approved' || status === 'rejected') {
        found.reviewed_at = '2026-12-14T10:01:00+00:00';
      }
      if (status === 'applied') {
        found.applied_at = '2026-12-14T10:02:00+00:00';
      }
      return { ...found };
    },
  );

  const client = {
    listActiveAddonsDetailed,
    getSiteInfo,
    invokeAddonRoute,
    supportsChangeQueue: vi.fn(() => options.supportsQueue ?? true),
    preflightRoute: vi.fn((operation: string) => ({
      route: operation,
      method: 'GET',
      available: true,
    })),
    createChange,
    getChange,
    updateChangeStatus,
  } as unknown as ElementeerClient;

  return {
    client,
    invokeAddonRoute,
    createChange,
    getChange,
    updateChangeStatus,
    getSiteInfo,
    listActiveAddonsDetailed,
  };
}

const tempDirs: string[] = [];
const originalEnvL3 = process.env['ELEMENTEER_ALLOW_ADDON_L3'];
const originalConfigPath = process.env['ELEMENTEER_CONFIG_PATH'];

afterEach(() => {
  if (originalEnvL3 === undefined) {
    delete process.env['ELEMENTEER_ALLOW_ADDON_L3'];
  } else {
    process.env['ELEMENTEER_ALLOW_ADDON_L3'] = originalEnvL3;
  }

  if (originalConfigPath === undefined) {
    delete process.env['ELEMENTEER_CONFIG_PATH'];
  } else {
    process.env['ELEMENTEER_CONFIG_PATH'] = originalConfigPath;
  }

  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  vi.restoreAllMocks();
});

function writeTempConfig(config: unknown): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw005-config-'));
  tempDirs.push(dir);
  const configPath = path.join(dir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  return configPath;
}

describe('GW-005: Constant-size addon gateway', () => {
  it('GW-000 footprint stays byte-identical with 0 vs 10 addon descriptors', async () => {
    const mod = await importAddonGatewayModule();

    // Verify full registered server footprint via tools/index.ts
    const serverZero = new McpServer({ name: 'elementeer-mcp', version: '0.0.0-test' });
    const mockZero = makeMockClient({ detailedResponse: fixture.responses.empty });
    toolsIndex.registerAllTools(serverZero, () => mockZero.client);
    const listedZero = await listToolsInMemory(serverZero);

    const serverTen = new McpServer({ name: 'elementeer-mcp', version: '0.0.0-test' });
    const mockTen = makeMockClient({ detailedResponse: fixture.responses.themecanal_ten_tools });
    toolsIndex.registerAllTools(serverTen, () => mockTen.client);
    const listedTen = await listToolsInMemory(serverTen);

    const footprintZero = computeToolsListFootprint(listedZero, {
      surface: 'flat+gw005',
      pages: 1,
      serverCommand: 'in-memory',
      serverArgs: [],
    });
    const footprintTen = computeToolsListFootprint(listedTen, {
      surface: 'flat+gw005',
      pages: 1,
      serverCommand: 'in-memory',
      serverArgs: [],
    });

    expect(footprintZero.toolCount).toBe(287);
    expect(footprintTen.toolCount).toBe(footprintZero.toolCount);
    expect(footprintTen.jsonChars).toBe(footprintZero.jsonChars);
    expect(footprintTen.estimatedTokens).toBe(footprintZero.estimatedTokens);
    expect(footprintTen.annotatedToolCount).toBe(287);

    // Also confirm the gateway registrar itself registers exactly 2 constant-size annotated tools
    const gatewayZero = new McpServer({ name: 'gw-only', version: '0.0.0-test' });
    mod.registerAddonGatewayTools(gatewayZero, () => mockZero.client);
    const gatewayZeroTools = await listToolsInMemory(gatewayZero);

    const gatewayTen = new McpServer({ name: 'gw-only', version: '0.0.0-test' });
    mod.registerAddonGatewayTools(gatewayTen, () => mockTen.client);
    const gatewayTenTools = await listToolsInMemory(gatewayTen);

    expect(gatewayZeroTools.map((t) => t.name)).toEqual([
      'discover_addon_tools',
      'invoke_addon_tool',
    ]);
    expect(gatewayTenTools).toEqual(gatewayZeroTools);

    const gwFootprintZero = computeToolsListFootprint(gatewayZeroTools, {
      surface: 'gateway-only',
      pages: 1,
      serverCommand: 'in-memory',
      serverArgs: [],
    });
    const gwFootprintTen = computeToolsListFootprint(gatewayTenTools, {
      surface: 'gateway-only',
      pages: 1,
      serverCommand: 'in-memory',
      serverArgs: [],
    });

    expect(gwFootprintZero.toolCount).toBe(2);
    expect(gwFootprintTen.toolCount).toBe(2);
    expect(gwFootprintTen.jsonChars).toBe(gwFootprintZero.jsonChars);
    expect(gwFootprintTen.estimatedTokens).toBe(gwFootprintZero.estimatedTokens);
    expect(gwFootprintZero.annotatedToolCount).toBe(2);
  });

  it('parses additive tools[] descriptors and preserves backwards compatibility when omitted', async () => {
    await importAddonGatewayModule();

    expect(parseAddonsDetailedResponse(fixture.responses.empty)).toEqual([]);

    const legacy = parseAddonsDetailedResponse(fixture.responses.legacy_without_tools);
    expect(legacy).toHaveLength(1);
    expect(legacy[0]!.plugin_slug).toBe('themecanal');
    expect(legacy[0]!.tools).toEqual([]);

    const ten = parseAddonsDetailedResponse(fixture.responses.themecanal_ten_tools);
    expect(ten).toHaveLength(1);
    expect(ten[0]!.tools).toHaveLength(10);
    expect(ten[0]!.tools[5]).toMatchObject({
      name: 'update_theme',
      method: 'POST',
      route: '/wp-json/elementeer/v1/themecanal/themes/{slug}/update',
      risk_level: 'L2',
      read_only: false,
    });
  });

  it('discover_addon_tools lists descriptors with annotations and risk_level, filters by addon, and handles legacy plugins', async () => {
    const mod = await importAddonGatewayModule();

    const mock = makeMockClient({ detailedResponse: fixture.responses.themecanal_ten_tools });
    const handlers = collectHandlers(mod.registerAddonGatewayTools, mock.client);
    const discover = handlers.get('discover_addon_tools')!;

    const res = await discover({});
    expect(res.isError).toBeFalsy();
    const parsed = JSON.parse(res.content[0]!.text) as {
      total_tools: number;
      tools: Array<Record<string, unknown>>;
    };
    expect(parsed.total_tools).toBe(10);
    expect(parsed.tools).toHaveLength(10);

    const statusTool = parsed.tools.find((t) => t['name'] === 'get_status');
    expect(statusTool).toMatchObject({
      addon: 'themecanal',
      name: 'get_status',
      method: 'GET',
      route: '/wp-json/elementeer/v1/themecanal/status',
      risk_level: 'L1',
      read_only: true,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    });
    expect(statusTool?.['input_schema']).toBeUndefined();

    const checkTool = parsed.tools.find((t) => t['name'] === 'check_updates');
    expect(checkTool?.['annotations']).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });
    expect(checkTool?.['input_schema']).toBeDefined();

    const updateTool = parsed.tools.find((t) => t['name'] === 'update_theme');
    expect(updateTool?.['annotations']).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    });

    const deleteTool = parsed.tools.find((t) => t['name'] === 'delete_backup');
    expect(deleteTool?.['annotations']).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });

    // Addon filter matching and non-matching
    const filteredMatch = JSON.parse((await discover({ addon: 'themecanal' })).content[0]!.text) as {
      total_tools: number;
    };
    expect(filteredMatch.total_tools).toBe(10);

    const filteredEmpty = JSON.parse((await discover({ addon: 'other-addon' })).content[0]!.text) as {
      total_tools: number;
      tools: unknown[];
    };
    expect(filteredEmpty.total_tools).toBe(0);
    expect(filteredEmpty.tools).toEqual([]);

    // Older plugin omitting tools[]
    const legacyMock = makeMockClient({ detailedResponse: fixture.responses.legacy_without_tools });
    const legacyHandlers = collectHandlers(mod.registerAddonGatewayTools, legacyMock.client);
    const legacyRes = await legacyHandlers.get('discover_addon_tools')!({});
    expect(legacyRes.isError).toBeFalsy();
    const legacyParsed = JSON.parse(legacyRes.content[0]!.text) as {
      total_tools: number;
      tools: unknown[];
    };
    expect(legacyParsed.total_tools).toBe(0);
    expect(legacyParsed.tools).toEqual([]);
  });

  it('invoke_addon_tool executes L1 directly via ElementeerClient and preserves annotations + risk_level', async () => {
    const mod = await importAddonGatewayModule();
    const mock = makeMockClient({ detailedResponse: fixture.responses.themecanal_ten_tools });
    const handlers = collectHandlers(mod.registerAddonGatewayTools, mock.client);
    const invoke = handlers.get('invoke_addon_tool')!;

    // Read-only L1 GET with route placeholder + query param
    const readRes = await invoke({
      addon: 'themecanal',
      tool: 'get_theme_details',
      arguments: { slug: 'astra', include_changelog: true },
    });
    expect(readRes.isError).toBeFalsy();
    const readBody = JSON.parse(readRes.content[0]!.text) as Record<string, unknown>;
    expect(readBody).toMatchObject({
      status: 'executed',
      addon: 'themecanal',
      tool: 'get_theme_details',
      method: 'GET',
      route: '/wp-json/elementeer/v1/themecanal/themes/astra',
      risk_level: 'L1',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    });
    expect(mock.invokeAddonRoute).toHaveBeenCalledWith({
      method: 'GET',
      route: '/wp-json/elementeer/v1/themecanal/themes/astra',
      params: { include_changelog: true },
    });
    expect(mock.createChange).not.toHaveBeenCalled();

    // Write L1 POST
    const writeRes = await invoke({
      addon: 'themecanal',
      tool: 'check_updates',
      arguments: { force: true },
    });
    expect(writeRes.isError).toBeFalsy();
    const writeBody = JSON.parse(writeRes.content[0]!.text) as Record<string, unknown>;
    expect(writeBody).toMatchObject({
      status: 'executed',
      risk_level: 'L1',
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    });
    expect(mock.invokeAddonRoute).toHaveBeenLastCalledWith({
      method: 'POST',
      route: '/wp-json/elementeer/v1/themecanal/updates/check',
      data: { force: true },
    });
    expect(mock.createChange).not.toHaveBeenCalled();
  });

  it('invoke_addon_tool never executes L2 directly, queues via createChange, and completes through review_change + apply_change', async () => {
    const mod = await importAddonGatewayModule();
    const mock = makeMockClient({ detailedResponse: fixture.responses.themecanal_ten_tools });
    const gwHandlers = collectHandlers(mod.registerAddonGatewayTools, mock.client);
    const cqHandlers = collectHandlers(registerChangeQueueTools, mock.client);

    const invoke = gwHandlers.get('invoke_addon_tool')!;
    const review = cqHandlers.get('review_change')!;
    const apply = cqHandlers.get('apply_change')!;

    const queuedRes = await invoke({
      addon: 'themecanal',
      tool: 'update_theme',
      arguments: { slug: 'astra', version: '4.8.0', create_backup: true },
      note: 'Apply security patch for Astra theme',
    });

    expect(queuedRes.isError).toBeFalsy();
    expect(mock.invokeAddonRoute).not.toHaveBeenCalled();
    expect(mock.createChange).toHaveBeenCalledOnce();

    const queuedBody = JSON.parse(queuedRes.content[0]!.text) as {
      status: string;
      change_id: string;
      addon: string;
      tool: string;
      method: string;
      route: string;
      risk_level: string;
      annotations: Record<string, boolean>;
      next_steps: string[];
    };

    expect(queuedBody).toMatchObject({
      status: 'queued',
      addon: 'themecanal',
      tool: 'update_theme',
      method: 'POST',
      route: '/wp-json/elementeer/v1/themecanal/themes/astra/update',
      risk_level: 'L2',
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      next_steps: ['review_change', 'apply_change'],
    });
    expect(queuedBody.change_id).toMatch(/^chg_gw_/);

    // Approve and apply via standard change queue tools
    await review({
      change_id: queuedBody.change_id,
      action: 'approve',
      reason: 'Reviewed by site owner',
    });
    expect(mock.invokeAddonRoute).not.toHaveBeenCalled();

    const appliedRes = await apply({ change_id: queuedBody.change_id });
    expect(appliedRes.content[0]!.text).toContain('Change applied');
    expect(mock.invokeAddonRoute).toHaveBeenCalledOnce();
    expect(mock.invokeAddonRoute).toHaveBeenCalledWith({
      method: 'POST',
      route: '/wp-json/elementeer/v1/themecanal/themes/astra/update',
      data: { version: '4.8.0', create_backup: true },
    });
  });

  it('fails closed for L2 when supportsChangeQueue() is false', async () => {
    const mod = await importAddonGatewayModule();
    const mock = makeMockClient({
      detailedResponse: fixture.responses.themecanal_ten_tools,
      supportsQueue: false,
    });
    const handlers = collectHandlers(mod.registerAddonGatewayTools, mock.client);
    const invoke = handlers.get('invoke_addon_tool')!;

    const res = await invoke({
      addon: 'themecanal',
      tool: 'update_theme',
      arguments: { slug: 'astra' },
    });
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain('addon_gateway_change_queue_unavailable');
    expect(mock.invokeAddonRoute).not.toHaveBeenCalled();
    expect(mock.createChange).not.toHaveBeenCalled();
  });

  it('refuses L3 by default and queues L3 via change queue when owner flag is enabled via env or site config', async () => {
    const mod = await importAddonGatewayModule();

    // Ensure no accidental env or config flag enables L3 by default
    delete process.env['ELEMENTEER_ALLOW_ADDON_L3'];
    process.env['ELEMENTEER_CONFIG_PATH'] = writeTempConfig({
      sites: [
        {
          id: 'default-site',
          name: 'Default Site',
          url: 'https://example.com',
          apiKey: 'ek_default',
          default: true,
        },
        {
          id: 'l3-enabled-site',
          name: 'L3 Enabled Site',
          url: 'https://l3.example.com',
          apiKey: 'ek_l3',
          allowAddonL3: true,
        },
      ],
    });

    expect(mod.ADDON_L3_ENV_FLAG).toBe('ELEMENTEER_ALLOW_ADDON_L3');
    expect(mod.ADDON_L3_CONFIG_KEY).toBe('allowAddonL3');
    expect(mod.isAddonL3Enabled('default-site', {})).toBe(false);
    expect(mod.isAddonL3Enabled('l3-enabled-site', {})).toBe(true);
    expect(mod.isAddonL3Enabled('missing-site', {})).toBe(false);

    const mock = makeMockClient({ detailedResponse: fixture.responses.themecanal_ten_tools });
    const gwHandlers = collectHandlers(mod.registerAddonGatewayTools, mock.client);
    const cqHandlers = collectHandlers(registerChangeQueueTools, mock.client);
    const invoke = gwHandlers.get('invoke_addon_tool')!;

    // Default (flag unset): L3 MUST be refused
    const refused = await invoke({
      addon: 'themecanal',
      tool: 'delete_backup',
      arguments: { backup_id: 'bak_001' },
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain('addon_gateway_l3_disabled');
    expect(refused.content[0]!.text).toContain('ELEMENTEER_ALLOW_ADDON_L3');
    expect(refused.content[0]!.text).toContain('allowAddonL3');
    expect(mock.createChange).not.toHaveBeenCalled();
    expect(mock.invokeAddonRoute).not.toHaveBeenCalled();

    // Enabled via site config allowAddonL3: true -> goes through change queue (never direct)
    const viaSiteConfig = await invoke({
      addon: 'themecanal',
      tool: 'delete_backup',
      arguments: { backup_id: 'bak_001' },
      site_id: 'l3-enabled-site',
    });
    expect(viaSiteConfig.isError).toBeFalsy();
    const siteQueued = JSON.parse(viaSiteConfig.content[0]!.text) as {
      status: string;
      change_id: string;
      risk_level: string;
    };
    expect(siteQueued.status).toBe('queued');
    expect(siteQueued.risk_level).toBe('L3');
    expect(mock.invokeAddonRoute).not.toHaveBeenCalled();

    // Enabled via env ELEMENTEER_ALLOW_ADDON_L3=true -> goes through change queue & completes via review/apply
    process.env['ELEMENTEER_ALLOW_ADDON_L3'] = 'true';
    expect(mod.isAddonL3Enabled('default-site')).toBe(true);

    const viaEnv = await invoke({
      addon: 'themecanal',
      tool: 'reset_license',
      arguments: {},
      site_id: 'default-site',
    });
    expect(viaEnv.isError).toBeFalsy();
    const envQueued = JSON.parse(viaEnv.content[0]!.text) as {
      status: string;
      change_id: string;
      risk_level: string;
      annotations: Record<string, boolean>;
    };
    expect(envQueued.status).toBe('queued');
    expect(envQueued.risk_level).toBe('L3');
    expect(envQueued.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(mock.invokeAddonRoute).not.toHaveBeenCalled();

    await cqHandlers.get('review_change')!({
      change_id: envQueued.change_id,
      action: 'approve',
    });
    const applied = await cqHandlers.get('apply_change')!({
      change_id: envQueued.change_id,
    });
    expect(applied.content[0]!.text).toContain('Change applied');
    expect(mock.invokeAddonRoute).toHaveBeenCalledWith({
      method: 'DELETE',
      route: '/wp-json/elementeer/v1/themecanal/license',
    });
  });

  it('refuses out-of-scope routes, traversal, smuggling, invalid params, and unknown addons/tools before downstream HTTP calls', async () => {
    const mod = await importAddonGatewayModule();

    // Out-of-scope routes from recorded adversarial fixture
    const rogueMock = makeMockClient({ detailedResponse: fixture.responses.out_of_scope_routes });
    const rogueHandlers = collectHandlers(mod.registerAddonGatewayTools, rogueMock.client);
    const rogueInvoke = rogueHandlers.get('invoke_addon_tool')!;

    for (const badTool of [
      'steal_other_addon',
      'prefix_confusion',
      'path_traversal',
      'wp_core_escape',
      'query_smuggle',
      'encoded_smuggle',
      'protocol_smuggle',
    ]) {
      const res = await rogueInvoke({
        addon: 'themecanal',
        tool: badTool,
        arguments: {},
      });
      expect(res.isError, `Expected ${badTool} to be refused`).toBe(true);
      expect(res.content[0]!.text).toContain('addon_gateway_route_out_of_scope');
    }
    expect(rogueMock.getSiteInfo).not.toHaveBeenCalled();
    expect(rogueMock.invokeAddonRoute).not.toHaveBeenCalled();
    expect(rogueMock.createChange).not.toHaveBeenCalled();

    // Placeholder injection and missing params on valid addon fixture
    const mock = makeMockClient({ detailedResponse: fixture.responses.themecanal_ten_tools });
    const handlers = collectHandlers(mod.registerAddonGatewayTools, mock.client);
    const invoke = handlers.get('invoke_addon_tool')!;

    for (const badParam of ['../users', 'astra/evil', 'astra?force=1', 'astra%2f..', 'astra#hash', 'astra\\x', '']) {
      const res = await invoke({
        addon: 'themecanal',
        tool: 'get_theme_details',
        arguments: { slug: badParam },
      });
      expect(res.isError).toBe(true);
      expect(res.content[0]!.text).toContain('addon_gateway_invalid_route_param');
    }

    const missingParamRes = await invoke({
      addon: 'themecanal',
      tool: 'get_theme_details',
      arguments: {},
    });
    expect(missingParamRes.isError).toBe(true);
    expect(missingParamRes.content[0]!.text).toContain('addon_gateway_missing_route_param');

    // Invalid addon slug, unknown addon, unknown tool
    const invalidSlugRes = await invoke({
      addon: '../bad',
      tool: 'get_status',
    });
    expect(invalidSlugRes.isError).toBe(true);
    expect(invalidSlugRes.content[0]!.text).toContain('addon_gateway_invalid_addon_slug');

    const unknownAddonRes = await invoke({
      addon: 'nonexistent-addon',
      tool: 'get_status',
    });
    expect(unknownAddonRes.isError).toBe(true);
    expect(unknownAddonRes.content[0]!.text).toContain('addon_gateway_unknown_addon');

    const unknownToolRes = await invoke({
      addon: 'themecanal',
      tool: 'nonexistent_tool',
    });
    expect(unknownToolRes.isError).toBe(true);
    expect(unknownToolRes.content[0]!.text).toContain('addon_gateway_unknown_tool');

    expect(mock.getSiteInfo).not.toHaveBeenCalled();
    expect(mock.invokeAddonRoute).not.toHaveBeenCalled();
    expect(mock.createChange).not.toHaveBeenCalled();
  });

  it('enforces dedicated addon-gateway:invoke scope (rejecting addon-analysis:write, accepting wildcard *)', async () => {
    const mod = await importAddonGatewayModule();

    expect(mod.ADDON_GATEWAY_SCOPE).toBe('addon-gateway:invoke');
    expect(mod.hasAddonGatewayScope(['addon-gateway:invoke'])).toBe(true);
    expect(mod.hasAddonGatewayScope(['*'])).toBe(true);
    expect(mod.hasAddonGatewayScope(['addon-analysis:write'])).toBe(false);
    expect(mod.hasAddonGatewayScope([])).toBe(false);
    expect(mod.hasAddonGatewayScope(undefined)).toBe(false);

    // Key only holding addon-analysis:write MUST be refused
    const wrongScopeMock = makeMockClient({
      detailedResponse: fixture.responses.themecanal_ten_tools,
      capabilities: ['site-audit:read', 'addon-analysis:write'],
    });
    const wrongHandlers = collectHandlers(mod.registerAddonGatewayTools, wrongScopeMock.client);
    const wrongRes = await wrongHandlers.get('invoke_addon_tool')!({
      addon: 'themecanal',
      tool: 'get_status',
    });
    expect(wrongRes.isError).toBe(true);
    expect(wrongRes.content[0]!.text).toContain('addon_gateway_missing_scope');
    expect(wrongScopeMock.invokeAddonRoute).not.toHaveBeenCalled();
    expect(wrongScopeMock.createChange).not.toHaveBeenCalled();

    // Wildcard '*' scope MUST be allowed
    const wildcardMock = makeMockClient({
      detailedResponse: fixture.responses.themecanal_ten_tools,
      capabilities: ['*'],
    });
    const wildcardHandlers = collectHandlers(mod.registerAddonGatewayTools, wildcardMock.client);
    const wildcardRes = await wildcardHandlers.get('invoke_addon_tool')!({
      addon: 'themecanal',
      tool: 'get_status',
    });
    expect(wildcardRes.isError).toBeFalsy();
    expect(wildcardMock.invokeAddonRoute).toHaveBeenCalledOnce();

    // Server 401/403 auth_insufficient_scope error maps cleanly to addon_gateway_missing_scope
    const serverRejectedMock = makeMockClient({
      detailedResponse: fixture.responses.themecanal_ten_tools,
      capabilities: ['addon-gateway:invoke'],
    });
    serverRejectedMock.invokeAddonRoute.mockRejectedValueOnce(
      new ElementeerApiError('auth_insufficient_scope', 'Key lacks addon-gateway:invoke.', 403),
    );
    const rejectedHandlers = collectHandlers(mod.registerAddonGatewayTools, serverRejectedMock.client);
    const rejectedRes = await rejectedHandlers.get('invoke_addon_tool')!({
      addon: 'themecanal',
      tool: 'get_status',
    });
    expect(rejectedRes.isError).toBe(true);
    expect(rejectedRes.content[0]!.text).toContain('addon_gateway_missing_scope');
  });

  it('ElementeerClient.invokeAddonRoute strips /wp-json/elementeer/v1 prefix and sends X-Elementeer-Required-Scope header', async () => {
    await importAddonGatewayModule();

    const mockHttp = {
      defaults: { baseURL: 'https://example.com/wp-json/elementeer/v1' },
      interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } },
      get: vi.fn().mockResolvedValue({ data: { ok: true } }),
      post: vi.fn().mockResolvedValue({ data: { updated: true } }),
      put: vi.fn().mockResolvedValue({ data: { saved: true } }),
      patch: vi.fn().mockResolvedValue({ data: { patched: true } }),
      delete: vi.fn().mockResolvedValue({ data: { deleted: true } }),
    };
    vi.spyOn(axios, 'create').mockReturnValue(mockHttp as never);

    const client = new ElementeerClient('https://example.com', 'ek_test');
    expect(typeof (client as unknown as { invokeAddonRoute?: unknown }).invokeAddonRoute).toBe('function');

    const resGet = await client.invokeAddonRoute({
      method: 'GET',
      route: '/wp-json/elementeer/v1/themecanal/themes',
      params: { status: 'outdated' },
    });
    expect(resGet).toEqual({ ok: true });
    expect(mockHttp.get).toHaveBeenCalledWith('/themecanal/themes', {
      params: { status: 'outdated' },
      headers: { 'X-Elementeer-Required-Scope': 'addon-gateway:invoke' },
    });

    const resPost = await client.invokeAddonRoute({
      method: 'POST',
      route: '/wp-json/elementeer/v1/themecanal/themes/astra/update',
      data: { version: '4.8.0' },
    });
    expect(resPost).toEqual({ updated: true });
    expect(mockHttp.post).toHaveBeenCalledWith(
      '/themecanal/themes/astra/update',
      { version: '4.8.0' },
      {
        headers: { 'X-Elementeer-Required-Scope': 'addon-gateway:invoke' },
      },
    );
  });

  it('validates route boundaries and re-checks tampered queued changes in apply_change', async () => {
    const mod = await importAddonGatewayModule();

    // Direct helper checks for length, trailing slash, whitespace/control chars, and special tokens
    expect(mod.validateAddonRoute('themecanal', '/wp-json/elementeer/v1/themecanal/').ok).toBe(false);
    expect(mod.validateAddonRoute('themecanal', '/wp-json/elementeer/v1/themecanal/themes/').ok).toBe(false);
    expect(
      mod.validateAddonRoute(
        'themecanal',
        `/wp-json/elementeer/v1/themecanal/${'a'.repeat(250)}`,
      ).ok,
    ).toBe(false);
    expect(
      mod.validateAddonRoute('themecanal', '/wp-json/elementeer/v1/themecanal/a b').ok,
    ).toBe(false);
    expect(
      mod.validateAddonRoute('themecanal', '/wp-json/elementeer/v1/themecanal/a@b').ok,
    ).toBe(false);
    expect(
      mod.validateAddonRoute('themecanal', '/wp-json/elementeer/v1/themecanal/a\\b').ok,
    ).toBe(false);

    // Tampered queued change with out-of-scope route or unresolved placeholder fails closed in apply_change
    const mock = makeMockClient({ capabilities: ['addon-gateway:invoke'] });
    const cqHandlers = collectHandlers(registerChangeQueueTools, mock.client);
    const apply = cqHandlers.get('apply_change')!;

    mock.getChange.mockResolvedValueOnce({
      id: 'chg_tampered_route',
      created_at: '2026-12-14T10:00:00+00:00',
      status: 'approved',
      operation: 'addon_gateway_invoke',
      params: {
        addon: 'themecanal',
        tool: 'steal',
        method: 'POST',
        route: '/wp-json/elementeer/v1/other-addon/steal',
        arguments: {},
        risk_level: 'L2',
      },
      note: null,
      before_state: null,
      reviewed_at: null,
      review_note: null,
      applied_at: null,
    });
    const tamperedRouteRes = await apply({ change_id: 'chg_tampered_route' });
    expect(tamperedRouteRes.content[0]!.text).toContain('addon_gateway_route_out_of_scope');
    expect(mock.invokeAddonRoute).not.toHaveBeenCalled();

    // Unresolved placeholder in queued change fails closed
    mock.getChange.mockResolvedValueOnce({
      id: 'chg_unresolved',
      created_at: '2026-12-14T10:00:00+00:00',
      status: 'approved',
      operation: 'addon_gateway_invoke',
      params: {
        addon: 'themecanal',
        tool: 'update_theme',
        method: 'POST',
        route: '/wp-json/elementeer/v1/themecanal/themes/{slug}/update',
        arguments: {},
        risk_level: 'L2',
      },
      note: null,
      before_state: null,
      reviewed_at: null,
      review_note: null,
      applied_at: null,
    });
    const unresolvedRes = await apply({ change_id: 'chg_unresolved' });
    expect(unresolvedRes.content[0]!.text).toContain('addon_gateway_route_out_of_scope');
    expect(mock.invokeAddonRoute).not.toHaveBeenCalled();

    // Missing scope at apply time fails closed even if previously approved
    const noScopeMock = makeMockClient({ capabilities: ['addon-analysis:write'] });
    const noScopeCq = collectHandlers(registerChangeQueueTools, noScopeMock.client);
    noScopeMock.getChange.mockResolvedValueOnce({
      id: 'chg_no_scope',
      created_at: '2026-12-14T10:00:00+00:00',
      status: 'approved',
      operation: 'addon_gateway_invoke',
      params: {
        addon: 'themecanal',
        tool: 'update_theme',
        method: 'POST',
        route: '/wp-json/elementeer/v1/themecanal/themes/astra/update',
        arguments: { version: '4.8.0' },
        risk_level: 'L2',
      },
      note: null,
      before_state: null,
      reviewed_at: null,
      review_note: null,
      applied_at: null,
    });
    const noScopeRes = await noScopeCq.get('apply_change')!({ change_id: 'chg_no_scope' });
    expect(noScopeRes.content[0]!.text).toContain('addon_gateway_missing_scope');
    expect(noScopeMock.invokeAddonRoute).not.toHaveBeenCalled();
  });

  it('refuses TOCTOU L3 disabling, env false override, tampered risk_level/route/method/site_id, and removed/reclassified descriptors in apply_change', async () => {
    const mod = await importAddonGatewayModule();

    process.env['ELEMENTEER_CONFIG_PATH'] = writeTempConfig({
      sites: [
        {
          id: 'prod',
          name: 'Production',
          url: 'https://prod.example.com',
          apiKey: 'ek_prod',
          default: true,
          allowAddonL3: false,
        },
        {
          id: 'sandbox',
          name: 'Sandbox',
          url: 'https://sandbox.example.com',
          apiKey: 'ek_sandbox',
          allowAddonL3: true,
        },
      ],
    });

    // Env false/0 override MUST defeat site config allowAddonL3: true
    process.env['ELEMENTEER_ALLOW_ADDON_L3'] = 'false';
    expect(mod.isAddonL3Enabled('sandbox')).toBe(false);
    process.env['ELEMENTEER_ALLOW_ADDON_L3'] = '0';
    expect(mod.isAddonL3Enabled('sandbox')).toBe(false);
    delete process.env['ELEMENTEER_ALLOW_ADDON_L3'];
    expect(mod.isAddonL3Enabled('sandbox')).toBe(true);
    expect(mod.isAddonL3Enabled('prod')).toBe(false);

    const mock = makeMockClient({ detailedResponse: fixture.responses.themecanal_ten_tools });
    const gwHandlers = collectHandlers(mod.registerAddonGatewayTools, mock.client);
    const cqHandlers = collectHandlers(registerChangeQueueTools, mock.client);
    const invoke = gwHandlers.get('invoke_addon_tool')!;
    const review = cqHandlers.get('review_change')!;
    const apply = cqHandlers.get('apply_change')!;

    // 1. TOCTOU: queue & approve L3 while ELEMENTEER_ALLOW_ADDON_L3=true, then disable before apply_change
    process.env['ELEMENTEER_ALLOW_ADDON_L3'] = 'true';
    const queuedL3 = JSON.parse(
      (
        await invoke({
          addon: 'themecanal',
          tool: 'delete_backup',
          arguments: { backup_id: 'bak_toctou' },
          site_id: 'prod',
        })
      ).content[0]!.text,
    ) as { change_id: string };
    await review({ change_id: queuedL3.change_id, action: 'approve' });

    delete process.env['ELEMENTEER_ALLOW_ADDON_L3'];
    const toctouRefused = await apply({ change_id: queuedL3.change_id, site_id: 'prod' });
    expect(toctouRefused.content[0]!.text).toContain('addon_gateway_l3_disabled');
    expect(mock.invokeAddonRoute).not.toHaveBeenCalled();

    // Explicit env=false also refuses apply_change on sandbox even though sandbox has allowAddonL3: true
    process.env['ELEMENTEER_ALLOW_ADDON_L3'] = 'false';
    mock.getChange.mockResolvedValueOnce({
      id: 'chg_sandbox_l3',
      created_at: '2026-12-14T10:00:00+00:00',
      status: 'approved',
      operation: 'addon_gateway_invoke',
      params: {
        addon: 'themecanal',
        tool: 'reset_license',
        method: 'DELETE',
        route: '/wp-json/elementeer/v1/themecanal/license',
        arguments: {},
        risk_level: 'L3',
        site_id: 'sandbox',
      },
      note: null,
      before_state: null,
      reviewed_at: null,
      review_note: null,
      applied_at: null,
    });
    const envFalseRefused = await apply({ change_id: 'chg_sandbox_l3', site_id: 'sandbox' });
    expect(envFalseRefused.content[0]!.text).toContain('addon_gateway_l3_disabled');
    expect(mock.invokeAddonRoute).not.toHaveBeenCalled();
    delete process.env['ELEMENTEER_ALLOW_ADDON_L3'];

    // 2. Tampered risk_level: L3 downgraded to L1
    mock.getChange.mockResolvedValueOnce({
      id: 'chg_downgrade_l1',
      created_at: '2026-12-14T10:00:00+00:00',
      status: 'approved',
      operation: 'addon_gateway_invoke',
      params: {
        addon: 'themecanal',
        tool: 'reset_license',
        method: 'DELETE',
        route: '/wp-json/elementeer/v1/themecanal/license',
        arguments: {},
        risk_level: 'L1',
      },
      note: null,
      before_state: null,
      reviewed_at: null,
      review_note: null,
      applied_at: null,
    });
    const downgradeL1 = await apply({ change_id: 'chg_downgrade_l1', site_id: 'sandbox' });
    expect(downgradeL1.content[0]!.text).toContain('addon_gateway_invalid_risk_level');
    expect(mock.invokeAddonRoute).not.toHaveBeenCalled();

    // 3. Tampered risk_level: L3 downgraded to L2 (refused both when L3 disabled and when L3 enabled)
    mock.getChange.mockResolvedValueOnce({
      id: 'chg_downgrade_l2_disabled',
      created_at: '2026-12-14T10:00:00+00:00',
      status: 'approved',
      operation: 'addon_gateway_invoke',
      params: {
        addon: 'themecanal',
        tool: 'reset_license',
        method: 'DELETE',
        route: '/wp-json/elementeer/v1/themecanal/license',
        arguments: {},
        risk_level: 'L2',
      },
      note: null,
      before_state: null,
      reviewed_at: null,
      review_note: null,
      applied_at: null,
    });
    const downgradeL2Disabled = await apply({
      change_id: 'chg_downgrade_l2_disabled',
      site_id: 'prod',
    });
    expect(downgradeL2Disabled.content[0]!.text).toContain('addon_gateway_l3_disabled');

    mock.getChange.mockResolvedValueOnce({
      id: 'chg_downgrade_l2_enabled',
      created_at: '2026-12-14T10:00:00+00:00',
      status: 'approved',
      operation: 'addon_gateway_invoke',
      params: {
        addon: 'themecanal',
        tool: 'reset_license',
        method: 'DELETE',
        route: '/wp-json/elementeer/v1/themecanal/license',
        arguments: {},
        risk_level: 'L2',
      },
      note: null,
      before_state: null,
      reviewed_at: null,
      review_note: null,
      applied_at: null,
    });
    const downgradeL2Enabled = await apply({
      change_id: 'chg_downgrade_l2_enabled',
      site_id: 'sandbox',
    });
    expect(downgradeL2Enabled.content[0]!.text).toContain('addon_gateway_risk_level_mismatch');
    expect(mock.invokeAddonRoute).not.toHaveBeenCalled();

    // 4. Tampered intra-addon route / method pointing L2 tool at L3 route
    mock.getChange.mockResolvedValueOnce({
      id: 'chg_tampered_intra_route',
      created_at: '2026-12-14T10:00:00+00:00',
      status: 'approved',
      operation: 'addon_gateway_invoke',
      params: {
        addon: 'themecanal',
        tool: 'update_theme',
        method: 'DELETE',
        route: '/wp-json/elementeer/v1/themecanal/license',
        arguments: {},
        risk_level: 'L2',
      },
      note: null,
      before_state: null,
      reviewed_at: null,
      review_note: null,
      applied_at: null,
    });
    const intraMethodRes = await apply({ change_id: 'chg_tampered_intra_route', site_id: 'sandbox' });
    expect(intraMethodRes.content[0]!.text).toContain('addon_gateway_route_out_of_scope');

    // Same method (POST) but tampered intra-addon static segment
    mock.getChange.mockResolvedValueOnce({
      id: 'chg_tampered_intra_segment',
      created_at: '2026-12-14T10:00:00+00:00',
      status: 'approved',
      operation: 'addon_gateway_invoke',
      params: {
        addon: 'themecanal',
        tool: 'update_theme',
        method: 'POST',
        route: '/wp-json/elementeer/v1/themecanal/themes/astra/delete',
        arguments: {},
        risk_level: 'L2',
      },
      note: null,
      before_state: null,
      reviewed_at: null,
      review_note: null,
      applied_at: null,
    });
    const intraSegmentRes = await apply({
      change_id: 'chg_tampered_intra_segment',
      site_id: 'sandbox',
    });
    expect(intraSegmentRes.content[0]!.text).toContain('addon_gateway_route_out_of_scope');
    expect(mock.invokeAddonRoute).not.toHaveBeenCalled();

    // 5. Confused-deputy site_id: target prod (or default prod) with tampered params.site_id='sandbox'
    mock.getChange.mockResolvedValueOnce({
      id: 'chg_confused_deputy_explicit',
      created_at: '2026-12-14T10:00:00+00:00',
      status: 'approved',
      operation: 'addon_gateway_invoke',
      params: {
        addon: 'themecanal',
        tool: 'reset_license',
        method: 'DELETE',
        route: '/wp-json/elementeer/v1/themecanal/license',
        arguments: {},
        risk_level: 'L3',
        site_id: 'sandbox',
      },
      note: null,
      before_state: null,
      reviewed_at: null,
      review_note: null,
      applied_at: null,
    });
    const confusedExplicit = await apply({
      change_id: 'chg_confused_deputy_explicit',
      site_id: 'prod',
    });
    expect(confusedExplicit.content[0]!.text).toContain('addon_gateway_site_mismatch');

    // Also when site_id is omitted on apply_change (targeting default 'prod')
    mock.getChange.mockResolvedValueOnce({
      id: 'chg_confused_deputy_default',
      created_at: '2026-12-14T10:00:00+00:00',
      status: 'approved',
      operation: 'addon_gateway_invoke',
      params: {
        addon: 'themecanal',
        tool: 'reset_license',
        method: 'DELETE',
        route: '/wp-json/elementeer/v1/themecanal/license',
        arguments: {},
        risk_level: 'L3',
        site_id: 'sandbox',
      },
      note: null,
      before_state: null,
      reviewed_at: null,
      review_note: null,
      applied_at: null,
    });
    const confusedDefault = await apply({ change_id: 'chg_confused_deputy_default' });
    expect(confusedDefault.content[0]!.text).toContain('addon_gateway_site_mismatch');
    expect(mock.invokeAddonRoute).not.toHaveBeenCalled();

    // 6. Removed or reclassified live descriptor at apply time
    mock.listActiveAddonsDetailed.mockResolvedValueOnce(
      parseAddonsDetailedResponse(fixture.responses.legacy_without_tools),
    );
    mock.getChange.mockResolvedValueOnce({
      id: 'chg_removed_tool',
      created_at: '2026-12-14T10:00:00+00:00',
      status: 'approved',
      operation: 'addon_gateway_invoke',
      params: {
        addon: 'themecanal',
        tool: 'update_theme',
        method: 'POST',
        route: '/wp-json/elementeer/v1/themecanal/themes/astra/update',
        arguments: {},
        risk_level: 'L2',
      },
      note: null,
      before_state: null,
      reviewed_at: null,
      review_note: null,
      applied_at: null,
    });
    const removedRes = await apply({ change_id: 'chg_removed_tool', site_id: 'prod' });
    expect(removedRes.content[0]!.text).toContain('addon_gateway_unknown_tool');

    // Reclassified L2 -> L3 on live site while L3 is disabled on prod
    const reclassifiedPayload = JSON.parse(
      JSON.stringify(fixture.responses.themecanal_ten_tools),
    ) as { addons: Array<{ tools: Array<{ name: string; risk_level: string }> }> };
    const updateThemeDesc = reclassifiedPayload.addons[0]!.tools.find(
      (t) => t.name === 'update_theme',
    )!;
    updateThemeDesc.risk_level = 'L3';
    mock.listActiveAddonsDetailed.mockResolvedValueOnce(
      parseAddonsDetailedResponse(reclassifiedPayload),
    );
    mock.getChange.mockResolvedValueOnce({
      id: 'chg_reclassified_l3',
      created_at: '2026-12-14T10:00:00+00:00',
      status: 'approved',
      operation: 'addon_gateway_invoke',
      params: {
        addon: 'themecanal',
        tool: 'update_theme',
        method: 'POST',
        route: '/wp-json/elementeer/v1/themecanal/themes/astra/update',
        arguments: {},
        risk_level: 'L2',
      },
      note: null,
      before_state: null,
      reviewed_at: null,
      review_note: null,
      applied_at: null,
    });
    const reclassifiedRes = await apply({ change_id: 'chg_reclassified_l3', site_id: 'prod' });
    expect(reclassifiedRes.content[0]!.text).toContain('addon_gateway_l3_disabled');
    expect(mock.invokeAddonRoute).not.toHaveBeenCalled();
  });

  it('ElementeerClient.invokeAddonRoute rejects out-of-scope, unprefixed, double-slash, and smuggling routes', async () => {
    await importAddonGatewayModule();

    const mockHttp = {
      defaults: { baseURL: 'https://example.com/wp-json/elementeer/v1' },
      interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } },
      get: vi.fn().mockResolvedValue({ data: { ok: true } }),
      post: vi.fn().mockResolvedValue({ data: { ok: true } }),
      put: vi.fn().mockResolvedValue({ data: { ok: true } }),
      patch: vi.fn().mockResolvedValue({ data: { ok: true } }),
      delete: vi.fn().mockResolvedValue({ data: { ok: true } }),
    };
    vi.spyOn(axios, 'create').mockReturnValue(mockHttp as never);

    const client = new ElementeerClient('https://example.com', 'ek_test');

    const dangerousRoutes = [
      'http://evil.example/x',
      '//evil.example/x',
      '/templates/1',
      '/wp/v2/users',
      '/wp-json/wp/v2/users',
      '/wp-json/elementeer/v1/',
      '/wp-json/elementeer/v1/themecanal/',
      '/wp-json/elementeer/v1/themecanal//evil',
      '/wp-json/elementeer/v1/themecanal/themes/../secrets',
      '/wp-json/elementeer/v1/themecanal/themes?admin=1',
      '/wp-json/elementeer/v1/themecanal/themes%2f..',
      '/wp-json/elementeer/v1/themecanal/themes#frag',
      '/wp-json/elementeer/v1/themecanal/themes@evil',
      '/wp-json/elementeer/v1/themecanal/themes\\evil',
      '/wp-json/elementeer/v1/themecanal/themes/{slug}',
    ];

    for (const badRoute of dangerousRoutes) {
      await expect(
        client.invokeAddonRoute({ method: 'GET', route: badRoute }),
      ).rejects.toThrow(/invalid addon route/i);
    }
    expect(mockHttp.get).not.toHaveBeenCalled();
  });
});
