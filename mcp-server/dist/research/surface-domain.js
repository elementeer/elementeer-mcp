import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { DOMAIN_DEFINITIONS, NATIVE_DOMAINS, loadNativeCatalog, } from './surface-meta.js';
const __filename = fileURLToPath(import.meta.url);
export function domainToolName(domain) {
    return `domain_${domain.replace(/-/g, '_')}`;
}
/**
 * Builds the Option B (`domain`) research prototype MCP server:
 * lazy domain toolset dispatchers (one per functional domain + enable_domain_toolset)
 * paired with MCP resources for on-demand tool schemas.
 */
export function createDomainSurfaceServer(catalog) {
    const byDomain = new Map();
    const byName = new Map();
    for (const domain of NATIVE_DOMAINS) {
        byDomain.set(domain, []);
    }
    for (const entry of catalog) {
        byName.set(entry.name, entry);
        byDomain.get(entry.domain)?.push(entry);
    }
    const server = new McpServer({
        name: 'elementeer-mcp-research-domain',
        version: '0.0.0-research',
    });
    // 1. Register one compact dispatcher tool per domain.
    // Each tool lists its domain's valid action names via enum and points clients
    // to MCP schema resources (`elementeer://schemas/domain/{domain}` or
    // `elementeer://schemas/tool/{toolName}`) for full argument schemas.
    for (const def of DOMAIN_DEFINITIONS) {
        const entries = byDomain.get(def.id) ?? [];
        if (entries.length === 0) {
            continue;
        }
        const actionNames = entries.map((e) => e.name);
        const toolName = domainToolName(def.id);
        server.registerTool(toolName, {
            title: `Elementeer Domain: ${def.label}`,
            description: `${def.summary} Covers ${entries.length} native tools. ` +
                `Read MCP resource elementeer://schemas/domain/${def.id} or elementeer://schemas/tool/{action} for full argument schemas before invoking.`,
            inputSchema: {
                action: z
                    .enum(actionNames)
                    .describe(`Native tool name in the ${def.id} domain`),
                arguments: z
                    .record(z.unknown())
                    .optional()
                    .default({})
                    .describe('Arguments matching the tool schema from elementeer://schemas/tool/{action}'),
            },
            annotations: {
                readOnlyHint: false,
                destructiveHint: true,
                idempotentHint: false,
                openWorldHint: true,
            },
        }, async ({ action, arguments: toolArgs }) => {
            const entry = byName.get(action);
            if (!entry || entry.domain !== def.id) {
                return {
                    isError: true,
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({
                                error: 'UNKNOWN_DOMAIN_ACTION',
                                domain: def.id,
                                action,
                                hint: `Read elementeer://schemas/domain/${def.id} or restart with --tool-surface=flat.`,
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
                            surface: 'domain',
                            domain: def.id,
                            tool: entry.name,
                            argumentKeys: Object.keys(toolArgs ?? {}),
                        }),
                    },
                ],
            };
        });
    }
    // 2. Register lazy domain toolset loader for hosts that support tools/list_changed.
    server.registerTool('enable_domain_toolset', {
        title: 'Enable Lazy Domain Toolset',
        description: 'Signals the server to promote all native tools of a domain into top-level tools/list (requires client support for notifications/tools/list_changed). ' +
            'For clients without dynamic list_changed support, read elementeer://schemas/domain/{domain} and call the corresponding domain_* dispatcher instead.',
        inputSchema: {
            domain: z
                .enum(NATIVE_DOMAINS)
                .describe('Functional domain to promote into top-level tools/list'),
        },
        annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    }, async ({ domain }) => {
        const entries = byDomain.get(domain) ?? [];
        return {
            content: [
                {
                    type: 'text',
                    text: JSON.stringify({
                        status: 'domain_toolset_enabled',
                        surface: 'domain',
                        domain,
                        promotedToolCount: entries.length,
                        schemaResourceUri: `elementeer://schemas/domain/${domain}`,
                        dispatcherTool: domainToolName(domain),
                    }),
                },
            ],
        };
    });
    // 3. Register MCP resources for on-demand schemas.
    server.registerResource('elementeer-schema-domains', 'elementeer://schemas/domains', {
        title: 'Elementeer Domain Index',
        description: 'Index of all native Elementeer domains, tool counts, and schema resource URIs.',
        mimeType: 'application/json',
    }, async () => ({
        contents: [
            {
                uri: 'elementeer://schemas/domains',
                mimeType: 'application/json',
                text: JSON.stringify(DOMAIN_DEFINITIONS.map((def) => ({
                    id: def.id,
                    label: def.label,
                    dispatcher: domainToolName(def.id),
                    toolCount: (byDomain.get(def.id) ?? []).length,
                    schemaUri: `elementeer://schemas/domain/${def.id}`,
                })), null, 2),
            },
        ],
    }));
    server.registerResource('elementeer-domain-schemas', new ResourceTemplate('elementeer://schemas/domain/{domain}', { list: undefined }), {
        title: 'Elementeer Domain Tool Schemas',
        description: 'On-demand JSON schemas and annotations for all native tools in one Elementeer domain.',
        mimeType: 'application/json',
    }, async (uri, variables) => {
        const rawDomain = Array.isArray(variables['domain'])
            ? variables['domain'][0]
            : variables['domain'];
        const entries = rawDomain ? byDomain.get(rawDomain) : undefined;
        if (!entries) {
            throw new Error(`Unknown Elementeer domain: ${String(rawDomain)}`);
        }
        return {
            contents: [
                {
                    uri: uri.href,
                    mimeType: 'application/json',
                    text: JSON.stringify({
                        domain: rawDomain,
                        toolCount: entries.length,
                        tools: entries.map((e) => ({
                            name: e.name,
                            description: e.description,
                            inputSchema: e.inputSchema,
                            annotations: e.annotations ?? null,
                        })),
                    }, null, 2),
                },
            ],
        };
    });
    server.registerResource('elementeer-tool-schema', new ResourceTemplate('elementeer://schemas/tool/{toolName}', { list: undefined }), {
        title: 'Elementeer Native Tool Schema',
        description: 'On-demand JSON schema and annotations for a single native Elementeer tool.',
        mimeType: 'application/json',
    }, async (uri, variables) => {
        const rawName = Array.isArray(variables['toolName'])
            ? variables['toolName'][0]
            : variables['toolName'];
        const entry = rawName ? byName.get(rawName) : undefined;
        if (!entry) {
            throw new Error(`Unknown Elementeer tool: ${String(rawName)}`);
        }
        return {
            contents: [
                {
                    uri: uri.href,
                    mimeType: 'application/json',
                    text: JSON.stringify({
                        name: entry.name,
                        domain: entry.domain,
                        description: entry.description,
                        inputSchema: entry.inputSchema,
                        annotations: entry.annotations ?? null,
                    }, null, 2),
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
    const server = createDomainSurfaceServer(catalog);
    const transport = new StdioServerTransport();
    await server.connect(transport);
}
if (isDirectExecution()) {
    main().catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        process.stderr.write(`surface-domain failed: ${message}\n`);
        process.exit(1);
    });
}
//# sourceMappingURL=surface-domain.js.map