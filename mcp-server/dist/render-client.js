import axios from 'axios';
export class BridgeError extends Error {
    status;
    bridgeMessage;
    constructor(message, status, bridgeMessage) {
        super(message);
        this.status = status;
        this.bridgeMessage = bridgeMessage;
        this.name = 'BridgeError';
    }
}
export class BridgeClient {
    http;
    baseUrl;
    apiKey;
    constructor(baseUrl, apiKey) {
        this.baseUrl = baseUrl;
        this.apiKey = apiKey;
        this.http = axios.create({
            baseURL: baseUrl.replace(/\/$/, ''),
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
                'X-API-Key': apiKey,
            },
            timeout: 60_000,
        });
    }
    async requestScreenshot(params) {
        try {
            const body = {
                template: params.template,
            };
            if (params.renderHash)
                body.renderHash = params.renderHash;
            if (params.containers?.length)
                body.containers = params.containers;
            const res = await this.http.post(`/api/pages/${params.pageId}/screenshots`, body);
            const data = res.data;
            const base = this.baseUrl.replace(/\/$/, '');
            const prefix = `/static/page-screenshots/${data.pageId}/${data.renderHash}`;
            return {
                pageId: data.pageId,
                renderHash: data.renderHash,
                screenshots: {
                    desktop: `${base}${prefix}/desktop.png`,
                    tablet: `${base}${prefix}/tablet.png`,
                    mobile: `${base}${prefix}/mobile.png`,
                },
                capturedAt: data.capturedAt,
            };
        }
        catch (err) {
            if (axios.isAxiosError(err)) {
                const status = err.response?.status ?? 0;
                const data = err.response?.data;
                const msg = typeof data?.message === 'string'
                    ? data.message
                    : err.message;
                throw new BridgeError(`Bridge request failed (${status}): ${msg}`, status, msg);
            }
            throw new BridgeError(`Bridge unreachable: ${err instanceof Error ? err.message : String(err)}`, 0);
        }
    }
}
const bridgeUrl = process.env['ELEMENTEER_BRIDGE_URL'];
const bridgeApiKey = process.env['ELEMENTEER_BRIDGE_API_KEY'];
let cachedClient = null;
export function getBridgeClient() {
    if (cachedClient &&
        bridgeUrl &&
        cachedClient.baseUrl === bridgeUrl &&
        bridgeApiKey &&
        cachedClient.apiKey === bridgeApiKey) {
        return cachedClient;
    }
    if (!bridgeUrl) {
        throw new BridgeError('ELEMENTEER_BRIDGE_URL is not set. Screenshot/render tools are unavailable.\n' +
            'Set the environment variable to the bridge base URL (e.g. http://localhost:3201).', 0);
    }
    if (!bridgeApiKey) {
        throw new BridgeError('ELEMENTEER_BRIDGE_API_KEY is not set. Screenshot/render tools are unavailable.\n' +
            'Create an API key via POST /api/auth/keys on the bridge.', 0);
    }
    cachedClient = new BridgeClient(bridgeUrl, bridgeApiKey);
    return cachedClient;
}
export function getBridgeUrl() {
    return bridgeUrl;
}
//# sourceMappingURL=render-client.js.map