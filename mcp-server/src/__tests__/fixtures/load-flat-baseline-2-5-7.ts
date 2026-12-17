import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ListedMcpTool } from '../../tools-list-footprint.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export interface FlatBaseline257 {
  source: string;
  toolCount: number;
  tools: ListedMcpTool[];
}

/**
 * The flat `tools/list` of the 2.5.7 release (285 native tools), recorded from the
 * built `mcp-server/dist` of tag v2.5.7. The parity tests compare against this file
 * and not against the committed `dist`, so rebuilding `dist` for a release cannot
 * silently move the baseline.
 */
export function loadFlatBaseline257(): FlatBaseline257 {
  return JSON.parse(
    fs.readFileSync(path.join(here, 'mcp-2.5.7-flat-baseline.json'), 'utf-8'),
  ) as FlatBaseline257;
}
