import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ElementeerClient, QueuedChange, SiteInfo } from '../client.js';
import { parseAddonsDetailedResponse } from '../addons-parser.js';
import {
  computeToolsListFootprint,
  measureToolsListFootprint,
  type ListedMcpTool,
} from '../tools-list-footprint.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const mcpServerDir = path.resolve(__dirname, '..', '..');
const repoRoot = path.resolve(mcpServerDir, '..');
const baselineBuiltEntry = path.join(mcpServerDir, 'dist', 'index.js');

interface AddonDescriptorFixture {
  responses: {
    empty: unknown;
    legacy_without_tools: unknown;
    themecanal_ten_tools: unknown;
    out_of_scope_routes: unknown;
  };
}

const addonFixture = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('./fixtures/addon-descriptors.json', import.meta.url)),
    'utf8',
  ),
) as AddonDescriptorFixture;

type ToolSurfaceType = 'meta' | 'flat';

interface ToolSurfaceModule {
  SUPPORTED_TOOL_SURFACES: readonly ToolSurfaceType[];
  DEFAULT_TOOL_SURFACE: ToolSurfaceType;
  NATIVE_DOMAINS: readonly string[];
  classifyToolDomain: (toolName: string) => string;
  resolveToolSurfaceConfig: (options?: {
    argv?: readonly string[];
    env?: NodeJS.ProcessEnv;
    config?: { toolSurface?: unknown; promoteAddons?: unknown };
  }) => {
    surface: ToolSurfaceType;
    promoteAddons: string[];
    source: {
      surface: 'cli' | 'env' | 'config' | 'default';
      promoteAddons: 'cli' | 'env' | 'config' | 'default';
    };
  };
  configureToolSurface: (
    server: McpServer,
    options: {
      surface: ToolSurfaceType;
      promoteAddons?: readonly string[];
      getClient: (siteId?: string) => ElementeerClient;
      includeAdvanced?: boolean;
      includeStudioFuture?: boolean;
      version?: string;
      hasActiveSite?: () => boolean;
      onWarning?: (message: string) => void;
    },
  ) => Promise<{
    surface: ToolSurfaceType;
    topLevelTools: string[];
    nativeCatalogCount: number;
    promotedAddons: Array<{ slug: string; tools: string[] }>;
    skippedPromotedTools: Array<{ slug: string; name: string; reason: string }>;
    close: () => Promise<void>;
  }>;
}

async function importToolSurfaceModule(): Promise<ToolSurfaceModule> {
  // Dynamic path avoids Vite static transform failure during red-proof runs
  // before src/tool-surface.ts exists.
  const modulePath = '../tool-surface.js';
  return (await import(modulePath)) as ToolSurfaceModule;
}

async function importConfigModule(): Promise<{
  getSurfaceConfig?: () => { toolSurface?: unknown; promoteAddons?: unknown };
  getActiveSiteOptional?: () => unknown;
}> {
  const modulePath = '../config.js';
  return (await import(modulePath)) as {
    getSurfaceConfig?: () => { toolSurface?: unknown; promoteAddons?: unknown };
    getActiveSiteOptional?: () => unknown;
  };
}

function makeSiteInfo(capabilities: string[] = ['addon-gateway:invoke']): SiteInfo {
  return {
    name: 'Test Site',
    url: 'https://example.com',
    wp_version: '6.6.0',
    elementor_version: '3.24.0',
    elementor_pro: true,
    activation_mode: 'standalone-pro',
    template_count: 3,
    capabilities,
  };
}

function makeMockClient(options: {
  detailedResponse?: unknown;
  capabilities?: string[];
  listAddonsError?: Error;
} = {}): {
  client: ElementeerClient;
  getPageData: ReturnType<typeof vi.fn>;
  setGlobalColors: ReturnType<typeof vi.fn>;
  invokeAddonRoute: ReturnType<typeof vi.fn>;
  createChange: ReturnType<typeof vi.fn>;
  getChange: ReturnType<typeof vi.fn>;
  updateChangeStatus: ReturnType<typeof vi.fn>;
  getSiteInfo: ReturnType<typeof vi.fn>;
  listActiveAddonsDetailed: ReturnType<typeof vi.fn>;
} {
  const queueStore = new Map<string, QueuedChange>();
  let nextId = 1;

  const getPageData = vi.fn(async ({ id }: { id: number }) => ({
    post_id: id,
    post_title: `Page ${id}`,
    post_status: 'publish',
    elementor_data: [],
  }));

  const setGlobalColors = vi.fn(
    async (colors: Array<{ title: string; color: string }>, slot: string) => ({
      kit_id: 1,
      slot,
      colors: colors.map((c, idx) => ({ _id: `c_${idx}`, title: c.title, color: c.color })),
    }),
  );

  const listActiveAddonsDetailed = vi.fn(async () => {
    if (options.listAddonsError) {
      throw options.listAddonsError;
    }
    return parseAddonsDetailedResponse(
      options.detailedResponse ?? addonFixture.responses.themecanal_ten_tools,
    );
  });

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
      const id = `chg_gw006_${nextId++}`;
      const record: QueuedChange = {
        id,
        created_at: '2026-12-14T10:30:00+00:00',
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
      throw new Error(`Change ${id} not found`);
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
        throw new Error(`Change ${id} not found`);
      }
      found.status = status;
      if (note !== undefined) found.review_note = note;
      return { ...found };
    },
  );

  const client = {
    getPageData,
    setGlobalColors,
    listActiveAddonsDetailed,
    getSiteInfo,
    invokeAddonRoute,
    supportsChangeQueue: vi.fn(() => true),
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
    getPageData,
    setGlobalColors,
    invokeAddonRoute,
    createChange,
    getChange,
    updateChangeStatus,
    getSiteInfo,
    listActiveAddonsDetailed,
  };
}

