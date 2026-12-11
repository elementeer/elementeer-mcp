import { z } from 'zod';

/**
 * Contract for GET /addons and GET /addons/detailed, as sent by the plugin
 * (includes/Api/Addons.php): an object `{ addons: [...], total }`.
 * The plugin owns the contract; this parser adapts it to the shape the addon
 * tools consume.
 */

const listEntrySchema = z.object({
  slug: z.string(),
  label: z.string(),
  version: z.string().nullable().optional(),
  capabilities: z.array(z.string()).optional(),
});

const pluginInfoSchema = z
  .object({
    installed: z.boolean(),
    active: z.boolean(),
    name: z.string().nullable().optional(),
    version: z.string().nullable().optional(),
  })
  .nullable()
  .optional();

const detailedEntrySchema = listEntrySchema.extend({
  registered_at: z.union([z.string(), z.number()]).nullable().optional(),
  plugin: pluginInfoSchema,
  widgets: z.array(z.string()).optional(),
});

const envelope = <T extends z.ZodTypeAny>(entry: T) =>
  z.object({ addons: z.array(entry), total: z.number().optional() });

export interface NormalizedAddon {
  plugin_slug: string;
  plugin_name: string;
  version: string | null;
  /** The plugin does not send a tier. */
  tier: string | null;
  active: boolean;
  capabilities: string[];
}

export interface NormalizedAddonDetailed extends NormalizedAddon {
  widgets: Array<{ id: string; title: string; active: boolean }>;
  post_types: Array<{ slug: string; label: string }>;
  elementor_widget_types: string[];
}

export class AddonContractError extends Error {
  constructor(
    public readonly endpoint: string,
    public readonly detail: string,
    public readonly receivedKeys: string[],
  ) {
    super(
      `Plugin response for ${endpoint} does not match the addon contract: ${detail}. ` +
        `Keys received: [${receivedKeys.join(', ')}]`,
    );
    this.name = 'AddonContractError';
  }
}

function receivedKeys(raw: unknown): string[] {
  if (Array.isArray(raw)) return ['<array>'];
  if (raw && typeof raw === 'object') return Object.keys(raw as object);
  return [`<${raw === null ? 'null' : typeof raw}>`];
}

function parseEnvelope<T extends z.ZodTypeAny>(endpoint: string, schema: T, raw: unknown): z.infer<T> {
  const result = schema.safeParse(raw);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const path = issue.path.length ? issue.path.join('.') : '<root>';
  throw new AddonContractError(endpoint, `${path}: ${issue.message}`, receivedKeys(raw));
}

/** Validates the /addons response and returns the normalized addon list. */
export function parseAddonsResponse(raw: unknown): NormalizedAddon[] {
  const data = parseEnvelope('/addons', envelope(listEntrySchema), raw);
  return data.addons.map((a) => ({
    plugin_slug: a.slug,
    plugin_name: a.label,
    version: a.version ?? null,
    tier: null,
    // A registered adapter is an active one.
    active: true,
    capabilities: a.capabilities ?? [],
  }));
}

/** Validates the /addons/detailed response and returns the normalized list. */
export function parseAddonsDetailedResponse(raw: unknown): NormalizedAddonDetailed[] {
  const data = parseEnvelope('/addons/detailed', envelope(detailedEntrySchema), raw);
  return data.addons.map((a) => ({
    plugin_slug: a.slug,
    plugin_name: a.plugin?.name ?? a.label,
    version: a.plugin?.version ?? a.version ?? null,
    tier: null,
    active: a.plugin ? a.plugin.active : true,
    capabilities: a.capabilities ?? [],
    widgets: (a.widgets ?? []).map((w) => ({ id: w, title: w, active: true })),
    post_types: [],
    elementor_widget_types: [],
  }));
}
