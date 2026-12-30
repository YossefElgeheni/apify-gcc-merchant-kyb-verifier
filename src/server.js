import http from 'node:http';
import crypto from 'node:crypto';
import { canonicalizeUrl, verifyMerchant } from './kyb.js';

const LIVE_EVENT_NAME = 'live-kyb-check';

const MCP_TOOLS = [
    {
        name: 'verify_gcc_merchant_kyb',
        description: 'Verify a public GCC/Saudi online store live (SBC certificate, CR/700, ZATCA VAT, UAE TRN, platform, BNPL gateways, TLS SSL, MX DNS) and return a deterministic 0-100 kyb_trust_score + evidence[]. Charges one live-kyb-check only on success.',
        inputSchema: {
            type: 'object',
            required: ['url'],
            properties: { url: { type: 'string', description: 'Public store URL.' } },
        },
    },
];

function sendJson(res, statusCode, payload) {
    if (res.writableEnded) return;
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
}

function readJson(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8').trim();
            if (!raw) return resolve({});
            try { resolve(JSON.parse(raw)); } catch { reject(new Error('Invalid JSON')); }
        });
        req.on('error', reject);
    });
}

function isValidHttpUrl(raw) {
    try { const u = new URL(String(raw || '').trim()); return u.protocol === 'http:' || u.protocol === 'https:'; } catch { return false; }
}

export function createRequestHandler(deps = {}) {
    const verify = deps.verify || verifyMerchant;
    const charge = deps.charge || (async () => ({ eventChargeLimitReached: false }));

    async function handleVerify(url, requestId) {
        if (!isValidHttpUrl(url)) {
            return { url, status: 'invalid_input', charged: false, error: 'Valid http(s) url required.' };
        }
        const result = await verify(url);
        let charged = false;
        if (result.status === 'verified' || result.status === 'partial') {
            try {
                await charge({ eventName: LIVE_EVENT_NAME, count: 1, requestId, idempotencyKey: `${requestId}:${canonicalizeUrl(url)}` });
                charged = true;
            } catch { charged = false; }
        }
        return { ...result, charged };
    }

    return async (req, res) => {
        const pathname = new URL(req.url || '/', 'http://localhost').pathname;
        const method = (req.method || 'GET').toUpperCase();
        if (method === 'GET' && pathname === '/' && req.headers['x-apify-container-server-readiness-probe']) {
            return sendJson(res, 200, { status: 'ready' });
        }
        if (method === 'GET' && (pathname === '/' || pathname === '/health')) {
            return sendJson(res, 200, { status: 'ok', service: 'gcc-merchant-kyb-verifier', version: '1.0.0', mcpPath: '/mcp' });
        }
        const h = req.headers['x-actor-request-id'];
        const requestId = typeof h === 'string' && h.trim() ? h.trim() : crypto.randomUUID();

        if (method === 'POST' && pathname === '/v1/verify') {
            let body;
            try { body = await readJson(req); } catch (e) { return sendJson(res, 400, { status: 'invalid_input', charged: false, error: e.message }); }
            return sendJson(res, 200, await handleVerify(body.url, requestId));
        }

        if (method === 'POST' && pathname === '/mcp') {
            let rpc;
            try { rpc = await readJson(req); } catch (e) { return sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: e.message } }); }
            const { id = null, method: rpcMethod, params = {} } = rpc || {};
            if (rpcMethod === 'notifications/initialized') { res.writeHead(202); res.end(); return; }
            if (rpcMethod === 'initialize') {
                return sendJson(res, 200, {
                    jsonrpc: '2.0', id,
                    result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'elgeheni-gcc-merchant-kyb', version: '1.0.0' } },
                });
            }
            if (rpcMethod === 'tools/list') return sendJson(res, 200, { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } });
            if (rpcMethod === 'tools/call') {
                if (params?.name === 'verify_gcc_merchant_kyb') {
                    const payload = await handleVerify(params?.arguments?.url, requestId);
                    return sendJson(res, 200, { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }], isError: payload.status === 'invalid_input' } });
                }
                return sendJson(res, 200, { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${params?.name}` } });
            }
            return sendJson(res, 200, { jsonrpc: '2.0', id, error: { code: -32601, message: `Unsupported method: ${rpcMethod}` } });
        }

        return sendJson(res, 404, { error: 'Not found', endpoints: ['/health', '/v1/verify', '/mcp'] });
    };
}

export async function startStandbyServer({ port, verify, charge, log }) {
    const server = http.createServer(createRequestHandler({ verify, charge }));
    server.on('error', (err) => { log?.error?.(`Fatal server error: ${err.message}`); process.exit(1); });
    await new Promise((r) => server.listen(port, r));
    log?.info?.(`GCC Merchant KYB Server Actor listening on port ${port} (/mcp)`);
    await new Promise((r) => {
        const stop = () => server.close(() => r());
        process.once('SIGTERM', stop);
        process.once('SIGINT', stop);
    });
}
