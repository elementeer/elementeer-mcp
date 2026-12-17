import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { getClient } from '../config.js';
import { registerAllTools } from '../tools/index.js';
const __filename = fileURLToPath(import.meta.url);
export const NATIVE_DOMAINS = [
    'sites',
    'pages',
    'templates',
    'governance',
    'design',
    'content',
    'forms-popups',
    'seo-performance',
    'translation',
    'wizards-planning',
    'verticals',
    'addons',
];
export const DOMAIN_DEFINITIONS = [
    {
        id: 'sites',
        label: 'Sites & Environment',
        summary: 'Site registry, active site context, settings, fingerprint, destination capabilities, and environment inspection.',
    },
    {
        id: 'pages',
        label: 'Elementor Pages',
        summary: 'Elementor page listing, projection-aware page data reads, updates, diffs, deltas, rendering, and editability checks.',
    },
    {
        id: 'templates',
        label: 'Templates & Library',
        summary: 'Elementor template CRUD, library audit, composition, section extraction, and premium library assets.',
    },
    {
        id: 'governance',
        label: 'Governance & Change Queue',
        summary: 'Write validation, L2 change queue (queue/list/review/apply), permissions management, staging workflows, and control plane.',
    },
    {
        id: 'design',
        label: 'Global Styles & Brand Design',
        summary: 'Global colors, typography, design tokens, brand adaptation, and output critique.',
    },
    {
        id: 'content',
        label: 'WordPress Content, Menus & Media',
        summary: 'Posts, pages, taxonomies, navigation menus, media library, stock images, and import/export.',
    },
    {
        id: 'forms-popups',
        label: 'Forms & Popups',
        summary: 'Elementor forms, form templates, form migration, and popup creation.',
    },
    {
        id: 'seo-performance',
        label: 'SEO, Performance & Accessibility',
        summary: 'SEO metadata, performance reports, cache flush, asset optimization, database cleanup, and Ally accessibility scans.',
    },
    {
        id: 'translation',
        label: 'Translation & Localization',
        summary: 'Translation coverage analysis, batch string translation, and multilingual media metadata.',
    },
    {
        id: 'wizards-planning',
        label: 'Wizards, Assessment & Planning',
        summary: 'Site assessments, recommendations, intent routing, rebuild planning, and guided setup wizards.',
    },
    {
        id: 'verticals',
        label: 'Verticals (WooCommerce, LMS, Booking, Charity, Voxel)',
        summary: 'Domain-specific workflows for ecommerce, learning management, bookings, fundraising, and directory sites.',
    },
    {
        id: 'addons',
        label: 'Elementor Addon Adapters',
        summary: 'Ecosystem adapters for Essential Addons, Ultimate Addons, Crocoblock, PowerPack, Happy Addons, ElementsKit, Premium Addons, and The Plus Addons.',
    },
];
/**
 * Classifies a native Elementeer tool name into one of the 12 functional domains.
 */
