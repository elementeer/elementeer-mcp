import { findRegistryEntriesForCapability, } from './registry.js';
function buildNativeOption(capability) {
    const labelMap = {
        'global-styles': 'Elementor Kit global styles',
        'page-composition': 'Elementeer page composition on Elementor data',
        'theme-builder': 'Elementor Theme Builder',
        'woocommerce-templates': 'Elementor WooCommerce templates',
        'multilingual-workflows': 'Current multilingual plugin workflow',
        'change-review': 'Elementeer change review queue',
    };
    return {
        mode: 'native-elementor',
        label: labelMap[capability.id],
        capabilityId: capability.id,
        pluginId: null,
        widgetFamilies: [],
        rationale: [...capability.notes],
    };
}
function buildPluginOption(capabilityId, entry) {
    return {
        mode: 'plugin-assisted',
        label: `${entry.name} (${entry.vendor})`,
        capabilityId,
        pluginId: entry.pluginId,
        widgetFamilies: [...entry.widgetFamilies],
        rationale: [...entry.compatibilityNotes],
    };
}
function buildFallbackOption(capability) {
    const fallbackMap = {
        'global-styles': 'Use local style conventions and postpone kit-wide automation.',
        'page-composition': 'Compose fewer pages and validate each write manually.',
        'theme-builder': 'Rely on the active theme shell and page-level composition until Theme Builder is available.',
        'woocommerce-templates': 'Keep WooCommerce on the default theme templates until a supported template path is available.',
        'multilingual-workflows': 'Keep multilingual content scoped and validate translations manually.',
        'change-review': 'Use documented human review outside the queue when the queue is unavailable.',
    };
    return {
        mode: 'fallback',
        label: 'Conservative fallback',
        capabilityId: capability.id,
        pluginId: null,
        widgetFamilies: [],
        rationale: [fallbackMap[capability.id], ...capability.notes],
    };
}
function inferCurrentState(capability) {
    if (capability.available && capability.source !== 'unknown') {
        return capability.source === 'plugin-assisted' ? 'limited' : 'available';
    }
    return 'missing';
}
function selectResolution(capability, pluginOptions, fallbackOption) {
    if (capability.available && capability.source !== 'plugin-assisted') {
        return buildNativeOption(capability);
    }
    if (capability.available && capability.source === 'plugin-assisted' && pluginOptions.length > 0) {
        return pluginOptions[0];
    }
    if (pluginOptions.length > 0) {
        return pluginOptions[0];
    }
    return fallbackOption;
}
export function resolveCapabilityImplementations(capabilityMatrix) {
    return capabilityMatrix.capabilities.map((capability) => {
        const pluginEntries = findRegistryEntriesForCapability(capability.id);
        const pluginOptions = pluginEntries.map((entry) => buildPluginOption(capability.id, entry));
        const fallbackOption = buildFallbackOption(capability);
        const selected = selectResolution(capability, pluginOptions, fallbackOption);
        const nativeOption = buildNativeOption(capability);
        const alternatives = [
            nativeOption,
            ...pluginOptions,
            fallbackOption,
        ].filter((option, index, all) => all.findIndex((candidate) => candidate.mode === option.mode
            && candidate.pluginId === option.pluginId
            && candidate.capabilityId === option.capabilityId) === index
            && !(option.mode === selected.mode && option.pluginId === selected.pluginId));
        return {
            capabilityId: capability.id,
            currentState: inferCurrentState(capability),
            selected,
            alternatives,
            explain: [
                `Destination summary: ${capabilityMatrix.compatibilitySummary}`,
                ...capability.notes,
                ...capabilityMatrix.warnings,
            ],
        };
    });
}
//# sourceMappingURL=resolver.js.map