export function createEnvironmentClient(baseClient, mode = 'production') {
    return {
        apiUrl: (baseClient && typeof baseClient === 'object' && 'apiUrl' in baseClient)
            ? String(baseClient.apiUrl)
            : 'http://localhost',
        mode,
    };
}
//# sourceMappingURL=environment-client.js.map