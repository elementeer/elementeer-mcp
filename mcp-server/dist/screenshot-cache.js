const cache = new Map();
const SCREENSHOT_CACHE_TTL_MS = 5 * 60 * 1000;
export function storeScreenshot(resourceKey, result) {
    cache.set(resourceKey, {
        result,
        cached_at: Date.now(),
    });
}
export function getScreenshot(resourceKey) {
    const entry = cache.get(resourceKey);
    if (!entry)
        return undefined;
    if (Date.now() - entry.cached_at > SCREENSHOT_CACHE_TTL_MS) {
        cache.delete(resourceKey);
        return undefined;
    }
    return entry;
}
export function screenshotResourceUri(pageId, renderHash) {
    return `elementeer://pages/${pageId}/screenshot/${renderHash}`;
}
export function parseScreenshotResourceUri(uri) {
    const match = uri.match(/^pages\/(\d+)\/screenshot\/([a-f0-9]{64})$/);
    if (!match)
        return null;
    return {
        pageId: parseInt(match[1], 10),
        renderHash: match[2],
    };
}
export function screenshotResourceKey(pageId, renderHash) {
    return `pages/${pageId}/screenshot/${renderHash}`;
}
//# sourceMappingURL=screenshot-cache.js.map