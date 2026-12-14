import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import type { ProductTier } from './product-entitlements.js';
import {
  GOVERNANCE_LEVELS,
  TOOL_TIER_ASSIGNMENTS,
  type GovernanceLevel,
} from './product-tiers.js';

/**
 * Complete set of MCP behavioral hint flags required on every native tool.
 * Extends the MCP SDK ToolAnnotations shape with required boolean hints.
 */
export interface NativeToolAnnotations extends ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface ToolAnnotationEntry {
  name: string;
  tier: ProductTier;
  governanceLevel: GovernanceLevel;
  annotations: NativeToolAnnotations;
  rationale?: string;
}

interface AnnotationOverride {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
  rationale?: string;
}

const REQUIRED_HINT_KEYS = [
  'readOnlyHint',
  'destructiveHint',
  'idempotentHint',
  'openWorldHint',
] as const;

/**
 * Derive default MCP behavioral hints from a tool's governance level.
 *
 * - L0: Read-only, non-destructive, idempotent, closed-world (WordPress/bridge site).
 * - L1: Additive/safe write, non-destructive, non-idempotent by default.
 * - L2: Impactful write/overwrite, destructive, non-idempotent by default.
 * - L3: Deletion, rollback, or cleanup, destructive and idempotent by default.
 */
export function deriveDefaultAnnotationsFromGovernance(
  level: GovernanceLevel,
): NativeToolAnnotations {
  switch (level) {
    case 'L0':
      return {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      };
    case 'L1':
      return {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      };
    case 'L2':
      return {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      };
    case 'L3':
      return {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      };
  }
}

