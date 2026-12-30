import crypto from 'node:crypto';
import { Actor, log } from 'apify';
import { ImpitHttpClient } from '@crawlee/impit-client';
import { fetchHtml, verifyMerchant } from './kyb.js';
import { startStandbyServer } from './server.js';

const BATCH_EVENT_NAME = 'merchant-kyb-verified';
const FREE_TIER_CAP = 25;

function isValidHttpUrl(raw) {
    try { const u = new URL(String(raw || '').trim()); return u.protocol === 'http:' || u.protocol === 'https:'; } catch { return false; }
}

await Actor.init();

try {
    const metaOrigin = Actor.configuration?.metaOrigin ?? process.env.APIFY_META_ORIGIN;
    const httpClient = new ImpitHttpClient();

    if (metaOrigin === 'STANDBY') {
        const port =
            Actor.configuration?.standbyPort ||
            Actor.configuration?.containerPort ||
            Number(process.env.ACTOR_WEB_SERVER_PORT || process.env.APIFY_CONTAINER_PORT) ||
            4321;
        let proxyConfig = null;
        try { proxyConfig = await Actor.createProxyConfiguration({ groups: ['RESIDENTIAL'], countryCode: 'SA' }); } catch { proxyConfig = null; }
        await startStandbyServer({
            port,
            log,
            verify: (url) => verifyMerchant(url, { fetchPage: (u) => fetchHtml(u, { httpClient, getProxyUrl: proxyConfig ? () => proxyConfig.newUrl() : null }) }),
            charge: ({ eventName, count, requestId, idempotencyKey }) => Actor.charge({ eventName, count, requestId, idempotencyKey }),
        });
    } else {
        const startedAt = new Date().toISOString();
        const runId = Actor.configuration?.actorRunId || process.env.ACTOR_RUN_ID || process.env.APIFY_ACTOR_RUN_ID || crypto.randomUUID();

        let input = {};
        try { input = (await Actor.getInput()) ?? {}; } catch { input = {}; }

        const {
            storeUrls = [],
            inputDatasetId = '',
            urlField = 'url',
            sbcCertificateUrls = [],
            maxStores = 50,
            useResidentialProxyOnBlock = true,
            proxyCountryCode = 'SA',
        } = input;

        const targets = [];
        for (const u of (Array.isArray(storeUrls) ? storeUrls : [])) { if (isValidHttpUrl(u)) targets.push(String(u).trim()); }
        for (const u of (Array.isArray(sbcCertificateUrls) ? sbcCertificateUrls : [])) { if (isValidHttpUrl(u)) targets.push(String(u).trim()); }
        if (inputDatasetId && String(inputDatasetId).trim()) {
            const ds = await Actor.openDataset(String(inputDatasetId).trim());
            const { items } = await ds.getData({ limit: 2000 });
            for (const row of items) { if (isValidHttpUrl(row?.[urlField])) targets.push(String(row[urlField]).trim()); }
        }

        const isAtHome = Boolean(Actor.configuration?.isAtHome ?? Actor.isAtHome?.());
        const isPaying = Boolean(Actor.configuration?.userIsPaying ?? (process.env.APIFY_USER_IS_PAYING === 'true'));
        const limit = Math.min(maxStores || 50, isAtHome && !isPaying ? FREE_TIER_CAP : Number.MAX_SAFE_INTEGER);
        const queue = [...new Set(targets)].slice(0, limit);

        let proxyConfig = null;
        if (useResidentialProxyOnBlock) {
            try { proxyConfig = await Actor.createProxyConfiguration({ groups: ['RESIDENTIAL'], countryCode: String(proxyCountryCode || 'SA').toUpperCase() }); } catch { proxyConfig = null; }
        }

        let pushed = 0;
        let charged = 0;
        let failed = 0;
        for (const url of queue) {
            const result = await verifyMerchant(url, {
                fetchPage: (u) => fetchHtml(u, { httpClient, getProxyUrl: proxyConfig ? () => proxyConfig.newUrl() : null }),
            });
            result.charged = false;
            if ((result.status === 'verified' || result.status === 'partial') && typeof Actor.charge === 'function') {
                try {
                    const chargeRes = await Actor.charge({
                        eventName: BATCH_EVENT_NAME,
                        count: 1,
                        idempotencyKey: `${runId}:${result.canonical_url}`,
                    });
                    result.charged = true;
                    charged += 1;
                    await Actor.pushData(result);
                    pushed += 1;
                    if (chargeRes?.eventChargeLimitReached) break;
                    continue;
                } catch { /* local */ }
            } else {
                failed += 1;
            }
            await Actor.pushData(result);
            pushed += 1;
        }

        await Actor.setValue('RUN_SUMMARY', {
            version: '1.0.0',
            startedAt,
            finishedAt: new Date().toISOString(),
            status: queue.length === 0 ? 'invalid_input' : pushed > 0 ? 'completed' : 'failed',
            urlsQueued: queue.length,
            pushed,
            charged,
            failed,
        });
        log.info(`Finished GCC KYB Verifier. Queued: ${queue.length}, Pushed: ${pushed}, Charged: ${charged}, Failed: ${failed}.`);
    }
} catch (err) {
    log.exception(err, 'Fatal Actor runtime error');
    await Actor.fail(err?.message || 'Fatal Actor runtime error');
} finally {
    await Actor.exit();
}
