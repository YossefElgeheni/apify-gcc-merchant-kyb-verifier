import tls from 'node:tls';
import dns from 'node:dns/promises';
import { ImpitHttpClient } from '@crawlee/impit-client';

const TRACKING_PARAMS = new Set(['fbclid', 'gclid', 'msclkid', 'ttclid', 'ref', 'source']);

export function canonicalizeUrl(rawUrl = '') {
    try {
        const u = new URL(String(rawUrl).trim());
        u.hash = '';
        for (const k of [...u.searchParams.keys()]) {
            if (k.toLowerCase().startsWith('utm_') || TRACKING_PARAMS.has(k.toLowerCase())) u.searchParams.delete(k);
        }
        const qs = u.searchParams.toString();
        const pathname = u.pathname.replace(/\/+$/, '') || '/';
        return `${u.origin}${pathname}${qs ? `?${qs}` : ''}`;
    } catch {
        return String(rawUrl || '').trim();
    }
}

export function getStoreDomain(rawUrl = '') {
    try { return new URL(String(rawUrl).trim()).hostname.replace(/^www\./i, '').toLowerCase(); } catch { return ''; }
}

export function detectPlatform(html = '', url = '') {
    const h = String(html).toLowerCase();
    const u = String(url).toLowerCase();
    if (h.includes('cdn.salla.sa') || h.includes('window.salla') || h.includes('s-product-card') || u.includes('.salla.sa')) return 'salla';
    if (h.includes('cdn.zid.sa') || h.includes('zid.products') || h.includes('vitrin') || u.includes('.zid.store')) return 'zid';
    if (h.includes('cdn.shopify.com') || h.includes('shopify.theme') || u.includes('myshopify.com')) return 'shopify';
    if (h.includes('easyorders') || h.includes('easy-orders')) return 'easyorders';
    if (h.includes('woocommerce') || h.includes('wp-content/plugins/woocommerce')) return 'woocommerce';
    if (h.includes('mage/cookies') || h.includes('magento')) return 'magento';
    return 'unknown';
}

export function detectBnplAndPayments(html = '') {
    const t = String(html);
    const checks = [
        ['Tabby', /\btabby\b|tabby\.(?:ai|sa)|cdn\.tabby|tabby-promo/i],
        ['Tamara', /\btamara\b|tamara\.(?:co|sa)|cdn\.tamara|tamara-widget/i],
        ['Mada', /\bmada\b|mada-logo|mada_pay/i],
        ['STC Pay', /stc\s*pay|stcpay/i],
        ['Apple Pay', /apple\s*pay|apple-pay|applepay/i],
        ['Paymob', /paymob|accept\.paymob/i],
        ['Fawry', /fawry|atfawry/i],
        ['Moyasar', /moyasar/i],
        ['HyperPay', /hyperpay|oppwa\.com/i],
        ['MisPay', /mispay|mis-pay/i],
        ['Madfu', /madfu/i],
        ['COD', /cash\s*on\s*delivery|الدفع\s*عند\s*الاستلام/i],
        ['Stripe', /js\.stripe\.com|stripe-button/i],
    ];
    return checks.filter(([, re]) => re.test(t)).map(([name]) => name);
}