const TOOL_ANNOTATION_OVERRIDES: Record<string, AnnotationOverride> = {
  // Open-world external API integrations (OpenAI, Pexels, Unsplash, Pollinations, external URLs)
  search_stock_images: {
    openWorldHint: true,
    rationale: 'Queries external Pexels or Unsplash stock photo APIs.',
  },
  generate_ai_image: {
    openWorldHint: true,
    rationale: 'Calls OpenAI DALL-E 3 or Pollinations.ai and optionally sideloads into WordPress.',
  },
  sideload_stock_image: {
    openWorldHint: true,
    rationale: 'Downloads an arbitrary external image URL into the WordPress media library.',
  },
  batch_translate_strings: {
    openWorldHint: true,
    rationale: 'Calls OpenAI translation provider before optionally writing translated strings.',
  },
  translate_media_metadata: {
    openWorldHint: true,
    rationale: 'Calls OpenAI translation provider before optionally writing media metadata.',
  },
  plan_rebuild_strategy: {
    openWorldHint: true,
    rationale: 'Read-only planning that optionally calls external OpenAI planning provider.',
  },
  critique_rebuild_strategy: {
    openWorldHint: true,
    rationale: 'Read-only critique that optionally calls external OpenAI planning provider.',
  },
  critique_elementor_output: {
    openWorldHint: true,
    rationale: 'Read-only critique that optionally calls external OpenAI critique provider.',
  },

  // L1 handler exception: generates form JSON in-memory when governance level is L1
  create_form_light: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    rationale: 'Generates Elementor form JSON in memory at L1 without writing to WordPress.',
  },

  // L3 queue submission is additive (creates a new queue entry without mutating site content yet)
  queue_change: {
    destructiveHint: false,
    idempotentHint: false,
    rationale: 'Appends a pending change-queue item for human review without mutating live content.',
  },

  // L1 in-place updates, assignments, hash-locked patches, and gated publishes (destructive & idempotent)
  update_template: { destructiveHint: true, idempotentHint: true },
  rename_template: { destructiveHint: true, idempotentHint: true },
  bulk_rename: { destructiveHint: true, idempotentHint: true },
  set_category: { destructiveHint: true, idempotentHint: true },
  set_tags: { destructiveHint: true, idempotentHint: true },
  update_post_meta: { destructiveHint: true, idempotentHint: true },
  update_menu_item: { destructiveHint: true, idempotentHint: true },
  assign_menu_location: { destructiveHint: true, idempotentHint: true },
  update_term: { destructiveHint: true, idempotentHint: true },
  update_media: { destructiveHint: true, idempotentHint: true },
  patch_widget: {
    destructiveHint: true,
    idempotentHint: true,
    rationale: 'Overwrites widget settings in-place; guarded by content_hash optimistic locking.',
  },
  apply_content_map: {
    destructiveHint: true,
    idempotentHint: true,
    rationale: 'Atomically overwrites multiple widget settings; guarded by content_hash.',
  },
  move_widget: {
    destructiveHint: true,
    idempotentHint: true,
    rationale: 'Repositions an existing widget within a page; guarded by content_hash.',
  },
  publish_page: { destructiveHint: true, idempotentHint: true },
  set_homepage: { destructiveHint: true, idempotentHint: true },
  compose_library_page: { destructiveHint: true, idempotentHint: true },
  patch_composed_page: { destructiveHint: true, idempotentHint: true },

  // L1 non-destructive idempotent state switches, protection locks, session end, and renders
  switch_site: { destructiveHint: false, idempotentHint: true },
  switch_environment: { destructiveHint: false, idempotentHint: true },
  session_end: { destructiveHint: false, idempotentHint: true },
  site_protect: { destructiveHint: false, idempotentHint: true },
  request_screenshot: {
    destructiveHint: false,
    idempotentHint: true,
    rationale: 'Requests render from configured bridge and caches screenshot resource keyed by renderHash.',
  },
  run_free_wizard_preset: { destructiveHint: false, idempotentHint: true },
  run_free_guided_transition: { destructiveHint: false, idempotentHint: true },

  // L2 idempotent overwrites, setting updates, cache flushes, and workflow state transitions
  update_template_data: { idempotentHint: true },
  update_page_data: { idempotentHint: true },
  set_global_colors: { idempotentHint: true },
  set_global_typography: { idempotentHint: true },
  set_site_logo: { idempotentHint: true },
  set_site_context: { idempotentHint: true },
  update_seo_meta: { idempotentHint: true },
  update_site_settings: { idempotentHint: true },
  flush_elementor_cache: { idempotentHint: true },
  optimize_elementor_assets: { idempotentHint: true },
  clean_database: { idempotentHint: true },
  test_plugin_conflict: { idempotentHint: true },
  generate_critical_css: { idempotentHint: true },
  update_product: { idempotentHint: true },
  update_order_status: { idempotentHint: true },
  update_store_settings: { idempotentHint: true },
  setup_woocommerce_pages: { idempotentHint: true },
  update_amelia_service: { idempotentHint: true },
  update_amelia_appointment: { idempotentHint: true },
  restore_template_version: { idempotentHint: true },
  site_unprotect: { idempotentHint: true },
  apply_ally_fix: { idempotentHint: true },
  update_role_permissions: { idempotentHint: true },
  assign_role_to_user: { idempotentHint: true },
  configure_rbac_policy: { idempotentHint: true },
  manage_role_hierarchy: { idempotentHint: true },
  approve_content: { idempotentHint: true },
  review_change: { idempotentHint: true },
  apply_change: { idempotentHint: true },
  promote_environment: { idempotentHint: true },
  stage_content_to_environment: { idempotentHint: true },

  // L2 additive / non-destructive creations, imports, extractions, and credit-consuming scans
  save_page_section_as_template: { destructiveHint: false },
  save_full_page_as_template: { destructiveHint: false },
  create_form_advanced: { destructiveHint: false },
  migrate_form: { destructiveHint: false },
  import_premium_library_asset: { destructiveHint: false },
  import_external_data: { destructiveHint: false },
  wizard_theme_builder: { destructiveHint: false },
  create_product: { destructiveHint: false },
  create_amelia_service: { destructiveHint: false },
  create_amelia_appointment: { destructiveHint: false },
  trigger_ally_scan: { destructiveHint: false },
  start_workflow_execution: { destructiveHint: false },
};

function validateOverridesCoverKnownTools(): void {
  const knownToolIds = new Set(TOOL_TIER_ASSIGNMENTS.map((assignment) => assignment.id));
  for (const overrideName of Object.keys(TOOL_ANNOTATION_OVERRIDES)) {
    if (!knownToolIds.has(overrideName)) {
      throw new Error(
        `Unknown tool "${overrideName}" in TOOL_ANNOTATION_OVERRIDES — add it to product-tiers.ts first.`,
      );
    }
  }
}

