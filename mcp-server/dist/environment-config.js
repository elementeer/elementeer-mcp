const ENVIRONMENTS = {
    standard: ['local', 'development', 'staging', 'production'],
};
export function getAllEnvironments(workflow = 'standard') {
    return ENVIRONMENTS[workflow] || ENVIRONMENTS.standard;
}
export function getEnvironmentByType(type) {
    return { name: type, type };
}
export function getPromotionWorkflow() {
    return ['development', 'staging', 'production'];
}
export function getNextEnvironment(current) {
    const idx = getPromotionWorkflow().indexOf(current);
    return idx >= 0 && idx < getPromotionWorkflow().length - 1 ? getPromotionWorkflow()[idx + 1] : null;
}
export function getPreviousEnvironment(current) {
    const idx = getPromotionWorkflow().indexOf(current);
    return idx > 0 ? getPromotionWorkflow()[idx - 1] : null;
}
//# sourceMappingURL=environment-config.js.map