export function withCapabilityCheck(toolName, handler) {
    return async (args, extra) => {
        try {
            return await handler(args, extra.client, extra.siteId);
        }
        catch (err) {
            return {
                content: [{ type: 'text', text: `Error: ${err.message}` }],
                isError: true,
            };
        }
    };
}
//# sourceMappingURL=capability-middleware.js.map