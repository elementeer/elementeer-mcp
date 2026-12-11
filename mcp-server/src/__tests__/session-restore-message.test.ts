import { describe, it, expect } from 'vitest';
import { registerDeltaTools } from '../tools/delta.js';

type Handler = (args: Record<string, unknown>) => Promise<{
  content: { type: string; text: string }[];
  isError?: boolean;
}>;

function getRestoreHandler(result: { success: boolean; restored: number; total: number }): Handler {
  const handlers = new Map<string, Handler>();
  const server = {
    tool: (name: string, ...rest: unknown[]) => {
      handlers.set(name, rest[rest.length - 1] as Handler);
    },
  };
  const client = {
    restoreChangeSession: async () => result,
    setSession: () => undefined,
  };
  registerDeltaTools(server as never, (() => client) as never);
  return handlers.get('session_restore') as Handler;
}

describe('session_restore result message', () => {
  it('warns that nothing was restored when total is 0 and keeps the numbers', async () => {
    const res = await getRestoreHandler({ success: true, restored: 0, total: 0 })({ session_id: 's1' });
    const text = res.content[0].text;
    expect(text).toMatch(/nothing was restored/i);
    expect(text).toMatch(/warning/i);
    expect(text).not.toMatch(/rolled back/i);
    expect(text).toContain('0 of 0');
  });

  it('reports a normal rollback when 1 of 1 object was restored', async () => {
    const res = await getRestoreHandler({ success: true, restored: 1, total: 1 })({ session_id: 's1' });
    const text = res.content[0].text;
    expect(text).toMatch(/rolled back/i);
    expect(text).not.toMatch(/nothing was restored/i);
    expect(text).toContain('1 of 1');
  });
});
