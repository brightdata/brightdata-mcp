'use strict'; /*jslint node:true es9:true*/
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {Client as Client_2026} from '@modelcontextprotocol/client';
import {StdioClientTransport as Stdio_2026}
    from '@modelcontextprotocol/client/stdio';
import {unwrap} from './helpers/untrusted.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const token = 'test-token-canary';
const input = dataset_id=>({dataset_id, method: 'collect_by_url',
    input: [{url: 'https://input-canary.example/'}]});

async function exercise(t, {modern, limit, on_read}, check){
    const requests = [];
    const api = http.createServer((req, res)=>{
        req.resume();
        const url = new URL(req.url, 'http://localhost');
        const send = (code, data)=>{
            res.writeHead(code, {'Content-Type': 'application/json'});
            res.end(JSON.stringify(data));
        };
        if (url.pathname=='/zone/get_active_zones')
            return send(200, [{name: 'mcp_serp'}, {name: 'mcp_browser'}]);
        requests.push(req.method+' '+url.pathname);
        if (url.pathname=='/datasets/v3/trigger')
        {
            const dataset = url.searchParams.get('dataset_id');
            if (dataset=='rejected')
                return send(400, {error: 'invalid request'});
            if (dataset=='unknown')
                return send(503, {error: 'body-canary'});
            return send(200, {snapshot_id: 'sd_'+dataset});
        }
        if (on_read)
            return on_read(res);
        if (url.pathname=='/datasets/v3/snapshot/sd_resume'
            && requests.filter(r=>r.endsWith('/sd_resume')).length>1)
        {
            return send(200, [{rating: 5, title: null}]);
        }
        return send(503, {error: 'body-canary '+token
            +' https://user:password-canary@host/ '+'x'.repeat(600)});
    });
    await new Promise(resolve=>api.listen(0, '127.0.0.1', resolve));
    t.after(()=>api.close());
    const info = {name: 'recovery-test', version: '1'};
    const client = modern ? new Client_2026(info,
        {versionNegotiation: {mode: {pin: '2026-07-28'}}}) : new Client(info);
    const Transport = modern ? Stdio_2026 : StdioClientTransport;
    const transport = new Transport({cwd: root, command: process.execPath,
        args: ['--import', './test/helpers/redirect-api.mjs', 'server.js'],
        stderr: 'pipe', env: {...process.env,
            RATE_LIMIT: limit||'', API_TOKEN: token,
            __BRD_TEST_STUB_URL: `http://127.0.0.1:${api.address().port}`}});
    let logs = '';
    const stderr = transport.stderr;
    stderr.on('data', buf=>{ logs += buf; });
    try {
        await client.connect(transport);
        await client.listTools();
        await check((name, args, options)=>{
            const params = {name, arguments: args};
            return modern ? client.callTool(params, options)
                : client.callTool(params, undefined, options);
        }, requests);
        // Socket closure can precede the server's final stderr write.
        const signal = AbortSignal.timeout(3000);
        while (!logs.includes('[run_scraper] tool finished'))
            await once(stderr, 'data', {signal});
    } finally { await client.close(); }
    assert.match(logs, /\[run_scraper\] tool finished/);
    assert.doesNotMatch(logs, /canary|sd_resume|sd_second|sd_private|sd_stop/);
}

const failed = res=>{
    assert.equal(res.isError, true);
    const text = res.content[0].text;
    assert.doesNotMatch(text, /test-token-canary|password-canary/);
    assert.ok(text.length<=500);
    return text;
};

for (const modern of [false, true])
{
    test(`recover the accepted job over stdio (modern=${modern})`, async t=>{
        await exercise(t, {modern}, async(call, requests)=>{
            const text = failed(await call('run_scraper', input('resume')));
            assert.match(text, /get_scraper_results/);
            const snapshot_id = text.match(/\bsd_\w+\b/)?.[0];
            assert.equal(snapshot_id, 'sd_resume');
            const res = await call('get_scraper_results', {snapshot_id});
            assert.ok(!res.isError);
            assert.match(res.content[0].text, /^SECURITY NOTICE/);
            assert.deepEqual(JSON.parse(unwrap(res.content[0].text)),
                {snapshot_id, status: 'ready', data: [{rating: 5}]});
            assert.deepEqual(requests, ['POST /datasets/v3/trigger',
                'GET /datasets/v3/snapshot/sd_resume',
                'GET /datasets/v3/snapshot/sd_resume']);
            failed(await call('get_scraper_progress', {snapshot_id}));
            failed(await call('get_scraper_results', {snapshot_id: 'sd_private'}));
            const rejected = failed(await call('run_scraper', input('rejected')));
            assert.match(rejected, /^Scraper input rejected/);
            assert.doesNotMatch(rejected, /sd_|get_scraper_results/);
            const unknown = failed(await call('run_scraper', input('unknown')));
            assert.match(unknown, /submission outcome unknown/i);
            assert.doesNotMatch(unknown, /canary|retry|sd_|try again/i);
        });
    });

    test(`cancel a stalled scraper read over stdio (modern=${modern})`, async t=>{
        const ctrl = new AbortController();
        let on_read;
        const closed = new Promise(resolve=>{
            on_read = res=>{
                res.on('close', ()=>resolve(!res.writableEnded));
                ctrl.abort(new Error('cancel-canary'));
            };
        });
        await exercise(t, {modern, on_read}, async(call, requests)=>{
            await assert.rejects(call('run_scraper', input('stop'),
                {signal: ctrl.signal, timeout: 5000}));
            // Observe the HTTP disconnect while the MCP client is still open.
            const timer = AbortSignal.timeout(3000);
            const stalled = new Promise(resolve=>timer.addEventListener(
                'abort', ()=>resolve(false), {once: true}));
            assert.equal(await Promise.race([closed, stalled]), true);
            assert.deepEqual(requests, ['POST /datasets/v3/trigger',
                'GET /datasets/v3/snapshot/sd_stop']);
        });
    });
}

test('concurrent runs keep their own snapshot IDs', async t=>{
    await exercise(t, {}, async call=>{
        const replies = await Promise.all(['resume', 'second'].map(id=>
            call('run_scraper', input(id))));
        const [first, second] = replies.map(failed);
        assert.match(first, /sd_resume/);
        assert.doesNotMatch(first, /sd_second/);
        assert.match(second, /sd_second/);
        assert.doesNotMatch(second, /sd_resume/);
        for (const text of [first, second])
            assert.match(text, /get_scraper_results/);
    });
});

test('a recovery read still goes through rate admission', async t=>{
    await exercise(t, {limit: '1/1h'}, async(call, requests)=>{
        failed(await call('run_scraper', input('resume')));
        const denied = await call('get_scraper_results',
            {snapshot_id: 'sd_private'});
        assert.match(failed(denied), /^Call limit reached/);
        assert.equal(requests.length, 2);
    });
});
