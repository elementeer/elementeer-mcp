import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type {
  AddonToolDescriptor,
  AddonToolHttpMethod,
  AddonToolRiskLevel,
} from '../addons-parser.js';
import {
  ElementeerApiError,
  type ElementeerClient,
  type InvokeAddonRouteInput,
} from '../client.js';
import { getActiveSite } from '../config.js';
import {
  deriveDefaultAnnotationsFromGovernance,
  type NativeToolAnnotations,
} from '../tool-annotations.js';

export const ADDON_GATEWAY_SCOPE = 'addon-gateway:invoke';
export const ADDON_L3_ENV_FLAG = 'ELEMENTEER_ALLOW_ADDON_L3';
export const ADDON_L3_CONFIG_KEY = 'allowAddonL3';

export const ADDON_GATEWAY_ERROR_CODES = {
  INVALID_ADDON_SLUG: 'addon_gateway_invalid_addon_slug',
  UNKNOWN_ADDON: 'addon_gateway_unknown_addon',
  UNKNOWN_TOOL: 'addon_gateway_unknown_tool',
  ROUTE_OUT_OF_SCOPE: 'addon_gateway_route_out_of_scope',
  MISSING_ROUTE_PARAM: 'addon_gateway_missing_route_param',
  INVALID_ROUTE_PARAM: 'addon_gateway_invalid_route_param',
  MISSING_SCOPE: 'addon_gateway_missing_scope',
  L3_DISABLED: 'addon_gateway_l3_disabled',
  CHANGE_QUEUE_UNAVAILABLE: 'addon_gateway_change_queue_unavailable',
  INVALID_RISK_LEVEL: 'addon_gateway_invalid_risk_level',
  RISK_LEVEL_MISMATCH: 'addon_gateway_risk_level_mismatch',
  SITE_MISMATCH: 'addon_gateway_site_mismatch',
} as const;

export type AddonGatewayErrorCode =
  (typeof ADDON_GATEWAY_ERROR_CODES)[keyof typeof ADDON_GATEWAY_ERROR_CODES];

const REST_NAMESPACE_PREFIX = '/wp-json/elementeer/v1';
const MAX_ROUTE_LENGTH = 256;
const ADDON_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SEGMENT_PLACEHOLDER_RE = /^\{([a-zA-Z_][a-zA-Z0-9_-]*)\}$/;
const SEGMENT_LITERAL_RE = /^[a-zA-Z0-9_.:-]+$/;
const CONTROL_OR_WHITESPACE_RE = /[\x00-\x1f\x7f\s]/;
const FORBIDDEN_ROUTE_SUBSTRINGS = ['..', '://', '//', '\\', '?', '#', '%', '@'] as const;
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const RESERVED_ROUTE_PREFIXES = new Set([
  'templates',
  'addons',
  'theme-builder',
  'pages',
  'translation',
  'ally',
  'lms',
  'charity',
  'booking',
  'site',
  'menus',
  'menu-items',
  'menu-locations',
  'posts',
  'taxonomies',
  'terms',
  'post-types',
  'media',
  'stack-bootstrap',
  'diagnostics',
  'plugin-stack-context',
  'changes',
  'native-builder',
  'wp-json',
  'elementeer',
]);
const VALID_HTTP_METHODS = new Set<AddonToolHttpMethod>([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
]);

export interface AddonGatewayExecutionContext {
  siteId?: string;
}

interface ToolTextResult {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  isError?: true;
}

export interface RouteOutOfScopeFailure {
  ok: false;
  code: typeof ADDON_GATEWAY_ERROR_CODES.ROUTE_OUT_OF_SCOPE;
  message: string;
}

export type ValidateAddonRoutePrefixResult =
  | { ok: true; routePrefix: string }
  | RouteOutOfScopeFailure;

export type ValidateAddonRouteResult =
  | { ok: true; relativePath: string }
  | RouteOutOfScopeFailure;

export type ResolveAddonRouteResult =
  | {
      ok: true;
      route: string;
      relativePath: string;
      remainingArgs: Record<string, unknown>;
      consumedParams: string[];
    }
  | {
      ok: false;
      code:
        | typeof ADDON_GATEWAY_ERROR_CODES.ROUTE_OUT_OF_SCOPE
        | typeof ADDON_GATEWAY_ERROR_CODES.MISSING_ROUTE_PARAM
        | typeof ADDON_GATEWAY_ERROR_CODES.INVALID_ROUTE_PARAM;
      message: string;
    };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidAddonSlug(slug: unknown): slug is string {
  return typeof slug === 'string' && ADDON_SLUG_RE.test(slug);
}

function routeOutOfScope(message: string): RouteOutOfScopeFailure {
  return {
    ok: false,
    code: ADDON_GATEWAY_ERROR_CODES.ROUTE_OUT_OF_SCOPE,
    message,
  };
}

