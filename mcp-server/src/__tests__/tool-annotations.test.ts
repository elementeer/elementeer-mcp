import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ElementeerClient } from '../client.js';
import {
  findUnassignedToolNames,
  getToolTierAssignment,
  GOVERNANCE_LEVELS,
  REGISTERED_TOOL_NAMES,
  TOOL_TIER_ASSIGNMENTS,
} from '../product-tiers.js';
import { measureToolsListFootprint, type ListedMcpTool } from '../tools-list-footprint.js';
import * as toolsIndex from '../tools/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const mcpServerDir = path.resolve(__dirname, '..', '..');
const builtServerEntry = path.join(mcpServerDir, 'dist', 'index.js');

const ANNOTATION_HINT_KEYS = [
  'readOnlyHint',
  'destructiveHint',
  'idempotentHint',
  'openWorldHint',
] as const;

const UNTIERED_B3_TOOLS = [
  'verify_tool_registration',
  'voxel_marketplace_wizard',
  'patch_widget',
  'apply_content_map',
  'session_begin',
  'session_end',
  'session_restore',
  'site_protect',
  'site_unprotect',
  'site_protected',
  'insert_widget',
  'remove_widget',
  'move_widget',
  'clone_widget',
  'request_screenshot',
] as const;

const OPEN_WORLD_TOOLS = [
  'search_stock_images',
  'generate_ai_image',
  'sideload_stock_image',
  'batch_translate_strings',
  'translate_media_metadata',
  'plan_rebuild_strategy',
  'critique_rebuild_strategy',
  'critique_elementor_output',
] as const;

interface ToolAnnotationsShape {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

interface ToolAnnotationEntryShape {
  name: string;
  tier: 'free' | 'advanced' | 'studio_future';
  governanceLevel: 'L0' | 'L1' | 'L2' | 'L3';
  annotations: ToolAnnotationsShape;
  rationale?: string;
}

interface ToolAnnotationsModule {
  deriveDefaultAnnotationsFromGovernance: (
    level: 'L0' | 'L1' | 'L2' | 'L3',
  ) => ToolAnnotationsShape;
  TOOL_ANNOTATIONS: Record<string, ToolAnnotationsShape>;
  TOOL_ANNOTATION_ENTRIES: ToolAnnotationEntryShape[];
  getToolAnnotations: (toolName: string) => ToolAnnotationsShape | undefined;
  requireToolAnnotations: (toolName: string) => ToolAnnotationsShape;
  isCompleteToolAnnotations: (value: unknown) => value is ToolAnnotationsShape;
  assertValidToolAnnotations: (toolName: string, value: unknown) => ToolAnnotationsShape;
}

async function importToolAnnotationsModule(): Promise<ToolAnnotationsModule> {
  // Dynamic path prevents Vite static transform errors during red-proof runs
  // against the unmodified base commit before src/tool-annotations.ts exists.
  const modulePath = '../tool-annotations.js';
  return (await import(modulePath)) as ToolAnnotationsModule;
}

function makeMockGetClient(): (siteId?: string) => ElementeerClient {
  return () => ({} as ElementeerClient);
}

async function listToolsInMemory(server: McpServer): Promise<ListedMcpTool[]> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({
    name: 'gw003-annotation-test-client',
    version: '1.0.0',
  });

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

function hasCompleteBooleanAnnotations(tool: ListedMcpTool): boolean {
  const annotations = tool.annotations as Record<string, unknown> | undefined;
  if (!annotations || typeof annotations !== 'object') {
    return false;
  }
  return ANNOTATION_HINT_KEYS.every((key) => typeof annotations[key] === 'boolean');
}

const activeServers: McpServer[] = [];

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) {
      await srv.close().catch(() => undefined);
    }
  }
});

const GW005_GATEWAY_TOOLS = new Set([
  'discover_addon_tools',
  'invoke_addon_tool',
]);

