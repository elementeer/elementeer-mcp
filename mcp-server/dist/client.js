// @ts-nocheck
/* eslint-disable @typescript-eslint/no-unused-vars, @typescript-eslint/no-explicit-any */
import axios from 'axios';
import { parseAddonsResponse, parseAddonsDetailedResponse, } from './addons-parser.js';
export class ElementeerApiError extends Error {
    code;
    status;
    constructor(code, message, status) {
        super(message);
        this.code = code;
        this.status = status;
        this.name = 'ElementeerApiError';
    }
}
const HTML_BODY_RE = /^\s*(<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>])/i;
/** True when a response body is an HTML page (e.g. the WordPress critical-error screen). */
function isHtmlBody(data, headers) {
    if (typeof data !== 'string')
        return false;
    if (HTML_BODY_RE.test(data))
        return true;
    const h = headers;
    const ct = String((typeof h?.get === 'function' ? h.get('content-type') : h?.['content-type']) ?? '');
    return /text\/html/i.test(ct) && /<\/?[a-z][^>]*>/i.test(data);
}
const HTML_MARKUP_RE = /<\/?(?:p|html|head|body|div|br|a|span|h[1-6]|ul|ol|li|table|tr|td|th|strong|em|b|i|pre|code)(?:\s[^>]*)?\/?>/i;
/**
 * True for a JSON 5xx body whose message carries common HTML markup, as WordPress
 * builds it from a fatal error (recovery-mode handler). Generics such as
 * "Array<string>" or "<min and max>" are not markup.
 */