function gatewayError(
  code: string,
  message: string,
  details?: Record<string, unknown>,
): ToolTextResult {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify(
          {
            error: code,
            code,
            message,
            ...(details ?? {}),
          },
          null,
          2,
        ),
      },
    ],
  };
}

function gatewaySuccess(payload: Record<string, unknown>): ToolTextResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

function validateRouteTokens(route: string): RouteOutOfScopeFailure | null {
  if (typeof route !== 'string' || route.length === 0 || route.length > MAX_ROUTE_LENGTH) {
    return routeOutOfScope(
      `Route must be a non-empty string up to ${MAX_ROUTE_LENGTH} characters.`,
    );
  }

  if (CONTROL_OR_WHITESPACE_RE.test(route)) {
    return routeOutOfScope('Route contains forbidden whitespace or control characters.');
  }

  for (const token of FORBIDDEN_ROUTE_SUBSTRINGS) {
    if (route.includes(token)) {
      return routeOutOfScope(`Route contains forbidden token "${token}".`);
    }
  }

  return null;
}

/**
 * Validate an addon's declared `route_prefix` against slug safety and core
 * reserved route prefixes (`voxel` is reserved exclusively for addon `voxel`).
 */
export function validateAddonRoutePrefix(
  routePrefix: string | null | undefined,
  addonSlug?: string,
): ValidateAddonRoutePrefixResult {
  if (!isValidAddonSlug(routePrefix)) {
    return routeOutOfScope(
      `Invalid or null addon route_prefix "${String(routePrefix)}" for route validation.`,
    );
  }

  if (
    RESERVED_ROUTE_PREFIXES.has(routePrefix) ||
    (routePrefix === 'voxel' && addonSlug !== undefined && addonSlug !== 'voxel')
  ) {
    return routeOutOfScope(
      `Reserved core route_prefix "${routePrefix}" is not permitted for addon "${addonSlug ?? routePrefix}".`,
    );
  }

  return { ok: true, routePrefix };
}

/**
 * Validate an addon route (or route template) against the strict
 * `AddonToolDescriptors.php` namespace, character, and segment allowlist.
 */
export function validateAddonRoute(
  routePrefix: string | null | undefined,
  route: string,
  addonSlug?: string,
): ValidateAddonRouteResult {
  const prefixCheck = validateAddonRoutePrefix(routePrefix, addonSlug);
  if (!prefixCheck.ok) {
    return prefixCheck;
  }

  const tokenError = validateRouteTokens(route);
  if (tokenError) {
    return tokenError;
  }

  const requiredPrefix = `${REST_NAMESPACE_PREFIX}/${prefixCheck.routePrefix}/`;
  if (!route.startsWith(requiredPrefix)) {
    return routeOutOfScope(
      `Route "${route}" is outside the required addon scope "${requiredPrefix}".`,
    );
  }

  const suffix = route.slice(requiredPrefix.length);
  if (suffix.length === 0) {
    return routeOutOfScope(`Route "${route}" must include at least one endpoint segment.`);
  }

  const segments = suffix.split('/');
  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      return routeOutOfScope(`Route "${route}" contains an empty or traversal segment.`);
    }
    if (!SEGMENT_PLACEHOLDER_RE.test(segment) && !SEGMENT_LITERAL_RE.test(segment)) {
      return routeOutOfScope(
        `Route "${route}" contains invalid segment "${segment}".`,
      );
    }
  }

  return {
    ok: true,
    relativePath: route.slice(REST_NAMESPACE_PREFIX.length),
  };
}

/**
 * Validate a route template, safely substitute `{param}` placeholders,
 * re-validate the resolved route under `/wp-json/elementeer/v1/<route_prefix>/`,
 * and separate remaining request arguments.
 */
