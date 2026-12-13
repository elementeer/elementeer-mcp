import { createRequire } from 'node:module';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { getClient, getActiveSite } from './config.js';
import { registerAllTools } from './tools/index.js';
import { registerPageResourceTemplates } from './page-resource-cache.js';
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
const server = new McpServer({
    name: 'elementeer-mcp',
    version: loadPackageVersion(),
});
let activationMode;
try {
    const activeSite = getActiveSite();
    activationMode = activeSite.activationMode;
}
catch {
    // Config not yet set up — register all tools so the user can use
    // site-management tools to configure their first site.
    process.stderr.write('No config found — registering all tools for initial setup.\n');
}
// 'standalone-free' = Free tier only (128 tools)
// 'standalone-pro' or undefined = All tools including Advanced (260 tools)
// 'studio' = Future Studio tier (not yet implemented)
const isFreeOnly = activationMode === 'standalone-free';
registerAllTools(server, getClient, {
    includeAdvanced: !isFreeOnly,
    includeStudioFuture: !isFreeOnly,
});
registerPageResourceTemplates(server, getClient);
async function main() {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    process.stderr.write('Elementeer MCP server started.\n');
    // Eagerly discover available routes for the active site (CLI-001)
    try {
        const activeSite = getActiveSite();
        const client = getClient();
        await client.discoverRoutes();
        process.stderr.write(`[Elem] Route discovery complete for site "${activeSite.id}".\n`);
    }
    catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        process.stderr.write(`[Elem] Route discovery deferred — no active config yet (${message}).\n`);
    }
}
main().catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Fatal error: ${message}\n`);
    process.exit(1);
});
//# sourceMappingURL=index.js.map