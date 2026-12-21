'use strict'; /*jslint node:true es9:true*/
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {create_scraper_run, strip_nulls} from '../src/scrapers/scraper_run.js';

const send = (res, code, body)=>{
    res.writeHead(code, {'Content-Type': 'application/json'});
    res.end(JSON.stringify(body));
};

const route = (state, req, res, body)=>{
    const url = new URL(req.url, 'http://x'), path = url.pathname;
    if (path=='/zone/get_active_zones')
        return send(res, 200, [{name: 'mcp_serp'}, {name: 'mcp_browser'}]);
    state.paths.push(path);
    state.tags.push([req.headers['x-mcp-dataset-id'],
        req.headers['x-mcp-method']]);
    if (state.fail[path.split('/')[3]])
        return send(res, state.fail[path.split('/')[3]], {error: 'boom'});
    if (path=='/datasets/v3/trigger')
    {
        if (state.redirect)
            return res.writeHead(state.redirect, {location: '/copy'}).end();
        state.trigger = {params: Object.fromEntries(url.searchParams),
            body: JSON.parse(body), auth: req.headers.authorization};
        const reply = state.no_id ? {} : {snapshot_id: 's_1'};
        return void setTimeout(()=>send(res, 200, reply),
            state.trigger_delay||0);
    }
    if (path=='/datasets/v3/progress/s_1')
        return send(res, 200, {snapshot_id: 's_1', status: 'running'});
    if (path=='/datasets/v3/snapshot/s_1/cancel')
    {
        state.canceled = true;
        return send(res, 200, 'OK');
    }
    if (path=='/datasets/v3/snapshot/s_1')
    {
        if (state.abort_read)
            return state.abort_read();
        if (state.canceled)
            return send(res, 422, 'Snapshot is canceled');
        if (state.failed)
            return send(res, 200, {status: 'failed'});
        if (state.polls++<state.ready_after)
            return send(res, 202, {status: 'running', message: 'not ready'});
        return send(res, 200, [{title: 'a', price: null}]);
    }
    return send(res, 404, {});
};

const setup = (t, opt = {})=>new Promise(done=>{
    const state = {paths: [], tags: [], fail: {}, polls: 0,
        ready_after: 0};
    const server = http.createServer((req, res)=>{
        let body = '';
        req.on('data', c=>body += c);
        req.on('end', ()=>route(state, req, res, body));
    });
    t.after(()=>server.close());
    server.listen(0, '127.0.0.1', ()=>{
        const api_url = 'http://127.0.0.1:'+server.address().port;
        done({state, api_url,
            sr: create_scraper_run({api_url, poll_ms: 5, ...opt})});
    });
});

const headers = {Authorization: 'Bearer k'};

test('collect_by_url triggers without discover params', async t=>{
    const {sr, state} = await setup(t);
    assert.equal(await sr.trigger({dataset_id: 'gd_1',
        method: 'collect_by_url', input: {url: 'https://a.com'}, headers}),
        's_1');
    assert.deepEqual(state.trigger, {auth: 'Bearer k',
        params: {dataset_id: 'gd_1', include_errors: 'true'},
        body: [{url: 'https://a.com'}]});
});

test('custom_output_fields is sent when set', async t=>{
    const {sr, state} = await setup(t);
    await sr.trigger({dataset_id: 'gd_1', method: 'collect_by_url',
        input: {url: 'https://a.com'}, custom_output_fields: 'url|markdown',
        headers});
    assert.equal(state.trigger.params.custom_output_fields, 'url|markdown');
});

test('discover methods pass discover_by and limit_per_input', async t=>{
    const {sr, state} = await setup(t);
    await sr.trigger({dataset_id: 'gd_1', method: 'discover_by_sietmap',
        input: [{url: 'https://a.com'}, {url: 'https://b.com'}]});
    assert.deepEqual(state.trigger.params, {dataset_id: 'gd_1',
        include_errors: 'true', type: 'discover_new',
        discover_by: 'sietmap', limit_per_input: '10'});
    assert.equal(state.trigger.body.length, 2);
    await sr.trigger({dataset_id: 'gd_1', method: 'discover_by_keyword',
        input: {keyword: 'x'}, limit_per_input: 50});
    assert.equal(state.trigger.params.limit_per_input, '50');
});

