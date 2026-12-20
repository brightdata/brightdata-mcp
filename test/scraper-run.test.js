'use strict'; /*jslint node:true es9:true*/
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {create_scraper_run, strip_nulls} from '../src/scrapers/scraper_run.js';

const send = (res, code, body)=>{
    res.writeHead(code, {'Content-Type': 'application/json'});
    res.end(JSON.stringify(body));
};

const route = (state, req, res, body)=>{
    const url = new URL(req.url, 'http://x'), path = url.pathname;
    state.paths.push(path);
    state.tags.push([req.headers['x-mcp-dataset-id'],
        req.headers['x-mcp-method']]);
    if (state.fail[path.split('/')[3]])
        return send(res, state.fail[path.split('/')[3]], {error: 'boom'});
    if (path=='/datasets/v3/trigger')
    {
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
    server.listen(0, '127.0.0.1', ()=>done({state, sr: create_scraper_run({
        api_url: `http://127.0.0.1:${server.address().port}`, poll_ms: 5,
        ...opt})}));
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
    // Advance the clock by 10 ms per poll so a busy runner cannot spend
    // the entire window on the first HTTP request.
    const {sr, state} = await setup(t, {now: ()=>state.polls*10});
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

test('only a failed read inside run carries the accepted ID', async t=>{
    const {sr, state} = await setup(t);
    const run = ()=>sr.run({dataset_id: 'gd_1', method: 'collect_by_url',
        input: {}, headers});
    state.fail.snapshot = 404;
    await assert.rejects(run(), e=>{
        assert.equal(e.accepted_snapshot_id, 's_1');
        assert.ok(!Object.keys(e).includes('accepted_snapshot_id'));
        assert.equal(e.step, 'results');
        assert.equal(e.reason, 'snapshot_not_found');
        assert.equal(e.error_code, 404);
        assert.equal(e.cause.response.status, 404);
        return true;
    });
    const no_receipt = e=>!Object.hasOwn(e, 'accepted_snapshot_id');
    await assert.rejects(sr.results('s_1', headers), no_receipt);
    state.fail.trigger = 503;
    await assert.rejects(run(), no_receipt);
});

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
