export const DELIVERY_MODES = [
    'native-elementor',
    'prototype-embed',
    'bounded-embed',
];
export const DELIVERY_ENVIRONMENTS = [
    'production',
    'staging',
    'prototype',
];
export const DEFAULT_DELIVERY_MODE = 'native-elementor';
export const DEFAULT_DELIVERY_ENVIRONMENT = 'production';
export const FALLBACK_KINDS = ['custom_css', 'html_widget', 'shortcode_widget'];
export const FALLBACK_SCOPES = [
    'widget-css',
    'page-scoped-css',
    'theme-compat-css',
    'widget-js-hook',
    'bounded-embed',
    'full-page-html',
];
export class NativeDeliveryError extends Error {
    code;
    details;
    constructor(code, message, details) {
        super(`[${code}] ${message}`);
        this.code = code;
        this.details = details;
        this.name = 'NativeDeliveryError';
    }
}
const DELIVERY_MODE_POLICIES = {
    'native-elementor': {
        mode: 'native-elementor',
        isDefault: true,
        requiresNativeWidgets: true,
        minNativeWidgetShare: 0.8,
        allowsProductionPublish: true,
        allowsFullPageMonolithWithoutOverride: false,
        description: 'Default production delivery mode: builds pages using individually editable native Elementor containers and widgets bound to Kit global tokens and responsive controls.',
    },
    'bounded-embed': {
        mode: 'bounded-embed',
        isDefault: false,
        requiresNativeWidgets: true,
        minNativeWidgetShare: 0.5,
        allowsProductionPublish: true,
        allowsFullPageMonolithWithoutOverride: false,
        description: 'Explicit scoped embed mode: permits bounded HTML/shortcode islands with declared owner, reason, and strict byte budgets alongside native Elementor structure.',
    },
    'prototype-embed': {
        mode: 'prototype-embed',
        isDefault: false,
        requiresNativeWidgets: false,
        minNativeWidgetShare: 0,
        allowsProductionPublish: false,
        allowsFullPageMonolithWithoutOverride: true,
        description: 'Explicit non-production prototyping mode: permits rapid HTML/embed prototypes in staging or prototype environments only; blocked from production publish.',
    },
};
export function isValidDeliveryMode(value) {
    return typeof value === 'string' && DELIVERY_MODES.includes(value);
}
export function isValidDeliveryEnvironment(value) {
    return (typeof value === 'string' &&
        DELIVERY_ENVIRONMENTS.includes(value));
}
/**
 * Resolve page-build delivery mode, enforcing 'native-elementor' as the default.
 */
export function resolveDeliveryMode(mode) {
    if (mode === undefined || mode === null || mode === '') {
        return DEFAULT_DELIVERY_MODE;
    }
    if (!isValidDeliveryMode(mode)) {
        throw new NativeDeliveryError('INVALID_DELIVERY_MODE', `Invalid delivery mode ${JSON.stringify(mode)}. Expected one of: ${DELIVERY_MODES.join(', ')}.`, { mode, allowedModes: DELIVERY_MODES });
    }
    return mode;
}
/**
 * Resolve delivery environment, enforcing 'production' as the default.
 */
export function resolveDeliveryEnvironment(environment) {
    if (environment === undefined || environment === null || environment === '') {
        return DEFAULT_DELIVERY_ENVIRONMENT;
    }
    if (!isValidDeliveryEnvironment(environment)) {
        throw new NativeDeliveryError('INVALID_DELIVERY_ENVIRONMENT', `Invalid delivery environment ${JSON.stringify(environment)}. Expected one of: ${DELIVERY_ENVIRONMENTS.join(', ')}.`, { environment, allowedEnvironments: DELIVERY_ENVIRONMENTS });
    }
    return environment;
}
export function getDeliveryModePolicy(mode) {
    const resolved = resolveDeliveryMode(mode);
    return DELIVERY_MODE_POLICIES[resolved];
}
export function isProductionNativeMode(mode, environment) {
    return (resolveDeliveryMode(mode) === 'native-elementor' &&
        resolveDeliveryEnvironment(environment) === 'production');
}
export function assertModeEnvironmentCompatible(mode, environment) {
    if (mode === 'prototype-embed' && environment === 'production') {
        throw new NativeDeliveryError('PROTOTYPE_EMBED_PRODUCTION_FORBIDDEN', "Delivery mode 'prototype-embed' is forbidden in 'production' environment; use 'native-elementor' or 'bounded-embed'.", { mode, environment });
    }
}
export function buildNativeDeliverySpec(input) {
    const mode = resolveDeliveryMode(input.mode);
    const environment = resolveDeliveryEnvironment(input.environment);
    const spec = {
        schemaVersion: 'elementeer-native-delivery/v1',
        mode,
        environment,
        pageId: input.pageId,
        contentHash: input.contentHash,
        kitId: input.kitId ?? 1,
        widgetSummary: input.widgetSummary,
        responsiveControls: input.responsiveControls ?? {},
        typedWidgetControls: input.typedWidgetControls ?? [],
        themeBuilder: input.themeBuilder ?? {
            activeTemplates: [],
            hasConflict: false,
            conflicts: [],
            renderedLocationProof: {},
        },
        shellOwnership: input.shellOwnership ?? {
            pageLayout: 'elementor_header_footer',
            owner: 'page',
            backgroundOwner: 'theme',
        },
        fallbacks: input.fallbacks ?? [],
    };
    if (input.operatorOverride) {
        spec.operatorOverride = input.operatorOverride;
    }
    return spec;
}
//# sourceMappingURL=native-delivery-mode.js.map