test('progress and results report status', async t=>{
    const {sr, state} = await setup(t);
    state.ready_after = 1;
    assert.equal((await sr.progress('s_1')).status, 'running');
    assert.deepEqual(await sr.results('s_1'),
        {snapshot_id: 's_1', status: 'running'});
    assert.deepEqual(await sr.results('s_1'),
        {snapshot_id: 's_1', status: 'ready', data: [{title: 'a'}]});
});

test('max_bytes stops a larger snapshot, a smaller one passes', async t=>{
    const small = await setup(t, {max_bytes: 10});
    await assert.rejects(small.sr.results('s_1'), e=>e.cause?.message
        =='maxContentLength size of 10 exceeded');
    const big = await setup(t, {max_bytes: 1000});
    assert.equal((await big.sr.results('s_1')).status, 'ready');
});

test('strip_nulls: false keeps null fields', async t=>{
    const {sr} = await setup(t, {strip_nulls: false});
    assert.deepEqual((await sr.results('s_1')).data,
        [{title: 'a', price: null}]);
});

test('strip_nulls drops null fields at any depth, in place', ()=>{
    const data = [{a: 1, b: null, c: {d: null, e: [1, null, {f: null}]}}];
    assert.equal(strip_nulls(data), data);
    assert.deepEqual(data, [{a: 1, c: {e: [1, null, {}]}}]);
});

test('strip_nulls matches the JSON round trip it replaces', ()=>{
    const round_trip = d=>JSON.parse(JSON.stringify(d,
        (_k, v)=>v==null ? undefined : v));
    const data = [{t: 'x', n: null, l: [null, {m: null, k: 'y'}],
        o: {p: {q: null}}}, 'z', 3, [null]];
    assert.deepEqual(strip_nulls(structuredClone(data)), round_trip(data));
});

test('snapshot id is encoded into the path', async t=>{
    const {sr, state} = await setup(t);
    await assert.rejects(sr.results('../../zone'), {message: /HTTP 404/,
        reason: 'snapshot_not_found'});
    assert.deepEqual(state.paths, ['/datasets/v3/snapshot/..%2F..%2Fzone']);
});

test('run waits until the snapshot is ready', async t=>{
    const {sr, state} = await setup(t);
    state.ready_after = 3;
    const res = await sr.run({dataset_id: 'gd_1', method: 'collect_by_url',
        input: {url: 'https://a.com'}});
    assert.equal(res.status, 'ready');
    assert.equal(state.polls, 4);
});

const job = {dataset_id: 'gd_1', method: 'collect_by_url', input: [{}]};

