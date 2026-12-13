// Placeholder — real QueueV2 implementation pending
export class QueueV2 {
    client;
    siteId;
    constructor(client, siteId) {
        this.client = client;
        this.siteId = siteId;
    }
    async processChange(arg1, action, reason, asyncMode, _escalationPolicy) {
        return { status: 'queued', message: 'QueueV2 processing not yet implemented' };
    }
    async getStats() {
        return { pending: 0, approved: 0, rejected: 0, applied: 0 };
    }
    async cleanupOldChanges() {
        return { cleaned: 0, message: 'QueueV2 cleanup not yet implemented' };
    }
}
//# sourceMappingURL=queue-v2.js.map