describe('GW-003: Native MCP tool annotations', () => {
  it('registers all 287 native tools with complete boolean MCP annotations in tools/list', async () => {
    const server = new McpServer({ name: 'elementeer-mcp', version: '0.0.0-test' });
    activeServers.push(server);
    toolsIndex.registerAllTools(server, makeMockGetClient());

    const listed = await listToolsInMemory(server);
    expect(listed).toHaveLength(287);

    const missingOrIncomplete = listed
      .filter((tool) => !hasCompleteBooleanAnnotations(tool))
      .map((tool) => tool.name);

    expect(missingOrIncomplete).toEqual([]);
  });

  it('closes register B3 by assigning tiers and governance levels to all 287 tools', async () => {
    const server = new McpServer({ name: 'elementeer-mcp', version: '0.0.0-test' });
    activeServers.push(server);
    toolsIndex.registerAllTools(server, makeMockGetClient());

    const listed = await listToolsInMemory(server);
    const runtimeNames = listed.map((tool) => tool.name);

    expect(findUnassignedToolNames()).toEqual([]);
    expect(REGISTERED_TOOL_NAMES).toHaveLength(runtimeNames.length);
    expect(TOOL_TIER_ASSIGNMENTS).toHaveLength(runtimeNames.length);
    expect(new Set(REGISTERED_TOOL_NAMES)).toEqual(new Set(runtimeNames));

    for (const toolName of UNTIERED_B3_TOOLS) {
      const assignment = getToolTierAssignment(toolName);
      expect(assignment, `Expected tier assignment for B3 tool "${toolName}"`).toBeDefined();
      expect(assignment?.tier).toBe('free');
      expect(['L0', 'L1', 'L2', 'L3']).toContain(GOVERNANCE_LEVELS[toolName]);
    }
  });

  it('derives all listed tool annotations from the single authoritative tool-annotations table', async () => {
    const mod = await importToolAnnotationsModule();
    const server = new McpServer({ name: 'elementeer-mcp', version: '0.0.0-test' });
    activeServers.push(server);
    toolsIndex.registerAllTools(server, makeMockGetClient());

    const listed = await listToolsInMemory(server);
    expect(mod.TOOL_ANNOTATION_ENTRIES).toHaveLength(listed.length);
    expect(Object.keys(mod.TOOL_ANNOTATIONS).sort()).toEqual(
      listed.map((tool) => tool.name).sort(),
    );

    for (const tool of listed) {
      const expected = mod.getToolAnnotations(tool.name);
      expect(expected, `Missing TOOL_ANNOTATIONS entry for "${tool.name}"`).toBeDefined();
      expect(mod.isCompleteToolAnnotations(expected)).toBe(true);
      expect(tool.annotations).toEqual(expected);
    }

    // Open-world tools vs closed-world WP/bridge tools
    const openWorldSet = new Set<string>(OPEN_WORLD_TOOLS);
    for (const entry of mod.TOOL_ANNOTATION_ENTRIES) {
      expect(entry.annotations.openWorldHint).toBe(openWorldSet.has(entry.name));
    }

    // Read-only diagnostics and planning/critique tools
    for (const readOnlyTool of [
      'verify_tool_registration',
      'site_protected',
      'audit_unused_media',
      'scan_accessibility',
      'plan_brand_adaptation',
      'plan_rebuild_strategy',
      'critique_rebuild_strategy',
      'critique_elementor_output',
      'suggest_pipeline_path',
      'evaluate_page_editability',
      'mass_export',
    ]) {
      const hint = mod.requireToolAnnotations(readOnlyTool);
      expect(hint.readOnlyHint, `${readOnlyTool} must be readOnlyHint=true`).toBe(true);
      expect(hint.destructiveHint, `${readOnlyTool} must be destructiveHint=false`).toBe(false);
      expect(hint.idempotentHint, `${readOnlyTool} must be idempotentHint=true`).toBe(true);
    }

    // create_form_light preserves L1 in GOVERNANCE_LEVELS for handler compatibility
    // while accurately advertising pure in-memory JSON generation as readOnly
    expect(GOVERNANCE_LEVELS['create_form_light']).toBe('L1');
    expect(mod.requireToolAnnotations('create_form_light')).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });

    // B3 specific semantic assertions
    expect(mod.requireToolAnnotations('insert_widget')).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });
    expect(mod.requireToolAnnotations('clone_widget')).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });
    expect(mod.requireToolAnnotations('remove_widget')).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(mod.requireToolAnnotations('session_restore')).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(mod.requireToolAnnotations('patch_widget')).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(mod.requireToolAnnotations('apply_content_map')).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(mod.requireToolAnnotations('queue_change')).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });
  });

  it('fails when a new tool is registered without complete MCP annotations', async () => {
    const server = new McpServer({ name: 'elementeer-mcp', version: '0.0.0-test' });
    activeServers.push(server);
    toolsIndex.registerAllTools(server, makeMockGetClient());

    // Registering via server.tool without table entry or explicit annotations must fail
    expect(() =>
      server.tool(
        'synthetic_unannotated_tool',
        'A synthetic tool missing annotations',
        { site_id: z.string().optional() },
        async () => ({ content: [{ type: 'text', text: 'ok' }] }),
      ),
    ).toThrow(/annotation/i);

    // Partial annotations must also fail
    expect(() =>
      server.tool(
        'synthetic_partial_annotation_tool',
        'A synthetic tool with incomplete annotations',
        { site_id: z.string().optional() },
        { readOnlyHint: true } as unknown as Record<string, boolean>,
        async () => ({ content: [{ type: 'text', text: 'ok' }] }),
      ),
    ).toThrow(/annotation/i);

    // Registering via server.registerTool without annotations must also fail
    expect(() =>
      server.registerTool(
        'synthetic_register_tool_unannotated',
        {
          description: 'A synthetic registerTool call without annotations',
          inputSchema: { site_id: z.string().optional() },
        },
        async () => ({ content: [{ type: 'text', text: 'ok' }] }),
      ),
    ).toThrow(/annotation/i);

    // Registering with explicit complete annotations succeeds (e.g. future GW-005/GW-006 tools)
    expect(() =>
      server.tool(
        'synthetic_valid_gateway_tool',
        'A synthetic tool carrying complete annotations',
        { site_id: z.string().optional() },
        {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        async () => ({ content: [{ type: 'text', text: 'ok' }] }),
      ),
    ).not.toThrow();

    // Also verify registrar helper rejects an unannotated new registrar tool
    const registrarServer = new McpServer({ name: 'registrar-test', version: '0.0.0-test' });
    activeServers.push(registrarServer);
    const registerToolSet = (toolsIndex as Record<string, unknown>)['registerToolSet'] as
      | ((
          registrars: ReadonlyArray<
            (s: McpServer, g: (siteId?: string) => ElementeerClient) => void
          >,
          s: McpServer,
          g: (siteId?: string) => ElementeerClient,
        ) => void)
      | undefined;

    expect(typeof registerToolSet).toBe('function');
    expect(() =>
      registerToolSet!(
        [
          (srv) => {
            srv.tool(
              'synthetic_new_registrar_tool',
              'Missing from tool-annotations.ts',
              {},
              async () => ({ content: [{ type: 'text', text: 'ok' }] }),
            );
          },
        ],
        registrarServer,
        makeMockGetClient(),
      ),
    ).toThrow(/annotation/i);

    const listedAfterValid = await listToolsInMemory(server);
    const syntheticTool = listedAfterValid.find((t) => t.name === 'synthetic_valid_gateway_tool');
    expect(syntheticTool?.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
  });

  it('keeps all 285 base tool names, descriptions, and inputSchemas byte-identical to the 2.5.7 base build', async () => {
    const baseReport = await measureToolsListFootprint({
      serverEntry: builtServerEntry,
      cwd: mcpServerDir,
      includeTools: true,
    });

    expect(baseReport.toolCount).toBe(285);
    const baseTools = baseReport.tools ?? [];

    const server = new McpServer({ name: 'elementeer-mcp', version: '0.0.0-test' });
    activeServers.push(server);
    toolsIndex.registerAllTools(server, makeMockGetClient());
    const currentTools = await listToolsInMemory(server);

    expect(currentTools).toHaveLength(baseTools.length + GW005_GATEWAY_TOOLS.size);
    expect(currentTools).toHaveLength(287);

    const currentBaseTools = currentTools.filter((tool) => !GW005_GATEWAY_TOOLS.has(tool.name));
    expect(currentBaseTools).toHaveLength(baseTools.length);

    const baseByName = new Map(baseTools.map((tool) => [tool.name, tool]));
    for (const currentTool of currentBaseTools) {
      const baseTool = baseByName.get(currentTool.name);
      expect(baseTool, `Unexpected tool "${currentTool.name}"`).toBeDefined();

      const currentCore = JSON.stringify({
        name: currentTool.name,
        description: currentTool.description,
        inputSchema: currentTool.inputSchema,
      });
      const baseCore = JSON.stringify({
        name: baseTool!.name,
        description: baseTool!.description,
        inputSchema: baseTool!.inputSchema,
      });

      expect(currentCore, `Schema/description drift for "${currentTool.name}"`).toBe(baseCore);
    }

    // Registration order of the 285 base tools also stays byte-identical
    expect(currentBaseTools.map((tool) => tool.name)).toEqual(baseTools.map((tool) => tool.name));
  });
});
