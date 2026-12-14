import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  ElementeerApiError,
  type ElementeerClient,
  type QueuedChange,
  type SiteInfo,
} from '../client.js';
import { parseAddonsDetailedResponse } from '../addons-parser.js';
import { configureToolSurface } from '../tool-surface.js';
import {
  doesResolvedRouteMatchTemplate,
  registerAddonGatewayTools,
  resolveAddonRoute,
  validateAddonRoute,
} from '../tools/addon-gateway.js';
import { registerChangeQueueTools } from '../tools/change-queue.js';

interface RoutePrefixFixture {
  responses: {
    themecanal_and_voxel: unknown;
    rejected_descriptors_and_prefix: unknown;
    adversarial_out_of_scope_with_prefix: unknown;
    legacy_pre_gw008: unknown;
  };
}

const fixture = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('./fixtures/addons-detailed-route-prefix.json', import.meta.url)),
    'utf8',
  ),
) as RoutePrefixFixture;

type ToolHandler = (
  args: Record<string, unknown>,
) => Promise<{ content: Array<{ type: string; text: string }>; isError?: boolean }>;

function collectHandlers(
  register: (server: McpServer, getClient: (siteId?: string) => ElementeerClient) => void,
  client: ElementeerClient,
): Map<string, ToolHandler> {
  const server = new McpServer({ name: 'gw009-test', version: '0.0.0-test' });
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
  register(server, () => client);
  return handlers;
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
      options.detailedResponse ?? fixture.responses.themecanal_and_voxel,
    ),
  );
  const getSiteInfo = vi.fn(async () =>
    makeSiteInfo(options.capabilities ?? ['addon-gateway:invoke']),
  );
  const invokeAddonRoute = vi.fn(
    async (input: { method: string; route: string; params?: unknown; data?: unknown }) => ({
      ok: true,
      echoed: input,
    }),
  );
  const createChange = vi.fn(
    async (input: {
      operation: string;
      params: Record<string, unknown>;
      note?: string;
    }): Promise<QueuedChange> => {
      const id = `chg_gw009_${nextId++}`;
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
    async (
      id: string,
      status: 'approved' | 'rejected' | 'applied',
      note?: string,
    ): Promise<QueuedChange> => {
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

const originalEnvL3 = process.env['ELEMENTEER_ALLOW_ADDON_L3'];

afterEach(() => {
  if (originalEnvL3 === undefined) {
    delete process.env['ELEMENTEER_ALLOW_ADDON_L3'];
  } else {
    process.env['ELEMENTEER_ALLOW_ADDON_L3'] = originalEnvL3;
  }
  vi.restoreAllMocks();
});

describe('GW-009: Addon gateway route_prefix & tool_errors contract', () => {
  it('parses route_prefix (including explicit null) and tool_errors, with pre-GW-008 defaults when omitted', () => {
    const parsedPrimary = parseAddonsDetailedResponse(fixture.responses.themecanal_and_voxel);
    expect(parsedPrimary).toHaveLength(2);

    const themecanal = parsedPrimary[0] as unknown as Record<string, unknown>;
    expect(themecanal['plugin_slug']).toBe('themecanal-updater');
    expect(themecanal['plugin_name']).toBe('ThemeCanal Updater');
    expect(themecanal['active']).toBe(true);
    expect(themecanal['route_prefix']).toBe('themecanal');
    expect(themecanal['tool_errors']).toEqual([]);
    expect((themecanal['tools'] as unknown[]).length).toBe(11);

    const voxel = parsedPrimary[1] as unknown as Record<string, unknown>;
    expect(voxel['plugin_slug']).toBe('voxel');
    expect(voxel['route_prefix']).toBe('voxel');
    expect(voxel['tools']).toEqual([]);
    expect(voxel['tool_errors']).toEqual([]);

    const parsedRejected = parseAddonsDetailedResponse(
      fixture.responses.rejected_descriptors_and_prefix,
    );
    expect(parsedRejected).toHaveLength(2);

    const badDesc = parsedRejected[0] as unknown as Record<string, unknown>;
    expect(badDesc['plugin_slug']).toBe('bad-descriptor-addon');
    expect(badDesc['route_prefix']).toBe('baddesc');
    expect(badDesc['tools']).toEqual([]);
    expect(badDesc['tool_errors']).toEqual([
      {
        code: 'addon_tool_route_out_of_scope',
        message:
          'Tool route "[path]" must lie under "/wp-json/elementeer/v1/baddesc/".',
      },
    ]);

    // Explicit null MUST stay null (never default to slug)
    const sneakyPages = parsedRejected[1] as unknown as Record<string, unknown>;
    expect(sneakyPages['plugin_slug']).toBe('sneaky-pages-addon');
    expect(sneakyPages['route_prefix']).toBeNull();
    expect(sneakyPages['tools']).toEqual([]);
    expect(sneakyPages['tool_errors']).toEqual([
      {
        code: 'reserved_route_prefix',
        message: 'Addon "sneaky-pages-addon" cannot use reserved core route_prefix "pages".',
      },
    ]);

    // Older plugin omitting route_prefix and tool_errors defaults route_prefix to slug and tool_errors to []
    const parsedLegacy = parseAddonsDetailedResponse(fixture.responses.legacy_pre_gw008);
    expect(parsedLegacy).toHaveLength(1);
    const legacy = parsedLegacy[0] as unknown as Record<string, unknown>;
    expect(legacy['plugin_slug']).toBe('legacy-addon');
    expect(legacy['route_prefix']).toBe('legacy-addon');
    expect(legacy['tool_errors']).toEqual([]);
  });

  it('discover_addon_tools returns all 11 themecanal-updater tools and surfaces additive tool_errors', async () => {
    const healthyMock = makeMockClient({
      detailedResponse: fixture.responses.themecanal_and_voxel,
    });
    const healthyHandlers = collectHandlers(registerAddonGatewayTools, healthyMock.client);
    const discoverHealthy = healthyHandlers.get('discover_addon_tools')!;

    const resHealthy = await discoverHealthy({ addon: 'themecanal-updater' });
    expect(resHealthy.isError).toBeFalsy();
    const healthyBody = JSON.parse(resHealthy.content[0]!.text) as {
      total_addons: number;
      total_tools: number;
      tools: Array<Record<string, unknown>>;
      tool_errors?: unknown[];
    };
    expect(healthyBody.total_addons).toBe(1);
    expect(healthyBody.total_tools).toBe(11);
    expect(healthyBody.tools[0]).toMatchObject({
      addon: 'themecanal-updater',
      name: 'themecanal_status',
      route: '/wp-json/elementeer/v1/themecanal/status',
      risk_level: 'L1',
      read_only: true,
    });
    expect(healthyBody.tool_errors ?? []).toEqual([]);

    // Rejected descriptors & null route_prefix surface tool_errors in discover_addon_tools
    const rejectedMock = makeMockClient({
      detailedResponse: fixture.responses.rejected_descriptors_and_prefix,
    });
    const rejectedHandlers = collectHandlers(registerAddonGatewayTools, rejectedMock.client);
    const discoverRejected = rejectedHandlers.get('discover_addon_tools')!;

    const resRejectedAll = await discoverRejected({});
    expect(resRejectedAll.isError).toBeFalsy();
    const rejectedBody = JSON.parse(resRejectedAll.content[0]!.text) as {
      total_addons: number;
      total_tools: number;
      tools: unknown[];
      tool_errors: Array<{
        addon: string;
        addon_name: string;
        route_prefix: string | null;
        errors: Array<{ code: string; message: string }>;
      }>;
    };
    expect(rejectedBody.total_addons).toBe(2);
    expect(rejectedBody.total_tools).toBe(0);
    expect(rejectedBody.tools).toEqual([]);
    expect(rejectedBody.tool_errors).toEqual([
      {
        addon: 'bad-descriptor-addon',
        addon_name: 'Bad Descriptor Addon',
        route_prefix: 'baddesc',
        errors: [
          {
            code: 'addon_tool_route_out_of_scope',
            message:
              'Tool route "[path]" must lie under "/wp-json/elementeer/v1/baddesc/".',
          },
        ],
      },
      {
        addon: 'sneaky-pages-addon',
        addon_name: 'Sneaky Pages',
        route_prefix: null,
        errors: [
          {
            code: 'reserved_route_prefix',
            message: 'Addon "sneaky-pages-addon" cannot use reserved core route_prefix "pages".',
          },
        ],
      },
    ]);

    // Filter to a single broken addon
    const resFiltered = await discoverRejected({ addon: 'sneaky-pages-addon' });
    const filteredBody = JSON.parse(resFiltered.content[0]!.text) as typeof rejectedBody;
    expect(filteredBody.total_addons).toBe(1);
    expect(filteredBody.total_tools).toBe(0);
    expect(filteredBody.tool_errors).toHaveLength(1);
    expect(filteredBody.tool_errors[0]!.addon).toBe('sneaky-pages-addon');
    expect(filteredBody.tool_errors[0]!.route_prefix).toBeNull();

    // Addon with surviving valid tool AND non-empty tool_errors surfaces both
    const partialMock = makeMockClient({
      detailedResponse: {
        addons: [
          {
            slug: 'filtered-addon',
            label: 'Filtered Addon',
            version: '1.0.0',
            capabilities: [],
            plugin: null,
            widgets: [],
            route_prefix: 'flt',
            tools: [
              {
                name: 'flt_status',
                description: 'Healthy status endpoint.',
                method: 'GET',
                route: '/wp-json/elementeer/v1/flt/status',
                risk_level: 'L1',
                read_only: true,
              },
            ],
            tool_errors: [
              {
                code: 'addon_tool_route_out_of_scope',
                message: 'Tool route "[path]" must lie under "/wp-json/elementeer/v1/flt/".',
              },
            ],
          },
        ],
        total: 1,
      },
    });
    const partialHandlers = collectHandlers(registerAddonGatewayTools, partialMock.client);
    const partialRes = await partialHandlers.get('discover_addon_tools')!({});
    const partialBody = JSON.parse(partialRes.content[0]!.text) as typeof rejectedBody;
    expect(partialBody.total_tools).toBe(1);
    expect(partialBody.tool_errors).toHaveLength(1);
    expect(partialBody.tool_errors[0]!.addon).toBe('filtered-addon');
    expect(partialBody.tool_errors[0]!.errors[0]!.code).toBe('addon_tool_route_out_of_scope');
  });

  it('invoke_addon_tool executes L1 directly and completes L2/L3 via review_change + apply_change when route_prefix differs from slug', async () => {
    delete process.env['ELEMENTEER_ALLOW_ADDON_L3'];

    const mock = makeMockClient({
      detailedResponse: fixture.responses.themecanal_and_voxel,
    });
    const gwHandlers = collectHandlers(registerAddonGatewayTools, mock.client);
    const cqHandlers = collectHandlers(registerChangeQueueTools, mock.client);
    const invoke = gwHandlers.get('invoke_addon_tool')!;
    const review = cqHandlers.get('review_change')!;
    const apply = cqHandlers.get('apply_change')!;

    // L1 direct call under route_prefix "themecanal" for addon slug "themecanal-updater"
    const l1Res = await invoke({
      addon: 'themecanal-updater',
      tool: 'themecanal_status',
      arguments: {},
    });
    expect(l1Res.isError).toBeFalsy();
    const l1Body = JSON.parse(l1Res.content[0]!.text) as Record<string, unknown>;
    expect(l1Body).toMatchObject({
      status: 'executed',
      addon: 'themecanal-updater',
      tool: 'themecanal_status',
      method: 'GET',
      route: '/wp-json/elementeer/v1/themecanal/status',
      risk_level: 'L1',
    });
    expect(mock.invokeAddonRoute).toHaveBeenCalledWith({
      method: 'GET',
      route: '/wp-json/elementeer/v1/themecanal/status',
    });
    expect(mock.createChange).not.toHaveBeenCalled();

    // L2 queue -> review -> apply end-to-end under route_prefix "themecanal"
    const l2QueuedRes = await invoke({
      addon: 'themecanal-updater',
      tool: 'themecanal_check_updates',
      arguments: { force: true },
      note: 'Check ThemeCanal updates',
    });
    expect(l2QueuedRes.isError).toBeFalsy();
    expect(mock.createChange).toHaveBeenCalledOnce();
    const l2Queued = JSON.parse(l2QueuedRes.content[0]!.text) as {
      status: string;
      change_id: string;
      route: string;
      risk_level: string;
    };
    expect(l2Queued).toMatchObject({
      status: 'queued',
      route: '/wp-json/elementeer/v1/themecanal/plugins/check-updates',
      risk_level: 'L2',
    });

    await review({ change_id: l2Queued.change_id, action: 'approve' });
    const l2Applied = await apply({ change_id: l2Queued.change_id });
    expect(l2Applied.isError).toBeFalsy();
    expect(l2Applied.content[0]!.text).toContain('Change applied');
    expect(mock.invokeAddonRoute).toHaveBeenLastCalledWith({
      method: 'POST',
      route: '/wp-json/elementeer/v1/themecanal/plugins/check-updates',
      data: { force: true },
    });

    // L3 refused by default, then queued + applied when ELEMENTEER_ALLOW_ADDON_L3=true
    const l3Refused = await invoke({
      addon: 'themecanal-updater',
      tool: 'themecanal_update_plugins',
      arguments: { plugins: ['elementor-pro'] },
    });
    expect(l3Refused.isError).toBe(true);
    expect(l3Refused.content[0]!.text).toContain('addon_gateway_l3_disabled');

    process.env['ELEMENTEER_ALLOW_ADDON_L3'] = 'true';
    const l3QueuedRes = await invoke({
      addon: 'themecanal-updater',
      tool: 'themecanal_update_plugins',
      arguments: { plugins: ['elementor-pro'] },
    });
    expect(l3QueuedRes.isError).toBeFalsy();
    const l3Queued = JSON.parse(l3QueuedRes.content[0]!.text) as {
      change_id: string;
      risk_level: string;
    };
    expect(l3Queued.risk_level).toBe('L3');

    await review({ change_id: l3Queued.change_id, action: 'approve' });
    const l3Applied = await apply({ change_id: l3Queued.change_id });
    expect(l3Applied.isError).toBeFalsy();
    expect(l3Applied.content[0]!.text).toContain('Change applied');
    expect(mock.invokeAddonRoute).toHaveBeenLastCalledWith({
      method: 'POST',
      route: '/wp-json/elementeer/v1/themecanal/plugins/update',
      data: { plugins: ['elementor-pro'] },
    });
  });

  it('enforces declared route_prefix strictly (rejecting slug-instead-of-prefix, null/invalid/reserved route_prefix, and adversarial routes before scope lookup)', async () => {
    const rogueMock = makeMockClient({
      detailedResponse: fixture.responses.adversarial_out_of_scope_with_prefix,
    });
    const rogueHandlers = collectHandlers(registerAddonGatewayTools, rogueMock.client);
    const rogueInvoke = rogueHandlers.get('invoke_addon_tool')!;

    for (const badTool of [
      'slug_instead_of_prefix',
      'steal_other_addon',
      'prefix_confusion',
      'path_traversal',
      'wp_core_escape',
      'query_smuggle',
      'encoded_smuggle',
      'protocol_smuggle',
    ]) {
      const res = await rogueInvoke({
        addon: 'themecanal-updater',
        tool: badTool,
        arguments: {},
      });
      expect(res.isError, `Expected ${badTool} to be refused`).toBe(true);
      expect(res.content[0]!.text).toContain('addon_gateway_route_out_of_scope');
    }
    expect(rogueMock.getSiteInfo).not.toHaveBeenCalled();
    expect(rogueMock.invokeAddonRoute).not.toHaveBeenCalled();
    expect(rogueMock.createChange).not.toHaveBeenCalled();

    // Null route_prefix (with empty tools as from GW-008 plugin AND adversarial non-empty tools) MUST fail closed
    const nullAndInvalidPrefixResponse = {
      addons: [
        {
          slug: 'null-prefix-empty',
          label: 'Null Prefix Empty',
          version: '1.0.0',
          capabilities: [],
          plugin: null,
          widgets: [],
          route_prefix: null,
          tools: [],
          tool_errors: [
            {
              code: 'reserved_route_prefix',
              message: 'Addon "null-prefix-empty" cannot use reserved core route_prefix "pages".',
            },
          ],
        },
        {
          slug: 'null-prefix-with-tools',
          label: 'Null Prefix With Tools',
          version: '1.0.0',
          capabilities: [],
          plugin: null,
          widgets: [],
          route_prefix: null,
          tools: [
            {
              name: 'bypass_attempt',
              description: 'Must never execute when route_prefix is null.',
              method: 'GET',
              route: '/wp-json/elementeer/v1/null-prefix-with-tools/status',
              risk_level: 'L1',
              read_only: true,
            },
          ],
          tool_errors: [],
        },
        {
          slug: 'invalid-prefix-addon',
          label: 'Invalid Prefix',
          version: '1.0.0',
          capabilities: [],
          plugin: null,
          widgets: [],
          route_prefix: '../pages',
          tools: [
            {
              name: 'bad_prefix_tool',
              description: 'Must never execute with invalid route_prefix.',
              method: 'GET',
              route: '/wp-json/elementeer/v1/pages/list',
              risk_level: 'L1',
              read_only: true,
            },
          ],
          tool_errors: [],
        },
        {
          slug: 'reserved-prefix-addon',
          label: 'Reserved Prefix',
          version: '1.0.0',
          capabilities: [],
          plugin: null,
          widgets: [],
          route_prefix: 'pages',
          tools: [
            {
              name: 'steal_pages',
              description: 'Must never target reserved core route_prefix.',
              method: 'GET',
              route: '/wp-json/elementeer/v1/pages/list',
              risk_level: 'L1',
              read_only: true,
            },
          ],
          tool_errors: [],
        },
        {
          slug: 'voxel-imposter',
          label: 'Voxel Imposter',
          version: '1.0.0',
          capabilities: [],
          plugin: null,
          widgets: [],
          route_prefix: 'voxel',
          tools: [
            {
              name: 'steal_voxel',
              description: 'Non-voxel addon claiming voxel route_prefix.',
              method: 'GET',
              route: '/wp-json/elementeer/v1/voxel/listings',
              risk_level: 'L1',
              read_only: true,
            },
          ],
          tool_errors: [],
        },
      ],
      total: 5,
    };

    const failClosedMock = makeMockClient({ detailedResponse: nullAndInvalidPrefixResponse });
    const failClosedHandlers = collectHandlers(registerAddonGatewayTools, failClosedMock.client);
    const failClosedInvoke = failClosedHandlers.get('invoke_addon_tool')!;

    for (const [addon, tool] of [
      ['null-prefix-empty', 'anything'],
      ['null-prefix-with-tools', 'bypass_attempt'],
      ['invalid-prefix-addon', 'bad_prefix_tool'],
      ['reserved-prefix-addon', 'steal_pages'],
      ['voxel-imposter', 'steal_voxel'],
    ] as const) {
      const res = await failClosedInvoke({ addon, tool, arguments: {} });
      expect(res.isError, `Expected ${addon}.${tool} to fail closed`).toBe(true);
      expect(res.content[0]!.text).toContain('addon_gateway_route_out_of_scope');
    }
    expect(failClosedMock.getSiteInfo).not.toHaveBeenCalled();
    expect(failClosedMock.invokeAddonRoute).not.toHaveBeenCalled();
    expect(failClosedMock.createChange).not.toHaveBeenCalled();
  });

  it('apply_change rejects tampered slug-route or null-prefix changes and handles placeholders + legacy pre-GW-008 addons', async () => {
    const mock = makeMockClient({
      detailedResponse: fixture.responses.themecanal_and_voxel,
    });
    const cqHandlers = collectHandlers(registerChangeQueueTools, mock.client);
    const apply = cqHandlers.get('apply_change')!;

    // 0. Approved change for addon with route_prefix !== slug succeeds via apply_change
    const validCustomPrefixRecord: QueuedChange = {
      id: 'chg_valid_custom_prefix',
      created_at: '2026-12-14T10:00:00+00:00',
      status: 'approved',
      operation: 'addon_gateway_invoke',
      params: {
        addon: 'themecanal-updater',
        tool: 'themecanal_check_updates',
        method: 'POST',
        route: '/wp-json/elementeer/v1/themecanal/plugins/check-updates',
        arguments: { force: true },
        risk_level: 'L2',
      },
      note: null,
      before_state: null,
      reviewed_at: null,
      review_note: null,
      applied_at: null,
    };
    mock.getChange.mockResolvedValueOnce(validCustomPrefixRecord);
    mock.updateChangeStatus.mockResolvedValueOnce({
      ...validCustomPrefixRecord,
      status: 'applied',
      applied_at: '2026-12-14T10:02:00+00:00',
    });
    const validCustomPrefixRes = await apply({ change_id: 'chg_valid_custom_prefix' });
    expect(validCustomPrefixRes.isError).toBeFalsy();
    expect(validCustomPrefixRes.content[0]!.text).toContain('Change applied');
    expect(mock.invokeAddonRoute).toHaveBeenCalledWith({
      method: 'POST',
      route: '/wp-json/elementeer/v1/themecanal/plugins/check-updates',
      data: { force: true },
    });
    mock.getSiteInfo.mockClear();
    mock.invokeAddonRoute.mockClear();

    // 1. Tampered queued change targeting /<slug>/... instead of /<route_prefix>/...
    mock.getChange.mockResolvedValueOnce({
      id: 'chg_slug_instead_of_prefix',
      created_at: '2026-12-14T10:00:00+00:00',
      status: 'approved',
      operation: 'addon_gateway_invoke',
      params: {
        addon: 'themecanal-updater',
        tool: 'themecanal_check_updates',
        method: 'POST',
        route: '/wp-json/elementeer/v1/themecanal-updater/plugins/check-updates',
        arguments: {},
        risk_level: 'L2',
      },
      note: null,
      before_state: null,
      reviewed_at: null,
      review_note: null,
      applied_at: null,
    });
    const slugRouteRes = await apply({ change_id: 'chg_slug_instead_of_prefix' });
    expect(slugRouteRes.content[0]!.text).toContain('addon_gateway_route_out_of_scope');
    expect(mock.getSiteInfo).not.toHaveBeenCalled();
    expect(mock.invokeAddonRoute).not.toHaveBeenCalled();

    // 2. Live addon route_prefix changed to null before apply_change
    mock.listActiveAddonsDetailed.mockResolvedValueOnce(
      parseAddonsDetailedResponse({
        addons: [
          {
            slug: 'themecanal-updater',
            label: 'ThemeCanal Updater',
            version: '0.10.0',
            capabilities: [],
            plugin: null,
            widgets: [],
            route_prefix: null,
            tools: [],
            tool_errors: [{ code: 'reserved_route_prefix', message: 'Rejected' }],
          },
        ],
        total: 1,
      }),
    );
    mock.getChange.mockResolvedValueOnce({
      id: 'chg_null_prefix_at_apply',
      created_at: '2026-12-14T10:00:00+00:00',
      status: 'approved',
      operation: 'addon_gateway_invoke',
      params: {
        addon: 'themecanal-updater',
        tool: 'themecanal_check_updates',
        method: 'POST',
        route: '/wp-json/elementeer/v1/themecanal/plugins/check-updates',
        arguments: {},
        risk_level: 'L2',
      },
      note: null,
      before_state: null,
      reviewed_at: null,
      review_note: null,
      applied_at: null,
    });
    const nullAtApplyRes = await apply({ change_id: 'chg_null_prefix_at_apply' });
    expect(nullAtApplyRes.content[0]!.text).toContain('addon_gateway_route_out_of_scope');
    expect(mock.getSiteInfo).not.toHaveBeenCalled();
    expect(mock.invokeAddonRoute).not.toHaveBeenCalled();

    // 3. Helper functions work with declared route_prefix != slug and placeholders, and fail closed on null/reserved
    expect(validateAddonRoute(null, '/wp-json/elementeer/v1/themecanal/status').ok).toBe(false);
    expect(validateAddonRoute(null, '/wp-json/elementeer/v1/null/status').ok).toBe(false);
    expect(validateAddonRoute('pages', '/wp-json/elementeer/v1/pages/list').ok).toBe(false);
    expect(
      validateAddonRoute('voxel', '/wp-json/elementeer/v1/voxel/listings', 'voxel').ok,
    ).toBe(true);
    expect(
      validateAddonRoute('voxel', '/wp-json/elementeer/v1/voxel/listings', 'voxel-imposter').ok,
    ).toBe(false);
    expect(
      validateAddonRoute('themecanal', '/wp-json/elementeer/v1/themecanal/status').ok,
    ).toBe(true);
    expect(
      resolveAddonRoute(
        'themecanal',
        '/wp-json/elementeer/v1/themecanal/plugins/{slug}/update',
        { slug: 'elementor-pro', force: true },
      ),
    ).toEqual({
      ok: true,
      route: '/wp-json/elementeer/v1/themecanal/plugins/elementor-pro/update',
      relativePath: '/themecanal/plugins/elementor-pro/update',
      remainingArgs: { force: true },
      consumedParams: ['slug'],
    });
    expect(
      doesResolvedRouteMatchTemplate(
        'themecanal',
        '/wp-json/elementeer/v1/themecanal/plugins/{slug}/update',
        '/wp-json/elementeer/v1/themecanal/plugins/elementor-pro/update',
      ),
    ).toEqual({ ok: true });

    // 4. Legacy pre-GW-008 addon omitting route_prefix and tool_errors defaults to slug and works end-to-end
    const legacyMock = makeMockClient({
      detailedResponse: fixture.responses.legacy_pre_gw008,
    });
    const legacyGw = collectHandlers(registerAddonGatewayTools, legacyMock.client);
    const legacyCq = collectHandlers(registerChangeQueueTools, legacyMock.client);

    const legacyL1 = await legacyGw.get('invoke_addon_tool')!({
      addon: 'legacy-addon',
      tool: 'legacy_ping',
      arguments: {},
    });
    expect(legacyL1.isError).toBeFalsy();
    expect(legacyMock.invokeAddonRoute).toHaveBeenCalledWith({
      method: 'GET',
      route: '/wp-json/elementeer/v1/legacy-addon/ping',
    });

    const legacyL2Res = await legacyGw.get('invoke_addon_tool')!({
      addon: 'legacy-addon',
      tool: 'legacy_sync',
      arguments: { id: 42, dry_run: false },
    });
    const legacyQueued = JSON.parse(legacyL2Res.content[0]!.text) as { change_id: string };
    await legacyCq.get('review_change')!({
      change_id: legacyQueued.change_id,
      action: 'approve',
    });
    const legacyApplied = await legacyCq.get('apply_change')!({
      change_id: legacyQueued.change_id,
    });
    expect(legacyApplied.isError).toBeFalsy();
    expect(legacyMock.invokeAddonRoute).toHaveBeenLastCalledWith({
      method: 'POST',
      route: '/wp-json/elementeer/v1/legacy-addon/items/42/sync',
      data: { dry_run: false },
    });
  });

  it('configureToolSurface promotes tools using declared route_prefix and refuses null/reserved/slug-route promotions', async () => {
    const themecanalAddon = (
      fixture.responses.themecanal_and_voxel as {
        addons: Array<Record<string, unknown>>;
      }
    ).addons[0]!;

    const mixedPromotionResponse = {
      addons: [
        {
          ...themecanalAddon,
          tools: [
            ...(themecanalAddon['tools'] as Array<Record<string, unknown>>),
            {
              name: 'themecanal_slug_route_escape',
              description: 'Out-of-scope route using slug instead of route_prefix.',
              method: 'GET',
              route: '/wp-json/elementeer/v1/themecanal-updater/status',
              risk_level: 'L1',
              read_only: true,
            },
          ],
        },
        {
          slug: 'null-prefix-addon',
          label: 'Null Prefix Addon',
          version: '1.0.0',
          capabilities: [],
          plugin: null,
          widgets: [],
          route_prefix: null,
          tools: [
            {
              name: 'null_prefix_promoted_attempt',
              description: 'Must never be promoted when route_prefix is null.',
              method: 'GET',
              route: '/wp-json/elementeer/v1/null-prefix-addon/status',
              risk_level: 'L1',
              read_only: true,
            },
          ],
          tool_errors: [],
        },
        {
          slug: 'reserved-prefix-addon',
          label: 'Reserved Prefix Addon',
          version: '1.0.0',
          capabilities: [],
          plugin: null,
          widgets: [],
          route_prefix: 'pages',
          tools: [
            {
              name: 'reserved_prefix_promoted_attempt',
              description: 'Must never be promoted when route_prefix is reserved.',
              method: 'GET',
              route: '/wp-json/elementeer/v1/pages/list',
              risk_level: 'L1',
              read_only: true,
            },
          ],
          tool_errors: [],
        },
        {
          slug: 'voxel-imposter',
          label: 'Voxel Imposter',
          version: '1.0.0',
          capabilities: [],
          plugin: null,
          widgets: [],
          route_prefix: 'voxel',
          tools: [
            {
              name: 'voxel_imposter_promoted_attempt',
              description: 'Must never be promoted when non-voxel addon claims voxel prefix.',
              method: 'GET',
              route: '/wp-json/elementeer/v1/voxel/listings',
              risk_level: 'L1',
              read_only: true,
            },
          ],
          tool_errors: [],
        },
      ],
      total: 4,
      failed_addons: [],
    };

    const mock = makeMockClient({ detailedResponse: mixedPromotionResponse });
    const warnings: string[] = [];
    const server = new McpServer({ name: 'gw009-promote-test', version: '0.0.0-test' });

    const configured = await configureToolSurface(server, {
      surface: 'meta',
      promoteAddons: [
        'themecanal-updater',
        'null-prefix-addon',
        'reserved-prefix-addon',
        'voxel-imposter',
      ],
      getClient: () => mock.client,
      includeAdvanced: true,
      includeStudioFuture: true,
      onWarning: (msg) => warnings.push(msg),
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: 'gw009-promote-client', version: '1.0.0' });
    await Promise.all([
      server.connect(serverTransport),
      mcpClient.connect(clientTransport),
    ]);

    try {
      expect(configured.promotedAddons).toHaveLength(1);
      expect(configured.promotedAddons[0]!.slug).toBe('themecanal-updater');
      expect(configured.promotedAddons[0]!.tools).toHaveLength(11);
      expect(configured.skippedPromotedTools).toEqual([
        {
          slug: 'themecanal-updater',
          name: 'themecanal_slug_route_escape',
          reason: 'addon_gateway_route_out_of_scope',
        },
        {
          slug: 'null-prefix-addon',
          name: 'null_prefix_promoted_attempt',
          reason: 'addon_gateway_route_out_of_scope',
        },
        {
          slug: 'reserved-prefix-addon',
          name: 'reserved_prefix_promoted_attempt',
          reason: 'addon_gateway_route_out_of_scope',
        },
        {
          slug: 'voxel-imposter',
          name: 'voxel_imposter_promoted_attempt',
          reason: 'addon_gateway_route_out_of_scope',
        },
      ]);
      expect(warnings.length).toBeGreaterThanOrEqual(4);

      const listed = await mcpClient.listTools();
      const toolNames = listed.tools.map((t) => t.name);
      expect(toolNames).toHaveLength(4 + 11);
      expect(toolNames).toContain('themecanal_status');
      expect(toolNames).not.toContain('themecanal_slug_route_escape');
      expect(toolNames).not.toContain('null_prefix_promoted_attempt');
      expect(toolNames).not.toContain('reserved_prefix_promoted_attempt');
      expect(toolNames).not.toContain('voxel_imposter_promoted_attempt');

      const promotedCall = await mcpClient.callTool({
        name: 'themecanal_status',
        arguments: {},
      });
      expect(promotedCall.isError).toBeFalsy();
      expect(mock.invokeAddonRoute).toHaveBeenCalledWith({
        method: 'GET',
        route: '/wp-json/elementeer/v1/themecanal/status',
      });
    } finally {
      await Promise.allSettled([
        mcpClient.close(),
        server.close(),
        configured.close(),
      ]);
    }
  });
});