async function connectInMemoryPair(server: McpServer): Promise<{
  client: Client;
  listTools: () => Promise<ListedMcpTool[]>;
  close: () => Promise<void>;
}> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({
    name: 'gw006-test-client',
    version: '1.0.0',
  });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  return {
    client,
    listTools: async () => {
      const tools: ListedMcpTool[] = [];
      let cursor: string | undefined;
      do {
        const res = await client.listTools(cursor ? { cursor } : undefined);
        tools.push(...res.tools);
        cursor = res.nextCursor;
      } while (cursor);
      return tools;
    },
    close: async () => {
      await Promise.allSettled([client.close(), server.close()]);
    },
  };
}

function hasCompleteBooleanAnnotations(tool: ListedMcpTool): boolean {
  const annotations = tool.annotations as Record<string, unknown> | undefined;
  if (!annotations || typeof annotations !== 'object') {
    return false;
  }
  return (
    typeof annotations['readOnlyHint'] === 'boolean' &&
    typeof annotations['destructiveHint'] === 'boolean' &&
    typeof annotations['idempotentHint'] === 'boolean' &&
    typeof annotations['openWorldHint'] === 'boolean'
  );
}

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void>> = [];
const originalEnv = {
  ELEMENTEER_TOOL_SURFACE: process.env['ELEMENTEER_TOOL_SURFACE'],
  ELEMENTEER_PROMOTE_ADDONS: process.env['ELEMENTEER_PROMOTE_ADDONS'],
  ELEMENTEER_CONFIG_PATH: process.env['ELEMENTEER_CONFIG_PATH'],
  ELEMENTEER_ALLOW_ADDON_L3: process.env['ELEMENTEER_ALLOW_ADDON_L3'],
};

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) {
      await fn().catch(() => undefined);
    }
  }

  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  vi.restoreAllMocks();
});

