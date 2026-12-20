'use strict'; /*jslint node:true es9:true*/
import test from 'node:test';
import assert from 'node:assert/strict';
import {getEventListeners, once} from 'node:events';
import http from 'node:http';
import axios from 'axios';
import {create_scraper_run} from '../src/scrapers/scraper_run.js';

const job = {dataset_id: 'gd_1', method: 'collect_by_url', input: [{}]};
const pending = {snapshot_id: 'sd_1', status: 'running'};
const post = 'POST /datasets/v3/trigger';
const get = 'GET /datasets/v3/snapshot/sd_1';

// Control elapsed time independently of the event loop for exact cutoffs.
function fixture(t, {accepted = 0, id = 'sd_1', first_read} = {}){
    const parent = new AbortController();
    const {signal} = parent;
    const state = {now: 0, reads: 0, posts: 0, parent};
    const adapter = axios.defaults.adapter;
    t.after(()=>{ axios.defaults.adapter = adapter; });
    axios.defaults.adapter = async config=>{
        assert.equal(config.timeout, 30000);
        if (config.method=='post')
        {
            state.posts++;
            state.now = accepted;
            return {status: 200, data: {snapshot_id: id}};
        }
        if (++state.reads==1)
        {
            first_read?.(state);
            return {status: 202, data: {}};
        }
        return {status: 200, data: []};
    };
    const runner = create_scraper_run({poll_ms: 10, call_ms: 1000,
        now: ()=>state.now});
    const run = async opt=>{
        try { return await runner.run({...job, signal, ...opt}); }
        finally { assert.equal(getEventListeners(signal, 'abort').length, 0); }
    };
    return {state, run};
}

test('no dispatch on prior cancellation or expired admission', async t=>{
    const {state, run} = fixture(t);
    state.now = 1000;
    await assert.rejects(run({started_at: 0}), {name: 'TimeoutError'});
    state.parent.abort(new Error('private'));
    await assert.rejects(run(), {name: 'AbortError'});
    assert.equal(state.posts, 0);
});

for (const [accepted, wait_ms, reads] of [
    [19, 30, 2], [20, 30, 1], [30, 30, 1], [50, 30, 1],
    [989, 2000, 2], [990, 2000, 1], [999, 2000, 1],
    [1000, 2000, 0], [1001, 2000, 0],
])
{
    test(`accept at ${accepted} ms, polling window ${wait_ms} ms`, async t=>{
        const {run, state} = fixture(t, {accepted});
        if (!reads)
        {
            await assert.rejects(run({wait_ms}), e=>e.step=='results'
                && e.accepted_snapshot_id=='sd_1'
                && e.cause?.name=='TimeoutError');
        }
        else
        {
            const result = await run({wait_ms});
            assert.equal(result.status, reads==1 ? 'running' : 'ready');
            assert.equal(result.snapshot_id, 'sd_1');
        }
        assert.equal(state.posts, 1);
        assert.equal(state.reads, reads);
    });
}

for (const cutoff of [30, 1000, 'abort'])
{
    test(`recheck after a pause interrupted by ${cutoff}`, async t=>{
        const {run, state} = fixture(t, {first_read: s=>setTimeout(()=>{
            if (cutoff=='abort')
                s.parent.abort();
            else
                s.now = cutoff;
        }, 0)});
        const call = run({wait_ms: cutoff==30 ? 30 : 2000});
        if (cutoff=='abort')
            await assert.rejects(call);
        else
            assert.deepEqual(await call, pending);
        assert.equal(state.reads, 1);
        assert.equal(state.posts, 1);
    });
}

for (const id of [null, ' ', {}, 123])
{
    test(`no read after invalid acknowledgement ${JSON.stringify(id)}`, async t=>{
        const {run, state} = fixture(t, {id});
        await assert.rejects(run(), {step: 'trigger'});
        assert.equal(state.reads, 0);
        assert.equal(state.posts, 1);
    });
}

async function loopback(t, handle, opt){
    const requests = [];
    const server = http.createServer((req, res)=>{
        req.resume();
        const path = req.method+' '+req.url.split('?')[0];
        requests.push(path);
        handle(path, res, requests.length);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(()=>server.close());
    const api_url = 'http://127.0.0.1:'+server.address().port;
    const runner = create_scraper_run({api_url, poll_ms: 5, ...opt});
    return {runner, requests};
}

for (const code of [307, 308])
{
    test(`run blocks HTTP ${code} replay independently of caller signal`, async t=>{
        const {runner, requests} = await loopback(t, (path, res)=>{
            if (path==post)
                return res.writeHead(code, {Location: '/copy'}).end();
            res.end('{"snapshot_id":"sd_1"}');
        });
        await assert.rejects(runner.run(job), {step: 'trigger', error_code: code});
        assert.deepEqual(requests, [post]);
        // The direct primitive also serves batch fetch and keeps its policy.
        assert.equal(await runner.trigger(job), 'sd_1');
        assert.deepEqual(requests, [post, post, 'POST /copy']);
    });
}

test('confirmed remote cancellation stops polling immediately', async t=>{
    const {runner, requests} = await loopback(t, (path, res)=>{
        if (path==post)
            return res.end('{"snapshot_id":"sd_1"}');
        res.writeHead(422).end('Snapshot is canceled');
    });
    assert.deepEqual(await runner.run({...job, wait_ms: 100}),
        {snapshot_id: 'sd_1', status: 'canceled', data: []});
    assert.deepEqual(requests, [post, get]);
});

test('a second read failure keeps the ID and original HTTP cause', async t=>{
    const {runner, requests} = await loopback(t, (path, res, count)=>{
        if (path==post)
            return res.end('{"snapshot_id":"sd_1"}');
        res.writeHead(count==2 ? 202 : 503).end();
    });
    await assert.rejects(runner.run(job), e=>e.accepted_snapshot_id=='sd_1'
        && e.step=='results' && e.cause.response.status==503);
    assert.deepEqual(requests, [post, get, get]);
});

for (const stop of ['caller', 'deadline'])
{
    for (const stage of ['trigger', 'results'])
    {
        test(`${stop} closes stalled ${stage} HTTP request`, async t=>{
            const parent = new AbortController();
            const {signal} = parent;
            let closed;
            const {runner, requests} = await loopback(t, (path, res)=>{
                if (path==post && stage=='results')
                    return res.end('{"snapshot_id":"sd_1"}');
                // Fail promptly if abort never reaches the socket.
                const guard = setTimeout(()=>res.end('[]'), 2500);
                closed = once(res, 'close').then(()=>{
                    clearTimeout(guard);
                    return !res.writableEnded;
                });
                if (stop=='caller')
                    parent.abort();
            }, {call_ms: stop=='deadline' ? 400 : 5000});
            await assert.rejects(runner.run({...job, signal}), e=>{
                assert.equal(e.step, stage);
                assert.equal(e.error_code, 'ERR_CANCELED');
                assert.equal(e.accepted_snapshot_id,
                    stage=='results' ? 'sd_1' : undefined);
                return true;
            });
            assert.equal(await closed, true);
            assert.equal(getEventListeners(signal, 'abort').length, 0);
            assert.deepEqual(requests, stage=='trigger' ? [post] : [post, get]);
        });
    }
}
