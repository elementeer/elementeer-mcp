import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ElementeerClient } from '../client.js';
import {
  assertPublishOrHomepageAllowed,
  ACCEPTED_CONTENT_HASH_PATTERN,
  CONTENT_HASH_LENGTH,
  LEGACY_MD5_HASH_LENGTH,
  defaultEditabilityGateStore,
  EditabilityGateError,
  evaluateAndRecordEditability,
  resolvePluginContentHash,
  type ContentHashSpec,
  type EditabilityGateStore,
  type FallbackMetadataEntry,
} from '../editability-gate.js';
import {
  DELIVERY_ENVIRONMENTS,
  DELIVERY_MODES,
  NativeDeliveryError,
} from '../native-delivery-mode.js';

/**
 * Page content_hash as a caller passes it: the v1 SHA-256 form (64 lowercase hex,
 * the contract) or the pre-v1 MD5 form (32 lowercase hex) of an older plugin.
 * The schema accepts both so the MCP and the plugin can be updated in either order;
 * the plugin's content_hash_spec decides at use time (CONTENT_HASH_STALE_FORMAT
 * for a 32-character value against a sha256 plugin).
 */
export const CONTENT_HASH_FORMAT_ERROR =
  `INVALID_CONTENT_HASH_FORMAT: content_hash must be ${CONTENT_HASH_LENGTH} lowercase hex characters ` +
  `(SHA-256, canonical form v1) or ${LEGACY_MD5_HASH_LENGTH} lowercase hex characters (pre-v1 MD5 of a plugin without content_hash_spec)`;

export const ContentHashSchema = z.string().regex(ACCEPTED_CONTENT_HASH_PATTERN, CONTENT_HASH_FORMAT_ERROR);

export const OperatorOverrideSchema = z.object({
  operator: z.string().min(1),
  reason: z.string().min(1),
  pageId: z.union([z.number().int(), z.string().min(1)]),
  contentHash: ContentHashSchema,
  scope: z.string().min(1),
  createdAt: z.string().min(1),
});

const FallbackMetadataEntrySchema = z.object({
  owner: z.string().optional(),
  reason: z.string().optional(),
  scope: z
    .enum([
      'widget-css',
      'page-scoped-css',
      'theme-compat-css',
      'widget-js-hook',
      'bounded-embed',
      'full-page-html',
    ])
    .optional(),
});

export function formatGateErrorResult(err: unknown): {
  content: Array<{ type: 'text'; text: string }>;
  isError: true;
} {
  if (err instanceof EditabilityGateError) {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              ok: false,
              code: err.code,
              message: err.message,
              pageId: err.details?.pageId,
              contentHash: err.details?.contentHash,
              expectedHash: err.details?.expectedHash,
              reasons: err.details?.reasons,
            },
            null,
            2,
          ),
        },
      ],
      isError: true,
    };
  }
  if (err instanceof NativeDeliveryError) {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              ok: false,
              code: err.code,
              message: err.message,
              details: err.details,
            },
            null,
            2,
          ),
        },
      ],
      isError: true,
    };
  }
  const message = err instanceof Error ? err.message : String(err);
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({ ok: false, code: 'INTERNAL_GATE_ERROR', message }, null, 2),
      },
    ],
    isError: true,
  };
}

