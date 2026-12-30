import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeKybScore, detectBnplAndPayments, detectPlatform, extractKybIdentifiers, verifyMerchant } from '../src/kyb.js';
import { createRequestHandler } from '../src/server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const sampleHtml = `
<html><head><script src="https://cdn.salla.sa/themes/app.js"></script>
<script src="https://cdn.tabby.ai/tabby-promo.js"></script>
<script src="https://connect.facebook.net/en_US/fbevents.js"></script></head>
<body>
<a href="https://eauthenticate.saudibusiness.gov.sa/certificate-details/0000123456">موثق</a>
<div>السجل التجاري: 1010123456</div>
<div>الرقم الموحد: 7001234567</div>
<div>الرقم الضريبي: 300123456700003</div>
<div>سياسة الاسترجاع</div><div>سياسة الخصوصية</div>
<div>Pay with Tamara & Mada & Apple Pay</div>
</body></html>`;

assert.equal(detectPlatform(sampleHtml, 'https://demo.sa'), 'salla');
const ids = extractKybIdentifiers(sampleHtml);
assert.equal(ids.sbc_certificate_id, '0000123456');
assert.equal(ids.cr_number, '1010123456');
assert.equal(ids.unified_700_number, '7001234567');
assert.equal(ids.zatca_vat_number, '300123456700003');
assert.equal(ids.has_return_policy, true);
assert.equal(ids.has_privacy_policy, true);
assert.deepEqual(detectBnplAndPayments(sampleHtml), ['Tabby', 'Tamara', 'Mada', 'Apple Pay']);

const scored = computeKybScore({ ...ids, sbc_verified: true, bnpl_gateways: ['Tabby'], ssl_valid: true, has_mx_records: true, marketing_pixels: ['Meta Pixel'] });
assert.equal(scored.kyb_trust_score, 100);
assert.equal(scored.risk_level, 'low');

const verified = await verifyMerchant('https://demo.sa', {
    fetchPage: async (u) => u.includes('saudibusiness')
        ? { ok: true, statusCode: 200, html: '<div>شهادة توثيق ساري</div>' }
        : { ok: true, statusCode: 200, html: sampleHtml },
    inspectTlsDns: async () => ({ ssl_valid: true, ssl_issuer: 'Let\'s Encrypt', ssl_days_remaining: 75, has_mx_records: true }),
});
assert.equal(verified.sbc_verified, true);
assert.equal(verified.kyb_trust_score, 100);

const schemaRaw = fs.readFileSync(path.join(rootDir, '.actor', 'dataset_schema.json'), 'utf8');
const schema = JSON.parse(schemaRaw);
assert.equal(schema.fields.$schema, undefined);
assert.ok(Buffer.byteLength(schemaRaw, 'utf8') < 64000);

// Server & /mcp PPE check
const charges = [];
const server = http.createServer(createRequestHandler({
    verify: async (u) => u.includes('fail')
        ? { url: u, status: 'blocked_waf', charged: false }
        : verified,
    charge: async (e) => { charges.push(e); return { eventChargeLimitReached: false }; },
}));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
try {
    assert.equal((await fetch(`${base}/health`)).status, 200);
    const okRes = await (await fetch(`${base}/v1/verify`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Actor-Request-ID': 'k1' },
        body: JSON.stringify({ url: 'https://demo.sa' }),
    })).json();
    assert.equal(okRes.charged, true);
    assert.equal(charges.length, 1);

    const failRes = await (await fetch(`${base}/v1/verify`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Actor-Request-ID': 'k2' },
        body: JSON.stringify({ url: 'https://fail.sa' }),
    })).json();
    assert.equal(failRes.charged, false);
    assert.equal(charges.length, 1, 'blocked_waf must not bill');

    const mcpRes = await (await fetch(`${base}/mcp`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Actor-Request-ID': 'k3' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'verify_gcc_merchant_kyb', arguments: { url: 'https://demo.sa' } } }),
    })).json();
    assert.equal(JSON.parse(mcpRes.result.content[0].text).kyb_trust_score, 100);
    assert.equal(charges.length, 2);
} finally {
    await new Promise((r) => server.close(r));
}

console.log('PASS: GCC Merchant KYB Verifier tests passed (0 errors).');