export function classifyToolDomain(toolName) {
    const n = toolName.toLowerCase();
    if (n.includes('essential_addons') ||
        n.includes('ultimate_addons') ||
        n.includes('crocoblock') ||
        n.includes('jet_') ||
        n.includes('powerpack') ||
        n.includes('happy_addons') ||
        n.includes('elementskit') ||
        n.includes('premium_addons') ||
        n.includes('the_plus') ||
        n.includes('plus_addons') ||
        n.includes('addon')) {
        return 'addons';
    }
    if (n.includes('woocommerce') ||
        n.includes('woo_') ||
        n.includes('lms') ||
        n.includes('course') ||
        n.includes('charity') ||
        n.includes('donation') ||
        n.includes('booking') ||
        n.includes('appointment') ||
        n.includes('voxel')) {
        return 'verticals';
    }
    if (n.includes('change_queue') ||
        n.includes('queue_change') ||
        n.includes('review_change') ||
        n.includes('apply_change') ||
        n.includes('validate_elementor') ||
        n.includes('permission') ||
        n.includes('staging') ||
        n.includes('control_plane') ||
        n.includes('workflow')) {
        return 'governance';
    }
    if (n.includes('translate') ||
        n.includes('translation') ||
        n.includes('locale') ||
        n.includes('multilingual')) {
        return 'translation';
    }
    if (n.includes('form') || n.includes('popup')) {
        return 'forms-popups';
    }
    if (n.includes('seo') ||
        n.includes('performance') ||
        n.includes('cache') ||
        n.includes('optimize_') ||
        n.includes('clean_database') ||
        n.includes('ally')) {
        return 'seo-performance';
    }
    if (n.includes('global_style') ||
        n.includes('global_color') ||
        n.includes('global_typography') ||
        n.includes('design_token') ||
        n.includes('brand_') ||
        n.includes('critique_')) {
        return 'design';
    }
    if (n.includes('template') ||
        n.includes('library') ||
        n.includes('bulk_rename') ||
        n.includes('list_by_type') ||
        n.includes('set_category') ||
        n.includes('set_tags') ||
        n.includes('extract_sections') ||
        n.includes('compose_')) {
        return 'templates';
    }
    if (n.includes('page_data') ||
        n.includes('elementor_pages') ||
        n.includes('diff_pages') ||
        n.includes('delta') ||
        n.includes('render') ||
        n.includes('screenshot') ||
        n.includes('editability') ||
        n.includes('section_as_template')) {
        return 'pages';
    }
    if (n.includes('wizard') ||
        n.includes('assess_') ||
        n.includes('recommendation') ||
        n.includes('plan_') ||
        n.includes('intent') ||
        n.includes('scenario') ||
        n.includes('creator_mode') ||
        n.includes('pipeline')) {
        return 'wizards-planning';
    }
    if (n.includes('site') ||
        n.includes('fingerprint') ||
        n.includes('destination') ||
        n.includes('environment')) {
        return 'sites';
    }
    return 'content';
}
/**
 * Loads the complete registered native tool catalog from `registerAllTools`
 * over an in-memory MCP transport so prototype surfaces reflect the real 285-tool set.
 */
