import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { registerAddonTools } from '../tools/addons.js';
import { registerAddonEcosystemTools } from '../tools/addon-ecosystem.js';
import { registerUltimateAddonsFreeTools } from '../tools/ultimate-addons.js';
import type { ElementeerClient } from '../client.js';
import { parseAddonsResponse, parseAddonsDetailedResponse } from '../addons-parser.js';

// Recorded from the real plugin (see _provenance in the fixture).
const fixture = JSON.parse(
  readFileSync(fileURLToPath(new URL('./fixtures/plugin-addons.json', import.meta.url)), 'utf8'),
) as { responses: Record<string, unknown> };

// Entry-level shape taken from includes/Api/Addons.php (list_addons and
// list_detailed). Not a recording: the preview has no addon registered.
const sourceShapedList = {
  addons: [
    { slug: 'ultimate-addons', label: 'Ultimate Addons', version: '1.0.0', capabilities: ['widgets'] },
  ],
  total: 1,
};
const sourceShapedDetailed = {
  addons: [
    {
      slug: 'ultimate-addons',
      label: 'Ultimate Addons',
      version: '1.0.0',
      capabilities: ['widgets'],
      registered_at: '2026-12-11 00:00:00',
      plugin: { installed: true, active: true, name: 'Ultimate Addons for Elementor', version: '1.41.0' },
      widgets: ['UAEL_Hotspot', 'UAEL_Marketing_Button'],
    },
  ],
  total: 1,
};

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;

function collect(register: (s: never, g: never) => void, client: unknown): Map<string, Handler> {
  const tools = new Map<string, Handler>();
  const server = {
    tool: (name: string, ...rest: unknown[]) => tools.set(name, rest[rest.length - 1] as Handler),
  };
  register(server as never, (() => client) as never);
  return tools;
}

function clientReturning(list: unknown, detailed: unknown): ElementeerClient {
  // The client normalizes the plugin body once (client.ts listActiveAddons*);
  // addons-client-normalize.test.ts covers that path through ElementeerClient.
  return {
    listActiveAddons: async () => parseAddonsResponse(list),
    listActiveAddonsDetailed: async () => parseAddonsDetailedResponse(detailed),
  } as unknown as ElementeerClient;
}

const real = clientReturning(fixture.responses['/addons'], fixture.responses['/addons/detailed']);
const shaped = clientReturning(sourceShapedList, sourceShapedDetailed);

describe('addon parser', () => {
  it('normalizes the recorded /addons and /addons/detailed responses', async () => {
    const { parseAddonsResponse, parseAddonsDetailedResponse } = await import('../addons-parser.js');
    expect(parseAddonsResponse(fixture.responses['/addons'])).toEqual([]);
    expect(parseAddonsDetailedResponse(fixture.responses['/addons/detailed'])).toEqual([]);
  });

  it('normalizes the entry fields the plugin source sends', async () => {
    const { parseAddonsResponse, parseAddonsDetailedResponse } = await import('../addons-parser.js');
    expect(parseAddonsResponse(sourceShapedList)[0]).toMatchObject({
      plugin_slug: 'ultimate-addons',
      plugin_name: 'Ultimate Addons',
      version: '1.0.0',
      active: true,
    });
    const d = parseAddonsDetailedResponse(sourceShapedDetailed)[0];
    expect(d.plugin_name).toBe('Ultimate Addons for Elementor');
    expect(d.widgets).toHaveLength(2);
  });

  it('names the failing field and the received keys on a mismatch', async () => {
    const { parseAddonsResponse } = await import('../addons-parser.js');
    expect(() => parseAddonsResponse([{ slug: 'x' }])).toThrow(/\/addons.*Keys received: \[<array>\]/);
    expect(() => parseAddonsResponse({ items: [] })).toThrow(/addons.*Keys received: \[items\]/);
    expect(() => parseAddonsResponse({ addons: [{ slug: 'x' }] })).toThrow(/addons\.0\.label/);
  });
});

describe('addon tools against the recorded plugin response', () => {
  it('list_active_addons returns a result, not a TypeError', async () => {
    const tools = collect(registerAddonTools as never, real);
    const r = await tools.get('list_active_addons')!({});
    expect(r.isError).toBeFalsy();
    expect(r.content[0].text).toContain('No active Elementor add');
  });

  it('widget_census returns a result, not a TypeError', async () => {
    const tools = collect(registerAddonEcosystemTools as never, real);
    const r = await tools.get('widget_census')!({ limit: 50 });
    expect(r.content[0].text).not.toMatch(/Error|not a function/);
  });

  it('list_active_addons and widget_census read entries shaped like the plugin source', async () => {
    const list = await collect(registerAddonTools as never, shaped).get('list_active_addons')!({});
    expect(list.content[0].text).toContain('Ultimate Addons');
    const census = await collect(registerAddonEcosystemTools as never, shaped).get('widget_census')!({ limit: 50 });
    expect(census.content[0].text).toContain('Ultimate Addons for Elementor');
  });

  it('detect_uae returns a result, not a TypeError', async () => {
    const tools = collect(registerUltimateAddonsFreeTools as never, real);
    const r = await tools.get('detect_uae')!({});
    expect(r.content[0].text).not.toMatch(/not a function/);
  });
});