test('recover a failed read over MCP without triggering twice', async t=>{
    const {state, api_url} = await setup(t);
    const client = new Client({name: 'recovery', version: '1'});
    t.after(()=>client.close());
    await client.connect(new StdioClientTransport({command: process.execPath,
        cwd: fileURLToPath(new URL('../', import.meta.url)),
        args: ['--import', './test/helpers/redirect-api.mjs', 'server.js'],
        env: {API_TOKEN: 'test', __BRD_TEST_STUB_URL: api_url}}));
    const run = async()=>(await client.callTool({name: 'run_scraper',
        arguments: job})).content[0].text;
    state.fail.snapshot = 503;
    const message = await run();
    assert.match(message, /get_scraper_results/);
    assert.match(message, /Don't start another collection/);
    const snapshot_id = message.match(/\bs_\d+\b/)?.[0];
    assert.equal(snapshot_id, 's_1');
    delete state.fail.snapshot;
    const result = await client.callTool({name: 'get_scraper_results',
        arguments: {snapshot_id}});
    assert.match(result.content[0].text, /"status":"ready"/);
    assert.deepEqual(state.paths, ['/datasets/v3/trigger',
        '/datasets/v3/snapshot/s_1', '/datasets/v3/snapshot/s_1']);

    state.fail.snapshot = 401;
    assert.match(await run(), /s_1.*Sign-in failed/);
    state.fail.snapshot = 404;
    assert.match(await run(), /Snapshot not found.*s_1/);
    delete state.fail.snapshot;
    state.failed = true;
    assert.match(await run(), /s_1.*Collection failed.*Don't start/);
    state.fail.trigger = 403;
    assert.match(await run(), /Request refused.*boom/);
    state.fail.trigger = 429;
    assert.match(await run(), /Rate limited.*boom/);
});

test('run does not replay a trigger on redirects', async t=>{
    const {sr, state} = await setup(t);
    for (const code of [307, 308])
    {
        state.redirect = code;
        await assert.rejects(sr.run(job), {step: 'trigger', error_code: code});
    }
    assert.deepEqual(state.paths, Array(2).fill('/datasets/v3/trigger'));
});

test('an interrupted read keeps the accepted ID', async t=>{
    const {sr, state} = await setup(t);
    const ctrl = new AbortController();
    state.abort_read = ()=>ctrl.abort();
    await assert.rejects(sr.run({...job, signal: ctrl.signal}),
        {snapshot_id: 's_1', error_code: 'ERR_CANCELED'});
    assert.equal(state.paths.length, 2);
});

test('run tags trigger and snapshot calls with the scraper', async t=>{
    const {sr, state} = await setup(t);
    state.ready_after = 1;
    await sr.run({dataset_id: 'gd_1', method: 'collect_by_url',
        input: {url: 'https://a.com'}, headers});
    assert.equal(state.tags.length, 3);
    for (const tag of state.tags)
        assert.deepEqual(tag, ['gd_1', 'collect_by_url']);
});

test('run counts the trigger time against the wait', async t=>{
    const {sr, state} = await setup(t);
    state.ready_after = Infinity;
    state.trigger_delay = 50;
    const res = await sr.run({dataset_id: 'gd_1', method: 'collect_by_url',
        input: {url: 'https://a.com'}, wait_ms: 30});
    assert.equal(res.status, 'running');
    assert.equal(state.polls, 1);
});

test('run returns the snapshot id when the wait runs out', async t=>{
    const {sr, state} = await setup(t);
    state.ready_after = Infinity;
    const res = await sr.run({dataset_id: 'gd_1', method: 'collect_by_url',
        input: {url: 'https://a.com'}, wait_ms: 30});
    assert.deepEqual(res, {snapshot_id: 's_1', status: 'running'});
    assert.ok(state.polls>1);
});

for (const [step, call] of [
    ['trigger', sr=>sr.run({dataset_id: 'gd_1', method: 'collect_by_url',
        input: {}})],
    ['progress', sr=>sr.progress('s_1')],
    ['snapshot', sr=>sr.run({dataset_id: 'gd_1', method: 'collect_by_url',
        input: {}})],
])
{
    for (const code of [400, 500])
    {
        test(`${step} HTTP ${code} reports the step and API message`,
        async t=>{
            const {sr, state} = await setup(t);
            state.fail[step] = code;
            const name = step=='snapshot' ? 'results' : step;
            await assert.rejects(call(sr), err=>err.step==name
                && err.error_code==code &&
                    err.message==`${name} failed (HTTP ${code}): `
                +'{"error":"boom"}');
        });
    }
}

test('trigger without snapshot_id is an error', async t=>{
    const {sr, state} = await setup(t);
    state.no_id = true;
    await assert.rejects(sr.trigger({dataset_id: 'gd_1',
        method: 'collect_by_url', input: {}}),
        /trigger failed: no snapshot_id returned/);
});

test('a failed snapshot is an error, not data', async t=>{
    const {sr, state} = await setup(t);
    state.failed = true;
    await assert.rejects(sr.results('s_1', headers), {reason:
        'collection_failed', message: 'results failed: data collection '
        +'failed'});
});

test('cancel stops the run, a canceled snapshot has no records', async t=>{
    const {sr, state} = await setup(t);
    state.ready_after = 5;
    await sr.cancel('s_1', headers);
    assert.equal(state.paths.pop(), '/datasets/v3/snapshot/s_1/cancel');
    assert.deepEqual(await sr.results('s_1'),
        {snapshot_id: 's_1', status: 'canceled', data: []});
});

test('other 422 errors still throw', async t=>{
    const {sr, state} = await setup(t);
    state.fail.snapshot = 422;
    await assert.rejects(sr.results('s_1'), /HTTP 422/);
});