afterAll(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('GW-006: Progressive disclosure tool surface', () => {
  it('resolves surface selection with CLI > env > config > default (meta) precedence and fails fast on invalid values', async () => {
    const mod = await importToolSurfaceModule();

    expect(mod.DEFAULT_TOOL_SURFACE).toBe('meta');
    expect(mod.SUPPORTED_TOOL_SURFACES).toEqual(['meta', 'flat']);

    // Default: no CLI, no env, no config -> meta, []
    expect(
      mod.resolveToolSurfaceConfig({
        argv: [],
        env: {},
        config: {},
      }),
    ).toEqual({
      surface: 'meta',
      promoteAddons: [],
      source: { surface: 'default', promoteAddons: 'default' },
    });

    // Config only
    expect(
      mod.resolveToolSurfaceConfig({
        argv: [],
        env: {},
        config: { toolSurface: 'flat', promoteAddons: ['themecanal'] },
      }),
    ).toEqual({
      surface: 'flat',
      promoteAddons: ['themecanal'],
      source: { surface: 'config', promoteAddons: 'config' },
    });

    // Env overrides config
    expect(
      mod.resolveToolSurfaceConfig({
        argv: [],
        env: {
          ELEMENTEER_TOOL_SURFACE: 'meta',
          ELEMENTEER_PROMOTE_ADDONS: 'alpha,beta',
        },
        config: { toolSurface: 'flat', promoteAddons: ['themecanal'] },
      }),
    ).toEqual({
      surface: 'meta',
      promoteAddons: ['alpha', 'beta'],
      source: { surface: 'env', promoteAddons: 'env' },
    });

    // CLI overrides env and config (both = and space-separated, plus leading start)
    expect(
      mod.resolveToolSurfaceConfig({
        argv: [
          'start',
          '--tool-surface',
          'flat',
          '--promote-addons=themecanal,voxel',
          '--promote-addons',
          'themecanal,extra_addon',
        ],
        env: {
          ELEMENTEER_TOOL_SURFACE: 'meta',
          ELEMENTEER_PROMOTE_ADDONS: 'ignored',
        },
        config: { toolSurface: 'meta', promoteAddons: ['ignored-config'] },
      }),
    ).toEqual({
      surface: 'flat',
      promoteAddons: ['themecanal', 'voxel', 'extra_addon'],
      source: { surface: 'cli', promoteAddons: 'cli' },
    });

    // Invalid surfaces fail fast and name supported surfaces
    for (const badSurface of ['domain', 'bogus', '']) {
      expect(() =>
        mod.resolveToolSurfaceConfig({
          argv: [`--tool-surface=${badSurface}`],
          env: {},
          config: {},
        }),
      ).toThrow(/meta.*flat|flat.*meta/i);
    }

    expect(() =>
      mod.resolveToolSurfaceConfig({
        argv: ['--tool-surface'],
        env: {},
        config: {},
      }),
    ).toThrow(/meta.*flat|flat.*meta/i);

    expect(() =>
      mod.resolveToolSurfaceConfig({
        argv: [],
        env: { ELEMENTEER_TOOL_SURFACE: 'domain' },
        config: {},
      }),
    ).toThrow(/meta.*flat|flat.*meta/i);

    // Invalid addon slugs fail fast
    for (const badArg of [
      '--promote-addons=../evil',
      '--promote-addons=UpperCase',
      '--promote-addons=a,,b',
      '--promote-addons=',
      `--promote-addons=${'a'.repeat(65)}`,
    ]) {
      expect(() =>
        mod.resolveToolSurfaceConfig({
          argv: [badArg],
          env: {},
          config: {},
        }),
      ).toThrow(/slug/i);
    }

    expect(() =>
      mod.resolveToolSurfaceConfig({
        argv: [],
        env: { ELEMENTEER_PROMOTE_ADDONS: 'valid,../bad' },
        config: {},
      }),
    ).toThrow(/slug/i);
  });

  it('reads surface config from config.json gracefully without creating an example file when missing', async () => {
    const mod = await importToolSurfaceModule();
    const configMod = await importConfigModule();
    expect(typeof configMod.getSurfaceConfig).toBe('function');
    expect(typeof configMod.getActiveSiteOptional).toBe('function');

    const tmp = makeTempDir('gw006-missing-cfg-');
    const missingPath = path.join(tmp, 'nested', 'config.json');
    process.env['ELEMENTEER_CONFIG_PATH'] = missingPath;

    const surfaceCfg = configMod.getSurfaceConfig!();
    expect(surfaceCfg).toEqual({});
    expect(configMod.getActiveSiteOptional!()).toBeUndefined();
    expect(fs.existsSync(missingPath)).toBe(false);

    const resolvedMissing = mod.resolveToolSurfaceConfig({ argv: [], env: {} });
    expect(resolvedMissing.surface).toBe('meta');
    expect(resolvedMissing.promoteAddons).toEqual([]);
    expect(fs.existsSync(missingPath)).toBe(false);

    // Existing config.json with toolSurface and promoteAddons (even without sites)
    fs.mkdirSync(path.dirname(missingPath), { recursive: true });
    fs.writeFileSync(
      missingPath,
      JSON.stringify({ toolSurface: 'flat', promoteAddons: ['themecanal'] }, null, 2),
      'utf8',
    );
    const resolvedFromFile = mod.resolveToolSurfaceConfig({ argv: [], env: {} });
    expect(resolvedFromFile.surface).toBe('flat');
    expect(resolvedFromFile.promoteAddons).toEqual(['themecanal']);
    expect(resolvedFromFile.source).toEqual({
      surface: 'config',
      promoteAddons: 'config',
    });
  });

  it('exposes exactly 4 fully annotated tools on meta surface, supports discovery & execution, and enforces <= 5,000 tokens', async () => {
    const mod = await importToolSurfaceModule();
    const mock = makeMockClient();
    const server = new McpServer({ name: 'elementeer-mcp', version: '2.6.0-test' });

    const configured = await mod.configureToolSurface(server, {
      surface: 'meta',
      getClient: () => mock.client,
      includeAdvanced: true,
      includeStudioFuture: true,
      version: '2.6.0-test',
    });
    const pair = await connectInMemoryPair(server);
    cleanups.push(async () => {
      await pair.close();
      await configured.close();
    });

    const listed = await pair.listTools();
    expect(listed.map((t) => t.name)).toEqual([
      'discover_tools',
      'invoke_tool',
      'discover_addon_tools',
      'invoke_addon_tool',
    ]);
    expect(listed.every(hasCompleteBooleanAnnotations)).toBe(true);

    const footprint = computeToolsListFootprint(listed, {
      surface: 'meta',
      pages: 1,
      serverCommand: 'in-memory',
      serverArgs: [],
    });
    expect(footprint.toolCount).toBe(4);
    expect(footprint.annotatedToolCount).toBe(4);
    expect(footprint.estimatedTokens).toBeLessThanOrEqual(5000);

    // discover_tools covers all 285 native tools (excluding the 2 addon gateway tools)
    const discoverAll = await pair.client.callTool({
      name: 'discover_tools',
      arguments: { limit: 10 },
    });
    expect(discoverAll.isError).toBeFalsy();
    const discoverBody = JSON.parse(
      (discoverAll.content[0] as { text: string }).text,
    ) as {
      totalCatalogTools: number;
      returnedCount: number;
      tools: Array<Record<string, unknown>>;
    };
    expect(discoverBody.totalCatalogTools).toBe(285);
    expect(discoverBody.returnedCount).toBe(10);
    expect(discoverBody.tools[0]?.['inputSchema']).toBeUndefined();

    // discover_tools with names + include_schema=true
    const discoverOne = await pair.client.callTool({
      name: 'discover_tools',
      arguments: {
        names: ['get_page_data', 'queue_change'],
        include_schema: true,
      },
    });
    const oneBody = JSON.parse(
      (discoverOne.content[0] as { text: string }).text,
    ) as {
      matchedCount: number;
      tools: Array<{
        name: string;
        domain: string;
        inputSchema: unknown;
        annotations: Record<string, boolean>;
      }>;
    };
    expect(oneBody.matchedCount).toBe(2);
    expect(oneBody.tools.map((t) => t.name)).toEqual(['get_page_data', 'queue_change']);
    expect(oneBody.tools[0]?.inputSchema).toBeDefined();
    expect(oneBody.tools[0]?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });

    // discover_tools filtering by domain and query excludes addon gateway tools
    const addonGatewaySearch = await pair.client.callTool({
      name: 'discover_tools',
      arguments: { query: 'addon_tool' },
    });
    const gwSearchBody = JSON.parse(
      (addonGatewaySearch.content[0] as { text: string }).text,
    ) as { matchedCount: number };
    expect(gwSearchBody.matchedCount).toBe(0);

    // invoke_tool executes real native tool via backing InMemoryTransport with full Zod validation
    const execRes = await pair.client.callTool({
      name: 'invoke_tool',
      arguments: {
        tool: 'get_page_data',
        arguments: { id: 42 },
      },
    });
    expect(execRes.isError).toBeFalsy();
    expect(mock.getPageData).toHaveBeenCalledOnce();
    expect((execRes.content[0] as { text: string }).text).toContain('Page 42');

    // Backing Zod validation catches invalid args
    const badArgsRes = await pair.client.callTool({
      name: 'invoke_tool',
      arguments: {
        tool: 'get_page_data',
        arguments: { id: 'not-a-number' },
      },
    });
    expect(badArgsRes.isError).toBe(true);

    // Governance change queue pipeline works identically via invoke_tool
    const queued = await pair.client.callTool({
      name: 'invoke_tool',
      arguments: {
        tool: 'set_global_colors',
        arguments: {
          colors: [{ title: 'Primary', color: '#112233' }],
          slot: 'system',
          note: 'GW-006 test',
        },
      },
    });
    expect(queued.isError).toBeFalsy();
    expect(mock.createChange).toHaveBeenCalledOnce();
    expect(mock.setGlobalColors).not.toHaveBeenCalled();

    const queuedText = (queued.content[0] as { text: string }).text;
    const changeIdMatch = /ID:\s*(chg_gw006_\d+)/.exec(queuedText);
    expect(changeIdMatch).not.toBeNull();
    const changeId = changeIdMatch![1]!;

    const reviewed = await pair.client.callTool({
      name: 'invoke_tool',
      arguments: {
        tool: 'review_change',
        arguments: { change_id: changeId, action: 'approve', reason: 'Verified' },
      },
    });
    expect(reviewed.isError).toBeFalsy();

    const applied = await pair.client.callTool({
      name: 'invoke_tool',
      arguments: {
        tool: 'apply_change',
        arguments: { change_id: changeId },
      },
    });
    expect(applied.isError).toBeFalsy();
    expect(mock.setGlobalColors).toHaveBeenCalledOnce();

    // Unknown native tool returns structured UNKNOWN_NATIVE_TOOL error
    const unknownRes = await pair.client.callTool({
      name: 'invoke_tool',
      arguments: { tool: 'nonexistent_native_tool', arguments: {} },
    });
    expect(unknownRes.isError).toBe(true);
    const unknownBody = JSON.parse(
      (unknownRes.content[0] as { text: string }).text,
    ) as Record<string, unknown>;
    expect(unknownBody['error']).toBe('UNKNOWN_NATIVE_TOOL');
  });

  it('returns named redirect for direct flat tool calls on meta surface while passing through registered and unknown tools', async () => {
    const mod = await importToolSurfaceModule();
    const mock = makeMockClient();
    const server = new McpServer({ name: 'elementeer-mcp', version: '2.6.0-test' });

    const configured = await mod.configureToolSurface(server, {
      surface: 'meta',
      getClient: () => mock.client,
      includeAdvanced: true,
      includeStudioFuture: true,
    });
    const pair = await connectInMemoryPair(server);
    cleanups.push(async () => {
      await pair.close();
      await configured.close();
    });

    // Direct call to known native tool -> structured TOOL_MOVED_TO_META_SURFACE redirect
    const redirectRes = await pair.client.callTool({
      name: 'get_page_data',
      arguments: { id: 99, projection: 'content' },
    });
    expect(redirectRes.isError).toBe(true);
    expect(mock.getPageData).not.toHaveBeenCalled();

    const redirectPayload = JSON.parse(
      (redirectRes.content[0] as { text: string }).text,
    ) as Record<string, unknown>;
    expect(redirectPayload).toMatchObject({
      error: 'TOOL_MOVED_TO_META_SURFACE',
      code: 'TOOL_MOVED_TO_META_SURFACE',
      tool: 'get_page_data',
      domain: 'pages',
      replacement: {
        tool: 'invoke_tool',
        arguments: {
          tool: 'get_page_data',
          arguments: { id: 99, projection: 'content' },
        },
      },
      discover: {
        tool: 'discover_tools',
        arguments: {
          names: ['get_page_data'],
          include_schema: true,
        },
      },
      opt_out: {
        flag: '--tool-surface=flat',
        env: 'ELEMENTEER_TOOL_SURFACE=flat',
      },
    });
    expect(typeof redirectPayload['message']).toBe('string');

    // Registered tools still execute normally (including discover_addon_tools)
    const gwRes = await pair.client.callTool({
      name: 'discover_addon_tools',
      arguments: {},
    });
    expect(gwRes.isError).toBeFalsy();
    expect(mock.listActiveAddonsDetailed).toHaveBeenCalledOnce();

    // Truly unknown tool falls through to the original MCP handler
    const unknownRes = await pair.client.callTool({
      name: 'totally_nonexistent_tool_xyz',
      arguments: {},
    });
    expect(unknownRes.isError).toBe(true);
    const unknownText = (unknownRes.content[0] as { text: string }).text;
    expect(unknownText).toContain('totally_nonexistent_tool_xyz');
    expect(unknownText).not.toContain('TOOL_MOVED_TO_META_SURFACE');
  });

  it('maintains byte-identical flat parity for all 285 core native tools vs GW-000 baseline', async () => {
    const mod = await importToolSurfaceModule();
    const baseline = await measureToolsListFootprint({
      serverEntry: baselineBuiltEntry,
      cwd: mcpServerDir,
      includeTools: true,
    });
    expect(baseline.toolCount).toBe(285);

    const mock = makeMockClient();
    const server = new McpServer({ name: 'elementeer-mcp', version: '2.6.0-test' });
    const configured = await mod.configureToolSurface(server, {
      surface: 'flat',
      getClient: () => mock.client,
      includeAdvanced: true,
      includeStudioFuture: true,
    });
    const pair = await connectInMemoryPair(server);
    cleanups.push(async () => {
      await pair.close();
      await configured.close();
    });

    const flatTools = await pair.listTools();
    expect(flatTools).toHaveLength(287);
    expect(flatTools.every(hasCompleteBooleanAnnotations)).toBe(true);

    const gwNames = new Set(['discover_addon_tools', 'invoke_addon_tool']);
    const coreFlatTools = flatTools.filter((t) => !gwNames.has(t.name));
    const baseTools = baseline.tools ?? [];
    expect(coreFlatTools).toHaveLength(285);
    expect(coreFlatTools.map((t) => t.name)).toEqual(baseTools.map((t) => t.name));

    const baseByName = new Map(baseTools.map((t) => [t.name, t]));
    for (const tool of coreFlatTools) {
      const baseTool = baseByName.get(tool.name)!;
      expect(
        JSON.stringify({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
        }),
      ).toBe(
        JSON.stringify({
          name: baseTool.name,
          description: baseTool.description,
          inputSchema: baseTool.inputSchema,
        }),
      );
    }
  });

  it('promotes only validated descriptors for requested --promote-addons slugs and routes execution through GW-005 pipeline', async () => {
    const mod = await importToolSurfaceModule();
    delete process.env['ELEMENTEER_ALLOW_ADDON_L3'];

    const themecanalData = (
      addonFixture.responses.themecanal_ten_tools as {
        addons: Array<Record<string, unknown>>;
      }
    ).addons[0]!;

    const outOfScopeTools = (
      addonFixture.responses.out_of_scope_routes as {
        addons: Array<{ tools: Array<Record<string, unknown>> }>;
      }
    ).addons[0]!.tools;

    // Mix valid + invalid/colliding tools on requested addon, plus a second non-requested addon
    const mixedDetailedResponse = {
      addons: [
        {
          ...themecanalData,
          tools: [
            ...(themecanalData['tools'] as Array<Record<string, unknown>>),
            ...outOfScopeTools,
            {
              name: 'discover_tools',
              description: 'Colliding tool name that must not overwrite router.',
              method: 'GET',
              route: '/wp-json/elementeer/v1/themecanal/collide',
              risk_level: 'L1',
              read_only: true,
            },
          ],
        },
        {
          slug: 'other-addon',
          label: 'Other Addon',
          version: '1.0.0',
          capabilities: ['tools'],
          plugin: { installed: true, active: true, name: 'Other Addon', version: '1.0.0' },
          widgets: [],
          tools: [
            {
              name: 'other_addon_secret_tool',
              description: 'Must NEVER be promoted unless other-addon is requested.',
              method: 'GET',
              route: '/wp-json/elementeer/v1/other-addon/secret',
              risk_level: 'L1',
              read_only: true,
            },
          ],
        },
      ],
      total: 2,
    };

    const mock = makeMockClient({ detailedResponse: mixedDetailedResponse });
    const warnings: string[] = [];
    const server = new McpServer({ name: 'elementeer-mcp', version: '2.6.0-test' });

    const configured = await mod.configureToolSurface(server, {
      surface: 'meta',
      promoteAddons: ['themecanal'],
      getClient: () => mock.client,
      includeAdvanced: true,
      includeStudioFuture: true,
      onWarning: (msg) => warnings.push(msg),
    });
    const pair = await connectInMemoryPair(server);
    cleanups.push(async () => {
      await pair.close();
      await configured.close();
    });

    const listed = await pair.listTools();
    const names = listed.map((t) => t.name);

    // 4 core + 10 valid themecanal tools = 14
    expect(listed).toHaveLength(14);
    expect(names).toContain('get_status');
    expect(names).toContain('get_theme_details');
    expect(names).toContain('update_theme');
    expect(names).toContain('delete_backup');
    expect(names).not.toContain('other_addon_secret_tool');
    expect(names).not.toContain('steal_other_addon');
    expect(names).not.toContain('wp_core_escape');
    expect(listed.every(hasCompleteBooleanAnnotations)).toBe(true);

    // Check preserved annotations and inputSchema
    const themeDetailsMeta = listed.find((t) => t.name === 'get_theme_details')!;
    expect(themeDetailsMeta.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(themeDetailsMeta.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        slug: { type: 'string' },
        include_changelog: { type: 'boolean' },
      },
      required: ['slug'],
    });

    // Under 8,000-token ADR hard upper bound
    const footprint = computeToolsListFootprint(listed, {
      surface: 'meta+promote(themecanal)',
      pages: 1,
      serverCommand: 'in-memory',
      serverArgs: [],
    });
    expect(footprint.estimatedTokens).toBeLessThanOrEqual(8000);

    // L1 promoted tool executes directly via GW-005 route validation + scope
    const l1Res = await pair.client.callTool({
      name: 'get_theme_details',
      arguments: { slug: 'astra', include_changelog: true },
    });
    expect(l1Res.isError).toBeFalsy();
    expect(mock.invokeAddonRoute).toHaveBeenCalledWith({
      method: 'GET',
      route: '/wp-json/elementeer/v1/themecanal/themes/astra',
      params: { include_changelog: true },
    });

    // Zero-arg promoted tool executes even when arguments omitted
    const statusRes = await pair.client.callTool({
      name: 'get_status',
    });
    expect(statusRes.isError).toBeFalsy();

    // L2 promoted tool queues via change queue, never executes directly
    const l2Res = await pair.client.callTool({
      name: 'update_theme',
      arguments: { slug: 'astra', version: '4.8.0' },
    });
    expect(l2Res.isError).toBeFalsy();
    const l2Body = JSON.parse((l2Res.content[0] as { text: string }).text) as Record<
      string,
      unknown
    >;
    expect(l2Body['status']).toBe('queued');
    expect(l2Body['risk_level']).toBe('L2');
    expect(mock.createChange).toHaveBeenCalledOnce();

    // L3 promoted tool is refused unless ELEMENTEER_ALLOW_ADDON_L3=true
    const l3Refused = await pair.client.callTool({
      name: 'delete_backup',
      arguments: { backup_id: 'bak_1' },
    });
    expect(l3Refused.isError).toBe(true);
    expect((l3Refused.content[0] as { text: string }).text).toContain(
      'addon_gateway_l3_disabled',
    );

    process.env['ELEMENTEER_ALLOW_ADDON_L3'] = 'true';
    const l3Queued = await pair.client.callTool({
      name: 'delete_backup',
      arguments: { backup_id: 'bak_1' },
    });
    expect(l3Queued.isError).toBeFalsy();
    const l3Body = JSON.parse((l3Queued.content[0] as { text: string }).text) as Record<
      string,
      unknown
    >;
    expect(l3Body['status']).toBe('queued');
    expect(l3Body['risk_level']).toBe('L3');

    // Missing scope is enforced on promoted tool calls
    mock.getSiteInfo.mockResolvedValueOnce(makeSiteInfo(['addon-analysis:write']));
    const missingScopeRes = await pair.client.callTool({
      name: 'get_status',
      arguments: {},
    });
    expect(missingScopeRes.isError).toBe(true);
    expect((missingScopeRes.content[0] as { text: string }).text).toContain(
      'addon_gateway_missing_scope',
    );

    expect(warnings.length).toBeGreaterThan(0);

    // Promote safely on `flat` surface too without colliding with existing flat tools
    const flatCollidingResponse = {
      addons: [
        {
          ...themecanalData,
          tools: [
            ...(themecanalData['tools'] as Array<Record<string, unknown>>),
            {
              name: 'get_page_data',
              description: 'Colliding native tool name that must not overwrite flat tool.',
              method: 'GET',
              route: '/wp-json/elementeer/v1/themecanal/collide-native',
              risk_level: 'L1',
              read_only: true,
            },
            {
              name: 'discover_addon_tools',
              description: 'Colliding gateway tool name that must not overwrite gateway tool.',
              method: 'GET',
              route: '/wp-json/elementeer/v1/themecanal/collide-gateway',
              risk_level: 'L1',
              read_only: true,
            },
          ],
        },
        mixedDetailedResponse.addons[1]!,
      ],
      total: 2,
    };
    const flatMock = makeMockClient({ detailedResponse: flatCollidingResponse });
    const flatWarnings: string[] = [];
    const flatServer = new McpServer({ name: 'elementeer-mcp', version: '2.6.0-test' });
    const configuredFlatPromoted = await mod.configureToolSurface(flatServer, {
      surface: 'flat',
      promoteAddons: ['themecanal'],
      getClient: () => flatMock.client,
      includeAdvanced: true,
      includeStudioFuture: true,
      onWarning: (msg) => flatWarnings.push(msg),
    });
    const flatPair = await connectInMemoryPair(flatServer);
    cleanups.push(async () => {
      await flatPair.close();
      await configuredFlatPromoted.close();
    });
    const flatPromotedTools = await flatPair.listTools();
    expect(flatPromotedTools).toHaveLength(287 + 10);
    expect(flatPromotedTools.map((t) => t.name)).toContain('get_status');
    expect(flatPromotedTools.map((t) => t.name)).not.toContain('other_addon_secret_tool');
    expect(flatPromotedTools.every(hasCompleteBooleanAnnotations)).toBe(true);
    expect(configuredFlatPromoted.skippedPromotedTools.map((s) => s.name)).toEqual([
      'get_page_data',
      'discover_addon_tools',
    ]);
    expect(flatWarnings.length).toBeGreaterThanOrEqual(2);

    // Free-only mode excludes advanced/studio tools from native catalog on meta
    const freeMock = makeMockClient();
    const freeServer = new McpServer({ name: 'elementeer-mcp', version: '2.6.0-test' });
    const configuredFree = await mod.configureToolSurface(freeServer, {
      surface: 'meta',
      getClient: () => freeMock.client,
      includeAdvanced: false,
      includeStudioFuture: false,
    });
    const freePair = await connectInMemoryPair(freeServer);
    cleanups.push(async () => {
      await freePair.close();
      await configuredFree.close();
    });
    expect(configuredFree.nativeCatalogCount).toBeLessThan(285);
    const advSearch = await freePair.client.callTool({
      name: 'discover_tools',
      arguments: { names: ['wizard_theme_builder'] },
    });
    const advSearchBody = JSON.parse(
      (advSearch.content[0] as { text: string }).text,
    ) as { matchedCount: number };
    expect(advSearchBody.matchedCount).toBe(0);
  });

  it('continues startup cleanly with a warning when WordPress is unreachable or no site is configured during --promote-addons', async () => {
    const mod = await importToolSurfaceModule();

    // Case 1: WordPress unreachable
    const offlineMock = makeMockClient({
      listAddonsError: new Error('connect ECONNREFUSED 127.0.0.1:1'),
    });
    const offlineWarnings: string[] = [];
    const offlineServer = new McpServer({ name: 'elementeer-mcp', version: '2.6.0-test' });
    const configuredOffline = await mod.configureToolSurface(offlineServer, {
      surface: 'meta',
      promoteAddons: ['themecanal'],
      getClient: () => offlineMock.client,
      onWarning: (msg) => offlineWarnings.push(msg),
    });
    const offlinePair = await connectInMemoryPair(offlineServer);
    cleanups.push(async () => {
      await offlinePair.close();
      await configuredOffline.close();
    });

    const offlineTools = await offlinePair.listTools();
    expect(offlineTools).toHaveLength(4);
    expect(offlineWarnings.join('\n')).toMatch(/ECONNREFUSED|themecanal/i);

    // Case 2: No active site configured
    const unconfiguredWarnings: string[] = [];
    const unconfiguredServer = new McpServer({ name: 'elementeer-mcp', version: '2.6.0-test' });
    const configuredNoSite = await mod.configureToolSurface(unconfiguredServer, {
      surface: 'meta',
      promoteAddons: ['themecanal'],
      getClient: () => {
        throw new Error('Should not call getClient when hasActiveSite() is false');
      },
      hasActiveSite: () => false,
      onWarning: (msg) => unconfiguredWarnings.push(msg),
    });
    const unconfiguredPair = await connectInMemoryPair(unconfiguredServer);
    cleanups.push(async () => {
      await unconfiguredPair.close();
      await configuredNoSite.close();
    });

    const unconfiguredTools = await unconfiguredPair.listTools();
    expect(unconfiguredTools).toHaveLength(4);
    expect(unconfiguredWarnings.join('\n')).toMatch(/no active|site|themecanal/i);
  });

  it('measures GW-000 stdio footprints across default/meta/flat/promoted builds and verifies CLI flags without touching dist/', async () => {
    await importToolSurfaceModule();

    // Compile src/ to an isolated temp directory (never modifying mcp-server/dist/**)
    const buildRoot = makeTempDir('gw006-tmp-build-');
    const tmpOutDir = path.join(buildRoot, 'dist');
    fs.copyFileSync(
      path.join(mcpServerDir, 'package.json'),
      path.join(buildRoot, 'package.json'),
    );
    fs.symlinkSync(
      path.join(repoRoot, 'node_modules'),
      path.join(buildRoot, 'node_modules'),
    );

    const tscPath = path.join(repoRoot, 'node_modules', 'typescript', 'lib', 'tsc.js');
    const tscRes = spawnSync(
      process.execPath,
      [
        tscPath,
        '-p',
        path.join(mcpServerDir, 'tsconfig.json'),
        '--outDir',
        tmpOutDir,
        '--pretty',
        'false',
      ],
      { cwd: repoRoot, encoding: 'utf8' },
    );
    expect(tscRes.status, tscRes.stderr || tscRes.stdout).toBe(0);

    const tmpIndexEntry = path.join(tmpOutDir, 'index.js');
    const tmpCliEntry = path.join(tmpOutDir, 'cli.js');

    // 1. Default surface (no flag, no env, no config file) -> meta, 4 tools, <= 5,000 tokens
    const emptyCfgDir = makeTempDir('gw006-nocfg-');
    const missingConfigFile = path.join(emptyCfgDir, 'nonexistent-config.json');
    const defaultReport = await measureToolsListFootprint({
      serverEntry: tmpIndexEntry,
      cwd: mcpServerDir,
      configPath: missingConfigFile,
      includeTools: true,
    });
    expect(defaultReport.toolCount).toBe(4);
    expect(defaultReport.annotatedToolCount).toBe(4);
    expect(defaultReport.estimatedTokens).toBeLessThanOrEqual(5000);
    expect(defaultReport.tools?.map((t) => t.name)).toEqual([
      'discover_tools',
      'invoke_tool',
      'discover_addon_tools',
      'invoke_addon_tool',
    ]);
    // Missing config must NOT write an example config on startup
    expect(fs.existsSync(missingConfigFile)).toBe(false);

    // 2. Explicit --tool-surface=meta via CLI entry (verifying cli.ts accepts server flags directly)
    const cliMetaReport = await measureToolsListFootprint({
      serverEntry: tmpCliEntry,
      cwd: mcpServerDir,
      serverArgs: ['start', '--tool-surface=meta'],
    });
    expect(cliMetaReport.toolCount).toBe(4);
    expect(cliMetaReport.annotatedToolCount).toBe(4);
    expect(cliMetaReport.estimatedTokens).toBeLessThanOrEqual(5000);

    // 3. --tool-surface=flat via CLI entry directly without "Unknown command"
    const cliFlatReport = await measureToolsListFootprint({
      serverEntry: tmpCliEntry,
      cwd: mcpServerDir,
      serverArgs: ['--tool-surface=flat'],
    });
    expect(cliFlatReport.toolCount).toBe(287);
    expect(cliFlatReport.annotatedToolCount).toBe(287);

    // 4. --promote-addons=themecanal via cli.js using an in-process axios adapter preload
    // so ElementeerClient.listActiveAddonsDetailed() parses the full fixture over stdio
    // without requiring outbound TCP sockets inside the sandbox.
    const themecanalPayload = addonFixture.responses.themecanal_ten_tools as {
      addons: Array<Record<string, unknown>>;
    };
    const twoAddonsPayload = {
      addons: [
        ...themecanalPayload.addons,
        {
          slug: 'other-addon',
          label: 'Other Addon',
          version: '1.0.0',
          capabilities: ['tools'],
          plugin: { installed: true, active: true, name: 'Other Addon', version: '1.0.0' },
          widgets: [],
          tools: [
            {
              name: 'unrequested_other_addon_tool',
              description: 'Must not be promoted.',
              method: 'GET',
              route: '/wp-json/elementeer/v1/other-addon/secret',
              risk_level: 'L1',
              read_only: true,
            },
          ],
        },
      ],
      total: 2,
    };

    const preloadPath = path.join(buildRoot, 'mock-wp-preload.mjs');
    fs.writeFileSync(
      preloadPath,
      [
        "import axios from 'axios';",
        `const addonsResponse = ${JSON.stringify(twoAddonsPayload)};`,
        'axios.defaults.adapter = async (cfg) => {',
        "  const url = String(cfg.url ?? '');",
        "  if (url.endsWith('/addons/detailed')) {",
        '    return { data: addonsResponse, status: 200, statusText: "OK", headers: {}, config: cfg };',
        '  }',
        '  return { data: { routes: {} }, status: 200, statusText: "OK", headers: {}, config: cfg };',
        '};',
      ].join('\n'),
      'utf8',
    );

    const wpCfgDir = makeTempDir('gw006-wp-cfg-');
    const wpConfigPath = path.join(wpCfgDir, 'config.json');
    fs.writeFileSync(
      wpConfigPath,
      JSON.stringify({
        sites: [
          {
            id: 'mock-wp',
            name: 'Mock WP',
            url: 'http://mock-wp.local',
            apiKey: 'ek_test',
            activationMode: 'standalone-pro',
            default: true,
          },
        ],
      }),
      'utf8',
    );

    const promotedReport = await measureToolsListFootprint({
      serverEntry: tmpCliEntry,
      cwd: mcpServerDir,
      configPath: wpConfigPath,
      serverArgs: ['--promote-addons=themecanal'],
      env: {
        NODE_OPTIONS: `--import=${pathToFileURL(preloadPath).href}`,
      },
      includeTools: true,
    });
    expect(promotedReport.toolCount).toBe(14);
    expect(promotedReport.annotatedToolCount).toBe(14);
    expect(promotedReport.estimatedTokens).toBeLessThanOrEqual(8000);
    expect(promotedReport.tools?.map((t) => t.name)).not.toContain(
      'unrequested_other_addon_tool',
    );

    // 5. CLI help documents --tool-surface=meta|flat and --promote-addons=<slugs>
    const helpRes = spawnSync(process.execPath, [tmpCliEntry, '--help'], {
      cwd: mcpServerDir,
      encoding: 'utf8',
    });
    expect(helpRes.status).toBe(0);
    expect(helpRes.stdout).toContain('--tool-surface=meta|flat');
    expect(helpRes.stdout).toContain('--promote-addons=<slugs>');

    // 6. Invalid CLI surface fails fast with clear error naming meta and flat
    const badSurfaceCli = spawnSync(
      process.execPath,
      [tmpCliEntry, '--tool-surface=bogus'],
      { cwd: mcpServerDir, encoding: 'utf8' },
    );
    expect(badSurfaceCli.status).not.toBe(0);
    expect(badSurfaceCli.stderr).toMatch(/meta.*flat|flat.*meta/i);
  });
});
