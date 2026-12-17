import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, } from '@modelcontextprotocol/sdk/types.js';
import { getSurfaceConfig } from './config.js';
import { deriveAddonToolAnnotations, registerAddonGatewayTools, validateAddonRoute, } from './tools/addon-gateway.js';
import { installToolAnnotationEnforcement, registerAllTools } from './tools/index.js';
export const SUPPORTED_TOOL_SURFACES = ['meta', 'flat'];
export const DEFAULT_TOOL_SURFACE = 'meta';
export const ADDON_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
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
function isPlainRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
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
 * Validate a requested tool surface value and fail fast naming supported surfaces.
 */
export function validateToolSurface(value, sourceLabel) {
    if (typeof value === 'string') {
        const normalized = value.trim();
        if (normalized === 'meta' || normalized === 'flat') {
            return normalized;
        }
    }
    throw new Error(`Invalid tool surface "${String(value)}" from ${sourceLabel}. Supported surfaces: ${SUPPORTED_TOOL_SURFACES.join(', ')}.`);
}
/**
 * Validate a single addon slug against `/^[a-z0-9][a-z0-9_-]{0,63}$/`.
 */
export function validateAddonSlug(slug, sourceLabel) {
    if (!ADDON_SLUG_RE.test(slug)) {
        throw new Error(`Invalid addon slug "${slug}" from ${sourceLabel}. Expected lowercase alphanumeric slug matching ${ADDON_SLUG_RE}.`);
    }
    return slug;
}
function deduplicateSlugs(slugs) {
    const seen = new Set();
    const result = [];
    for (const slug of slugs) {
        if (!seen.has(slug)) {
            seen.add(slug);
            result.push(slug);
        }
    }
    return result;
}
/**
 * Parse and validate a comma-separated list of addon slugs.
 */
export function parsePromoteAddonsList(raw, sourceLabel) {
    if (raw.trim().length === 0) {
        throw new Error(`Invalid empty addon slug value from ${sourceLabel}. Expected one or more slugs matching ${ADDON_SLUG_RE}.`);
    }
    const parsed = [];
    for (const segment of raw.split(',')) {
        const trimmed = segment.trim();
        validateAddonSlug(trimmed, sourceLabel);
        parsed.push(trimmed);
    }
    return deduplicateSlugs(parsed);
}
function parsePromoteAddonsArray(raw, sourceLabel) {
    if (!Array.isArray(raw)) {
        throw new Error(`Invalid promoteAddons value from ${sourceLabel}: expected an array of addon slug strings.`);
    }
    const parsed = [];
    for (const item of raw) {
        if (typeof item !== 'string') {
            throw new Error(`Invalid addon slug "${String(item)}" from ${sourceLabel}. Expected a string matching ${ADDON_SLUG_RE}.`);
        }
        const trimmed = item.trim();
        validateAddonSlug(trimmed, sourceLabel);
        parsed.push(trimmed);
    }
    return deduplicateSlugs(parsed);
}
function parseCliSurfaceArgs(argv) {
    let toolSurface;
    let hasPromoteAddonsFlag = false;
    const promoteAddons = [];
    const startIndex = argv[0] === 'start' ? 1 : 0;
    for (let i = startIndex; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--') {
            break;
        }
        if (arg.startsWith('--tool-surface=')) {
            const value = arg.slice('--tool-surface='.length);
            toolSurface = validateToolSurface(value, '--tool-surface');
            continue;
        }
        if (arg === '--tool-surface') {
            const next = argv[i + 1];
            if (next === undefined || next.startsWith('--')) {
                throw new Error(`Missing value for --tool-surface. Supported surfaces: ${SUPPORTED_TOOL_SURFACES.join(', ')}.`);
            }
            toolSurface = validateToolSurface(next, '--tool-surface');
            i += 1;
            continue;
        }
        if (arg.startsWith('--promote-addons=')) {
            hasPromoteAddonsFlag = true;
            const raw = arg.slice('--promote-addons='.length);
            promoteAddons.push(...parsePromoteAddonsList(raw, '--promote-addons'));
            continue;
        }
        if (arg === '--promote-addons') {
            hasPromoteAddonsFlag = true;
            const next = argv[i + 1];
            if (next === undefined || next.startsWith('--')) {
                throw new Error(`Missing addon slug for --promote-addons. Expected one or more slugs matching ${ADDON_SLUG_RE}.`);
            }
            promoteAddons.push(...parsePromoteAddonsList(next, '--promote-addons'));
            i += 1;
            continue;
        }
    }
    return {
        toolSurface,
        hasPromoteAddonsFlag,
        promoteAddons: deduplicateSlugs(promoteAddons),
    };
}
/**
 * Resolve tool surface and promoted addon slugs following strict precedence:
 * CLI flags > environment variables > config.json > defaults (`meta`, `[]`).
 */
