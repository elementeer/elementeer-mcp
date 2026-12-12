import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';
import type { AxiosError } from 'axios';
import { readFileSync } from 'node:fs';
import { ElementeerClient, ElementeerApiError } from '../client.js';
import { registerModuleWizard } from '../tools/wizards.js';
import * as addonEcosystem from '../tools/addon-ecosystem.js';
import * as elementskit from '../tools/elementskit.js';
import * as essentialAddons from '../tools/essential-addons.js';
import * as happyAddons from '../tools/happy-addons.js';
import * as premiumAddons from '../tools/premium-addons.js';
import * as thePlusAddons from '../tools/the-plus-addons.js';
import * as powerpack from '../tools/powerpack.js';
import * as crocoblock from '../tools/crocoblock.js';
import * as ultimateAddons from '../tools/ultimate-addons.js';
import * as booking from '../tools/booking.js';
import * as voxel from '../tools/voxel.js';

vi.mock('axios');

// Recorded preview.fusionaize.com body (G4a): HTTP 500, content-type application/json.
const FIXTURE_BODY = {
  code: 'internal_server_error',
  message:
    '<p>There has been a critical error on this website.</p><p><a href="https://wordpress.org/documentation/article/faq-troubleshooting/">Learn more about troubleshooting WordPress.</a></p>',
  data: { status: 500 },
  additional_errors: [],
};

function axiosError(status: number, data: unknown, headers: Record<string, string> = {}): AxiosError {
  const err = new Error('Request failed') as AxiosError;
  err.isAxiosError = true;
  err.config = { url: '/wizards/health' } as any;
  err.response = { status, data, headers, config: {} as any, statusText: String(status) };
  return err;
}

describe('JSON 5xx bodies that carry a WordPress critical error', () => {
  let client: ElementeerClient;

  beforeEach(() => {
    const http = {
      defaults: { baseURL: 'https://example.com/wp-json/elementeer/v1' },
      interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } },
    };
    vi.mocked(axios).create = vi.fn().mockReturnValue(http) as any;
    client = new ElementeerClient('https://example.com', 'ek_test_key');
  });

  it('maps the recorded preview body to plugin_html_error without the HTML', () => {
    const err = client.handleError(axiosError(500, FIXTURE_BODY, { 'content-type': 'application/json' }));
    expect(err).toBeInstanceOf(ElementeerApiError);
    expect(err.code).toBe('plugin_html_error');
    expect(err.status).toBe(500);
    expect(err.message).toContain('HTTP 500');
    expect(err.message).toContain('/wizards/health');
    expect(err.message).toContain('Hint:');
    expect(err.message).not.toMatch(/<\/?[a-z]/i);
    expect(err.message).not.toContain('critical error on this website');
  });

  it('maps internal_server_error with an HTML message (502)', () => {
    const err = client.handleError(axiosError(502, { code: 'internal_server_error', message: '<p>boom</p>' }));
    expect(err.code).toBe('plugin_html_error');
    expect(err.status).toBe(502);
  });

  it('maps any 5xx JSON message that contains HTML tags', () => {
    const err = client.handleError(axiosError(503, { code: 'something_else', message: '<p>oops</p>' }));
    expect(err.code).toBe('plugin_html_error');
  });

  it('keeps the structured elementeer_exception envelope when the message contains generics', () => {
    const err = client.handleError(
      axiosError(500, {
        code: 'elementeer_exception',
        message: 'TypeError: expected Array<string>, got <p>x</p>',
        data: { status: 500, route: '/elementeer/v1/x', exception_class: 'TypeError' },
      }),
    );
    expect(err.code).toBe('elementeer_exception');
    expect(err.message).toContain('TypeError');
    expect(err.message).toContain('Array<string>');
  });

  it('does not treat generics or angle-bracket prose as HTML', () => {
    const a = client.handleError(axiosError(500, { code: 'x_error', message: 'bad Array<string> value' }));
    const b = client.handleError(axiosError(500, { code: 'x_error', message: 'range <min and max> invalid' }));
    expect(a.code).not.toBe('plugin_html_error');
    expect(a.message).toBe('bad Array<string> value');
    expect(b.code).not.toBe('plugin_html_error');
  });

  it('keeps the plugin message for internal_server_error without markup; with markup it stays plugin_html_error', () => {
    const plain = client.handleError(axiosError(500, { code: 'internal_server_error', message: 'Database down' }));
    expect(plain.code).not.toBe('plugin_html_error');
    expect(plain.message).toContain('Database down');
    const html = client.handleError(axiosError(500, { code: 'internal_server_error', message: '<p>boom</p>' }));
    expect(html.code).toBe('plugin_html_error');
  });

  it('leaves plain JSON 5xx errors and 4xx HTML-looking messages alone', () => {
    expect(client.handleError(axiosError(500, { code: 'rate_limited', message: 'Slow down' })).message).toBe('Slow down');
    expect(client.handleError(axiosError(400, { code: 'bad', message: '<b>x</b>' })).code).not.toBe('plugin_html_error');
  });

  it('keeps the recorded raw fixture in step with the inline body', () => {
    try {
      const raw = readFileSync(
        '/private/tmp/claude-501/s/679605065623/scratchpad/c030/g4-preview-wizards-health.raw.txt',
        'utf8',
      );
      const body = JSON.parse(raw.slice(raw.indexOf('{')));
      expect(body.code).toBe(FIXTURE_BODY.code);
      expect(body.message).toBe(FIXTURE_BODY.message);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  });
});

