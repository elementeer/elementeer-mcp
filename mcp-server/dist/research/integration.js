import { resolveCapabilityImplementations } from './resolver.js';
export function buildResearchResolutionPreview(capabilityMatrix) {
    const relevant = resolveCapabilityImplementations(capabilityMatrix).filter((resolution) => resolution.currentState !== 'available');
    return {
        summary: relevant.length > 0
            ? 'Experimental research preview for capabilities that are currently limited or missing.'
            : 'No research preview is needed because all tracked capabilities are already available.',
        resolutions: relevant,
    };
}
//# sourceMappingURL=integration.js.map