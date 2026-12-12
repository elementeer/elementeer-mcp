import { describe, it, expect, vi, beforeEach } from 'vitest';
import { registerPageTools, publicationStatusOf } from '../tools/pages.js';

/**
 * Contract test for ELM-API-001 (MCP side): get_page_data exposes the plugin's
 * `post_status` as `publicationStatus`; a missing field is 'unknown', never an error.
 *
 * Fixtures follow the response shape of GET /pages/{id}/data as produced by the
 * plugin (includes/Api/Pages.php, origin/main): post_id, post_title, post_type,
 * post_status, element_count, elementor_data, content_hash.
 */
function pluginResponse(status: string | undefined) {
  const body: Record<string, unknown> = {
    post_id: 2618,
    post_title: 'Contract Fixture Page',
    post_type: 'page',
    element_count: 1,
    elementor_data: [
      {
        id: 'sec1',
        elType: 'container',
        settings: {},
        elements: [
          { id: 'h1', elType: 'widget', widgetType: 'heading', settings: { title: 'Hello' }, elements: [] },
        ],
      },
    ],
    content_hash: 'abc123',
  };
  if (status !== undefined) body.post_status = status;
  return body;
}

type Handler = (args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>;

describe('get_page_data publicationStatus', () => {
  let handlers: Map<string, Handler>;
  let getPageData: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    handlers = new Map();
    getPageData = vi.fn();
    const server = { tool: (name: string, _d: string, _s: unknown, h: Handler) => void handlers.set(name, h) };
    registerPageTools(server as never, (() => ({ getPageData })) as never);
  });

  const call = (args: Record<string, unknown>) => handlers.get('get_page_data')!({ id: 2618, ...args });

  it.each(['draft', 'publish', 'private'])('reports %s in projected output', async (status) => {
    getPageData.mockResolvedValue(pluginResponse(status));
    const res = await call({ projection: 'content' });
    expect(JSON.parse(res.content[0]!.text).publicationStatus).toBe(status);
  });

  it.each(['draft', 'publish', 'private'])('reports %s in full output', async (status) => {
    getPageData.mockResolvedValue(pluginResponse(status));
    const res = await call({ projection: 'full' });
    expect(res.content[0]!.text).toContain(`publicationStatus: ${status}`);
  });

  it('reports unknown against a plugin without post_status, for every output path', async () => {
    getPageData.mockResolvedValue(pluginResponse(undefined));
    const projected = await call({ projection: 'content' });
    expect(projected.isError).toBeUndefined();
    expect(JSON.parse(projected.content[0]!.text).publicationStatus).toBe('unknown');
    const full = await call({ projection: 'full' });
    expect(full.content[0]!.text).toContain('publicationStatus: unknown');
  });

  it('reports unknown for the all-summary path of an older plugin', async () => {
    getPageData.mockResolvedValue({
      post_id: 2618, post_title: 'Old', post_type: 'page', element_count: 1,
      elements: [{ index: 0, id: 'sec1', elType: 'container', children: 0, data: { id: 'sec1', elType: 'container' } }],
    });
    const res = await call({ extract: 'all', projection: 'full' });
    expect(res.content[0]!.text).toContain('publicationStatus: unknown');
  });

  it('treats empty or non-string values as unknown', () => {
    expect(publicationStatusOf({ post_status: '' })).toBe('unknown');
    expect(publicationStatusOf({ post_status: 3 })).toBe('unknown');
    expect(publicationStatusOf(undefined)).toBe('unknown');
  });
});
