import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ElementeerClient } from '../client.js';
import { AddonContractError } from '../addons-parser.js';
import { registerAddonTools } from '../tools/addons.js';
import { registerAddonEcosystemTools } from '../tools/addon-ecosystem.js';
import { registerUltimateAddonsFreeTools } from '../tools/ultimate-addons.js';
import { registerElementsKitFreeTools } from '../tools/elementskit.js';
import { registerThePlusAddonsFreeTools } from '../tools/the-plus-addons.js';
import { registerEssentialAddonsFreeTools } from '../tools/essential-addons.js';
import { registerPremiumAddonsFreeTools } from '../tools/premium-addons.js';
import { registerPowerPackFreeTools } from '../tools/powerpack.js';
import { registerCrocoblockFreeTools } from '../tools/crocoblock.js';
import { registerHappyAddonsFreeTools } from '../tools/happy-addons.js';

vi.mock('axios');

// Recorded from the real plugin (see _provenance in the fixture).
const fixture = JSON.parse(
  readFileSync(fileURLToPath(new URL('./fixtures/plugin-addons.json', import.meta.url)), 'utf8'),
) as { responses: Record<string, unknown> };

// Entry-level shape taken from includes/Api/Addons.php (list_addons and
// list_detailed), with the adapter slugs the MCP tools match on. Not a recording.
const SLUGS = [
  'ultimate-elementor',
  'elementskit',
  'the-plus-addons',
  'essential-addons',
  'premium-addons',
  'powerpack',
  'crocoblock-suite',
  'happy-elementor-addons',
];
const sourceShaped = {
  '/addons': {
    addons: SLUGS.map((slug) => ({ slug, label: slug, version: '1.0.0', capabilities: ['widgets'] })),
    total: SLUGS.length,
  },
  '/addons/detailed': {
    addons: SLUGS.map((slug) => ({
      slug,
      label: slug,
      version: '1.0.0',
      capabilities: ['widgets'],
      registered_at: '2026-12-11 00:00:00',
      plugin: { installed: true, active: true, name: `${slug} plugin`, version: '2.0.0' },
      widgets: ['Widget_A', 'Widget_B'],
    })),
    total: SLUGS.length,
  },
};

let bodies: Record<string, unknown>;

function client(): ElementeerClient {
  return new ElementeerClient('https://example.com', 'ek_test_key');
}

beforeEach(() => {
  const http = {
    defaults: { baseURL: 'https://example.com/wp-json/elementeer/v1' },
    interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } },
    get: vi.fn(async (url: string) => ({ status: 200, data: bodies[url], headers: {}, config: {} })),
  };
  vi.mocked(axios).create = vi.fn().mockReturnValue(http) as never;
});

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;

function collect(register: (s: never, g: never) => void): Map<string, Handler> {
  const tools = new Map<string, Handler>();
  const server = {
    tool: (name: string, ...rest: unknown[]) => tools.set(name, rest[rest.length - 1] as Handler),
  };
  const c = client();
  register(server as never, (() => c) as never);
  return tools;
}

const DETECT_TOOLS: Array<[string, (s: never, g: never) => void]> = [
  ['detect_uae', registerUltimateAddonsFreeTools as never],
  ['detect_elementskit', registerElementsKitFreeTools as never],
  ['detect_the_plus_addons', registerThePlusAddonsFreeTools as never],
  ['detect_essential_addons', registerEssentialAddonsFreeTools as never],
  ['detect_premium_addons', registerPremiumAddonsFreeTools as never],
  ['detect_powerpack', registerPowerPackFreeTools as never],
  ['detect_crocoblock', registerCrocoblockFreeTools as never],
  ['detect_happy_addons', registerHappyAddonsFreeTools as never],
];

describe('ElementeerClient normalizes the addon contract once', () => {
  it('returns arrays for the recorded { addons, total } bodies', async () => {
    bodies = fixture.responses;
    await expect(client().listActiveAddons()).resolves.toEqual([]);
    await expect(client().listActiveAddonsDetailed()).resolves.toEqual([]);
  });

  it('maps the plugin entry fields to the shape the tools read', async () => {
    bodies = sourceShaped;
    const list = await client().listActiveAddons();
    expect(list).toHaveLength(SLUGS.length);
    expect(list[0]).toMatchObject({ plugin_slug: 'ultimate-elementor', plugin_name: 'ultimate-elementor', active: true });
    const detailed = await client().listActiveAddonsDetailed();
    expect(detailed[0].widgets).toEqual([
      { id: 'Widget_A', title: 'Widget_A', active: true },
      { id: 'Widget_B', title: 'Widget_B', active: true },
    ]);
  });

  it('throws an AddonContractError naming the received keys, not a TypeError', async () => {
    bodies = { '/addons': { items: [] }, '/addons/detailed': [] };
    await expect(client().listActiveAddons()).rejects.toBeInstanceOf(AddonContractError);
    await expect(client().listActiveAddons()).rejects.toThrow(/Keys received: \[items\]/);
    await expect(client().listActiveAddonsDetailed()).rejects.toThrow(/Keys received: \[<array>\]/);
  });
});

describe('addon tools through the client against the recorded plugin response', () => {
  for (const [name, register] of DETECT_TOOLS) {
    it(`${name} returns a result, not a TypeError`, async () => {
      bodies = fixture.responses;
      const r = await collect(register).get(name)!({});
      expect(r.isError).toBeFalsy();
      expect(r.content[0].text).not.toMatch(/not a function|TypeError|Error:/);
      expect(r.content[0].text).toMatch(/not detected|Not detected/);
    });
  }

  it('list_active_addons and widget_census return results', async () => {
    bodies = fixture.responses;
    const list = await collect(registerAddonTools as never).get('list_active_addons')!({});
    expect(list.isError).toBeFalsy();
    expect(list.content[0].text).toContain('No active Elementor add');
    const census = await collect(registerAddonEcosystemTools as never).get('widget_census')!({ limit: 50 });
    expect(census.content[0].text).not.toMatch(/Error|not a function/);
  });
});

describe('addon detect tools read entries shaped like the plugin source', () => {
  for (const [name, register] of DETECT_TOOLS) {
    it(`${name} reports the addon and its widget count`, async () => {
      bodies = sourceShaped;
      const r = await collect(register).get(name)!({});
      expect(r.isError).toBeFalsy();
      expect(r.content[0].text).not.toMatch(/not a function|TypeError/);
      expect(r.content[0].text).toMatch(/Detected\*\*: Yes/);
      expect(r.content[0].text).toMatch(/Version\*\*: 1\.0\.0/);
    });
  }

  it('a contract mismatch reaches the tool as a named error, not a TypeError', async () => {
    bodies = { '/addons': { items: [] }, '/addons/detailed': { items: [] } };
    const r = await collect(registerUltimateAddonsFreeTools as never).get('detect_uae')!({});
    expect(r.content[0].text).toMatch(/Keys received: \[items\]/);
    expect(r.content[0].text).not.toMatch(/not a function/);
  });
});
