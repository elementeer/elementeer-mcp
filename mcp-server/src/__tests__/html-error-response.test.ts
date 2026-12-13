import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';
import type { AxiosError } from 'axios';
import { ElementeerClient, ElementeerApiError } from '../client.js';

vi.mock('axios');

const CRITICAL_HTML =
  '<!DOCTYPE html><html><body><p>There has been a critical error on this website.</p></body></html>';

function axiosError(status: number, data: unknown, headers: Record<string, string> = {}): AxiosError {
  const err = new Error('Request failed') as AxiosError;
  err.isAxiosError = true;
  err.config = { url: '/site/health' } as any;
  err.response = { status, data, headers, config: {} as any, statusText: String(status) };
  return err;
}

describe('HTML and structured plugin error responses', () => {
  let client: ElementeerClient;
  let onFulfilled: (res: any) => any;

  beforeEach(() => {
    const http = {
      defaults: { baseURL: 'https://example.com/wp-json/elementeer/v1' },
      interceptors: {
        request: { use: vi.fn() },
        response: {
          use: vi.fn((ok: (r: any) => any) => {
            onFulfilled = ok;
          }),
        },
      },
    };
    vi.mocked(axios).create = vi.fn().mockReturnValue(http) as any;
    client = new ElementeerClient('https://example.com', 'ek_test_key');
  });

  it('turns an HTML error page into a tool error with status and hint, without the HTML', () => {
    const err = client.handleError(axiosError(500, CRITICAL_HTML, { 'content-type': 'text/html' }));
    expect(err).toBeInstanceOf(ElementeerApiError);
    expect(err.status).toBe(500);
    expect(err.message).toContain('HTTP 500');
    expect(err.message).toContain('Hint:');
    expect(err.message).not.toContain('<html');
    expect(err.message).not.toContain('critical error on this website');
  });

  it('rejects an HTML body delivered with HTTP 200', () => {
    expect(() => onFulfilled({ status: 200, data: CRITICAL_HTML, headers: {}, config: { url: '/x' } })).toThrow(
      /HTML page instead of JSON/,
    );
  });

  it('passes JSON success responses through', () => {
    const res = { status: 200, data: { ok: true }, headers: {}, config: {} };
    expect(onFulfilled(res)).toBe(res);
  });

  it('shows code, class and message of the plugin error envelope', () => {
    const err = client.handleError(
      axiosError(500, {
        code: 'elementeer_exception',
        message: 'Call to undefined function foo()',
        data: { status: 500, route: '/elementeer/v1/site/health', exception_class: 'Error' },
      }),
    );
    expect(err.code).toBe('elementeer_exception');
    expect(err.message).toContain('elementeer_exception');
    expect(err.message).toContain('Error');
    expect(err.message).toContain('Call to undefined function foo()');
    expect(err.status).toBe(500);
  });

  it('keeps the existing behaviour for a plugin without the envelope (no crash)', () => {
    const err = client.handleError(axiosError(500, { code: 'rate_limited', message: 'Slow down' }));
    expect(err).toBeInstanceOf(ElementeerApiError);
    expect(err.message).toBe('Slow down');
    const bare = client.handleError(axiosError(500, {}));
    expect(bare.message).toBe('Request failed with status 500');
  });
});