validateOverridesCoverKnownTools();

/**
 * Authoritative list of tool annotation entries derived from product-tiers.ts
 * and TOOL_ANNOTATION_OVERRIDES so flat and gateway surfaces share one source of truth.
 */
export const TOOL_ANNOTATION_ENTRIES: ReadonlyArray<ToolAnnotationEntry> = Object.freeze(
  TOOL_TIER_ASSIGNMENTS.map((assignment) => {
    const governanceLevel = GOVERNANCE_LEVELS[assignment.id] ?? 'L0';
    const base = deriveDefaultAnnotationsFromGovernance(governanceLevel);
    const override = TOOL_ANNOTATION_OVERRIDES[assignment.id];

    const annotations: NativeToolAnnotations = Object.freeze({
      readOnlyHint: override?.readOnlyHint ?? base.readOnlyHint,
      destructiveHint: override?.destructiveHint ?? base.destructiveHint,
      idempotentHint: override?.idempotentHint ?? base.idempotentHint,
      openWorldHint: override?.openWorldHint ?? base.openWorldHint,
    });

    return Object.freeze({
      name: assignment.id,
      tier: assignment.tier,
      governanceLevel,
      annotations,
      ...(override?.rationale ? { rationale: override.rationale } : {}),
    });
  }),
);

const TOOL_ANNOTATION_ENTRY_MAP = new Map<string, ToolAnnotationEntry>(
  TOOL_ANNOTATION_ENTRIES.map((entry) => [entry.name, entry]),
);

/**
 * Lookup map from native tool name to its authoritative MCP annotations.
 */
export const TOOL_ANNOTATIONS: Readonly<Record<string, NativeToolAnnotations>> = Object.freeze(
  Object.fromEntries(TOOL_ANNOTATION_ENTRIES.map((entry) => [entry.name, entry.annotations])),
);

/**
 * Check whether an unknown value contains all four required boolean MCP hints.
 */
export function isCompleteToolAnnotations(value: unknown): value is NativeToolAnnotations {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const record = value as Record<string, unknown>;
  return REQUIRED_HINT_KEYS.every((key) => typeof record[key] === 'boolean');
}

/**
 * Validate caller-supplied annotations and throw an explicit error if incomplete.
 */
export function assertValidToolAnnotations(
  toolName: string,
  value: unknown,
): NativeToolAnnotations {
  if (!value || typeof value !== 'object') {
    throw new Error(
      `Tool "${toolName}" must provide complete MCP annotations (${REQUIRED_HINT_KEYS.join(', ')}).`,
    );
  }
  const record = value as Record<string, unknown>;
  const missing = REQUIRED_HINT_KEYS.filter((key) => typeof record[key] !== 'boolean');
  if (missing.length > 0) {
    throw new Error(
      `Tool "${toolName}" has incomplete MCP annotations: missing or non-boolean ${missing.join(', ')}.`,
    );
  }
  return value as NativeToolAnnotations;
}

/**
 * Return the full annotation metadata entry (tier, governance level, hints) for a native tool.
 */
export function getToolAnnotationEntry(toolName: string): ToolAnnotationEntry | undefined {
  return TOOL_ANNOTATION_ENTRY_MAP.get(toolName);
}

/**
 * Return the authoritative MCP annotations for a tool if defined, or undefined.
 */
export function getToolAnnotations(toolName: string): NativeToolAnnotations | undefined {
  return TOOL_ANNOTATION_ENTRY_MAP.get(toolName)?.annotations;
}

/**
 * Resolve the authoritative MCP annotations for a tool or throw fail-closed if missing.
 */
export function requireToolAnnotations(toolName: string): NativeToolAnnotations {
  const annotations = getToolAnnotations(toolName);
  if (!annotations) {
    throw new Error(
      `Tool "${toolName}" has no MCP annotations in src/tool-annotations.ts (or explicit complete annotations).`,
    );
  }
  return annotations;
}