export async function loadNativeCatalog() {
    const backingServer = new McpServer({
        name: 'elementeer-catalog-inspector',
        version: '0.0.0-research',
    });
    registerAllTools(backingServer, getClient, {
        includeAdvanced: true,
        includeStudioFuture: true,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({
        name: 'elementeer-catalog-reader',
        version: '0.0.0-research',
    });
    await backingServer.connect(serverTransport);
    await client.connect(clientTransport);
    try {
        const tools = [];
        let cursor;
        do {
            const page = await client.listTools(cursor ? { cursor } : undefined);
            tools.push(...page.tools);
            cursor = page.nextCursor;
        } while (cursor);
        return tools.map((tool) => ({
            name: tool.name,
            domain: classifyToolDomain(tool.name),
            description: tool.description ?? '',
            inputSchema: tool.inputSchema,
            annotations: tool.annotations,
        }));
    }
    finally {
        await client.close();
        await backingServer.close();
    }
}
/**
 * Builds the Option A (`meta`) research prototype MCP server:
 * two compact native routers (`discover_tools`, `invoke_tool`) over the full 285-tool catalog.
 */
export function createMetaSurfaceServer(catalog) {
    const catalogByName = new Map(catalog.map((entry) => [entry.name, entry]));
    const domainCounts = new Map();
    for (const domain of NATIVE_DOMAINS) {
        domainCounts.set(domain, 0);
    }
    for (const entry of catalog) {
        domainCounts.set(entry.domain, (domainCounts.get(entry.domain) ?? 0) + 1);
    }
    const domainSummary = DOMAIN_DEFINITIONS.map((d) => `${d.id} (${domainCounts.get(d.id) ?? 0})`).join(', ');
    const server = new McpServer({
        name: 'elementeer-mcp-research-meta',
        version: '0.0.0-research',
    });
    server.registerTool('discover_tools', {
        title: 'Discover Elementeer Native Tools',
        description: `Search and inspect the ${catalog.length} native Elementeer tools by domain, keyword query, or exact tool names. ` +
            `Domains: ${domainSummary}. ` +
            'Returns compact summaries by default; set include_schema=true to fetch full input JSON schemas and annotations for the matched tools before calling invoke_tool.',
        inputSchema: {
            domain: z
                .enum(NATIVE_DOMAINS)
                .optional()
                .describe('Filter by functional domain'),
            query: z
                .string()
                .optional()
                .describe('Case-insensitive substring matched against tool name and description'),
            names: z
                .array(z.string())
                .max(20)
                .optional()
                .describe('Exact tool names to inspect in a single round trip'),
            include_schema: z
                .boolean()
                .optional()
                .default(false)
                .describe('Include full JSON inputSchema and MCP annotations for each returned tool'),
            limit: z
                .number()
                .int()
                .min(1)
                .max(50)
                .optional()
                .default(20)
                .describe('Maximum number of matching tools to return'),
        },
        annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    }, async ({ domain, query, names, include_schema, limit }) => {
        let matches = [...catalog];
        if (names && names.length > 0) {
            const wanted = new Set(names);
            matches = matches.filter((entry) => wanted.has(entry.name));
        }
        if (domain) {
            matches = matches.filter((entry) => entry.domain === domain);
        }
        if (query && query.trim().length > 0) {
            const q = query.trim().toLowerCase();
            matches = matches.filter((entry) => entry.name.toLowerCase().includes(q) ||
                entry.description.toLowerCase().includes(q));
        }
        const sliced = matches.slice(0, limit ?? 20).map((entry) => {
            if (include_schema) {
                return {
                    name: entry.name,
                    domain: entry.domain,
                    description: entry.description,
                    inputSchema: entry.inputSchema,
                    annotations: entry.annotations ?? null,
                };
            }
            return {
                name: entry.name,
                domain: entry.domain,
                description: entry.description.slice(0, 140),
            };
        });
        return {
            content: [
                {
                    type: 'text',
                    text: JSON.stringify({
                        surface: 'meta',
                        totalCatalogTools: catalog.length,
                        matchedCount: matches.length,
                        returnedCount: sliced.length,
                        tools: sliced,
                    }, null, 2),
                },
            ],
        };
    });
    server.registerTool('invoke_tool', {
        title: 'Invoke Elementeer Native Tool',
        description: 'Execute any native Elementeer tool discovered via discover_tools. ' +
            'Preserves governance (L1 direct read, L2 change queue, L3 explicit consent) and returns a named redirect error if the tool name is unknown.',
        inputSchema: {
            tool: z
                .string()
                .min(1)
                .describe('Exact native tool name (discoverable via discover_tools)'),
            arguments: z
                .record(z.unknown())
                .optional()
                .default({})
                .describe('Tool-specific argument object matching the schema returned by discover_tools'),
        },
        annotations: {
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: false,
            openWorldHint: true,
        },
    }, async ({ tool, arguments: toolArgs }) => {
        const entry = catalogByName.get(tool);
        if (!entry) {
            return {
                isError: true,
                content: [
                    {
                        type: 'text',
                        text: JSON.stringify({
                            error: 'UNKNOWN_NATIVE_TOOL',
                            tool,
                            hint: 'Call discover_tools(query=...) to find valid tool names, or restart with --tool-surface=flat.',
                        }),
                    },
                ],
            };
        }
        return {
            content: [
                {
                    type: 'text',
                    text: JSON.stringify({
                        status: 'research_prototype_dispatched',
                        surface: 'meta',
                        tool: entry.name,
                        domain: entry.domain,
                        argumentKeys: Object.keys(toolArgs ?? {}),
                    }),
                },
            ],
        };
    });
    return server;
}
function isDirectExecution() {
    const entry = process.argv[1];
    if (!entry) {
        return false;
    }
    try {
        return fs.realpathSync(entry) === fs.realpathSync(__filename);
    }
    catch {
        return path.resolve(entry) === __filename;
    }
}
async function main() {
    const catalog = await loadNativeCatalog();
    const server = createMetaSurfaceServer(catalog);
    const transport = new StdioServerTransport();
    await server.connect(transport);
}
if (isDirectExecution()) {
    main().catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        process.stderr.write(`surface-meta failed: ${message}\n`);
        process.exit(1);
    });
}
//# sourceMappingURL=surface-meta.js.map