export function resolveAddonRoute(
  routePrefix: string | null | undefined,
  routeTemplate: string,
  args: Record<string, unknown>,
  addonSlug?: string,
): ResolveAddonRouteResult {
  const templateCheck = validateAddonRoute(routePrefix, routeTemplate, addonSlug);
  if (!templateCheck.ok) {
    return templateCheck;
  }

  const requiredPrefix = `${REST_NAMESPACE_PREFIX}/${routePrefix}/`;
  const templateSegments = routeTemplate.slice(requiredPrefix.length).split('/');
  const resolvedSegments: string[] = [];
  const consumedSet = new Set<string>();

  for (const segment of templateSegments) {
    const placeholderMatch = SEGMENT_PLACEHOLDER_RE.exec(segment);
    if (!placeholderMatch) {
      resolvedSegments.push(segment);
      continue;
    }

    const paramName = placeholderMatch[1];
    if (FORBIDDEN_OBJECT_KEYS.has(paramName)) {
      return {
        ok: false,
        code: ADDON_GATEWAY_ERROR_CODES.ROUTE_OUT_OF_SCOPE,
        message: `Route parameter "${paramName}" is not permitted.`,
      };
    }
    const hasParam = Object.prototype.hasOwnProperty.call(args, paramName);
    const rawValue = hasParam ? args[paramName] : undefined;

    if (rawValue === undefined || rawValue === null) {
      return {
        ok: false,
        code: ADDON_GATEWAY_ERROR_CODES.MISSING_ROUTE_PARAM,
        message: `Missing required route parameter "${paramName}" for route "${routeTemplate}".`,
      };
    }

    if (
      typeof rawValue !== 'string' &&
      (typeof rawValue !== 'number' || !Number.isFinite(rawValue))
    ) {
      return {
        ok: false,
        code: ADDON_GATEWAY_ERROR_CODES.INVALID_ROUTE_PARAM,
        message: `Route parameter "${paramName}" must be a string or finite number.`,
      };
    }

    const strValue = String(rawValue);
    if (
      strValue.length === 0 ||
      strValue === '.' ||
      strValue === '..' ||
      CONTROL_OR_WHITESPACE_RE.test(strValue) ||
      strValue.includes('/') ||
      FORBIDDEN_ROUTE_SUBSTRINGS.some((token) => strValue.includes(token)) ||
      !SEGMENT_LITERAL_RE.test(strValue)
    ) {
      return {
        ok: false,
        code: ADDON_GATEWAY_ERROR_CODES.INVALID_ROUTE_PARAM,
        message: `Route parameter "${paramName}" contains invalid or unsafe path characters.`,
      };
    }

    consumedSet.add(paramName);
    resolvedSegments.push(strValue);
  }

  const resolvedRoute = `${requiredPrefix}${resolvedSegments.join('/')}`;
  if (resolvedRoute.includes('{') || resolvedRoute.includes('}')) {
    return {
      ok: false,
      code: ADDON_GATEWAY_ERROR_CODES.ROUTE_OUT_OF_SCOPE,
      message: `Resolved route "${resolvedRoute}" still contains unresolved placeholders.`,
    };
  }

  const resolvedCheck = validateAddonRoute(routePrefix, resolvedRoute, addonSlug);
  if (!resolvedCheck.ok) {
    return resolvedCheck;
  }

  const remainingArgs: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (!consumedSet.has(key) && !FORBIDDEN_OBJECT_KEYS.has(key)) {
      remainingArgs[key] = value;
    }
  }

  return {
    ok: true,
    route: resolvedRoute,
    relativePath: resolvedCheck.relativePath,
    remainingArgs,
    consumedParams: [...consumedSet],
  };
}

/**
 * Derive authoritative MCP behavioral annotations from an addon descriptor's
 * governance risk level and read_only flag.
 */
export function deriveAddonToolAnnotations(
  descriptor: Pick<AddonToolDescriptor, 'risk_level' | 'read_only'>,
): NativeToolAnnotations {
  if (descriptor.read_only === true) {
    return deriveDefaultAnnotationsFromGovernance('L0');
  }
  return deriveDefaultAnnotationsFromGovernance(descriptor.risk_level);
}

/**
 * Verify that a concrete resolved route matches a descriptor's route template
 * segment-by-segment: static segments must match verbatim, and `{placeholder}`
 * segments must match a single valid non-placeholder literal segment.
 */
export function doesResolvedRouteMatchTemplate(
  routePrefix: string | null | undefined,
  routeTemplate: string,
  resolvedRoute: string,
  addonSlug?: string,
): { ok: true } | { ok: false; message: string } {
  const templateCheck = validateAddonRoute(routePrefix, routeTemplate, addonSlug);
  if (!templateCheck.ok) {
    return { ok: false, message: templateCheck.message };
  }

  if (resolvedRoute.includes('{') || resolvedRoute.includes('}')) {
    return {
      ok: false,
      message: `Resolved route "${resolvedRoute}" must not contain placeholders.`,
    };
  }

  const resolvedCheck = validateAddonRoute(routePrefix, resolvedRoute, addonSlug);
  if (!resolvedCheck.ok) {
    return { ok: false, message: resolvedCheck.message };
  }

  const requiredPrefix = `${REST_NAMESPACE_PREFIX}/${routePrefix}/`;
  const templateSegments = routeTemplate.slice(requiredPrefix.length).split('/');
  const resolvedSegments = resolvedRoute.slice(requiredPrefix.length).split('/');

  if (templateSegments.length !== resolvedSegments.length) {
    return {
      ok: false,
      message: `Resolved route "${resolvedRoute}" does not match template "${routeTemplate}" segment count.`,
    };
  }

  for (let i = 0; i < templateSegments.length; i += 1) {
    const tplSegment = templateSegments[i];
    const resSegment = resolvedSegments[i];

    if (SEGMENT_PLACEHOLDER_RE.test(tplSegment)) {
      if (
        resSegment.length === 0 ||
        resSegment === '.' ||
        resSegment === '..' ||
        !SEGMENT_LITERAL_RE.test(resSegment)
      ) {
        return {
          ok: false,
          message: `Resolved segment "${resSegment}" is invalid for placeholder "${tplSegment}".`,
        };
      }
      continue;
    }

    if (resSegment !== tplSegment) {
      return {
        ok: false,
        message: `Resolved route "${resolvedRoute}" diverges from template "${routeTemplate}" at segment "${resSegment}".`,
      };
    }
  }

  return { ok: true };
}