export function resolveToolSurfaceConfig(options = {}) {
    const argv = options.argv ?? process.argv.slice(2);
    const env = options.env ?? process.env;
    const cli = parseCliSurfaceArgs(argv);
    const fileConfig = options.config ?? getSurfaceConfig();
    let surface;
    let surfaceSource;
    const envSurface = env['ELEMENTEER_TOOL_SURFACE'];
    if (cli.toolSurface !== undefined) {
        surface = cli.toolSurface;
        surfaceSource = 'cli';
    }
    else if (typeof envSurface === 'string' && envSurface.trim().length > 0) {
        surface = validateToolSurface(envSurface, 'ELEMENTEER_TOOL_SURFACE');
        surfaceSource = 'env';
    }
    else if (fileConfig.toolSurface !== undefined) {
        surface = validateToolSurface(fileConfig.toolSurface, 'config.json toolSurface');
        surfaceSource = 'config';
    }
    else {
        surface = DEFAULT_TOOL_SURFACE;
        surfaceSource = 'default';
    }
    let promoteAddons;
    let promoteSource;
    const envPromote = env['ELEMENTEER_PROMOTE_ADDONS'];
    if (cli.hasPromoteAddonsFlag) {
        promoteAddons = cli.promoteAddons;
        promoteSource = 'cli';
    }
    else if (typeof envPromote === 'string' && envPromote.trim().length > 0) {
        promoteAddons = parsePromoteAddonsList(envPromote, 'ELEMENTEER_PROMOTE_ADDONS');
        promoteSource = 'env';
    }
    else if (fileConfig.promoteAddons !== undefined) {
        promoteAddons = parsePromoteAddonsArray(fileConfig.promoteAddons, 'config.json promoteAddons');
        promoteSource = 'config';
    }
    else {
        promoteAddons = [];
        promoteSource = 'default';
    }
    return {
        surface,
        promoteAddons,
        source: {
            surface: surfaceSource,
            promoteAddons: promoteSource,
        },
    };
}
function isCallToolSchema(schema) {
    if (schema === CallToolRequestSchema) {
        return true;
    }
    if (!schema || typeof schema !== 'object') {
        return false;
    }
    const shape = schema.shape;
    const methodSchema = shape?.['method'];
    const literal = methodSchema?.value ?? methodSchema?._def?.value;
    return literal === 'tools/call';
}
function buildMovedToolRedirectResult(entry, passedArgs) {
    return {
        isError: true,
        content: [
            {
                type: 'text',
                text: JSON.stringify({
                    error: 'TOOL_MOVED_TO_META_SURFACE',
                    code: 'TOOL_MOVED_TO_META_SURFACE',
                    tool: entry.name,
                    domain: entry.domain,
                    message: `Tool "${entry.name}" (domain "${entry.domain}") is exposed behind the "meta" surface routers rather than top-level tools/list. ` +
                        `Call invoke_tool to execute it, or restart with --tool-surface=flat.`,
                    replacement: {
                        tool: 'invoke_tool',
                        arguments: {
                            tool: entry.name,
                            arguments: passedArgs,
                        },
                    },
                    discover: {
                        tool: 'discover_tools',
                        arguments: {
                            names: [entry.name],
                            include_schema: true,
                        },
                    },
                    opt_out: {
                        flag: '--tool-surface=flat',
                        env: 'ELEMENTEER_TOOL_SURFACE=flat',
                    },
                }, null, 2),
            },
        ],
    };
}
function installCallToolWrapper(server, options) {
    const underlying = server.server;
    const originalSetRequestHandler = underlying.setRequestHandler.bind(underlying);
    const wrappedSetRequestHandler = (requestSchema, handler) => {
        if (!isCallToolSchema(requestSchema)) {
            return originalSetRequestHandler(requestSchema, handler);
        }
        const originalCallHandler = handler;
        const wrappedHandler = async (request, extra) => {
            const toolName = request.params.name;
            if (options.catalogByName && !options.registeredTopLevelTools.has(toolName)) {
                const nativeEntry = options.catalogByName.get(toolName);
                if (nativeEntry) {
                    const passedArgs = isPlainRecord(request.params.arguments)
                        ? request.params.arguments
                        : {};
                    return buildMovedToolRedirectResult(nativeEntry, passedArgs);
                }
                return await originalCallHandler(request, extra);
            }
            if (request.params.arguments === undefined &&
                options.toolsAcceptingOmittedArgs.has(toolName)) {
                return await originalCallHandler({
                    ...request,
                    params: {
                        ...request.params,
                        arguments: {},
                    },
                }, extra);
            }
            return await originalCallHandler(request, extra);
        };
        return originalSetRequestHandler(requestSchema, wrappedHandler);
    };
    underlying.setRequestHandler = wrappedSetRequestHandler;
}
function jsonSchemaNodeToZod(schema) {
    const description = typeof schema['description'] === 'string' ? schema['description'] : undefined;
    let zodType;
    const enumValues = schema['enum'];
    if (Array.isArray(enumValues) && enumValues.length > 0) {
        if (enumValues.every((v) => typeof v === 'string')) {
            zodType = z.enum(enumValues);
        }
        else {
            const literals = [];
            for (const value of enumValues) {
                if (typeof value === 'string' ||
                    typeof value === 'number' ||
                    typeof value === 'boolean' ||
                    value === null) {
                    literals.push(z.literal(value));
                }
            }
            if (literals.length === 1) {
                zodType = literals[0];
            }
            else if (literals.length >= 2) {
                zodType = z.union(literals);
            }
            else {
                zodType = z.unknown();
            }
        }
    }
    else {
        const rawType = schema['type'];
        const types = Array.isArray(rawType)
            ? rawType
            : typeof rawType === 'string'
                ? [rawType]
                : [];
        const nonNullTypes = types.filter((t) => t !== 'null');
        const allowsNull = types.includes('null') || schema['nullable'] === true;
        let base;
        if (nonNullTypes.length === 1) {
            switch (nonNullTypes[0]) {
                case 'string':
                    base = z.string();
                    break;
                case 'integer':
                    base = z.number().int();
                    break;
                case 'number':
                    base = z.number();
                    break;
                case 'boolean':
                    base = z.boolean();
                    break;
                case 'array': {
                    const itemSchema = isPlainRecord(schema['items'])
                        ? jsonSchemaNodeToZod(schema['items'])
                        : z.unknown();
                    base = z.array(itemSchema);
                    break;
                }
                case 'object':
                    base = buildZodObjectFromAddonSchema(schema).schema;
                    break;
                default:
                    base = z.unknown();
            }
        }
        else {
            base = z.unknown();
        }
        zodType = allowsNull ? base.nullable() : base;
    }
    return description ? zodType.describe(description) : zodType;
}
function buildZodObjectFromAddonSchema(inputSchema) {
    if (!inputSchema || !isPlainRecord(inputSchema['properties'])) {
        return {
            schema: z.object({}).passthrough(),
            acceptsOmittedArgs: true,
        };
    }
    const requiredSet = new Set(Array.isArray(inputSchema['required'])
        ? inputSchema['required'].filter((item) => typeof item === 'string')
        : []);
    const shape = {};
    for (const [key, propSchema] of Object.entries(inputSchema['properties'])) {
        if (FORBIDDEN_OBJECT_KEYS.has(key)) {
            continue;
        }
        const fieldZod = isPlainRecord(propSchema)
            ? jsonSchemaNodeToZod(propSchema)
            : z.unknown();
        shape[key] = requiredSet.has(key) ? fieldZod : fieldZod.optional();
    }
    const obj = z.object(shape);
    const schema = inputSchema['additionalProperties'] === false ? obj : obj.passthrough();
    return {
        schema,
        acceptsOmittedArgs: requiredSet.size === 0,
    };
}
async function listAllToolsFromClient(client) {
    const tools = [];
    let cursor;
    do {
        const page = await client.listTools(cursor ? { cursor } : undefined);
        tools.push(...page.tools);
        cursor = page.nextCursor;
    } while (cursor);
    return tools;
}
async function createAddonGatewayInvoker(getClient, version) {
    const gatewayServer = new McpServer({
        name: 'elementeer-mcp-addon-gateway-backing',
        version,
    });
    installToolAnnotationEnforcement(gatewayServer);
    registerAddonGatewayTools(gatewayServer, getClient);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const gatewayClient = new Client({
        name: 'elementeer-mcp-addon-promoter',
        version,
    });
    await Promise.all([
        gatewayServer.connect(serverTransport),
        gatewayClient.connect(clientTransport),
    ]);
    return {
        invoke: async (addon, tool, args, signal) => {
            const result = await gatewayClient.callTool({
                name: 'invoke_addon_tool',
                arguments: {
                    addon,
                    tool,
                    arguments: args,
                },
            }, undefined, signal ? { signal } : undefined);
            return result;
        },
        close: async () => {
            await Promise.allSettled([gatewayClient.close(), gatewayServer.close()]);
        },
    };
}
async function promoteSelectedAddons(server, options) {
    const promotedAddons = [];
    const skippedPromotedTools = [];
    if (options.promoteAddons.length === 0) {
        return { promotedAddons, skippedPromotedTools };
    }
    if (options.hasActiveSite && !options.hasActiveSite()) {
        options.warn(`[Elem] Warning: skipping --promote-addons (${options.promoteAddons.join(', ')}) because no active WordPress site is configured.\n`);
        return { promotedAddons, skippedPromotedTools };
    }
    let detailedAddons;
    try {
        const client = options.getClient();
        detailedAddons = await client.listActiveAddonsDetailed();
    }
    catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        options.warn(`[Elem] Warning: failed to promote addon tools (${options.promoteAddons.join(', ')}) — ${message}. Continuing without promoted addon tools.\n`);
        return { promotedAddons, skippedPromotedTools };
    }
    const bySlug = new Map(detailedAddons.map((entry) => [entry.plugin_slug, entry]));
    let invoker;
    for (const slug of options.promoteAddons) {
        const addonEntry = bySlug.get(slug);
        if (!addonEntry) {
            options.warn(`[Elem] Warning: addon "${slug}" requested via --promote-addons was not found in active addons.\n`);
            continue;
        }
        const promotedNames = [];
        for (const descriptor of addonEntry.tools) {
            if (FORBIDDEN_OBJECT_KEYS.has(descriptor.name)) {
                skippedPromotedTools.push({
                    slug,
                    name: descriptor.name,
                    reason: 'forbidden_tool_name',
                });
                continue;
            }
            if (options.registeredTopLevelTools.has(descriptor.name)) {
                options.warn(`[Elem] Warning: skipping promoted addon tool "${slug}.${descriptor.name}" because top-level tool "${descriptor.name}" is already registered.\n`);
                skippedPromotedTools.push({
                    slug,
                    name: descriptor.name,
                    reason: 'collision_with_registered_tool',
                });
                continue;
            }
            const routeCheck = validateAddonRoute(addonEntry.route_prefix, descriptor.route, addonEntry.plugin_slug);
            if (!routeCheck.ok) {
                options.warn(`[Elem] Warning: skipping promoted addon tool "${slug}.${descriptor.name}" (${routeCheck.code}: ${routeCheck.message}).\n`);
                skippedPromotedTools.push({
                    slug,
                    name: descriptor.name,
                    reason: routeCheck.code,
                });
                continue;
            }
            if (!invoker) {
                invoker = await createAddonGatewayInvoker(options.getClient, options.version);
            }
            const activeInvoker = invoker;
            const annotations = deriveAddonToolAnnotations(descriptor);
            const { schema, acceptsOmittedArgs } = buildZodObjectFromAddonSchema(descriptor.input_schema);
            server.registerTool(descriptor.name, {
                description: descriptor.description,
                inputSchema: schema,
                annotations,
            }, async (rawArgs, extra) => {
                const toolArgs = isPlainRecord(rawArgs) ? rawArgs : {};
                return await activeInvoker.invoke(addonEntry.plugin_slug, descriptor.name, toolArgs, extra?.signal);
            });
            options.registeredTopLevelTools.add(descriptor.name);
            if (acceptsOmittedArgs) {
                options.toolsAcceptingOmittedArgs.add(descriptor.name);
            }
            promotedNames.push(descriptor.name);
        }
        if (promotedNames.length > 0) {
            promotedAddons.push({ slug, tools: promotedNames });
        }
    }
    return {
        promotedAddons,
        skippedPromotedTools,
        closeInvoker: invoker?.close,
    };
}
function attachCloseHooks(server, extraClosers) {
    if (extraClosers.length === 0) {
        return () => server.close();
    }
    const originalClose = server.close.bind(server);
    let closed = false;
    const closeAll = async () => {
        if (closed) {
            return;
        }
        closed = true;
        await Promise.allSettled([originalClose(), ...extraClosers.map((fn) => fn())]);
    };
    server.close = closeAll;
    return closeAll;
}
function trackRegisteredToolsOnServer(server, registeredTopLevelTools) {
    const originalTool = server.tool.bind(server);
    server.tool = ((name, ...rest) => {
        registeredTopLevelTools.add(name);
        return originalTool(name, ...rest);
    });
    if (typeof server.registerTool === 'function') {
        const originalRegisterTool = server.registerTool.bind(server);
        server.registerTool = ((name, config, cb) => {
            registeredTopLevelTools.add(name);
            return originalRegisterTool(name, config, cb);
        });
    }
}
/**
 * Configure an McpServer instance according to the selected surface (`meta` or `flat`)
 * and optional `--promote-addons` slugs.
 */
