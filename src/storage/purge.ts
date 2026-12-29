import { setTimeout as delay } from 'timers/promises';

export function createCachePurger(
    baseUrl: string,
    zoneId: string,
    token: string,
) {
    const base = new URL(baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
    return async (keys: string[]): Promise<void> => {
        for (let offset = 0; offset < keys.length; offset += 100) {
            const files = keys
                .slice(offset, offset + 100)
                .map((key) => new URL(key, base).href);
            try {
                const response = await fetch(
                    `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/purge_cache`,
                    {
                        method: 'POST',
                        headers: {
                            authorization: `Bearer ${token}`,
                            'content-type': 'application/json',
                        },
                        body: JSON.stringify({ files }),
                        signal: AbortSignal.timeout(30_000),
                    },
                );
                const result = (await response.json()) as { success?: boolean };
                if (!response.ok || result.success !== true) {
                    throw new Error(
                        `Cloudflare cache purge failed (HTTP ${response.status}).`,
                    );
                }
            } catch (error) {
                console.warn(
                    `Failed to purge ${files.length} thumbnail URLs:`,
                    error,
                );
            }
            if (offset + 100 < keys.length) await delay(150);
        }
    };
}
