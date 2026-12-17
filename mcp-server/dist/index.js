import { createRequire } from 'node:module';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { getActiveSiteOptional, getClient } from './config.js';
import { registerPageResourceTemplates } from './page-resource-cache.js';
import { configureToolSurface, resolveToolSurfaceConfig } from './tool-surface.js';
const require = createRequire(import.meta.url);
function loadPackageVersion() {
    try {
        const pkg = require('../package.json');
        if (typeof pkg.version === 'string' && pkg.version.length > 0) {
            return pkg.version;
        }
    }
    catch {
        // Fallback when package.json cannot be resolved
    }
    return '2.5.0';
}
async function main() {
    const surfaceConfig = resolveToolSurfaceConfig();
    const version = loadPackageVersion();
    const server = new McpServer({
        name: 'elementeer-mcp',
        version,
    });
    const activeSite = getActiveSiteOptional();
    if (!activeSite) {
        // Config not yet set up — keep all native tools available for initial setup
        // without writing an example config file on startup.
        process.stderr.write('No config found — registering all tools for initial setup.\n');
    }
    // 'standalone-free' = Free tier only
    // 'standalone-pro' or undefined = All tools including Advanced
    // 'studio' = Future Studio tier
    const isFreeOnly = activeSite?.activationMode === 'standalone-free';
    await configureToolSurface(server, {
        surface: surfaceConfig.surface,
        promoteAddons: surfaceConfig.promoteAddons,
        getClient,
        includeAdvanced: !isFreeOnly,
        includeStudioFuture: !isFreeOnly,
        version,
        hasActiveSite: () => activeSite !== undefined,
    });
    registerPageResourceTemplates(server, getClient);
    const transport = new StdioServerTransport();
    await server.connect(transport);
    process.stderr.write(`Elementeer MCP server started (surface: ${surfaceConfig.surface}).\n`);
    // Eagerly discover available routes for the active site (CLI-001)
    if (activeSite) {
        try {
            const client = getClient();
            await client.discoverRoutes();
            process.stderr.write(`[Elem] Route discovery complete for site "${activeSite.id}".\n`);
        }
        catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            process.stderr.write(`[Elem] Route discovery deferred — route discovery failed (${message}).\n`);
        }
    }
    else {
        process.stderr.write('[Elem] Route discovery deferred — no active config yet.\n');
    }
}
main().catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Fatal error: ${message}\n`);
    process.exit(1);
});
//# sourceMappingURL=index.js.map