export async function configureToolSurface(server, options) {
    const version = options.version ?? '2.6.0';
    const includeAdvanced = options.includeAdvanced ?? true;
    const includeStudioFuture = options.includeStudioFuture ?? true;
    const promoteAddons = deduplicateSlugs(options.promoteAddons ?? []);
    const warn = options.onWarning ??
        ((message) => {
            process.stderr.write(message);
        });
    if (options.surface === 'flat') {
        const registeredTopLevelTools = new Set();
        const toolsAcceptingOmittedArgs = new Set();
        if (promoteAddons.length > 0) {
            installCallToolWrapper(server, {
                registeredTopLevelTools,
                toolsAcceptingOmittedArgs,
            });
            installToolAnnotationEnforcement(server);
            trackRegisteredToolsOnServer(server, registeredTopLevelTools);
        }
        registerAllTools(server, options.getClient, {
            includeAdvanced,
            includeStudioFuture,
        });
        const promotion = await promoteSelectedAddons(server, {
            promoteAddons,
            getClient: options.getClient,
            version,
            hasActiveSite: options.hasActiveSite,
            warn,
            registeredTopLevelTools,
            toolsAcceptingOmittedArgs,
        });
        const closers = promotion.closeInvoker ? [promotion.closeInvoker] : [];
        const close = attachCloseHooks(server, closers);
        return {
            surface: 'flat',
            topLevelTools: [...registeredTopLevelTools],
            nativeCatalogCount: 0,
            promotedAddons: promotion.promotedAddons,
            skippedPromotedTools: promotion.skippedPromotedTools,
            close,
        };
    }
    // `meta` surface: backing native server over InMemoryTransport + 4 compact top-level routers
    const backingServer = new McpServer({
        name: 'elementeer-mcp-native-backing',
        version,
    });
    registerAllTools(backingServer, options.getClient, {
        includeAdvanced,
        includeStudioFuture,
        includeAddonGateway: false,
    });
    const [backingClientTransport, backingServerTransport] = InMemoryTransport.createLinkedPair();
    const backingClient = new Client({
        name: 'elementeer-mcp-meta-router',
        version,
    });
    await Promise.all([
        backingServer.connect(backingServerTransport),
        backingClient.connect(backingClientTransport),
    ]);
    let catalog;
    try {
        const listedNative = await listAllToolsFromClient(backingClient);
        catalog = listedNative.map((tool) => ({
            name: tool.name,
            domain: classifyToolDomain(tool.name),
            description: tool.description ?? '',
            inputSchema: tool.inputSchema,
            annotations: tool.annotations,
        }));
    }
    catch (err) {
        await Promise.allSettled([backingClient.close(), backingServer.close()]);
        throw err;
    }
    const catalogByName = new Map(catalog.map((entry) => [entry.name, entry]));
    const domainCounts = new Map();
    for (const domain of NATIVE_DOMAINS) {
        domainCounts.set(domain, 0);
    }
    for (const entry of catalog) {
        domainCounts.set(entry.domain, (domainCounts.get(entry.domain) ?? 0) + 1);
    }
    const domainSummary = DOMAIN_DEFINITIONS.map((def) => `${def.id} (${domainCounts.get(def.id) ?? 0})`).join(', ');
    const registeredTopLevelTools = new Set();
    const toolsAcceptingOmittedArgs = new Set();
    installCallToolWrapper(server, {
        catalogByName,
        registeredTopLevelTools,
        toolsAcceptingOmittedArgs,
    });
    installToolAnnotationEnforcement(server);
    server.registerTool('discover_tools', {
        title: 'Discover Elementeer Native Tools',
        description: `Search and inspect the ${catalog.length} native Elementeer tools by domain, keyword query, or exact tool names. ` +
            `Domains: ${domainSummary}. ` +
            'Returns compact summaries by default; set include_schema=true to fetch full input JSON schemas and annotations before calling invoke_tool.',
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
                .max(50)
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
    registeredTopLevelTools.add('discover_tools');
    toolsAcceptingOmittedArgs.add('discover_tools');
    server.registerTool('invoke_tool', {
        title: 'Invoke Elementeer Native Tool',
        description: 'Execute any native Elementeer tool discovered via discover_tools. ' +
            'Runs full Zod input validation and preserves L1/L2/L3 governance (including the change queue).',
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
    }, async ({ tool, arguments: toolArgs }, extra) => {
        const entry = catalogByName.get(tool);
        if (!entry) {
            return {
                isError: true,
                content: [
                    {
                        type: 'text',
                        text: JSON.stringify({
                            error: 'UNKNOWN_NATIVE_TOOL',
                            code: 'UNKNOWN_NATIVE_TOOL',
                            tool,
                            message: `Unknown native tool "${tool}".`,
                            hint: registeredTopLevelTools.has(tool)
                                ? `"${tool}" is already exposed as a top-level tool; call it directly instead of via invoke_tool.`
                                : 'Call discover_tools(query=...) to find valid tool names, or restart with --tool-surface=flat.',
                        }, null, 2),
                    },
                ],
            };
        }
        try {
            const result = await backingClient.callTool({
                name: entry.name,
                arguments: isPlainRecord(toolArgs) ? toolArgs : {},
            }, undefined, extra?.signal ? { signal: extra.signal } : undefined);
            return result;
        }
        catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            return {
                isError: true,
                content: [
                    {
                        type: 'text',
                        text: message,
                    },
                ],
            };
        }
    });
    registeredTopLevelTools.add('invoke_tool');
    registerAddonGatewayTools(server, options.getClient);
    registeredTopLevelTools.add('discover_addon_tools');
    registeredTopLevelTools.add('invoke_addon_tool');
    toolsAcceptingOmittedArgs.add('discover_addon_tools');
    const promotion = await promoteSelectedAddons(server, {
        promoteAddons,
        getClient: options.getClient,
        version,
        hasActiveSite: options.hasActiveSite,
        warn,
        registeredTopLevelTools,
        toolsAcceptingOmittedArgs,
    });
    const closers = [
        async () => {
            await Promise.allSettled([backingClient.close(), backingServer.close()]);
        },
    ];
    if (promotion.closeInvoker) {
        closers.push(promotion.closeInvoker);
    }
    const close = attachCloseHooks(server, closers);
    return {
        surface: 'meta',
        topLevelTools: [...registeredTopLevelTools],
        nativeCatalogCount: catalog.length,
        promotedAddons: promotion.promotedAddons,
        skippedPromotedTools: promotion.skippedPromotedTools,
        close,
    };
}
//# sourceMappingURL=tool-surface.js.map