/**
 * Determine whether destructive L3 addon tool execution is explicitly enabled
 * by the site owner via `ELEMENTEER_ALLOW_ADDON_L3` or `site.allowAddonL3`.
 * Always fails closed to `false` when unset, explicitly disabled by env,
 * or when config cannot be read.
 */
export function isAddonL3Enabled(
  siteId?: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const envValue = env[ADDON_L3_ENV_FLAG];
  if (typeof envValue === 'string') {
    const normalized = envValue.trim().toLowerCase();
    if (normalized === 'false' || normalized === '0') {
      return false;
    }
    if (normalized === 'true' || normalized === '1') {
      return true;
    }
  }

  try {
    const site = getActiveSite(siteId) as unknown as { allowAddonL3?: unknown } | undefined;
    return site?.allowAddonL3 === true;
  } catch {
    return false;
  }
}

/**
 * Return true iff the active API key carries wildcard `*` or dedicated
 * `addon-gateway:invoke` capability (never accepts `addon-analysis:write`).
 */
export function hasAddonGatewayScope(
  capabilities: readonly string[] | undefined,
): boolean {
  if (!Array.isArray(capabilities)) {
    return false;
  }
  return capabilities.includes('*') || capabilities.includes(ADDON_GATEWAY_SCOPE);
}

function buildInvokeRoutePayload(
  method: AddonToolHttpMethod,
  route: string,
  remainingArgs: Record<string, unknown>,
): InvokeAddonRouteInput {
  const hasArgs = Object.keys(remainingArgs).length > 0;
  if (method === 'GET') {
    return hasArgs ? { method, route, params: remainingArgs } : { method, route };
  }
  return hasArgs ? { method, route, data: remainingArgs } : { method, route };
}

function isInsufficientScopeError(err: unknown): boolean {
  return err instanceof ElementeerApiError && err.code === 'auth_insufficient_scope';
}

function supportsChangeQueueSafely(client: ElementeerClient): boolean {
  if (typeof client.supportsChangeQueue === 'function') {
    return client.supportsChangeQueue();
  }
  return typeof client.createChange === 'function';
}

