'use strict';

// Only public metadata reads use this policy. Keep arbitrary downloads, account
// requests and all writes on their original transport.
const endpoint = /^https:\/\/api\.greasyfork\.org\/zh-CN\/scripts(?:\/([0-9]+)(\/versions)?)?\.json(?:\?[^#\s]*)?$/;
const transient = new Set(['ECONNRESET','EPIPE','EAI_AGAIN','ETIMEDOUT','ECONNABORTED','ERR_SOCKET_CLOSED']);
const backoff = [350, 1100];
const redirects = new Set([301, 302, 307, 308]);

// Greasy Fork canonicalizes numeric versions URLs to "id-script-name/versions.json".
// Follow one such redirect only, retaining the same script and endpoint.
function canonicalURL(location, url, id, versions) {
    let next;
    try { next = new URL(location, url); } catch {}
    const slug = next && /^\/zh-CN\/scripts\/(\d+)-[^/]+(\/versions)?\.json$/.exec(next.pathname);
    if (!id || !slug || slug[1] !== id || slug[2] !== versions ||
        next.origin !== 'https://api.greasyfork.org' || next.username || next.password) {
        throw Object.assign(new Error('油叉接口重定向地址异常'), {code:'INVALID_REDIRECT'});
    }
    return next.href;
}

function checkedData(data, id, versions) {
    const script = row => row && Number.isSafeInteger(row.id) && typeof row.name === 'string'
        && typeof row.code_url === 'string' && typeof row.version === 'string';
    if (id && !versions) {
        if (script(data) && String(data.id) === id) return data;
    } else if (Array.isArray(data)) {
        // Keep positions for skipped-row counts. A missing first version must
        // never turn an older revision into the automatic update choice.
        const valid = versions ? row => row && typeof row.version === 'string' : script;
        if (!data.length || (versions ? valid(data[0]) : data.some(valid))) {
            return data.map(row => valid(row) ? row : null);
        }
    }
    throw Object.assign(new Error('油叉接口返回的脚本信息格式异常'), {code:'BAD_RESPONSE'});
}

async function getScriptData(axios, url, config, warn) {
    const match = typeof url === 'string' && endpoint.exec(url);
    if (!match || Object.keys(config || {}).some(key => key !== 'timeout')) {
        return (await axios.get(url, config)).data;
    }
    const [,id,versions] = match;
    const kind = versions ? 'versions' : id ? 'info' : 'search';
    const budget = config?.timeout > 0 ? Math.min(config.timeout, 15000) : 15000;
    let target = url;
    const started = performance.now();
    const remaining = () => Math.floor(budget - (performance.now() - started));
    for (let attempt = 0; ; attempt++) {
        const left = remaining();
        if (left <= 0) throw new Error('油叉请求超时');
        // One deadline for all attempts, including DNS, handshake and response.
        const controller = new AbortController();
        const timeout = Math.min(left, 6500);
        const timer = setTimeout(() => controller.abort(), timeout);
        let wait;
        try {
            const options = {
                timeout, signal:controller.signal, proxy:false, maxRedirects:0,
                // A retry must not use a connection left in the keep-alive pool.
                ...(attempt ? {httpsAgent:new (require('node:https').Agent)({keepAlive:false})} : {})
            };
            let response = await axios.get(target, {
                ...options, validateStatus:status => status >= 200 && status < 300 || (target === url && redirects.has(status))
            });
            if (redirects.has(response.status)) {
                target = canonicalURL(response.headers.location, url, id, versions);
                response = await axios.get(target, options);
            }
            return checkedData(response.data, id, versions);
        } catch (err) {
            const status = err.response?.status;
            const code = controller.signal.aborted ? 'ETIMEDOUT' : err.code || err.cause?.code;
            const retry = !err.response && transient.has(code) && attempt < backoff.length && remaining() > backoff[attempt] + 150;
            // Never log the query, script ID, headers or raw response.
            const reason = status ? 'HTTP '+status : /^[A-Z0-9_]+$/.test(code || '') ? code : 'NETWORK_ERROR';
            const stage = /before secure TLS connection/i.test(err.message) ? ' pre-TLS' : '';
            const diagnostic = 'GreasyFork '+kind+' #'+(attempt+1)+' '+reason+stage+' '+Math.round(performance.now()-started)+'ms';
            warn?.(diagnostic + (retry ? ' retry' : ' stopped'));
            if (!retry) {
                const problem = code === 'BAD_RESPONSE' ? err.message : code === 'ETIMEDOUT' ? '油叉连接超时' : '油叉请求失败';
                throw new Error(problem+'（'+reason+stage+'，共 '+(attempt+1)+' 次）');
            }
            wait = backoff[attempt];
        } finally {
            clearTimeout(timer);
        }
        await new Promise(resolve => setTimeout(resolve, wait));
    }
}

module.exports = {getScriptData};
