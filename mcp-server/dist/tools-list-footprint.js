import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
export const TOKEN_ESTIMATOR_LABEL = 'Math.ceil(jsonChars / 4)';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_MCP_SERVER_DIR = path.resolve(__dirname, '..');
const DEFAULT_SERVER_ENTRY = path.join(DEFAULT_MCP_SERVER_DIR, 'dist', 'index.js');
function extractToolSurfaceFlag(args) {
    for (let i = 0; i < args.length; i += 1) {
        const arg = args[i];
        if (arg.startsWith('--tool-surface=')) {
            return arg.slice('--tool-surface='.length) || undefined;
        }
        if (arg === '--tool-surface' && i + 1 < args.length) {
            return args[i + 1] || undefined;
        }
    }
    return undefined;
}
/**
 * Resolves the subprocess command, arguments, and effective surface label.
 */
export function buildServerLaunchSpec(options = {}) {
    const cwd = options.cwd ?? DEFAULT_MCP_SERVER_DIR;
    const serverEntry = options.serverEntry ?? DEFAULT_SERVER_ENTRY;
    const command = options.command ?? process.execPath;
    const extraArgs = [...(options.serverArgs ?? [])];
    const surfaceFromArgs = extractToolSurfaceFlag(extraArgs);
    const surfaceFromEnv = options.env?.['ELEMENTEER_TOOL_SURFACE'] ?? process.env['ELEMENTEER_TOOL_SURFACE'];
    const requestedSurface = options.toolSurface ?? surfaceFromArgs ?? surfaceFromEnv;
    const surface = requestedSurface ?? 'flat';
    const args = [serverEntry];
    if (requestedSurface && !surfaceFromArgs) {
        args.push(`--tool-surface=${requestedSurface}`);
    }
    args.push(...extraArgs);
    return {
        command,
        args,
        surface,
        cwd,
    };
}
/**
 * Parses CLI options for the footprint harness while forwarding unknown flags to the server.
 */
export function parseCliArgs(argv) {
    const parsed = {
        json: false,
        passthroughArgs: [],
    };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--') {
            parsed.passthroughArgs.push(...argv.slice(i + 1));
            break;
        }
        if (arg === '--json') {
            parsed.json = true;
            continue;
        }
        if (arg.startsWith('--tool-surface=')) {
            parsed.toolSurface = arg.slice('--tool-surface='.length) || undefined;
            continue;
        }
        if (arg.startsWith('--surface=')) {
            parsed.toolSurface = arg.slice('--surface='.length) || undefined;
            continue;
        }
        if ((arg === '--tool-surface' || arg === '--surface') && i + 1 < argv.length) {
            parsed.toolSurface = argv[i + 1] || undefined;
            i += 1;
            continue;
        }
        if (arg.startsWith('--server=')) {
            parsed.serverEntry = arg.slice('--server='.length) || undefined;
            continue;
        }
        if (arg === '--server' && i + 1 < argv.length) {
            parsed.serverEntry = argv[i + 1] || undefined;
            i += 1;
            continue;
        }
        if (arg.startsWith('--command=')) {
            parsed.command = arg.slice('--command='.length) || undefined;
            continue;
        }
        if (arg === '--command' && i + 1 < argv.length) {
            parsed.command = argv[i + 1] || undefined;
            i += 1;
            continue;
        }
        parsed.passthroughArgs.push(arg);
    }
    return parsed;
}
function hasAnnotations(tool) {
    return Boolean(tool.annotations && Object.keys(tool.annotations).length > 0);
}
function computeMedian(sortedNumbers) {
    if (sortedNumbers.length === 0) {
        return 0;
    }
    const mid = Math.floor(sortedNumbers.length / 2);
    if (sortedNumbers.length % 2 === 1) {
        return sortedNumbers[mid];
    }
    return (sortedNumbers[mid - 1] + sortedNumbers[mid]) / 2;
}
/**
 * Computes footprint metrics from the collected `tools/list` entries.
 */