export function registerEditabilityTools(
  server: McpServer,
  getClient: (siteId?: string) => ElementeerClient,
  store: EditabilityGateStore = defaultEditabilityGateStore,
): void {
  // ------------------------------------------------------------------ //
  // evaluate_page_editability
  // ------------------------------------------------------------------ //
  server.tool(
    'evaluate_page_editability',
    "Evaluate a page against Elementeer 2.5 native-elementor editability and fallback-debt-v1 limits. The report's contentHash is the plugin's content_hash (SHA-256, 64 hex, canonical form v1) for live pages, or the same canonical form over caller-supplied elementor_data. Records the hash-bound elementeer-editability/v1 report for publish and homepage gates.",
    {
      site_id: z.string().optional().describe('Site ID from config'),
      page_id: z.number().int().positive().describe('Target page ID'),
      mode: z
        .enum(DELIVERY_MODES)
        .optional()
        .default('native-elementor')
        .describe("Delivery mode (defaults to 'native-elementor')"),
      environment: z
        .enum(DELIVERY_ENVIRONMENTS)
        .optional()
        .default('production')
        .describe("Delivery environment (defaults to 'production')"),
      elementor_data: z
        .array(z.record(z.unknown()))
        .optional()
        .describe('Optional Elementor elements array; if omitted, loads live page data via getPageData'),
      page_settings: z
        .record(z.unknown())
        .optional()
        .describe('Optional page settings object, checked for page-level fallbacks (custom_css); not part of contentHash'),
      fallback_metadata: z
        .record(FallbackMetadataEntrySchema)
        .optional()
        .describe('Map of elementId -> { owner, reason, scope } for bounded fallbacks'),
      default_fallback_owner: z.string().optional().describe('Default fallback owner if element metadata is omitted'),
      default_fallback_reason: z.string().optional().describe('Default fallback reason if element metadata is omitted'),
      operator_override: OperatorOverrideSchema.optional().describe('Audited OperatorOverride bound to pageId and contentHash'),
    },
    async ({
      site_id,
      page_id,
      mode,
      environment,
      elementor_data,
      page_settings,
      fallback_metadata,
      default_fallback_owner,
      default_fallback_reason,
      operator_override,
    }) => {
      try {
        const client = getClient(site_id);
        let elements = elementor_data;
        let resolvedSettings = page_settings;
        let pluginHash: ReturnType<typeof resolvePluginContentHash> | undefined;

        if (!elements) {
          const pageData = (await client.getPageData({ id: page_id })) as {
            elementor_data?: unknown[];
            page_settings?: Record<string, unknown>;
            content_hash?: string;
            content_hash_spec?: ContentHashSpec;
          };
          elements = Array.isArray(pageData.elementor_data)
            ? (pageData.elementor_data as Record<string, unknown>[])
            : [];
          if (!resolvedSettings && pageData.page_settings) {
            resolvedSettings = pageData.page_settings;
          }
          // D1: the live page's hash is the plugin's; the MCP does not compute a second one.
          pluginHash = resolvePluginContentHash(page_id, pageData);
        }

        const report = evaluateAndRecordEditability(
          {
            pageId: page_id,
            elements,
            pageSettings: resolvedSettings,
            contentHash: pluginHash?.source === 'plugin' ? pluginHash.contentHash : undefined,
            contentHashMismatch: pluginHash?.mismatch,
            mode,
            environment,
            fallbackMetadata: fallback_metadata as Record<string, FallbackMetadataEntry> | undefined,
            defaultFallbackOwner: default_fallback_owner,
            defaultFallbackReason: default_fallback_reason,
            override: operator_override,
          },
          store,
        );

        return {
          content: [{ type: 'text', text: JSON.stringify(report, null, 2) }],
        };
      } catch (err) {
        return formatGateErrorResult(err);
      }
    },
  );

  // ------------------------------------------------------------------ //
  // publish_page
  // ------------------------------------------------------------------ //
  server.tool(
    'publish_page',
    "Publish an Elementor page. Fails closed unless a fresh 'allow' EditabilityReport exists in the hash-bound gate store for the exact pageId and current contentHash.",
    {
      site_id: z.string().optional().describe('Site ID from config'),
      page_id: z.number().int().positive().describe('Page ID to publish'),
      expected_content_hash: ContentHashSchema.optional().describe(
        'Optional expected contentHash from evaluate_page_editability or get_page_data (SHA-256, 64 lowercase hex characters; the 32-character MD5 of an older plugin without content_hash_spec is accepted with a CONTENT_HASH_CONTRACT_MISMATCH warning)',
      ),
    },
    async ({ site_id, page_id, expected_content_hash }) => {
      try {
        const client = getClient(site_id);
        const { report, contentHash, contentHashMismatch } = await assertPublishOrHomepageAllowed({
          client,
          pageId: page_id,
          store,
          expectedContentHash: expected_content_hash,
        });

        const result = await client.publishPage(page_id, { status: 'publish' });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  ok: true,
                  pageId: page_id,
                  status: result.status ?? 'publish',
                  contentHash,
                  ...(contentHashMismatch ? { contentHashWarning: contentHashMismatch } : {}),
                  publishGateDecision: report.publishGateDecision,
                  evaluatedAt: report.evaluatedAt,
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err) {
        return formatGateErrorResult(err);
      }
    },
  );

  // ------------------------------------------------------------------ //
  // set_homepage
  // ------------------------------------------------------------------ //
  server.tool(
    'set_homepage',
    "Assign WordPress homepage (page_on_front). Fails closed when page_id > 0 unless a fresh 'allow' EditabilityReport exists for the exact pageId and current contentHash.",
    {
      site_id: z.string().optional().describe('Site ID from config'),
      page_id: z
        .number()
        .int()
        .nonnegative()
        .describe('Page ID to assign as homepage (0 to reset to latest posts)'),
      expected_content_hash: ContentHashSchema.optional().describe(
        'Optional expected contentHash from evaluate_page_editability or get_page_data (SHA-256, 64 lowercase hex characters; the 32-character MD5 of an older plugin without content_hash_spec is accepted with a CONTENT_HASH_CONTRACT_MISMATCH warning)',
      ),
    },
    async ({ site_id, page_id, expected_content_hash }) => {
      try {
        const client = getClient(site_id);
        let gateInfo: {
          contentHash?: string;
          contentHashWarning?: unknown;
          publishGateDecision?: string;
          evaluatedAt?: string;
        } = {};

        if (page_id > 0) {
          const { report, contentHash, contentHashMismatch } = await assertPublishOrHomepageAllowed({
            client,
            pageId: page_id,
            store,
            expectedContentHash: expected_content_hash,
          });
          gateInfo = {
            contentHash,
            ...(contentHashMismatch ? { contentHashWarning: contentHashMismatch } : {}),
            publishGateDecision: report.publishGateDecision,
            evaluatedAt: report.evaluatedAt,
          };
        }

        await client.updateSiteSettings({ homepage: page_id });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  ok: true,
                  homepagePageId: page_id,
                  ...gateInfo,
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err) {
        return formatGateErrorResult(err);
      }
    },
  );
}