function sanitizePlainArgs(args: Record<string, unknown>): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (!FORBIDDEN_OBJECT_KEYS.has(key)) {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

function resolveAuthoritativeTargetSiteId(
  storedSiteIdValue: unknown,
  context?: AddonGatewayExecutionContext,
): string | undefined {
  const contextSiteId = context?.siteId;
  if (storedSiteIdValue === undefined) {
    return contextSiteId;
  }

  if (typeof storedSiteIdValue !== 'string' || storedSiteIdValue.trim().length === 0) {
    throw new Error(
      `${ADDON_GATEWAY_ERROR_CODES.SITE_MISMATCH}: Queued addon gateway change has an invalid site_id.`,
    );
  }

  if (contextSiteId !== undefined) {
    if (storedSiteIdValue !== contextSiteId) {
      throw new Error(
        `${ADDON_GATEWAY_ERROR_CODES.SITE_MISMATCH}: Queued site_id "${storedSiteIdValue}" does not match apply_change target site "${contextSiteId}".`,
      );
    }
    return contextSiteId;
  }

  // context.siteId is undefined (apply_change targets the active default site).
  // Never trust params.site_id to pick another site's config; verify it matches
  // the active default site when config is available, otherwise fail closed.
  let defaultSiteId: string | undefined;
  try {
    defaultSiteId = getActiveSite(undefined).id;
  } catch {
    throw new Error(
      `${ADDON_GATEWAY_ERROR_CODES.SITE_MISMATCH}: Queued site_id "${storedSiteIdValue}" cannot be verified against the default site.`,
    );
  }

  if (defaultSiteId !== storedSiteIdValue) {
    throw new Error(
      `${ADDON_GATEWAY_ERROR_CODES.SITE_MISMATCH}: Queued site_id "${storedSiteIdValue}" does not match active default site "${defaultSiteId}".`,
    );
  }

  return undefined;
}

/**
 * Execute an approved `addon_gateway_invoke` queued change during `apply_change`.
 * Re-validates params shape, site binding, live addon/tool descriptor, method,
 * template-matched route, risk level, L3 owner policy, and key scope before
 * calling `client.invokeAddonRoute(...)`.
 */
export async function executeApprovedAddonGatewayChange(
  client: ElementeerClient,
  params: Record<string, unknown>,
  context?: AddonGatewayExecutionContext,
): Promise<unknown> {
  if (!isPlainRecord(params)) {
    throw new Error('Invalid queued addon gateway parameters: expected a plain object.');
  }

  const addon = params['addon'];
  if (typeof addon !== 'string' || !isValidAddonSlug(addon)) {
    throw new Error(
      `${ADDON_GATEWAY_ERROR_CODES.INVALID_ADDON_SLUG}: Approved change has invalid addon slug.`,
    );
  }

  const tool = params['tool'];
  if (typeof tool !== 'string' || tool.length === 0) {
    throw new Error(
      `${ADDON_GATEWAY_ERROR_CODES.UNKNOWN_TOOL}: Approved change is missing valid tool name.`,
    );
  }

  const method = params['method'];
  if (typeof method !== 'string' || !VALID_HTTP_METHODS.has(method as AddonToolHttpMethod)) {
    throw new Error(`Invalid HTTP method "${String(method)}" on queued addon gateway change.`);
  }

  const route = params['route'];
  if (typeof route !== 'string' || route.includes('{') || route.includes('}')) {
    throw new Error(
      `${ADDON_GATEWAY_ERROR_CODES.ROUTE_OUT_OF_SCOPE}: Approved addon route must be resolved and free of placeholders.`,
    );
  }

  const routeTokenError = validateRouteTokens(route);
  if (routeTokenError) {
    throw new Error(`${routeTokenError.code}: ${routeTokenError.message}`);
  }
  if (!route.startsWith(`${REST_NAMESPACE_PREFIX}/`)) {
    throw new Error(
      `${ADDON_GATEWAY_ERROR_CODES.ROUTE_OUT_OF_SCOPE}: Route "${route}" must lie under "${REST_NAMESPACE_PREFIX}/".`,
    );
  }

  const storedRiskLevel = params['risk_level'];
  if (storedRiskLevel !== 'L2' && storedRiskLevel !== 'L3') {
    throw new Error(
      `${ADDON_GATEWAY_ERROR_CODES.INVALID_RISK_LEVEL}: Approved addon gateway change must have risk_level "L2" or "L3", got "${String(storedRiskLevel)}".`,
    );
  }

  if (params['arguments'] !== undefined && !isPlainRecord(params['arguments'])) {
    throw new Error('Invalid queued addon gateway arguments: expected a plain object.');
  }

  const targetSiteId = resolveAuthoritativeTargetSiteId(params['site_id'], context);

  // Re-validate against live addon descriptors and declared route_prefix to prevent
  // stale/tampered routes, methods, or downgraded risk levels from executing via apply_change.
  const detailedAddons = await client.listActiveAddonsDetailed();
  const addonEntry = detailedAddons.find((entry) => entry.plugin_slug === addon);
  if (!addonEntry) {
    throw new Error(
      `${ADDON_GATEWAY_ERROR_CODES.UNKNOWN_ADDON}: Addon "${addon}" is no longer registered in /addons/detailed.`,
    );
  }

  const routeCheck = validateAddonRoute(
    addonEntry.route_prefix,
    route,
    addonEntry.plugin_slug,
  );
  if (!routeCheck.ok) {
    throw new Error(`${routeCheck.code}: ${routeCheck.message}`);
  }

  const descriptor = addonEntry.tools.find((entry) => entry.name === tool);
  if (!descriptor) {
    throw new Error(
      `${ADDON_GATEWAY_ERROR_CODES.UNKNOWN_TOOL}: Tool "${tool}" on addon "${addon}" is no longer registered.`,
    );
  }

  if (descriptor.method !== method) {
    throw new Error(
      `${ADDON_GATEWAY_ERROR_CODES.ROUTE_OUT_OF_SCOPE}: Approved method "${method}" does not match live descriptor method "${descriptor.method}" for "${addon}.${tool}".`,
    );
  }

  const templateMatch = doesResolvedRouteMatchTemplate(
    addonEntry.route_prefix,
    descriptor.route,
    route,
    addonEntry.plugin_slug,
  );
  if (!templateMatch.ok) {
    throw new Error(`${ADDON_GATEWAY_ERROR_CODES.ROUTE_OUT_OF_SCOPE}: ${templateMatch.message}`);
  }

  if (
    (storedRiskLevel === 'L3' || descriptor.risk_level === 'L3') &&
    !isAddonL3Enabled(targetSiteId)
  ) {
    throw new Error(
      `${ADDON_GATEWAY_ERROR_CODES.L3_DISABLED}: L3 addon execution is disabled. Set ${ADDON_L3_ENV_FLAG}=true or ${ADDON_L3_CONFIG_KEY}: true on the target site config.`,
    );
  }

  if (descriptor.risk_level !== storedRiskLevel) {
    throw new Error(
      `${ADDON_GATEWAY_ERROR_CODES.RISK_LEVEL_MISMATCH}: Queued risk_level "${storedRiskLevel}" does not match live descriptor risk_level "${descriptor.risk_level}" for "${addon}.${tool}".`,
    );
  }

  let capabilities: readonly string[] | undefined;
  try {
    const siteInfo = await client.getSiteInfo();
    capabilities = (siteInfo as { capabilities?: readonly string[] } | undefined)?.capabilities;
  } catch (err) {
    if (isInsufficientScopeError(err)) {
      throw new Error(
        `${ADDON_GATEWAY_ERROR_CODES.MISSING_SCOPE}: API key lacks required "${ADDON_GATEWAY_SCOPE}" capability.`,
      );
    }
    throw err;
  }

  if (!hasAddonGatewayScope(capabilities)) {
    throw new Error(
      `${ADDON_GATEWAY_ERROR_CODES.MISSING_SCOPE}: API key lacks required "${ADDON_GATEWAY_SCOPE}" capability.`,
    );
  }

  const rawArgs = isPlainRecord(params['arguments'])
    ? sanitizePlainArgs(params['arguments'])
    : {};
  const payload = buildInvokeRoutePayload(method as AddonToolHttpMethod, route, rawArgs);

  try {
    return await client.invokeAddonRoute(payload);
  } catch (err) {
    if (isInsufficientScopeError(err)) {
      throw new Error(
        `${ADDON_GATEWAY_ERROR_CODES.MISSING_SCOPE}: WordPress rejected addon route call due to missing "${ADDON_GATEWAY_SCOPE}" capability.`,
      );
    }
    throw err;
  }
}

export function registerAddonGatewayTools(
  server: McpServer,
  getClient: (siteId?: string) => ElementeerClient,
): void {
  // ------------------------------------------------------------------ //
  // discover_addon_tools
  // ------------------------------------------------------------------ //
  server.tool(
    'discover_addon_tools',
    'Discover third-party Elementor addon tools registered via the plugin addon registry. Returns constant-size metadata, risk levels, derived MCP annotations, and optional input schemas for use with invoke_addon_tool.',
    {
      addon: z
        .string()
        .optional()
        .describe('Optional addon registry slug filter (e.g. "themecanal")'),
      site_id: z
        .string()
        .optional()
        .describe('Site ID from config (defaults to active site)'),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ addon, site_id }): Promise<ToolTextResult> => {
      if (addon !== undefined && !isValidAddonSlug(addon)) {
        return gatewayError(
          ADDON_GATEWAY_ERROR_CODES.INVALID_ADDON_SLUG,
          `Invalid addon slug "${addon}". Expected lowercase alphanumeric with hyphens/underscores (max 64 chars).`,
          { addon },
        );
      }

      const client = getClient(site_id);
      let detailedAddons;
      try {
        detailedAddons = await client.listActiveAddonsDetailed();
      } catch (err) {
        return gatewayError(
          err instanceof ElementeerApiError ? err.code : 'addon_gateway_discovery_failed',
          err instanceof Error ? err.message : String(err),
        );
      }

      const matchingAddons = addon
        ? detailedAddons.filter((entry) => entry.plugin_slug === addon)
        : detailedAddons;

      const tools = matchingAddons.flatMap((entry) =>
        entry.tools.map((descriptor) => ({
          addon: entry.plugin_slug,
          addon_name: entry.plugin_name,
          route_prefix: entry.route_prefix,
          name: descriptor.name,
          description: descriptor.description,
          method: descriptor.method,
          route: descriptor.route,
          risk_level: descriptor.risk_level,
          read_only: descriptor.read_only,
          annotations: deriveAddonToolAnnotations(descriptor),
          ...(descriptor.input_schema !== undefined
            ? { input_schema: descriptor.input_schema }
            : {}),
        })),
      );

      const toolErrors = matchingAddons
        .filter((entry) => entry.tool_errors.length > 0)
        .map((entry) => ({
          addon: entry.plugin_slug,
          addon_name: entry.plugin_name,
          route_prefix: entry.route_prefix,
          errors: entry.tool_errors,
        }));

      return gatewaySuccess({
        ...(addon ? { addon_filter: addon } : {}),
        total_addons: matchingAddons.length,
        total_tools: tools.length,
        tools,
        tool_errors: toolErrors,
      });
    },
  );

  // ------------------------------------------------------------------ //
  // invoke_addon_tool
  // ------------------------------------------------------------------ //
  server.tool(
    'invoke_addon_tool',
    'Invoke a third-party addon tool discovered via discover_addon_tools. Enforces strict addon route-prefix isolation, dedicated addon-gateway:invoke key scope, L1 direct execution, L2 change-queue review/apply, and owner-gated L3 controls.',
    {
      addon: z
        .string()
        .min(1)
        .describe('Addon registry slug from discover_addon_tools (e.g. "themecanal")'),
      tool: z
        .string()
        .min(1)
        .describe('Exact addon tool name from discover_addon_tools'),
      arguments: z
        .record(z.unknown())
        .optional()
        .default({})
        .describe('Arguments for route placeholders and query/body parameters'),
      note: z
        .string()
        .optional()
        .describe('Optional reviewer note attached when L2/L3 execution is queued'),
      site_id: z
        .string()
        .optional()
        .describe('Site ID from config (defaults to active site)'),
    },
    {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    async ({ addon, tool, arguments: toolArgs, note, site_id }): Promise<ToolTextResult> => {
      if (!isValidAddonSlug(addon)) {
        return gatewayError(
          ADDON_GATEWAY_ERROR_CODES.INVALID_ADDON_SLUG,
          `Invalid addon slug "${addon}". Expected lowercase alphanumeric with hyphens/underscores (max 64 chars).`,
          { addon, tool },
        );
      }

      const client = getClient(site_id);
      let detailedAddons;
      try {
        detailedAddons = await client.listActiveAddonsDetailed();
      } catch (err) {
        return gatewayError(
          err instanceof ElementeerApiError ? err.code : 'addon_gateway_discovery_failed',
          err instanceof Error ? err.message : String(err),
          { addon, tool },
        );
      }

      const addonEntry = detailedAddons.find((entry) => entry.plugin_slug === addon);
      if (!addonEntry) {
        return gatewayError(
          ADDON_GATEWAY_ERROR_CODES.UNKNOWN_ADDON,
          `Addon "${addon}" is not active or not registered in /addons/detailed.`,
          { addon, tool },
        );
      }

      const prefixCheck = validateAddonRoutePrefix(
        addonEntry.route_prefix,
        addonEntry.plugin_slug,
      );
      if (!prefixCheck.ok) {
        return gatewayError(prefixCheck.code, prefixCheck.message, {
          addon: addonEntry.plugin_slug,
          route_prefix: addonEntry.route_prefix,
          tool,
          ...(addonEntry.tool_errors.length > 0
            ? { tool_errors: addonEntry.tool_errors }
            : {}),
        });
      }

      const descriptor = addonEntry.tools.find((entry) => entry.name === tool);
      if (!descriptor) {
        return gatewayError(
          ADDON_GATEWAY_ERROR_CODES.UNKNOWN_TOOL,
          `Addon "${addon}" does not expose tool "${tool}". Call discover_addon_tools to list available tools.`,
          { addon, tool },
        );
      }

      if (toolArgs !== undefined && !isPlainRecord(toolArgs)) {
        return gatewayError(
          ADDON_GATEWAY_ERROR_CODES.INVALID_ROUTE_PARAM,
          'Invalid "arguments" payload: expected a plain JSON object.',
          { addon, tool },
        );
      }

      const annotations = deriveAddonToolAnnotations(descriptor);
      const rawArgs = isPlainRecord(toolArgs) ? toolArgs : {};

      // Enforce declared route_prefix and parameter sanitization BEFORE scope lookup or any execution call.
      const resolved = resolveAddonRoute(
        addonEntry.route_prefix,
        descriptor.route,
        rawArgs,
        addonEntry.plugin_slug,
      );
      if (!resolved.ok) {
        return gatewayError(resolved.code, resolved.message, {
          addon: addonEntry.plugin_slug,
          route_prefix: addonEntry.route_prefix,
          tool: descriptor.name,
          route: descriptor.route,
          risk_level: descriptor.risk_level,
          annotations,
        });
      }

      let capabilities: readonly string[] | undefined;
      try {
        const siteInfo = await client.getSiteInfo();
        capabilities = (siteInfo as { capabilities?: readonly string[] } | undefined)?.capabilities;
      } catch (err) {
        if (isInsufficientScopeError(err)) {
          return gatewayError(
            ADDON_GATEWAY_ERROR_CODES.MISSING_SCOPE,
            `API key lacks the required "${ADDON_GATEWAY_SCOPE}" capability for addon gateway invocation.`,
            { addon: addonEntry.plugin_slug, tool: descriptor.name },
          );
        }
        return gatewayError(
          err instanceof ElementeerApiError ? err.code : 'addon_gateway_site_info_failed',
          err instanceof Error ? err.message : String(err),
          { addon: addonEntry.plugin_slug, tool: descriptor.name },
        );
      }

      if (!hasAddonGatewayScope(capabilities)) {
        return gatewayError(
          ADDON_GATEWAY_ERROR_CODES.MISSING_SCOPE,
          `API key lacks the required "${ADDON_GATEWAY_SCOPE}" capability (or wildcard "*"). Legacy scopes such as "addon-analysis:write" are not accepted.`,
          {
            addon: addonEntry.plugin_slug,
            tool: descriptor.name,
            required_scope: ADDON_GATEWAY_SCOPE,
          },
        );
      }

      const riskLevel: AddonToolRiskLevel = descriptor.risk_level;
      if (riskLevel !== 'L1' && riskLevel !== 'L2' && riskLevel !== 'L3') {
        return gatewayError(
          ADDON_GATEWAY_ERROR_CODES.INVALID_RISK_LEVEL,
          `Unsupported descriptor risk_level "${String(riskLevel)}" for "${addonEntry.plugin_slug}.${descriptor.name}".`,
          { addon: addonEntry.plugin_slug, tool: descriptor.name },
        );
      }

      if (riskLevel === 'L3' && !isAddonL3Enabled(site_id)) {
        return gatewayError(
          ADDON_GATEWAY_ERROR_CODES.L3_DISABLED,
          `Addon tool "${addonEntry.plugin_slug}.${descriptor.name}" has risk_level L3 and is refused by default. Set ${ADDON_L3_ENV_FLAG}=true or ${ADDON_L3_CONFIG_KEY}: true on the site config to allow queuing L3 addon actions for review.`,
          {
            addon: addonEntry.plugin_slug,
            tool: descriptor.name,
            risk_level: riskLevel,
            annotations,
            env_flag: ADDON_L3_ENV_FLAG,
            config_key: ADDON_L3_CONFIG_KEY,
          },
        );
      }

      if (riskLevel === 'L2' || riskLevel === 'L3') {
        if (!supportsChangeQueueSafely(client)) {
          return gatewayError(
            ADDON_GATEWAY_ERROR_CODES.CHANGE_QUEUE_UNAVAILABLE,
            `Cannot queue ${riskLevel} addon tool "${addonEntry.plugin_slug}.${descriptor.name}": change queue is unavailable on this site.`,
            {
              addon: addonEntry.plugin_slug,
              tool: descriptor.name,
              risk_level: riskLevel,
              annotations,
            },
          );
        }

        try {
          const change = await client.createChange({
            operation: 'addon_gateway_invoke',
            params: {
              addon: addonEntry.plugin_slug,
              tool: descriptor.name,
              method: descriptor.method,
              route: resolved.route,
              arguments: resolved.remainingArgs,
              risk_level: riskLevel,
              annotations,
              ...(site_id ? { site_id } : {}),
            },
            note:
              note ??
              `Addon gateway (${addonEntry.plugin_slug}.${descriptor.name}) [${riskLevel}]`,
          });

          return gatewaySuccess({
            status: 'queued',
            change_id: change.id,
            addon: addonEntry.plugin_slug,
            tool: descriptor.name,
            method: descriptor.method,
            route: resolved.route,
            risk_level: riskLevel,
            annotations,
            next_steps: ['review_change', 'apply_change'],
          });
        } catch (err) {
          if (isInsufficientScopeError(err)) {
            return gatewayError(
              ADDON_GATEWAY_ERROR_CODES.MISSING_SCOPE,
              `API key lacks the required "${ADDON_GATEWAY_SCOPE}" capability to queue addon changes.`,
              { addon: addonEntry.plugin_slug, tool: descriptor.name },
            );
          }
          return gatewayError(
            err instanceof ElementeerApiError ? err.code : 'addon_gateway_queue_failed',
            err instanceof Error ? err.message : String(err),
            { addon: addonEntry.plugin_slug, tool: descriptor.name },
          );
        }
      }

      // L1: direct execution through central ElementeerClient
      const requestPayload = buildInvokeRoutePayload(
        descriptor.method,
        resolved.route,
        resolved.remainingArgs,
      );

      try {
        const data = await client.invokeAddonRoute(requestPayload);
        return gatewaySuccess({
          status: 'executed',
          addon: addonEntry.plugin_slug,
          tool: descriptor.name,
          method: descriptor.method,
          route: resolved.route,
          risk_level: riskLevel,
          annotations,
          data,
        });
      } catch (err) {
        if (isInsufficientScopeError(err)) {
          return gatewayError(
            ADDON_GATEWAY_ERROR_CODES.MISSING_SCOPE,
            `API key lacks the required "${ADDON_GATEWAY_SCOPE}" capability for "${resolved.route}".`,
            {
              addon: addonEntry.plugin_slug,
              tool: descriptor.name,
              route: resolved.route,
            },
          );
        }
        return gatewayError(
          err instanceof ElementeerApiError ? err.code : 'addon_gateway_invocation_failed',
          err instanceof Error ? err.message : String(err),
          {
            addon: addonEntry.plugin_slug,
            tool: descriptor.name,
            route: resolved.route,
            risk_level: riskLevel,
            annotations,
          },
        );
      }
    },
  );
}