export function computeToolsListFootprint(tools, meta) {
    const jsonChars = JSON.stringify({ tools }).length;
    const estimatedTokens = Math.ceil(jsonChars / 4);
    const toolSizes = [];
    let largestTool = null;
    let annotatedToolCount = 0;
    for (const tool of tools) {
        const chars = JSON.stringify(tool).length;
        toolSizes.push(chars);
        if (!largestTool || chars > largestTool.chars) {
            largestTool = { name: tool.name, chars };
        }
        if (hasAnnotations(tool)) {
            annotatedToolCount += 1;
        }
    }
    toolSizes.sort((a, b) => a - b);
    const report = {
        surface: meta.surface,
        serverCommand: meta.serverCommand,
        serverArgs: meta.serverArgs,
        pages: meta.pages,
        toolCount: tools.length,
        jsonChars,
        estimatedTokens,
        tokenEstimator: TOKEN_ESTIMATOR_LABEL,
        medianToolChars: computeMedian(toolSizes),
        largestTool,
        annotatedToolCount,
    };
    if (meta.includeTools) {
        report.tools = [...tools];
    }
    return report;
}
function buildSanitizedEnv(baseEnv, overrides) {
    const merged = {};
    for (const [key, value] of Object.entries(baseEnv)) {
        if (value !== undefined) {
            merged[key] = value;
        }
    }
    if (overrides) {
        for (const [key, value] of Object.entries(overrides)) {
            merged[key] = value;
        }
    }
    return merged;
}
/**
 * Spawns the MCP server over stdio, pages through `tools/list`, and measures the footprint.
 */
export async function measureToolsListFootprint(options = {}) {
    const launch = buildServerLaunchSpec(options);
    const env = buildSanitizedEnv(process.env, options.env);
    // Isolate config when none is explicitly configured so we never mutate ~/.elementeer/config.json
    // and route discovery fails fast against an unroutable localhost port instead of external DNS.
    let tempConfigDir;
    const explicitConfigPath = options.configPath ?? env['ELEMENTEER_CONFIG_PATH'];
    if (explicitConfigPath) {
        env['ELEMENTEER_CONFIG_PATH'] = explicitConfigPath;
    }
    else {
        tempConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elementeer-footprint-'));
        const tempConfigPath = path.join(tempConfigDir, 'config.json');
        fs.writeFileSync(tempConfigPath, JSON.stringify({
            sites: [
                {
                    id: 'footprint-probe',
                    name: 'Footprint Probe',
                    url: 'http://127.0.0.1:1',
                    apiKey: 'ek_footprint_probe',
                    activationMode: 'standalone-pro',
                    default: true,
                },
            ],
        }), 'utf-8');
        env['ELEMENTEER_CONFIG_PATH'] = tempConfigPath;
    }
    if (options.toolSurface && !env['ELEMENTEER_TOOL_SURFACE']) {
        env['ELEMENTEER_TOOL_SURFACE'] = options.toolSurface;
    }
    const transport = new StdioClientTransport({
        command: launch.command,
        args: launch.args,
        env,
        cwd: launch.cwd,
        stderr: 'pipe',
    });
    const client = new Client({
        name: 'elementeer-tools-list-footprint',
        version: '1.0.0',
    });
    try {
        await client.connect(transport);
        const tools = [];
        const seenCursors = new Set();
        let cursor;
        let pages = 0;
        do {
            const response = await client.listTools(cursor ? { cursor } : undefined);
            pages += 1;
            tools.push(...response.tools);
            const next = response.nextCursor;
            if (next && seenCursors.has(next)) {
                throw new Error(`tools/list pagination repeated cursor "${next}"`);
            }
            if (next) {
                seenCursors.add(next);
            }
            cursor = next;
        } while (cursor);
        return computeToolsListFootprint(tools, {
            surface: launch.surface,
            pages,
            serverCommand: launch.command,
            serverArgs: launch.args,
            includeTools: options.includeTools,
        });
    }
    finally {
        try {
            await client.close();
        }
        finally {
            if (tempConfigDir) {
                fs.rmSync(tempConfigDir, { recursive: true, force: true });
            }
        }
    }
}
/**
 * Formats a footprint report as human-readable summary lines.
 */
export function formatFootprintReport(report) {
    const largest = report.largestTool
        ? `${report.largestTool.name} (${report.largestTool.chars} chars)`
        : 'none';
    return [
        `Surface: ${report.surface}`,
        `Pages: ${report.pages}`,
        `Tool count: ${report.toolCount}`,
        `JSON characters: ${report.jsonChars}`,
        `Estimated tokens: ${report.estimatedTokens} (${report.tokenEstimator})`,
        `Median characters per tool: ${report.medianToolChars}`,
        `Largest tool: ${largest}`,
        `Tools with annotations: ${report.annotatedToolCount}`,
    ].join('\n');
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
    const cli = parseCliArgs(process.argv.slice(2));
    const report = await measureToolsListFootprint({
        command: cli.command,
        serverEntry: cli.serverEntry,
        toolSurface: cli.toolSurface,
        serverArgs: cli.passthroughArgs,
    });
    const output = cli.json
        ? JSON.stringify(report, null, 2)
        : formatFootprintReport(report);
    process.stdout.write(`${output}\n`);
}
if (isDirectExecution()) {
    main().catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        process.stderr.write(`tools-list-footprint failed: ${message}\n`);
        process.exit(1);
    });
}
//# sourceMappingURL=tools-list-footprint.js.map