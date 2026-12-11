import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ElementeerClient } from '../client.js';
import { parseAddonsResponse } from '../addons-parser.js';

export function registerAddonTools(
  server: McpServer,
  getClient: (siteId?: string) => ElementeerClient,
): void {
  // ------------------------------------------------------------------ //
  // list_active_addons (Free)
  // ------------------------------------------------------------------ //
  server.tool(
    'list_active_addons',
    'List all active Elementor add‑on plugins detected by the adapter framework.',
    {
      site_id: z.string().optional().describe('Site ID from config (defaults to active site)'),
    },
    async ({ site_id }) => {
      const client = getClient(site_id);
      let addons;
      try {
        addons = parseAddonsResponse(await client.listActiveAddons());
      } catch (error) {
        return {
          isError: true,
          content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
        };
      }

      if (addons.length === 0) {
        return {
          content: [{ type: 'text', text: 'No active Elementor add‑ons detected.' }],
        };
      }

      const lines = [
        `Active Elementor add‑ons (${addons.length}):`,
        '',
        ...addons.map((addon, idx) => {
          const version = addon.version ? `v${addon.version}` : 'version unknown';
          const tier = addon.tier ? ` (${addon.tier})` : '';
          return `${idx + 1}. ${addon.plugin_name} ${version}${tier}`;
        }),
      ];

      return {
        content: [{ type: 'text', text: lines.join('\n') }],
      };
    },
  );
}