export function detectMarketingPixels(html = '') {
    const t = String(html);
    const checks = [
        ['Meta Pixel', /connect\.facebook\.net|fbq\s*\(/i],
        ['TikTok Pixel', /analytics\.tiktok\.com|ttq\.(?:load|track)/i],
        ['Snap Pixel', /sc-static\.net\/scevent|snaptr\s*\(/i],
        ['GTM', /googletagmanager\.com\/gtm\.js/i],
        ['GA4', /googletagmanager\.com\/gtag\/js|gtag\s*\(\s*['"]config['"]/i],
        ['Klaviyo', /static\.klaviyo\.com|_learnq/i],
        ['Google Ads', /googleadservices\.com|AW-\d{6,}/i],
    ];
    return checks.filter(([, re]) => re.test(t)).map(([name]) => name);
}

export function extractKybIdentifiers(html = '') {
    const t = String(html);
    const sbcMatch = t.match(/https?:\/\/eauthenticate\.saudibusiness\.gov\.sa\/certificate-details\/([A-Za-z0-9_-]+)/i);
    const sbcIdMatch = !sbcMatch ? t.match(/(?:موثوق|saudibusiness|رقم\s*التوثيق)[^\d]{0,30}(\d{8,12})/i) : null;
    const sbc_certificate_id = sbcMatch ? sbcMatch[1] : sbcIdMatch ? sbcIdMatch[1] : null;
    const sbc_certificate_url = sbcMatch
        ? sbcMatch[0]
        : sbc_certificate_id
            ? `https://eauthenticate.saudibusiness.gov.sa/certificate-details/${sbc_certificate_id}`
            : null;

    const unifiedMatch = t.match(/(?:الرقم\s*الموحد|unified|700)[^\d]{0,20}(700\d{7})\b/i) || t.match(/\b(700\d{7})\b/);
    const crMatch = t.match(/(?:السجل\s*التجاري|سجل\s*تجاري|cr\s*(?:no|number)?|commercial\s*reg)[^\d]{0,25}(\d{10})\b/i);
    const zatcaMatch = t.match(/(?:الرقم\s*الضريبي|ضريبي|vat|tax\s*(?:id|no|number))[^\d]{0,25}(3\d{13}3)\b/i) || t.match(/\b(3\d{13}3)\b/);
    const uaeTrnMatch = t.match(/(?:trn|uae\s*vat|tax\s*registration)[^\d]{0,25}(100\d{12})\b/i);

    const has_return_policy = /سياس[ةه]\s*الاسترجاع|الاستبدال\s*والاسترجاع|return[- ]policy|refund[- ]policy/i.test(t);
    const has_privacy_policy = /سياس[ةه]\s*الخصوصي[ةه]|privacy[- ]policy/i.test(t);

    return {
        sbc_certificate_id,
        sbc_certificate_url,
        cr_number: crMatch ? crMatch[1] : null,
        unified_700_number: unifiedMatch ? unifiedMatch[1] : null,
        zatca_vat_number: zatcaMatch ? zatcaMatch[1] : null,
        uae_trn_number: uaeTrnMatch ? uaeTrnMatch[1] : null,
        has_return_policy,
        has_privacy_policy,
    };
}

export function computeKybScore(signals = {}) {
    let score = 0;
    const evidence = [];
    const add = (cond, pts, tag) => { if (cond) { score += pts; evidence.push(`${tag}:+${pts}`); } };

    add(signals.sbc_verified, 25, 'sbc_verified');
    add(!signals.sbc_verified && Boolean(signals.sbc_certificate_url), 12, 'sbc_link_present');
    add(Boolean(signals.cr_number), 15, 'cr_number');
    add(Boolean(signals.unified_700_number), 10, 'unified_700');
    add(Boolean(signals.zatca_vat_number || signals.uae_trn_number), 15, 'tax_id');
    add(Array.isArray(signals.bnpl_gateways) && signals.bnpl_gateways.length > 0, 10, 'bnpl_or_payment');
    add(Boolean(signals.ssl_valid), 10, 'ssl_valid');
    add(Boolean(signals.has_mx_records), 5, 'has_mx');
    add(Boolean(signals.has_return_policy && signals.has_privacy_policy), 5, 'legal_policies');
    add(Array.isArray(signals.marketing_pixels) && signals.marketing_pixels.length > 0, 5, 'active_ad_pixels');

    const kyb_trust_score = Math.min(100, score);
    const risk_level = kyb_trust_score >= 70 ? 'low' : kyb_trust_score >= 40 ? 'medium' : 'high';
    return { kyb_trust_score, risk_level, evidence };
}

export async function verifyTlsAndDns(hostname) {
    const out = { ssl_valid: false, ssl_issuer: null, ssl_days_remaining: null, has_mx_records: false };
    if (!hostname) return out;

    const tlsPromise = new Promise((resolve) => {
        const socket = tls.connect({ host: hostname, port: 443, servername: hostname, rejectUnauthorized: true }, () => {
            try {
                const cert = socket.getPeerCertificate();
                const validTo = cert?.valid_to ? new Date(cert.valid_to) : null;
                const days = validTo ? Math.floor((validTo.getTime() - Date.now()) / 86400000) : null;
                resolve({
                    ssl_valid: Boolean(socket.authorized && (days === null || days >= 0)),
                    ssl_issuer: cert?.issuer?.O || cert?.issuer?.CN || null,
                    ssl_days_remaining: days,
                });
            } catch {
                resolve({ ssl_valid: false, ssl_issuer: null, ssl_days_remaining: null });
            } finally {
                socket.end();
            }
        });
        socket.setTimeout(5000, () => { socket.destroy(); resolve({ ssl_valid: false, ssl_issuer: null, ssl_days_remaining: null }); });
        socket.on('error', () => resolve({ ssl_valid: false, ssl_issuer: null, ssl_days_remaining: null }));
    });

    const mxPromise = dns.resolveMx(hostname)
        .then((mx) => Array.isArray(mx) && mx.length > 0)
        .catch(() => false);

    const [tlsRes, hasMx] = await Promise.all([tlsPromise, mxPromise]);
    return { ...tlsRes, has_mx_records: hasMx };
}

export async function fetchHtml(url, { httpClient = new ImpitHttpClient(), getProxyUrl = null, timeoutMs = 12000 } = {}) {
    const doFetch = async (proxyUrl) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const req = new Request(url, {
                method: 'GET',
                headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'Accept-Language': 'ar,en-US;q=0.9,en;q=0.8' },
            });
            const res = await httpClient.fetch(req, { redirect: 'follow', signal: controller.signal, ...(proxyUrl ? { proxyUrl } : {}) });
            return { statusCode: res.status ?? 0, html: await res.text() };
        } finally {
            clearTimeout(timer);
        }
    };
    try {
        const t1 = await doFetch(null);
        if (t1.statusCode === 404 || t1.statusCode === 410) return { ok: false, statusCode: t1.statusCode, html: '', status: 'not_found' };
        if ((t1.statusCode === 403 || t1.statusCode === 429) && typeof getProxyUrl === 'function') {
            const proxyUrl = await getProxyUrl();
            if (proxyUrl) {
                const t2 = await doFetch(proxyUrl);
                if (t2.statusCode >= 200 && t2.statusCode < 300) return { ok: true, statusCode: t2.statusCode, html: t2.html, status: 'ok' };
                return { ok: false, statusCode: t2.statusCode, html: '', status: t2.statusCode === 429 ? 'rate_limited' : 'blocked_waf' };
            }
        }
        if (t1.statusCode >= 200 && t1.statusCode < 300) return { ok: true, statusCode: t1.statusCode, html: t1.html, status: 'ok' };
        return { ok: false, statusCode: t1.statusCode, html: '', status: t1.statusCode === 429 ? 'rate_limited' : t1.statusCode === 403 ? 'blocked_waf' : 'site_changed' };
    } catch (err) {
        return { ok: false, statusCode: 0, html: '', status: 'site_changed', error: err?.message || String(err) };
    }
}

export async function verifyMerchant(url, deps = {}) {
    const fetchPage = deps.fetchPage || fetchHtml;
    const inspectTlsDns = deps.inspectTlsDns || verifyTlsAndDns;
    const canonical_url = canonicalizeUrl(url);
    const store_domain = getStoreDomain(url);

    const fetched = await fetchPage(url);
    if (!fetched.ok) {
        return {
            url, canonical_url, store_domain, platform: 'unknown',
            status: fetched.status || 'site_changed', http_status: fetched.statusCode,
            charged: false, verified_at: new Date().toISOString(),
        };
    }

    const platform = detectPlatform(fetched.html, url);
    const ids = extractKybIdentifiers(fetched.html);
    const bnpl_gateways = detectBnplAndPayments(fetched.html);
    const marketing_pixels = detectMarketingPixels(fetched.html);
    const tlsDns = await inspectTlsDns(store_domain);

    let sbc_verified = false;
    if (ids.sbc_certificate_url && !deps.skipSbcLiveCheck) {
        const sbcRes = await fetchPage(ids.sbc_certificate_url);
        if (sbcRes.ok && /ساري|active|verified|موثق|شهادة/i.test(sbcRes.html)) {
            sbc_verified = true;
        }
    }

    const scoring = computeKybScore({
        ...ids,
        sbc_verified,
        bnpl_gateways,
        marketing_pixels,
        ...tlsDns,
    });

    return {
        url,
        canonical_url,
        store_domain,
        platform,
        ...ids,
        sbc_verified,
        bnpl_gateways,
        marketing_pixels,
        ...tlsDns,
        ...scoring,
        status: platform !== 'unknown' || ids.cr_number || ids.sbc_certificate_url || tlsDns.ssl_valid ? 'verified' : 'partial',
        charged: false,
        verified_at: new Date().toISOString(),
    };
}
