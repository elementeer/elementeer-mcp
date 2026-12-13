import { getProductTierProfile } from './product-entitlements.js';
export function getLocalElementorLibraryProvider() {
    return {
        kind: 'local-elementor',
        label: 'Local Elementor Library',
        scope: 'site',
        availability: 'active',
        storageModel: 'wordpress-local',
        syncMode: 'none',
        targetSystem: 'elementor_library on the current WordPress site',
        notes: [
            'Primary target system for current Free and Advanced workflows.',
            'Elementeer should strengthen this local system rather than replace it.',
        ],
    };
}
export function getElementeerPremiumLibraryProvider(tier) {
    return {
        kind: 'elementeer-premium',
        label: 'Elementeer Premium Library',
        scope: 'catalog',
        availability: tier === 'advanced' ? 'active' : 'gated',
        storageModel: 'curated-catalog',
        syncMode: 'manual-import',
        targetSystem: 'Imports into or operates alongside the local Elementor Library',
        notes: [
            'Curated premium templates and reusable structures.',
            'This is not cloud storage and does not imply cross-site sync.',
            tier === 'advanced'
                ? 'Visible in Advanced as the first Elementeer Library experience.'
                : 'Not available in Free and not exposed in the public mirror.',
        ],
    };
}
export function getElementeerCloudLibraryProvider() {
    return {
        kind: 'elementeer-cloud',
        label: 'Elementeer Cloud Library',
        scope: 'workspace',
        availability: 'planned',
        storageModel: 'cloud-sync',
        syncMode: 'cloud-sync',
        targetSystem: 'Future cross-site Elementeer workspace and delivery layer',
        notes: [
            'Reserved for later Studio cloud-library and cross-site reuse workflows.',
            'Not part of the current Free or Advanced runtime surface.',
        ],
    };
}
export function buildLibraryBoundaryReport(tier) {
    const profile = getProductTierProfile(tier);
    return {
        tier,
        defaultProvider: 'local-elementor',
        providers: [
            getLocalElementorLibraryProvider(),
            getElementeerPremiumLibraryProvider(tier),
            getElementeerCloudLibraryProvider(),
        ],
        usageRules: [
            'The local Elementor Library remains the default operational target system.',
            tier === 'advanced'
                ? 'Premium library assets may be used, but only through local-site operational flows.'
                : 'Premium library access is not part of the active public product surface.',
            'Cloud library semantics remain deferred until Studio is explicitly introduced.',
            `Current tier entitlements: ${profile.entitlements.join(', ')}`,
        ],
    };
}
//# sourceMappingURL=library-providers.js.map