function isJsonHtmlError(status, data) {
    if (status < 500 || !data || typeof data !== 'object')
        return false;
    const message = data.message;
    return typeof message === 'string' && HTML_MARKUP_RE.test(message);
}
/** Tool error for an HTML body; never carries the HTML itself. */
function htmlErrorFor(status, url) {
    const where = url ? ` for ${url}` : '';
    return new ElementeerApiError('plugin_html_error', `WordPress returned an HTML page instead of JSON${where} (HTTP ${status}). ` +
        'This is typically a PHP fatal error (critical error screen) inside the plugin or a third-party plugin. ' +
        'Hint: check the PHP error log or wp-content/debug.log (read_error_log), or deactivate recently changed plugins and retry.', status);
}
export class ElementeerClient {
    http;
    availableRoutes = null;
    routesDiscovered = false;
    activationMode;
    /** Active change session id — sent as X-Elementeer-Session header on every write. */
    currentSessionId = null;
    constructor(siteUrlOrConfig, apiKey, options) {
        const siteUrl = typeof siteUrlOrConfig === 'string'
            ? siteUrlOrConfig
            : (siteUrlOrConfig.siteUrl ?? siteUrlOrConfig.url ?? '');
        const resolvedApiKey = typeof siteUrlOrConfig === 'string'
            ? (apiKey ?? '')
            : siteUrlOrConfig.apiKey;
        const resolvedOptions = typeof siteUrlOrConfig === 'string' ? options : siteUrlOrConfig;
        this.activationMode = resolvedOptions?.activationMode;
        const baseURL = siteUrl.replace(/\/$/, '') + '/wp-json/elementeer/v1';
        this.http = axios.create({
            baseURL,
            headers: {
                'X-Elementeer-Key': resolvedApiKey,
                Authorization: `Bearer ${resolvedApiKey}`,
                'Content-Type': 'application/json',
                Accept: 'application/json',
            },
            timeout: 30_000,
        });
        // Interceptor: inject X-Elementeer-Session header on every request
        this.http.interceptors.request.use((config) => {
            if (this.currentSessionId) {
                config.headers['X-Elementeer-Session'] = this.currentSessionId;
            }
            return config;
        });
        // Response interceptor — normalize errors
        this.http.interceptors.response.use((res) => {
            if (isHtmlBody(res.data, res.headers)) {
                throw htmlErrorFor(res.status, res.config?.url);
            }
            return res;
        }, (err) => {
            throw this.handleError(err);
        });
    }
    setSession(sessionId) {
        this.currentSessionId = sessionId;
    }
    // ------------------------------------------------------------------ //
    // Route discovery (CLI-001)
    // ------------------------------------------------------------------ //
    async discoverRoutes() {
        try {
            const baseURL = this.http.defaults.baseURL;
            const rootIndex = baseURL.replace(/\/elementeer\/v1\/?$/, '');
            const res = await axios.get(rootIndex, { timeout: 10_000 });
            const routes = new Map();
            const data = res.data;
            if (data?.routes) {
                for (const [routePath, methods] of Object.entries(data.routes)) {
                    if (Array.isArray(methods))
                        continue;
                    routes.set(routePath, methods.methods ?? []);
                }
            }
            else if (data?.namespaces) {
                try {
                    const nsRes = await axios.get(baseURL, { timeout: 10_000 });
                    const nsData = nsRes.data;
                    if (nsData?.routes) {
                        for (const [routePath, methods] of Object.entries(nsData.routes)) {
                            if (Array.isArray(methods))
                                continue;
                            routes.set(routePath, methods.methods ?? []);
                        }
                    }
                }
                catch {
                    // Ignore namespace resolution failures
                }
            }
            this.availableRoutes = routes;
            this.routesDiscovered = true;
            process.stderr.write(`[ElementeerClient] Route discovery complete: ${routes.size} routes found.\n`);
            return routes;
        }
        catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            process.stderr.write(`[ElementeerClient] Route discovery failed: ${message}. Assuming all routes available.\n`);
            this.availableRoutes = null;
            this.routesDiscovered = false;
            return this.availableRoutes;
        }
    }
    supportsChangeQueue() {
        if (this.activationMode === 'standalone-free') {
            return false;
        }
        if (this.routesDiscovered && this.availableRoutes && this.availableRoutes.size > 0) {
            return this.isRouteAvailable('/changes/queue', 'POST');
        }
        return true;
    }
    isRouteAvailable(route, method) {
        if (!this.availableRoutes)
            return true;
        const expected = route.replace(/^\/elementeer\/v1/, '');
        const expectedMethod = method.toUpperCase();
        for (const [registeredRoute, methods] of this.availableRoutes) {
            const normalizedRoute = registeredRoute
                .replace(/^\/elementeer\/v1/, '')
                .replace(/\(\?P<([^>]+)>[^)]+\)/g, '{$1}');
            if (normalizedRoute === expected) {
                return methods.some((registeredMethod) => registeredMethod.toUpperCase() === expectedMethod);
            }
        }
        return false;
    }
    preflightRoute(operation) {
        const OPERATION_ROUTE_MAP = {
            create_template: { route: '/templates', method: 'POST' },
            save_page_section_as_template: { route: '/templates', method: 'POST' },
            save_full_page_as_template: { route: '/templates', method: 'POST' },
            compose_page_from_templates: { route: '/templates', method: 'POST' },
            update_template_data: { route: '/templates/{id}/data', method: 'PUT' },
            update_page_data: { route: '/pages/{id}/data', method: 'PUT' },
            publish_page: { route: '/pages/{id}/status', method: 'PUT' },
            set_global_colors: { route: '/site/global-styles/colors', method: 'PUT' },
            set_global_typography: { route: '/site/global-styles/typography', method: 'PUT' },
            set_site_logo: { route: '/site/logo', method: 'PUT' },
            set_site_context: { route: '/site/context', method: 'PUT' },
            flush_elementor_cache: { route: '/site/performance/flush-cache', method: 'POST' },
            optimize_elementor_assets: { route: '/site/performance/optimize-assets', method: 'POST' },
            update_seo_meta: { route: '/site/seo/meta', method: 'PUT' },
            update_site_settings: { route: '/site/settings', method: 'PUT' },
            import_external_data: { route: '/import/external', method: 'POST' },
            delete_template: { route: '/templates/{id}', method: 'DELETE' },
            delete_post: { route: '/posts/{id}', method: 'DELETE' },
            delete_menu: { route: '/menus/{id}', method: 'DELETE' },
            delete_menu_item: { route: '/menu-items/{id}', method: 'DELETE' },
            delete_term: { route: '/terms/{taxonomy}', method: 'DELETE' },
            delete_media: { route: '/media/{id}', method: 'DELETE' },
        };
        const mapped = OPERATION_ROUTE_MAP[operation];
        if (!mapped) {
            return { route: operation, method: 'GET', available: true };
        }
        const available = this.isRouteAvailable(mapped.route, mapped.method);
        return { route: mapped.route, method: mapped.method, available };
    }
    /** @internal — public for unit testing only */
    handleError(err) {
        if (!err.response) {
            return new ElementeerApiError('not_found', `Network error: ${err.message}`, 0);
        }
        const { status } = err.response;
        const body = err.response.data;
        const isEnvelope = !!body && typeof body === 'object' &&
            body.code === 'elementeer_exception' && typeof body.data?.exception_class === 'string';
        if (isHtmlBody(err.response.data, err.response.headers) || (!isEnvelope && isJsonHtmlError(status, err.response.data))) {
            return htmlErrorFor(status, err.config?.url);
        }
        const data = err.response.data;
        // Structured plugin envelope (C257-011): WP_Error { code, message, data: { status, route, exception_class } }.
        // Older plugins do not send it and fall through to the existing handling below.
        const envelope = err.response.data;
        if (envelope && typeof envelope === 'object' &&
            envelope.code === 'elementeer_exception' &&
            typeof envelope.data?.exception_class === 'string') {
            const route = typeof envelope.data.route === 'string' ? ` on ${envelope.data.route}` : '';
            return new ElementeerApiError('elementeer_exception', `Plugin exception [elementeer_exception] ${envelope.data.exception_class}: ${String(envelope.message ?? '')} (HTTP ${status}${route})`, status);
        }
        const code = data?.code;
        // Critical distinction: scope errors must NOT surface as "invalid key"
        if (code === 'elementeer_insufficient_scope' || code === 'auth_insufficient_scope') {
            return new ElementeerApiError('auth_insufficient_scope', data?.message ?? 'API key lacks the required capability for this operation.', status);
        }
        if (code === 'elementeer_governance_blocked' || code === 'governance_blocked') {
            return new ElementeerApiError('governance_blocked', data?.message ?? 'This operation is blocked by governance settings.', status);
        }
        if (code === 'elementeer_invalid_key' || code === 'auth_invalid_key') {
            return new ElementeerApiError('auth_invalid_key', data?.message ?? 'Invalid or missing API key.', status);
        }
        if (code === 'elementeer_key_inactive' || code === 'auth_key_inactive') {
            return new ElementeerApiError('auth_key_inactive', data?.message ?? 'API key is inactive.', status);
        }
        if (status === 401) {
            return new ElementeerApiError('auth_invalid_key', data?.message ?? 'Unauthorized.', status);
        }
        if (status === 403) {
            // 403 with a "scope" message is insufficient_scope, not invalid_key
            const msg = data?.message ?? '';
            if (msg.toLowerCase().includes('scope') || msg.toLowerCase().includes('capabilit')) {
                return new ElementeerApiError('auth_insufficient_scope', msg, status);
            }
            return new ElementeerApiError('governance_blocked', msg || 'Forbidden.', status);
        }
        if (status === 404) {
            const msg = data?.message ?? 'Not found.';
            // Detect Pro-only routes that would 404 when Pro plugin is not active
            const url = err.config?.url ?? '';
            const isProRoute = url.includes('/woocommerce/') ||
                url.includes('/booking/amelia/') ||
                url.includes('/snapshots') ||
                url.includes('/changes/') ||
                url.includes('/workflows') ||
                url.includes('/import/external') ||
                url.includes('/export/data') ||
                url.includes('/media/sideload') ||
                url.includes('/media/search-stock') ||
                url.includes('/translation/strings/translate') ||
                url.includes('/translation/media/translate') ||
                url.includes('/site/performance/optimize') ||
                url.includes('/site/performance/cache-recommendation') ||
                url.includes('/site/performance/diagnose') ||
                url.includes('/site/performance/core-web-vitals') ||
                url.includes('/site/performance/generate-critical-css') ||
                url.includes('/site/performance/analyze');
            if (isProRoute) {
                return new ElementeerApiError('pro_required', 'This feature requires the Elementeer Pro plugin to be active on your WordPress site.', status);
            }
            return new ElementeerApiError('not_found', msg, status);
        }
        if (status === 429) {
            return new ElementeerApiError('rate_limited', data?.message ?? 'Rate limited.', status);
        }
        const knownCode = data?.code ?? 'not_found';
        return new ElementeerApiError(knownCode, data?.message ?? `Request failed with status ${status}`, status);
    }
    // ------------------------------------------------------------------ //
    // Template operations
    // ------------------------------------------------------------------ //
    async listTemplates(params = {}) {
        const res = await this.http.get('/templates', { params });
        return res.data;
    }
    async getTemplate(id) {
        const res = await this.http.get(`/templates/${id}`);
        return res.data;
    }
    async createTemplate(params) {
        if (!this.availableRoutes || this.isRouteAvailable('/templates', 'POST')) {
            return this.createTemplateDirect(params);
        }
        const canDuplicate = this.isRouteAvailable('/templates/{id}/duplicate', 'POST');
        const canUpdateData = this.isRouteAvailable('/templates/{id}/data', 'PUT');
        if (canDuplicate && canUpdateData) {
            process.stderr.write('[ElementeerClient] /templates POST unavailable — using seed-duplication fallback.\n');
            return this.createTemplateWithFallback(params);
        }
        return this.createTemplateDirect(params);
    }
    async createTemplateDirect(params) {
        const res = await this.http.post('/templates', params);
        return res.data;
    }
    async createTemplateWithFallback(params) {
        let seedId = null;
        const candidateQueries = [
            { type: 'section', status: 'draft' },
            { type: 'section', status: 'publish' },
            { status: 'publish' },
        ];
        for (const query of candidateQueries) {
            try {
                const listResult = await this.listTemplates({ ...query, per_page: 1 });
                if (listResult.templates?.length > 0) {
                    seedId = listResult.templates[0].id;
                    break;
                }
            }
            catch {
                // Continue to next query
            }
        }
        if (!seedId) {
            throw new Error('Cannot create template: /templates POST is unavailable and no seed template was found for the duplication fallback.');
        }
        const duplicate = await this.duplicateTemplate(seedId, params.title);
        await this.updateTemplate(duplicate.id, {
            title: params.title,
            status: params.status ?? 'draft',
        });
        if (params.categories?.length || params.tags?.length) {
            try {
                await this.http.patch(`/templates/${duplicate.id}`, {
                    categories: params.categories,
                    tags: params.tags,
                });
            }
            catch {
                // Non-critical
            }
        }
        if (params.elementor_data) {
            let data;
            if (typeof params.elementor_data === 'string') {
                try {
                    data = JSON.parse(params.elementor_data);
                }
                catch {
                    data = [];
                }
            }
            else if (Array.isArray(params.elementor_data)) {
                data = params.elementor_data;
            }
            else {
                data = [params.elementor_data];
            }
            await this.updateTemplateData(duplicate.id, data);
        }
        return {
            ...duplicate,
            type: params.type ?? duplicate.type,
        };
    }
    async updateTemplate(id, updates) {
        const res = await this.http.patch(`/templates/${id}`, updates);
        return res.data;
    }
    async deleteTemplate(id) {
        const res = await this.http.delete(`/templates/${id}`);
        return res.data;
    }
    async duplicateTemplate(id, title) {
        const res = await this.http.post(`/templates/${id}/duplicate`, { title });
        return res.data;
    }
    async importLibraryAsset(params) {
        const res = await this.http.post('/library/import', params);
        return res.data;
    }
    /**
     * GET /addons, normalized once here. The plugin sends `{ addons, total }`
     * (includes/Api/Addons.php); a body that does not match throws an
     * AddonContractError naming the failing field and the keys received.
     */
    async listActiveAddons() {
        const res = await this.http.get('/addons');
        return parseAddonsResponse(res.data);
    }
    /** GET /addons/detailed, normalized once here; see listActiveAddons. */
    async listActiveAddonsDetailed() {
        const res = await this.http.get('/addons/detailed');
        return parseAddonsDetailedResponse(res.data);
    }
    /**
     * Invoke a validated addon route under `/wp-json/elementeer/v1/<addon-slug>/...`.
     * Strips the leading `/wp-json/elementeer/v1` prefix so `this.http` (whose
     * baseURL already ends with `/wp-json/elementeer/v1`) preserves auth and
     * active session headers, and forwards `X-Elementeer-Required-Scope`.
     */
    async invokeAddonRoute(input) {
        if (typeof input.route !== 'string' ||
            input.route.length === 0 ||
            input.route.length > 256 ||
            !/^\/wp-json\/elementeer\/v1\/[a-z0-9][a-z0-9_-]{0,63}\/.+/.test(input.route) ||
            input.route.includes('..') ||
            input.route.includes('://') ||
            input.route.includes('//') ||
            /[?#%\\@\x00-\x1f\x7f\s]/.test(input.route)) {
            throw new Error(`Refusing invalid addon route in client.invokeAddonRoute: "${String(input.route)}"`);
        }
        const relativePath = input.route.slice('/wp-json/elementeer/v1'.length);
        const segments = relativePath.split('/').slice(2);
        if (!relativePath.startsWith('/') ||
            relativePath.startsWith('//') ||
            segments.length === 0 ||
            segments.some((seg) => seg.length === 0 ||
                seg === '.' ||
                seg === '..' ||
                !/^[a-zA-Z0-9_.:-]+$/.test(seg))) {
            throw new Error(`Refusing invalid addon route in client.invokeAddonRoute: "${input.route}"`);
        }
        const headers = {
            'X-Elementeer-Required-Scope': 'addon-gateway:invoke',
        };
        switch (input.method) {
            case 'GET': {
                const res = await this.http.get(relativePath, {
                    ...(input.params !== undefined ? { params: input.params } : {}),
                    headers,
                });
                return res.data;
            }
            case 'DELETE': {
                const res = await this.http.delete(relativePath, {
                    ...(input.params !== undefined ? { params: input.params } : {}),
                    ...(input.data !== undefined ? { data: input.data } : {}),
                    headers,
                });
                return res.data;
            }
            case 'POST': {
                const res = await this.http.post(relativePath, input.data, {
                    ...(input.params !== undefined ? { params: input.params } : {}),
                    headers,
                });
                return res.data;
            }
            case 'PUT': {
                const res = await this.http.put(relativePath, input.data, {
                    ...(input.params !== undefined ? { params: input.params } : {}),
                    headers,
                });
                return res.data;
            }
            case 'PATCH': {
                const res = await this.http.patch(relativePath, input.data, {
                    ...(input.params !== undefined ? { params: input.params } : {}),
                    headers,
                });
                return res.data;
            }
        }
    }
    // ------------------------------------------------------------------ //
    // Template data (Elementor JSON)
    // ------------------------------------------------------------------ //
    async getTemplateData(id) {
        const res = await this.http.get(`/templates/${id}/data`);
        return res.data;
    }
    async updateTemplateData(id, elementorData) {
        const res = await this.http.put(`/templates/${id}/data`, {
            elementor_data: elementorData,
        });
        return res.data;
    }
    // ------------------------------------------------------------------ //
    // Widget patching (DELTA-001, DELTA-002)
    // ------------------------------------------------------------------ //
    async patchWidget(id, widgetId, params) {
        const res = await this.http.patch(`/pages/${id}/widgets/${widgetId}`, params);
        return res.data;
    }
    async patchWidgetsBatch(id, params) {
        const res = await this.http.post(`/pages/${id}/widgets/batch`, params);
        return res.data;
    }
    // ------------------------------------------------------------------ //
    // Change Sessions (DELTA-004)
    // ------------------------------------------------------------------ //
    async beginChangeSession() {
        const res = await this.http.post('/changes/sessions/begin');
        return res.data;
    }
    async endChangeSession(sessionId) {
        const res = await this.http.post(`/changes/sessions/${sessionId}/end`);
        return res.data;
    }
    async restoreChangeSession(sessionId) {
        const res = await this.http.post(`/changes/sessions/${sessionId}/restore`);
        return res.data;
    }
    async getChangeSession(sessionId) {
        const res = await this.http.get(`/changes/sessions/${sessionId}`);
        return res.data;
    }
    // ------------------------------------------------------------------ //
    // Site Memory (DELTA-005)
    // ------------------------------------------------------------------ //
    async listSiteMemory() {
        const res = await this.http.get('/site/memory');
        return res.data;
    }
    async setSiteMemoryEntry(key, params) {
        const res = await this.http.put(`/site/memory/${key}`, params);
        return res.data;
    }
    async deleteSiteMemoryEntry(key) {
        const res = await this.http.delete(`/site/memory/${key}`);
        return res.data;
    }
    // ------------------------------------------------------------------ //
    // Site
    // ------------------------------------------------------------------ //
    async getSiteInfo() {
        const res = await this.http.get('/site');
        return res.data;
    }
    async assessSite() {
        const res = await this.http.get('/site/assessment');
        return res.data;
    }
    // ------------------------------------------------------------------ //
    // Logo
    // ------------------------------------------------------------------ //
    async getLogo() {
        const res = await this.http.get('/site/logo');
        return res.data;
    }
    async setLogo(mediaId) {
        const res = await this.http.put('/site/logo', { media_id: mediaId });
        return res.data;
    }
    // ------------------------------------------------------------------ //
    // Global Styles
    // ------------------------------------------------------------------ //
    async getGlobalStyles() {
        const res = await this.http.get('/site/global-styles');
        return res.data;
    }
    async setGlobalColors(colors, slot = 'system') {
        const res = await this.http.put('/site/global-styles/colors', { colors, slot });
        return res.data;
    }
    async setGlobalTypography(typography, slot = 'system') {
        const res = await this.http.put('/site/global-styles/typography', { typography, slot });
        return res.data;
    }
    async getSiteContext() {
        const res = await this.http.get('/site/context');
        return res.data;
    }
    async setSiteContext(ctx) {
        const res = await this.http.put('/site/context', ctx);
        return res.data;
    }
    // ------------------------------------------------------------------ //
    // Site Settings
    // ------------------------------------------------------------------ //
    async getSiteSettings() {
        const res = await this.http.get('/site/settings');
        return res.data;
    }
    async updateSiteSettings(updates) {
        const res = await this.http.put('/site/settings', updates);
        return res.data;
    }
    // ------------------------------------------------------------------ //
    // SEO Management
    // ------------------------------------------------------------------ //
    async getSeoMeta(params) {
        const res = await this.http.get('/site/seo/meta', { params });
        return res.data;
    }
    async updateSeoMeta(params) {
        const res = await this.http.put('/site/seo/meta', params);
        return res.data;
    }
    // ------------------------------------------------------------------ //
    // Performance & Cache
    // ------------------------------------------------------------------ //
    async flushElementorCache() {
        const res = await this.http.post('/site/performance/flush-cache');
        return res.data;
    }
    async getPerformanceReport() {
        const res = await this.http.get('/site/performance/report');
        return res.data;
    }
    async optimizeElementorAssets() {
        const res = await this.http.post('/site/performance/optimize-assets');
        return res.data;
    }
    async cleanDatabase(preview = true) {
        const res = await this.http.post('/site/performance/clean-database', { preview });
        return res.data;
    }
    async getCacheRecommendation() {
        const res = await this.http.get('/site/performance/cache-recommendation');
        return res.data;
    }
    async diagnoseIssue(symptom) {
        const res = await this.http.post('/site/performance/diagnose-issue', { symptom });
        return res.data;
    }
    async readErrorLog(lines = 50) {
        const res = await this.http.get('/site/performance/error-log', { params: { lines } });
        return res.data;
    }
    async testPluginConflict(pluginSlug, action) {
        const res = await this.http.post('/site/performance/test-plugin-conflict', {
            plugin_slug: pluginSlug,
            action,
        });
        return res.data;
    }
    async getWizard(wizardId) {
        const res = await this.http.get(`/site/wizards/${wizardId}`);
        return res.data;
    }
    // ------------------------------------------------------------------ //
    // Translation Coverage Analysis
    // ------------------------------------------------------------------ //
    async getTranslationCoverage() {
        const res = await this.http.get('/translation/coverage');
        return res.data;
    }
    async getUntranslatedStrings(targetLanguage) {
        const res = await this.http.get('/translation/strings/untranslated', {
            params: { target_language: targetLanguage },
        });
        return res.data;
    }
    async translateStrings(targetLanguage, strings, preview = true) {
        const res = await this.http.post('/translation/strings/translate', {
            target_language: targetLanguage,
            strings,
            preview,
        });
        return res.data;
    }
    async getUntranslatedMedia(targetLanguage) {
        const res = await this.http.get('/translation/media/untranslated', {
            params: { target_language: targetLanguage },
        });
        return res.data;
    }
    async translateMediaMetadata(targetLanguage, items, preview = true) {
        const res = await this.http.post('/translation/media/translate', {
            target_language: targetLanguage,
            items,
            preview,
        });
        return res.data;
    }
    // ------------------------------------------------------------------ //
    // Ally Integration
    // ------------------------------------------------------------------ //
    async getAllyStatus() {
        const res = await this.http.get('/ally/status');
        return res.data;
    }
    async getAllyScanResults() {
        const res = await this.http.get('/ally/scan/results');
        return res.data;
    }
    async triggerAllyScan() {
        const res = await this.http.post('/ally/scan/trigger');
        return res.data;
    }
    async applyAllyFix(params) {
        const res = await this.http.post('/ally/fix/apply', params);
        return res.data;
    }
    async scanAccessibility(params) {
        const res = await this.http.get('/ally/scan/accessibility', { params });
        return res.data;
    }
    // ------------------------------------------------------------------ //
    // LMS Integration
    // ------------------------------------------------------------------ //
    async getLmsStatus() {
        const res = await this.http.get('/lms/status');
        return res.data;
    }
    async listLmsCourses(params = {}) {
        const res = await this.http.get('/lms/courses', { params });
        return res.data;
    }
    async getLmsCourseStructure(courseId) {
        const res = await this.http.get(`/lms/courses/${courseId}/structure`);
        return res.data;
    }
    // ------------------------------------------------------------------ //
    // Charity Integration
    // ------------------------------------------------------------------ //
    async getCharityStatus() {
        const res = await this.http.get('/charity/status');
        return res.data;
    }
    async listCharityForms(params = {}) {
        const res = await this.http.get('/charity/forms', { params });
        return res.data;
    }
    async getCharityStats() {
        const res = await this.http.get('/charity/stats');
        return res.data;
    }
    // ------------------------------------------------------------------ //
    // Booking & Events Integration
    // ------------------------------------------------------------------ //
    async getBookingStatus() {
        const res = await this.http.get('/booking/status');
        return res.data;
    }
    async listBookings(params = {}) {
        const res = await this.http.get('/booking/list', { params });
        return res.data;
    }
    async getBookingStats() {
        const res = await this.http.get('/booking/stats');
        return res.data;
    }
    // ------------------------------------------------------------------ //
    // Voxel Integration
    // ------------------------------------------------------------------ //
    async getVoxelStatus() {
        const res = await this.http.get('/voxel/status');
        return res.data;
    }
    async listVoxelPostTypes() {
        const res = await this.http.get('/voxel/post-types');
        return res.data;
    }
    async getVoxelPostType(postType) {
        const res = await this.http.get(`/voxel/post-types/${encodeURIComponent(postType)}`);
        return res.data;
    }
    async listVoxelTaxonomies() {
        const res = await this.http.get('/voxel/taxonomies');
        return res.data;
    }
    async listVoxelProductTypes() {
        const res = await this.http.get('/voxel/product-types');
        return res.data;
    }
    async getVoxelSettings() {
        const res = await this.http.get('/voxel/settings');
        return res.data;
    }
    async getVoxelHealth() {
        const res = await this.http.get('/voxel/health');
        return res.data;
    }
    async runVoxelMarketplaceWizard() {
        const res = await this.http.get('/voxel/wizard/marketplace');
        return res.data;
    }
    async listAmeliaServices(params = {}) {
        const res = await this.http.get('/booking/amelia/services', { params });
        return res.data;
    }
    async getAmeliaService(serviceId) {
        const res = await this.http.get(`/booking/amelia/services/${serviceId}`);
        return res.data;
    }
    async createAmeliaService(data) {
        const res = await this.http.post('/booking/amelia/services', data);
        return res.data;
    }
    async updateAmeliaService(serviceId, data) {
        const res = await this.http.patch(`/booking/amelia/services/${serviceId}`, data);
        return res.data;
    }
    async deleteAmeliaService(serviceId) {
        const res = await this.http.delete(`/booking/amelia/services/${serviceId}`);
        return res.data;
    }
    async listAmeliaAppointments(params = {}) {
        const res = await this.http.get('/booking/amelia/appointments', { params });
        return res.data;
    }
    async getAmeliaAppointment(appointmentId) {
        const res = await this.http.get(`/booking/amelia/appointments/${appointmentId}`);
        return res.data;
    }
    async createAmeliaAppointment(data) {
        const res = await this.http.post('/booking/amelia/appointments', data);
        return res.data;
    }
    async updateAmeliaAppointment(appointmentId, data) {
        const res = await this.http.patch(`/booking/amelia/appointments/${appointmentId}`, data);
        return res.data;
    }
    async deleteAmeliaAppointment(appointmentId) {
        const res = await this.http.delete(`/booking/amelia/appointments/${appointmentId}`);
        return res.data;
    }
    // ------------------------------------------------------------------ //
    // WooCommerce Integration
    // ------------------------------------------------------------------ //
    async listWooCommerceProducts(params = {}) {
        const res = await this.http.get('/woocommerce/products', { params });
        return res.data;
    }
    async getWooCommerceProduct(productId) {
        const res = await this.http.get(`/woocommerce/products/${productId}`);
        return res.data;
    }
    async createWooCommerceProduct(data) {
        const res = await this.http.post('/woocommerce/products', data);
        return res.data;
    }
    async updateWooCommerceProduct(productId, data) {
        const res = await this.http.put(`/woocommerce/products/${productId}`, data);
        return res.data;
    }
    async deleteWooCommerceProduct(productId, force) {
        const res = await this.http.delete(`/woocommerce/products/${productId}`, force ? { params: { force } } : {});
        return res.data;
    }
    async listWooCommerceOrders(params = {}) {
        const res = await this.http.get('/woocommerce/orders', { params });
        return res.data;
    }
    async getWooCommerceOrder(orderId) {
        const res = await this.http.get(`/woocommerce/orders/${orderId}`);
        return res.data;
    }
    async updateWooCommerceOrderStatus(orderId, status, note) {
        const res = await this.http.put(`/woocommerce/orders/${orderId}/status`, { status, note });
        return res.data;
    }
    async listWooCommerceProductCategories(params = {}) {
        const res = await this.http.get('/woocommerce/product-categories', { params });
        return res.data;
    }
    async manageWooCommerceProductCategory(data) {
        const res = await this.http.post('/woocommerce/product-categories/manage', data);
        return res.data;
    }
    async getWooCommerceStoreSettings() {
        const res = await this.http.get('/woocommerce/store-settings');
        return res.data;
    }
    async updateWooCommerceStoreSettings(data) {
        const res = await this.http.put('/woocommerce/store-settings', data);
        return res.data;
    }
    async setupWooCommercePages(params = {}) {
        const res = await this.http.post('/woocommerce/pages/setup', params);
        return res.data;
    }
    // ------------------------------------------------------------------ //
    // Form Plugin Integration
    // ------------------------------------------------------------------ //
    async listForms(params = {}) {
        return { code: 'not_implemented', message: 'Forms management coming soon', data: { status: 501 } };
    }
    async getForm(formId, plugin) {
        return { code: 'not_implemented', message: 'Forms management coming soon', data: { status: 501 } };
    }
    async createForm(data) {
        return { code: 'not_implemented', message: 'Forms management coming soon', data: { status: 501 } };
    }
    async updateForm(formId, data) {
        return { code: 'not_implemented', message: 'Forms management coming soon', data: { status: 501 } };
    }
    async deleteForm(formId, plugin) {
        return { code: 'not_implemented', message: 'Forms management coming soon', data: { status: 501 } };
    }
    async listFormEntries(formId, params = {}) {
        return { code: 'not_implemented', message: 'Forms management coming soon', data: { status: 501 } };
    }
    async getFormEntry(entryId, plugin) {
        return { code: 'not_implemented', message: 'Forms management coming soon', data: { status: 501 } };
    }
    async exportFormEntries(formId, format = 'csv', plugin) {
        return { code: 'not_implemented', message: 'Forms management coming soon', data: { status: 501 } };
    }
    // ------------------------------------------------------------------ //
    // Performance Deep-Dive Integration
    // ------------------------------------------------------------------ //
    async generateCriticalCss(pageId) {
        return { code: 'not_implemented', message: 'Critical CSS generation coming soon', data: { status: 501 } };
    }
    async auditAssetLoading(pageId) {
        return { code: 'not_implemented', message: 'Asset loading audit coming soon', data: { status: 501 } };
    }
    async enableRedisCache() {
        return { code: 'not_implemented', message: 'Redis cache management coming soon', data: { status: 501 } };
    }
    async purgeCdnCache() {
        return { code: 'not_implemented', message: 'CDN cache purge coming soon', data: { status: 501 } };
    }
    async optimizeHtaccess() {
        return { code: 'not_implemented', message: '.htaccess optimization coming soon', data: { status: 501 } };
    }
    // ------------------------------------------------------------------ //
    // Pages
    // ------------------------------------------------------------------ //
    async listElementorPages(params) {
        const res = await this.http.get('/pages', { params });
        return res.data;
    }
    async getPageData(params) {
        const { id, ...query } = params;
        const res = await this.http.get(`/pages/${id}/data`, { params: query });
        return res.data;
    }
    async updatePageData(id, elementorData) {
        const res = await this.http.put(`/pages/${id}/data`, {
            elementor_data: elementorData,
        });
        return res.data;
    }
    async sideloadImage(params) {
        const res = await this.http.post('/media/sideload', params);
        return res.data;
    }
    // ------------------------------------------------------------------ //
    // Change Review Queue
    // ------------------------------------------------------------------ //
    async listChanges(status) {
        const res = await this.http.get('/changes/queue', status && status !== 'all' ? { params: { status } } : {});
        return res.data;
    }
    async createChange(input) {
        const res = await this.http.post('/changes/queue', input);
        return res.data;
    }
    async getChange(id) {
        const res = await this.http.get(`/changes/${id}`);
        return res.data;
    }
    async updateChangeStatus(id, status, note) {
        const res = await this.http.put(`/changes/${id}/status`, { status, note });
        return res.data;
    }
    async deleteChange(id) {
        const res = await this.http.delete(`/changes/${id}`);
        return res.data;
    }
    async createThemeBuilderTemplate(params) {
        const res = await this.http.post('/theme-builder/templates', params);
        return res.data;
    }
    // ------------------------------------------------------------------ //
    // Menus
    // ------------------------------------------------------------------ //
    async listMenus() {
        const res = await this.http.get('/menus');
        return res.data;
    }
    async createMenu(params) {
        const res = await this.http.post('/menus', params);
        return res.data;
    }
    async deleteMenu(id) {
        const res = await this.http.delete(`/menus/${id}`);
        return res.data;
    }
    async listMenuItems(params) {
        const res = await this.http.get(`/menus/${params.menu_id}/items`);
        return res.data;
    }
    async createMenuItem(params) {
        const res = await this.http.post(`/menus/${params.menu_id}/items`, params);
        return res.data;
    }
    async updateMenuItem(params) {
        const res = await this.http.put(`/menu-items/${params.id}`, params);
        return res.data;
    }
    async deleteMenuItem(id) {
        const res = await this.http.delete(`/menu-items/${id}`);
        return res.data;
    }
    async listMenuLocations() {
        const res = await this.http.get('/menu-locations');
        return res.data;
    }
    async assignMenuLocation(params) {
        const res = await this.http.post('/menu-locations', params);
        return res.data;
    }
    // ------------------------------------------------------------------ //
    // Content Management
    // ------------------------------------------------------------------ //
    async createPage(params) {
        const res = await this.http.post('/pages', params);
        return res.data;
    }
    async publishPage(id, params = { status: 'publish' }) {
        const res = await this.http.put(`/pages/${id}/status`, {
            status: params.status ?? 'publish',
        });
        return res.data;
    }
    async createPost(params) {
        const res = await this.http.post('/posts', params);
        return res.data;
    }
    async updatePostMeta(params) {
        const res = await this.http.put(`/posts/${params.id}/meta`, params);
        return res.data;
    }
    async deletePost(params) {
        const res = await this.http.delete(`/posts/${params.id}`, { params: { force: params.force } });
        return res.data;
    }
    async listTaxonomies() {
        const res = await this.http.get('/taxonomies');
        return res.data;
    }
    async createTerm(params) {
        const res = await this.http.post(`/terms/${params.taxonomy}`, params);
        return res.data;
    }
    async updateTerm(params) {
        const res = await this.http.put(`/terms/${params.taxonomy}`, params);
        return res.data;
    }
    async deleteTerm(params) {
        const res = await this.http.delete(`/terms/${params.taxonomy}`, { params });
        return res.data;
    }
    async listPostTypes() {
        const res = await this.http.get('/post-types');
        return res.data;
    }
    // ------------------------------------------------------------------ //
    // Media Library
    // ------------------------------------------------------------------ //
    async listMedia(params) {
        const res = await this.http.get('/media', { params });
        return res.data;
    }
    async getMedia(id) {
        const res = await this.http.get(`/media/${id}`);
        return res.data;
    }
    async updateMedia(id, updates) {
        const res = await this.http.put(`/media/${id}`, updates);
        return res.data;
    }
    async deleteMedia(id, force = false) {
        const res = await this.http.delete(`/media/${id}`, { params: { force } });
        return res.data;
    }
    async importExternalData(params) {
        const res = await this.http.post('/import/external', params);
        return res.data;
    }
    async massExport(params) {
        const res = await this.http.post('/export/data', { post_type, format, limit, offset });
        return res.data;
    }
    // ------------------------------------------------------------------ //
    // Widget Structure Operations (DELTA-003)
    // ------------------------------------------------------------------ //
    async insertWidget(pageId, params) {
        const res = await this.http.post(`/pages/${pageId}/widgets`, params);
        return res.data;
    }
    async removeWidget(pageId, widgetId, params) {
        const res = await this.http.delete(`/pages/${pageId}/widgets/${widgetId}`, { data: params });
        return res.data;
    }
    async moveWidget(pageId, widgetId, params) {
        const res = await this.http.put(`/pages/${pageId}/widgets/${widgetId}/move`, params);
        return res.data;
    }
    async cloneWidget(pageId, params) {
        const res = await this.http.post(`/pages/${pageId}/widgets/clone`, params);
        return res.data;
    }
}
//# sourceMappingURL=client.js.map