import { createHash } from 'node:crypto';
import { buildNativeDeliverySpec, DEFAULT_DELIVERY_ENVIRONMENT, DEFAULT_DELIVERY_MODE, getDeliveryModePolicy, resolveDeliveryEnvironment, resolveDeliveryMode, } from './native-delivery-mode.js';
export class EditabilityGateError extends Error {
    code;
    details;
    constructor(code, message, details) {
        super(`[${code}] ${message}`);
        this.code = code;
        this.details = details;
        this.name = 'EditabilityGateError';
    }
}
export const DEFAULT_FALLBACK_BUDGET_POLICY = {
    maxCustomCssBytesPerPage: 8192,
    maxBoundedHtmlBytesPerWidget: 4096,
    maxFallbacksPerPage: 5,
    allowFullPageHtmlWithoutOverride: false,
};
export const DEFAULT_GATE_TTL_MS = 30 * 60 * 1000;
function isPlainObject(v) {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isNonEmptyString(v) {
    return typeof v === 'string' && v.trim().length > 0;
}
/**
 * Recursively canonicalize values with sorted object keys for deterministic hashing.
 */
export function canonicalJson(value) {
    if (value === null || typeof value !== 'object') {
        return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
        return `[${value.map((item) => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`;
    }
    const obj = value;
    const keys = Object.keys(obj)
        .filter((k) => obj[k] !== undefined)
        .sort();
    const entries = keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
    return `{${entries.join(',')}}`;
}
export const CONTENT_HASH_TAG = 'elementeer-content-hash-v1';
export const CONTENT_HASH_LENGTH = 64;
export const CONTENT_HASH_PATTERN = /^[0-9a-f]{64}$/;
/** Pre-v1 plugins (no content_hash_spec) return md5(wp_json_encode(data)): 32 lowercase hex characters. */
export const LEGACY_MD5_HASH_LENGTH = 32;
export const LEGACY_MD5_HASH_PATTERN = /^[0-9a-f]{32}$/;
/**
 * Forms a caller may pass as expected_content_hash or OperatorOverride.contentHash:
 * the v1 SHA-256 (64 hex) or the pre-v1 MD5 (32 hex). Which one is usable is decided
 * at use time by the plugin's own declaration (content_hash_spec), so the MCP and the
 * plugin can be updated in either order.
 */
export const ACCEPTED_CONTENT_HASH_PATTERN = /^(?:[0-9a-f]{32}|[0-9a-f]{64})$/;
export function isLegacyMd5Hash(value) {
    return typeof value === 'string' && LEGACY_MD5_HASH_PATTERN.test(value);
}
/**
 * Message for a 32-character (pre-v1 MD5) value given where the current page hash is
 * the v1 SHA-256 form: the caller holds a hash read from an older plugin and must re-read it.
 */
export function staleContentHashFormatMessage(field, pageId, currentHash) {
    return (`${field} for page ${String(pageId)} is a ${LEGACY_MD5_HASH_LENGTH}-character pre-v1 MD5 hash, but the plugin ` +
        `declares content_hash_spec sha256 (${CONTENT_HASH_LENGTH} hex, canonical form v1) and the current page ` +
        `content_hash has ${currentHash.length} characters. Re-read the hash with get_page_data or ` +
        `evaluate_page_editability and pass the ${CONTENT_HASH_LENGTH}-character value.`);
}
/** The `content_hash_spec` the plugin returns next to `content_hash` (canonical form v1). */
export const CONTENT_HASH_SPEC_V1 = Object.freeze({
    algorithm: 'sha256',
    length: CONTENT_HASH_LENGTH,
    canonical_form: 'v1',
});
function isCanonicalIndexKey(key, index) {
    return key === String(index);
}
/**
 * JSON encoding that reproduces the plugin's canonical form v1 byte for byte:
 * PHP json_encode with JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE over
 * an array whose associative levels are ksort()ed with SORT_STRING.
 */
const LINE_SEPARATOR = String.fromCharCode(0x2028);
const PARAGRAPH_SEPARATOR = String.fromCharCode(0x2029);
function canonicalPluginJson(value) {
    if (value === null || value === undefined)
        return 'null';
    if (typeof value === 'string') {
        // PHP escapes U+2028/U+2029 unless JSON_UNESCAPED_LINE_TERMINATORS is set; JSON.stringify does not.
        return JSON.stringify(value).split(LINE_SEPARATOR).join('\\u2028').split(PARAGRAPH_SEPARATOR).join('\\u2029');
    }
    if (typeof value !== 'object')
        return JSON.stringify(value);
    if (Array.isArray(value)) {
        return `[${value.map((item) => canonicalPluginJson(item)).join(',')}]`;
    }
    const obj = value;
    const present = Object.keys(obj).filter((k) => obj[k] !== undefined);
    // PHP decodes JSON objects into arrays: an empty or 0..n-1-keyed object is a list.
    if (present.every(isCanonicalIndexKey)) {
        return `[${present.map((k) => canonicalPluginJson(obj[k])).join(',')}]`;
    }
    const sorted = [...present].sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
    if (sorted.every(isCanonicalIndexKey)) {
        return `[${sorted.map((k) => canonicalPluginJson(obj[k])).join(',')}]`;
    }
    return `{${sorted.map((k) => `${JSON.stringify(k)}:${canonicalPluginJson(obj[k])}`).join(',')}}`;
}
/** Bytes the plugin hashes for canonical form v1: tag, post id, canonical JSON of the elements. */
export function pageContentHashCanonicalForm(pageId, elements) {
    return `${CONTENT_HASH_TAG}\n${String(pageId)}\n${canonicalPluginJson(Array.isArray(elements) ? elements : [])}`;
}
/**
 * Canonical form v1 for elements the plugin has not seen yet (caller-supplied
 * elementor_data before a write). It is the same definition as the plugin's
 * ElementorDocument::contentHash(); content-hash-contract.test.ts proves both
 * return the same value for the same page. Pages read from the plugin use the
 * plugin's value instead (resolvePluginContentHash).
 */
export function computePageContentHash(pageId, elements) {
    return createHash('sha256').update(pageContentHashCanonicalForm(pageId, elements), 'utf8').digest('hex');
}
/**
 * Contract check of a plugin read response against canonical form v1.
 * Returns the violated aspects (empty when the response conforms).
 */
export function contentHashContractViolations(response) {
    const violations = [];
    const hash = response.content_hash;
    if (typeof hash !== 'string' || hash.length === 0)
        return ['missing'];
    if (hash.length !== CONTENT_HASH_LENGTH)
        violations.push('length');
    const spec = isPlainObject(response.content_hash_spec) ? response.content_hash_spec : undefined;
    if (spec?.algorithm !== CONTENT_HASH_SPEC_V1.algorithm || spec?.length !== CONTENT_HASH_SPEC_V1.length) {
        violations.push('algorithm');
    }
    const pageId = response.post_id;
    const elements = Array.isArray(response.elementor_data) ? response.elementor_data : [];
    if (spec?.canonical_form !== CONTENT_HASH_SPEC_V1.canonical_form ||
        (typeof pageId !== 'number' && typeof pageId !== 'string') ||
        computePageContentHash(pageId, elements) !== hash) {
        violations.push('canonical_form');
    }
    return violations;
}
/**
 * Take the page content hash from the plugin's read response (D1: the MCP
 * computes no second one). A response that does not carry the v1 form, such as
 * an older plugin with a 32-character MD5 and no content_hash_spec, is passed
 * through unchanged and the deviation is named, not thrown. Only when the
 * plugin returns no hash at all does the MCP fall back to canonical form v1.
 */
export function resolvePluginContentHash(pageId, pageData) {
    const elements = Array.isArray(pageData?.elementor_data) ? pageData.elementor_data : [];
    const hash = pageData?.content_hash;
    if (typeof hash !== 'string' || hash.length === 0) {
        return {
            contentHash: computePageContentHash(pageId, elements),
            source: 'mcp-canonical-v1',
            mismatch: {
                code: 'CONTENT_HASH_CONTRACT_MISMATCH',
                severity: 'warning',
                message: `Plugin returned no content_hash for page ${String(pageId)}; the MCP used canonical form v1 ` +
                    `(sha256, ${CONTENT_HASH_LENGTH} hex). Update the Elementeer plugin to a version that returns content_hash_spec v1.`,
            },
        };
    }
    const spec = isPlainObject(pageData?.content_hash_spec) ? pageData.content_hash_spec : undefined;
    const specOk = spec?.algorithm === CONTENT_HASH_SPEC_V1.algorithm &&
        spec?.length === CONTENT_HASH_SPEC_V1.length &&
        spec?.canonical_form === CONTENT_HASH_SPEC_V1.canonical_form;
    if (specOk && CONTENT_HASH_PATTERN.test(hash)) {
        return { contentHash: hash, source: 'plugin' };
    }
    const specText = spec ? `content_hash_spec ${JSON.stringify(spec)}` : 'no content_hash_spec';
    const likelyMd5 = !spec && /^[0-9a-f]{32}$/.test(hash) ? ' (looks like the pre-v1 MD5 hash)' : '';
    return {
        contentHash: hash,
        source: 'plugin',
        mismatch: {
            code: 'CONTENT_HASH_CONTRACT_MISMATCH',
            severity: 'warning',
            message: `Plugin content_hash for page ${String(pageId)} has ${hash.length} characters and ${specText}${likelyMd5}; ` +
                `expected sha256, ${CONTENT_HASH_LENGTH} hex characters, canonical form v1. The value is used as returned; ` +
                `expected_content_hash and operator overrides accept this value until the plugin is updated; update the Elementeer plugin.`,
        },
    };
}
/**
 * @deprecated Not the page content_hash. Legacy SHA-256 over elements and
 * settings without the page id, kept only for library composition manifests.
 * The editability gate uses resolvePluginContentHash / computePageContentHash.
 */
export function computeContentHash(elements, settings) {
    const payload = {
        elements: Array.isArray(elements) ? elements : [],
        settings: isPlainObject(settings) ? settings : {},
    };
    return createHash('sha256').update(canonicalJson(payload), 'utf8').digest('hex');
}
const UNBOUNDED_OVERRIDE_SCOPES = new Set(['unbounded', '*', 'all', 'global', 'site-wide']);
export function validateOperatorOverride(rawOverride, expectedPageId, expectedHash) {
    if (!isPlainObject(rawOverride)) {
        return {
            valid: false,
            code: 'INVALID_OPERATOR_OVERRIDE',
            message: 'OperatorOverride must be a non-null object.',
        };
    }
    const requiredFields = ['operator', 'reason', 'pageId', 'contentHash', 'scope', 'createdAt'];
    for (const field of requiredFields) {
        const val = rawOverride[field];
        if (val === undefined || val === null || val === '') {
            return {
                valid: false,
                code: 'INVALID_OPERATOR_OVERRIDE',
                message: `OperatorOverride missing required field '${field}'.`,
            };
        }
    }
    if (!isNonEmptyString(rawOverride.operator)) {
        return {
            valid: false,
            code: 'INVALID_OPERATOR_OVERRIDE',
            message: 'OperatorOverride.operator must be a non-empty string.',
        };
    }
    if (!isNonEmptyString(rawOverride.reason)) {
        return {
            valid: false,
            code: 'INVALID_OPERATOR_OVERRIDE',
            message: 'OperatorOverride.reason must be a non-empty string.',
        };
    }
    if (!isNonEmptyString(rawOverride.scope)) {
        return {
            valid: false,
            code: 'INVALID_OPERATOR_OVERRIDE',
            message: 'OperatorOverride.scope must be a non-empty bounded scope string.',
        };
    }
    if (UNBOUNDED_OVERRIDE_SCOPES.has(rawOverride.scope.trim().toLowerCase())) {
        return {
            valid: false,
            code: 'INVALID_OPERATOR_OVERRIDE',
            message: `OperatorOverride.scope '${rawOverride.scope}' is unbounded; an explicit bounded scope is required.`,
        };
    }
    if (!isNonEmptyString(rawOverride.createdAt) || Number.isNaN(Date.parse(rawOverride.createdAt))) {
        return {
            valid: false,
            code: 'INVALID_OPERATOR_OVERRIDE',
            message: 'OperatorOverride.createdAt must be a valid ISO-8601 date-time string.',
        };
    }
    if (String(rawOverride.pageId) !== String(expectedPageId)) {
        return {
            valid: false,
            code: 'OVERRIDE_HASH_OR_PAGE_MISMATCH',
            message: `OperatorOverride.pageId (${String(rawOverride.pageId)}) does not match pageId (${String(expectedPageId)}).`,
        };
    }
    if (isLegacyMd5Hash(rawOverride.contentHash) && expectedHash.length !== LEGACY_MD5_HASH_LENGTH) {
        return {
            valid: false,
            code: 'CONTENT_HASH_STALE_FORMAT',
            message: staleContentHashFormatMessage('OperatorOverride.contentHash', expectedPageId, expectedHash),
        };
    }
    if (rawOverride.contentHash !== expectedHash) {
        return {
            valid: false,
            code: 'OVERRIDE_HASH_OR_PAGE_MISMATCH',
            message: `OperatorOverride.contentHash (${String(rawOverride.contentHash)}) does not match current contentHash (${expectedHash}).`,
        };
    }
    return {
        valid: true,
        override: {
            operator: rawOverride.operator.trim(),
            reason: rawOverride.reason.trim(),
            pageId: rawOverride.pageId,
            contentHash: rawOverride.contentHash,
            scope: rawOverride.scope.trim(),
            createdAt: rawOverride.createdAt,
        },
    };
}
function hasFullPageDocumentMarkers(rawHtml) {
    const lower = rawHtml.toLowerCase();
    return (lower.includes('<!doctype') ||
        lower.includes('<html') ||
        lower.includes('<body') ||
        (lower.includes('<style') && lower.includes('<main')));
}
const RESPONSIVE_SUFFIX_RE = /^(.+)_(tablet|mobile)$/;
function checkResponsiveNodeSettings(settings) {
    for (const [key, val] of Object.entries(settings)) {
        const match = RESPONSIVE_SUFFIX_RE.exec(key);
        if (match) {
            const baseKey = match[1];
            // If a tablet/mobile override sets a structured size object without a unit or desktop base when base is explicitly invalid
            if (isPlainObject(val) && 'size' in val && val.size === '') {
                return false;
            }
            if (baseKey in settings && settings[baseKey] === undefined) {
                return false;
            }
            if (!(baseKey in settings) && isPlainObject(val) && Object.keys(val).length === 0) {
                return false;
            }
        }
        if (isPlainObject(val) && ('tablet' in val || 'mobile' in val) && !('desktop' in val)) {
            return false;
        }
    }
    return true;
}
function checkResponsiveLayoutControls(rc) {
    if (!rc)
        return true;
    const checkResp = (val) => {
        if (!isPlainObject(val))
            return false;
        return 'desktop' in val && val.desktop !== undefined;
    };
    if (rc.typography) {
        for (const k of ['fontSize', 'lineHeight', 'letterSpacing', 'fontWeight']) {
            if (rc.typography[k] !== undefined && !checkResp(rc.typography[k]))
                return false;
        }
    }
    if (rc.spacing) {
        for (const k of ['gap', 'padding', 'margin']) {
            if (rc.spacing[k] !== undefined && !checkResp(rc.spacing[k]))
                return false;
        }
    }
    if (rc.sizing) {
        for (const k of ['width', 'maxWidth', 'minHeight']) {
            if (rc.sizing[k] !== undefined && !checkResp(rc.sizing[k]))
                return false;
        }
    }
    if (rc.alignment !== undefined && !checkResp(rc.alignment))
        return false;
    if (rc.whiteSpace !== undefined && !checkResp(rc.whiteSpace))
        return false;
    return true;
}
const COLOR_OR_TYPO_INLINE_KEYS = [
    'title_color',
    'text_color',
    'button_text_color',
    'background_color',
    'color',
    'typography_font_family',
];
function checkWidgetGlobalTokenBinding(settings) {
    const globals = isPlainObject(settings.__globals__) ? settings.__globals__ : {};
    for (const key of COLOR_OR_TYPO_INLINE_KEYS) {
        const val = settings[key];
        if (typeof val === 'string' && val.trim().length > 0) {
            if (!isNonEmptyString(globals[key])) {
                return false;
            }
        }
    }
    return true;
}
function resolveFallbackMeta(elementId, settings, input) {
    const fromMap = input.fallbackMetadata?.[elementId];
    const fromSettings = isPlainObject(settings._elementeer_fallback)
        ? settings._elementeer_fallback
        : undefined;
    return {
        owner: fromMap?.owner ?? fromSettings?.owner ?? input.defaultFallbackOwner,
        reason: fromMap?.reason ?? fromSettings?.reason ?? input.defaultFallbackReason,
        scope: fromMap?.scope ?? fromSettings?.scope,
    };
}
/**
 * Evaluate Elementor page data against native-delivery & fallback-debt contracts
 * and produce both an elementeer-editability/v1 EditabilityReport and
 * elementeer-native-delivery/v1 NativeDeliverySpec.
 */
export function evaluateNativeDeliveryAndEditability(input) {
    const mode = resolveDeliveryMode(input.mode);
    const environment = resolveDeliveryEnvironment(input.environment);
    const policy = {
        ...DEFAULT_FALLBACK_BUDGET_POLICY,
        ...(input.policy ?? {}),
        allowFullPageHtmlWithoutOverride: false,
    };
    const elements = Array.isArray(input.elements) ? input.elements : [];
    const contentHashSource = typeof input.contentHash === 'string' && input.contentHash.length > 0 ? 'plugin' : 'mcp-canonical-v1';
    const contentHash = contentHashSource === 'plugin' ? input.contentHash : computePageContentHash(input.pageId, elements);
    const evaluatedAt = input.evaluatedAt ?? new Date().toISOString();
    let nativeWidgets = 0;
    let htmlWidgets = 0;
    let shortcodeWidgets = 0;
    let individuallyEditableCount = 0;
    let maxHtmlBytesOnPage = 0;
    let totalCustomCssBytes = 0;
    let detectedResponsiveValid = checkResponsiveLayoutControls(input.responsiveControls);
    let detectedGlobalTokensBound = true;
    let hasFullPageMarkers = false;
    const candidates = [];
    let seq = 0;
    const visit = (rawNode) => {
        if (!isPlainObject(rawNode))
            return;
        const node = rawNode;
        const settings = isPlainObject(node.settings) ? node.settings : {};
        const nodeId = isNonEmptyString(node.id) ? node.id.trim() : undefined;
        if (!checkResponsiveNodeSettings(settings)) {
            detectedResponsiveValid = false;
        }
        if (isNonEmptyString(settings.custom_css)) {
            seq += 1;
            const cssBytes = Math.max(1, Buffer.byteLength(settings.custom_css, 'utf8'));
            totalCustomCssBytes += cssBytes;
            const eid = nodeId ?? `custom-css-${seq}`;
            const meta = resolveFallbackMeta(eid, settings, input);
            candidates.push({
                fallbackId: `fb-css-${seq}`,
                kind: 'custom_css',
                scope: meta.scope ?? (isNonEmptyString(node.widgetType) ? 'widget-css' : 'page-scoped-css'),
                explicitScope: meta.scope !== undefined,
                owner: meta.owner ?? '',
                reason: meta.reason ?? 'Element custom CSS fallback',
                bytes: cssBytes,
                maxBytes: policy.maxCustomCssBytesPerPage,
                elementId: nodeId,
                withinBudget: totalCustomCssBytes <= policy.maxCustomCssBytesPerPage,
            });
        }
        const widgetType = isNonEmptyString(node.widgetType) ? node.widgetType.trim() : null;
        const isWidget = node.elType === 'widget' || widgetType !== null;
        if (isWidget) {
            if (widgetType === 'html') {
                htmlWidgets += 1;
                seq += 1;
                const rawHtml = typeof settings.html === 'string'
                    ? settings.html
                    : typeof settings.custom_html === 'string'
                        ? settings.custom_html
                        : typeof settings.content === 'string'
                            ? settings.content
                            : '';
                const bytes = Math.max(1, Buffer.byteLength(rawHtml, 'utf8'));
                if (bytes > maxHtmlBytesOnPage)
                    maxHtmlBytesOnPage = bytes;
                if (hasFullPageDocumentMarkers(rawHtml))
                    hasFullPageMarkers = true;
                const eid = nodeId ?? `html-${seq}`;
                const meta = resolveFallbackMeta(eid, settings, input);
                const scope = meta.scope ?? (hasFullPageDocumentMarkers(rawHtml) ? 'full-page-html' : 'bounded-embed');
                candidates.push({
                    fallbackId: `fb-html-${seq}`,
                    kind: 'html_widget',
                    scope,
                    explicitScope: meta.scope !== undefined,
                    owner: meta.owner ?? '',
                    reason: meta.reason ?? 'HTML widget embed',
                    bytes,
                    maxBytes: policy.maxBoundedHtmlBytesPerWidget,
                    elementId: nodeId,
                    withinBudget: bytes <= policy.maxBoundedHtmlBytesPerWidget && scope !== 'full-page-html',
                });
            }
            else if (widgetType === 'shortcode') {
                shortcodeWidgets += 1;
                seq += 1;
                const rawShortcode = typeof settings.shortcode === 'string' ? settings.shortcode : '';
                const bytes = Math.max(1, Buffer.byteLength(rawShortcode, 'utf8'));
                if (bytes > maxHtmlBytesOnPage)
                    maxHtmlBytesOnPage = bytes;
                const eid = nodeId ?? `shortcode-${seq}`;
                const meta = resolveFallbackMeta(eid, settings, input);
                const scope = meta.scope ?? 'bounded-embed';
                candidates.push({
                    fallbackId: `fb-sc-${seq}`,
                    kind: 'shortcode_widget',
                    scope,
                    explicitScope: meta.scope !== undefined,
                    owner: meta.owner ?? '',
                    reason: meta.reason ?? 'Shortcode widget embed',
                    bytes,
                    maxBytes: policy.maxBoundedHtmlBytesPerWidget,
                    elementId: nodeId,
                    withinBudget: bytes <= policy.maxBoundedHtmlBytesPerWidget && scope !== 'full-page-html',
                });
            }
            else {
                nativeWidgets += 1;
                if (nodeId) {
                    individuallyEditableCount += 1;
                }
                if (!checkWidgetGlobalTokenBinding(settings)) {
                    detectedGlobalTokensBound = false;
                }
            }
        }
        if (Array.isArray(node.elements)) {
            for (const child of node.elements) {
                visit(child);
            }
        }
    };
    for (const el of elements) {
        visit(el);
    }
    if (isPlainObject(input.pageSettings) && isNonEmptyString(input.pageSettings.custom_css)) {
        seq += 1;
        const cssBytes = Math.max(1, Buffer.byteLength(input.pageSettings.custom_css, 'utf8'));
        totalCustomCssBytes += cssBytes;
        const meta = resolveFallbackMeta('page-settings', input.pageSettings, input);
        candidates.push({
            fallbackId: `fb-page-css-${seq}`,
            kind: 'custom_css',
            scope: meta.scope ?? 'page-scoped-css',
            explicitScope: meta.scope !== undefined,
            owner: meta.owner ?? '',
            reason: meta.reason ?? 'Page-scoped custom CSS fallback',
            bytes: cssBytes,
            maxBytes: policy.maxCustomCssBytesPerPage,
            withinBudget: totalCustomCssBytes <= policy.maxCustomCssBytesPerPage,
        });
    }
    if (Array.isArray(input.typedWidgetControls)) {
        for (const ctrl of input.typedWidgetControls) {
            const isColorOrTypo = /color|typography|font/i.test(ctrl.controlName);
            if (isColorOrTypo && !isNonEmptyString(ctrl.boundGlobalToken)) {
                detectedGlobalTokensBound = false;
            }
            if (ctrl.responsive && ctrl.responsiveValues && !('desktop' in ctrl.responsiveValues)) {
                detectedResponsiveValid = false;
            }
        }
    }
    const totalWidgets = nativeWidgets + htmlWidgets + shortcodeWidgets;
    const htmlOrShortcodeWidgets = htmlWidgets + shortcodeWidgets;
    const nativeWidgetShare = totalWidgets > 0 ? Number((nativeWidgets / totalWidgets).toFixed(4)) : 0;
    const isFullPageMonolith = (totalWidgets > 0 && nativeWidgets === 0 && htmlOrShortcodeWidgets > 0) ||
        candidates.some((c) => c.scope === 'full-page-html') ||
        (hasFullPageMarkers && nativeWidgetShare < 0.8);
    if (isFullPageMonolith) {
        for (const c of candidates) {
            if ((c.kind === 'html_widget' || c.kind === 'shortcode_widget') && !c.explicitScope) {
                c.scope = 'full-page-html';
                c.withinBudget = false;
            }
        }
    }
    const responsiveSettingsValid = input.responsiveSettingsValid !== undefined
        ? input.responsiveSettingsValid
        : detectedResponsiveValid;
    const globalTokensBound = input.globalTokensBound !== undefined
        ? input.globalTokensBound
        : detectedGlobalTokensBound;
    const typedReasons = [];
    if (input.contentHashMismatch) {
        typedReasons.push({ ...input.contentHashMismatch });
    }
    let validOverride;
    if (input.override !== undefined) {
        const ovResult = validateOperatorOverride(input.override, input.pageId, contentHash);
        if (ovResult.valid) {
            validOverride = ovResult.override;
        }
        else {
            typedReasons.push({
                code: ovResult.code,
                severity: 'error',
                message: ovResult.message,
            });
        }
    }
    const boundedFallbacks = candidates.map((c) => {
        const record = {
            schemaVersion: 'elementeer-fallback-debt/v1',
            fallbackId: c.fallbackId,
            kind: c.kind,
            scope: c.scope,
            owner: c.owner,
            reason: c.reason,
            bytes: c.bytes,
            maxBytes: c.maxBytes,
            pageId: input.pageId,
            contentHash,
            withinBudget: c.withinBudget,
        };
        if (c.elementId)
            record.elementId = c.elementId;
        if (validOverride && (c.scope === 'full-page-html' || !c.withinBudget)) {
            record.operatorOverride = validOverride;
        }
        return record;
    });
    const policyForMode = getDeliveryModePolicy(mode);
    let blocked = false;
    if (typedReasons.some((r) => r.severity === 'error')) {
        blocked = true;
    }
    if (mode === 'prototype-embed' && environment === 'production') {
        blocked = true;
        typedReasons.push({
            code: 'PROTOTYPE_EMBED_PRODUCTION_FORBIDDEN',
            severity: 'error',
            message: "Delivery mode 'prototype-embed' cannot be published in 'production' environment.",
        });
    }
    if (isFullPageMonolith && mode !== 'prototype-embed' && !validOverride) {
        blocked = true;
        typedReasons.push({
            code: 'FULL_PAGE_HTML_MONOLITH_FORBIDDEN',
            severity: 'error',
            message: `Full-page HTML/shortcode monolith is forbidden in '${mode}' (${environment}) mode without bounded scope and audited OperatorOverride.`,
        });
    }
    else if (totalWidgets === 0 && mode !== 'prototype-embed') {
        blocked = true;
        typedReasons.push({
            code: 'EDITABILITY_GATE_VIOLATION',
            severity: 'error',
            message: 'Page has 0 widgets and cannot satisfy native editability gate.',
        });
    }
    else if (mode !== 'prototype-embed' &&
        nativeWidgetShare < policyForMode.minNativeWidgetShare &&
        !validOverride) {
        blocked = true;
        typedReasons.push({
            code: 'MONOLITH_PUBLISH_FORBIDDEN',
            severity: 'error',
            message: `nativeWidgetShare (${nativeWidgetShare}) is below required threshold (${policyForMode.minNativeWidgetShare}) for '${mode}' without audited OperatorOverride.`,
        });
    }
    for (const fb of boundedFallbacks) {
        if (!isNonEmptyString(fb.owner)) {
            blocked = true;
            typedReasons.push({
                code: 'FALLBACK_OWNER_REQUIRED',
                severity: 'error',
                message: `Fallback '${fb.fallbackId}' (${fb.kind}) is missing a required non-empty owner.`,
                elementId: fb.elementId,
            });
        }
        if (!fb.withinBudget && !validOverride) {
            blocked = true;
            typedReasons.push({
                code: 'FALLBACK_BUDGET_EXCEEDED',
                severity: 'error',
                message: `Fallback '${fb.fallbackId}' (${fb.bytes} bytes) exceeds maxBytes (${fb.maxBytes}) or violates scope '${fb.scope}' without audited OperatorOverride.`,
                elementId: fb.elementId,
            });
        }
    }
    if (boundedFallbacks.length > policy.maxFallbacksPerPage && !validOverride) {
        blocked = true;
        typedReasons.push({
            code: 'FALLBACK_BUDGET_EXCEEDED',
            severity: 'error',
            message: `Fallback count (${boundedFallbacks.length}) exceeds maxFallbacksPerPage (${policy.maxFallbacksPerPage}).`,
        });
    }
    if (mode === 'native-elementor' && (!responsiveSettingsValid || !globalTokensBound) && !validOverride) {
        blocked = true;
        typedReasons.push({
            code: 'EDITABILITY_GATE_VIOLATION',
            severity: 'error',
            message: `Native editability gate failed: responsiveSettingsValid=${responsiveSettingsValid}, globalTokensBound=${globalTokensBound}.`,
        });
    }
    if (input.themeBuilder && (input.themeBuilder.hasConflict || input.themeBuilder.conflicts.length > 0)) {
        blocked = true;
        typedReasons.push({
            code: 'THEME_BUILDER_CONFLICT',
            severity: 'error',
            message: 'Unresolved Theme Builder condition conflict detected.',
        });
    }
    if (!blocked) {
        typedReasons.push({
            code: validOverride ? 'AUDITED_OVERRIDE_APPLIED' : 'NATIVE_EDITABILITY_VERIFIED',
            severity: 'info',
            message: validOverride
                ? `Publish gate allowed via audited OperatorOverride by '${validOverride.operator}' (scope: '${validOverride.scope}').`
                : `Page satisfies '${mode}' editability gate (nativeWidgetShare=${nativeWidgetShare}, editable=${individuallyEditableCount}/${totalWidgets}).`,
        });
    }
    const report = {
        schemaVersion: 'elementeer-editability/v1',
        pageId: input.pageId,
        contentHash,
        contentHashSource,
        mode,
        nativeWidgetShare,
        totalWidgets,
        htmlOrShortcodeWidgets,
        individuallyEditableCount,
        responsiveSettingsValid,
        globalTokensBound,
        boundedFallbacks,
        publishGateDecision: blocked ? 'block' : 'allow',
        typedReasons,
        evaluatedAt,
    };
    if (validOverride) {
        report.override = validOverride;
    }
    const widgetSummary = {
        totalWidgets,
        nativeWidgets,
        htmlWidgets,
        shortcodeWidgets,
        nativeWidgetShare,
        isFullPageMonolith,
        maxHtmlBytesOnPage,
    };
    const spec = buildNativeDeliverySpec({
        pageId: input.pageId,
        contentHash,
        kitId: input.kitId,
        mode,
        environment,
        widgetSummary,
        responsiveControls: input.responsiveControls,
        typedWidgetControls: input.typedWidgetControls,
        themeBuilder: input.themeBuilder,
        shellOwnership: input.shellOwnership,
        fallbacks: boundedFallbacks,
        operatorOverride: validOverride,
    });
    return {
        report,
        spec,
        widgetSummary,
        environment,
    };
}
export function evaluatePageEditability(input) {
    return evaluateNativeDeliveryAndEditability(input).report;
}
/**
 * In-memory hash-bound EditabilityGate store.
 * Every 'allow' decision is bound strictly to exact (pageId, contentHash) and TTL.
 */
export class EditabilityGateStore {
    maxAgeMs;
    reports = new Map();
    constructor(maxAgeMs = DEFAULT_GATE_TTL_MS) {
        this.maxAgeMs = maxAgeMs;
    }
    record(report) {
        this.reports.set(String(report.pageId), report);
        return report;
    }
    get(pageId) {
        return this.reports.get(String(pageId));
    }
    clear(pageId) {
        if (pageId === undefined) {
            this.reports.clear();
            return;
        }
        this.reports.delete(String(pageId));
    }
    assertAllowed(params) {
        const key = String(params.pageId);
        const report = this.reports.get(key);
        if (!report) {
            throw new EditabilityGateError('EDITABILITY_GATE_MISSING', `No editability gate report recorded for page ${key}. Run evaluate_page_editability before publishing or assigning homepage.`, { pageId: params.pageId, contentHash: params.contentHash });
        }
        if (report.contentHash !== params.contentHash) {
            throw new EditabilityGateError('EDITABILITY_GATE_STALE_HASH', `Editability report for page ${key} is stale (evaluated hash ${report.contentHash}, current hash ${params.contentHash}). Re-evaluate editability before publish or homepage assignment.`, {
                pageId: params.pageId,
                contentHash: params.contentHash,
                expectedHash: report.contentHash,
                report,
            });
        }
        const evaluatedMs = Date.parse(report.evaluatedAt);
        const nowMs = params.nowMs ?? Date.now();
        if (Number.isNaN(evaluatedMs) || nowMs - evaluatedMs > this.maxAgeMs) {
            throw new EditabilityGateError('EDITABILITY_GATE_EXPIRED', `Editability report for page ${key} has expired (evaluatedAt=${report.evaluatedAt}). Re-evaluate editability before publish or homepage assignment.`, { pageId: params.pageId, contentHash: params.contentHash, report });
        }
        if (report.publishGateDecision !== 'allow') {
            const primaryReason = report.typedReasons.find((r) => r.severity === 'error');
            const code = primaryReason?.code ?? 'EDITABILITY_GATE_BLOCKED';
            throw new EditabilityGateError(code, primaryReason?.message ?? `Publish gate decision for page ${key} is 'block'.`, {
                pageId: params.pageId,
                contentHash: params.contentHash,
                report,
                reasons: report.typedReasons,
            });
        }
        return report;
    }
}
export const defaultEditabilityGateStore = new EditabilityGateStore();
export function evaluateAndRecordEditability(input, store = defaultEditabilityGateStore) {
    const report = evaluatePageEditability(input);
    return store.record(report);
}
/**
 * Guard page-write operations against unapproved full-page HTML/shortcode monoliths
 * and invalid fallback debt in native-elementor production mode.
 */
export function assertNativeWriteAllowed(input) {
    const mode = resolveDeliveryMode(input.mode ?? DEFAULT_DELIVERY_MODE);
    const environment = resolveDeliveryEnvironment(input.environment ?? DEFAULT_DELIVERY_ENVIRONMENT);
    const bundle = evaluateNativeDeliveryAndEditability({
        ...input,
        mode,
        environment,
    });
    if (mode === 'native-elementor' && environment === 'production') {
        const blockingCodes = new Set([
            'FULL_PAGE_HTML_MONOLITH_FORBIDDEN',
            'MONOLITH_PUBLISH_FORBIDDEN',
            'FALLBACK_BUDGET_EXCEEDED',
            'FALLBACK_OWNER_REQUIRED',
            'INVALID_OPERATOR_OVERRIDE',
            'OVERRIDE_HASH_OR_PAGE_MISMATCH',
            'CONTENT_HASH_STALE_FORMAT',
        ]);
        const blockingReason = bundle.report.typedReasons.find((r) => r.severity === 'error' && blockingCodes.has(r.code));
        if (blockingReason) {
            throw new EditabilityGateError(blockingReason.code, blockingReason.message, {
                pageId: input.pageId,
                contentHash: bundle.report.contentHash,
                report: bundle.report,
                reasons: bundle.report.typedReasons,
            });
        }
    }
    return bundle;
}
export async function assertPublishOrHomepageAllowed(params) {
    const store = params.store ?? defaultEditabilityGateStore;
    const pageData = await params.client.getPageData({ id: params.pageId });
    const resolved = resolvePluginContentHash(params.pageId, pageData);
    const contentHash = resolved.contentHash;
    const mismatchNote = resolved.mismatch ? ` ${resolved.mismatch.message}` : '';
    // The plugin's declaration decides: a 32-character MD5 is usable only against a plugin
    // that itself returns that form (no content_hash_spec); against sha256 it is a stale format.
    const declaredSpec = isPlainObject(pageData?.content_hash_spec)
        ? pageData.content_hash_spec
        : undefined;
    if (isLegacyMd5Hash(params.expectedContentHash) &&
        (declaredSpec?.algorithm === CONTENT_HASH_SPEC_V1.algorithm || contentHash.length !== LEGACY_MD5_HASH_LENGTH)) {
        throw new EditabilityGateError('CONTENT_HASH_STALE_FORMAT', staleContentHashFormatMessage('expected_content_hash', params.pageId, contentHash), { pageId: params.pageId, contentHash, expectedHash: params.expectedContentHash });
    }
    if (params.expectedContentHash && params.expectedContentHash !== contentHash) {
        throw new EditabilityGateError('EDITABILITY_GATE_STALE_HASH', `Caller expected contentHash '${params.expectedContentHash}' for page ${params.pageId}, but current live page contentHash is '${contentHash}'.${mismatchNote}`, {
            pageId: params.pageId,
            contentHash,
            expectedHash: params.expectedContentHash,
            reasons: resolved.mismatch ? [resolved.mismatch] : undefined,
        });
    }
    let report;
    try {
        report = store.assertAllowed({
            pageId: params.pageId,
            contentHash,
            nowMs: params.nowMs,
        });
    }
    catch (err) {
        if (resolved.mismatch && err instanceof EditabilityGateError && err.code === 'EDITABILITY_GATE_STALE_HASH') {
            throw new EditabilityGateError(err.code, `${err.message.replace(/^\[[A-Z_]+\] /, '')}${mismatchNote}`, {
                ...err.details,
                reasons: [...(err.details?.reasons ?? []), resolved.mismatch],
            });
        }
        throw err;
    }
    return resolved.mismatch
        ? { report, contentHash, contentHashMismatch: resolved.mismatch }
        : { report, contentHash };
}
//# sourceMappingURL=editability-gate.js.map