type Handler = (args: Record<string, unknown>) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>;

function fakeServer() {
  const tools = new Map<string, Handler>();
  const server = {
    tool: (name: string, ...rest: unknown[]) => {
      tools.set(name, rest[rest.length - 1] as Handler);
    },
  };
  return { server: server as any, tools };
}

describe('wizard tool catch blocks mark the result as an error', () => {
  const getClient = () => {
    throw new Error('plugin_html_error: HTTP 500');
  };

  it('wizard_<id> from registerModuleWizard (e.g. wizard_health)', async () => {
    const { server, tools } = fakeServer();
    registerModuleWizard(server, getClient as any, {
      id: 'health',
      label: 'Health',
      description: 'd',
      requiredCapability: 'x',
    });
    const res = await tools.get('wizard_health')!({});
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain('plugin_html_error');
  });

  const modules: Array<[string, Record<string, unknown>, string]> = [
    ['addon-ecosystem', addonEcosystem, 'addon_ecosystem_wizard'],
    ['elementskit', elementskit, 'wizard_elementskit'],
    ['essential-addons', essentialAddons, 'wizard_essential_addons'],
    ['happy-addons', happyAddons, 'wizard_happy_addons'],
    ['premium-addons', premiumAddons, 'wizard_premium_addons'],
    ['the-plus-addons', thePlusAddons, 'wizard_the_plus_addons'],
    ['powerpack', powerpack, 'wizard_powerpack'],
    ['crocoblock', crocoblock, 'wizard_crocoblock'],
    ['ultimate-addons', ultimateAddons, 'wizard_uae'],
    ['booking', booking, 'wizard_booking'],
    ['voxel', voxel, 'voxel_marketplace_wizard'],
  ];

  it.each(modules)('%s: wizard catch returns isError true with the same text', async (_n, mod, toolName) => {
    const { server, tools } = fakeServer();
    for (const [k, fn] of Object.entries(mod)) {
      if (k.startsWith('register') && typeof fn === 'function') (fn as any)(server, getClient);
    }
    const handler = tools.get(toolName);
    expect(handler, `${toolName} registered`).toBeTypeOf('function');
    const res = await handler!({});
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain('plugin_html_error: HTTP 500');
  });
});
