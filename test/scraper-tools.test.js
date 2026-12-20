'use strict'; /*jslint node:true es9:true*/
import test from 'node:test';
import assert from 'node:assert/strict';
import {scraper_tools, scraper_tool_names, SCRAPER_RULES, accepted_read_error}
    from '../src/scrapers/scraper_tools.js';
import {api_error} from '../src/errors.js';

const setup = (runner = {})=>{
    const calls = [];
    const spy = name=>async(...args)=>{
        calls.push([name, ...args]);
        return {ok: name};
    };
    const tools = scraper_tools({
        catalog: {search: spy('search'), get_details: spy('details'),
            load_catalog: async opt=>{
                calls.push(['load', opt]);
                return [1, 2, 3];
            }},
        runner: {run: spy('run'), progress: spy('progress'),
            results: spy('results'), ...runner},
        tool_fn: (name, fn)=>fn,
        headers: (ctx, name)=>({token: ctx.api_token, tool: name}),
    });
    const by_name = Object.fromEntries(tools.map(t=>[t.name, t]));
    const tool_meta = {};
    const call = (name, args)=>by_name[name].execute(
        by_name[name].parameters.parse(args), {api_token: 'tok', tool_meta});
    return {tools, by_name, calls, call, tool_meta};
};

test('tool names match scraper_tool_names', ()=>{
    assert.deepEqual(setup().tools.map(t=>t.name), scraper_tool_names);
});

test('tools pass ctx headers and return JSON', async()=>{
    const {call, calls} = setup();
    const h = {token: 'tok', tool: 'get_scraper_details'};
    assert.equal(await call('get_scraper_details',
        {dataset_id: 'gd_1', method: 'collect_by_url'}),
        '{"ok":"details"}');
    assert.deepEqual(calls.pop(), ['details', 'gd_1', 'collect_by_url', h]);
    await call('run_scraper', {dataset_id: 'gd_1',
        method: 'discover_by_keyword', input: [{keyword: 'x'}]});
    assert.deepEqual(calls.pop(), ['run', {dataset_id: 'gd_1',
        method: 'discover_by_keyword', input: [{keyword: 'x'}],
        limit_per_input: 10, headers: {token: 'tok', tool: 'run_scraper'}}]);
    await call('get_scraper_results', {snapshot_id: 's_1'});
    assert.deepEqual(calls.pop(), ['results', 's_1',
        {token: 'tok', tool: 'get_scraper_results'}]);
});

test('search uses the default limit, refresh forces a reload', async()=>{
    const {call, calls} = setup();
    await call('search_scrapers', {query: 'amazon'});
    assert.deepEqual(calls.pop().slice(0, 3), ['search', 'amazon', 10]);
    assert.equal(await call('refresh_scrapers', {}), '{"scrapers":3}');
    assert.deepEqual(calls.pop(), ['load', {force: true}]);
});

test('run_scraper rejects an empty input list', ()=>{
    const {by_name} = setup();
    assert.equal(by_name.run_scraper.parameters.safeParse({
        dataset_id: 'gd_1', method: 'collect_by_url', input: []}).success,
    false);
});

test('tools record the scraper and failed step in tool_meta', async()=>{
    const err = Object.assign(new Error('x'), {step: 'trigger',
        error_code: 401});
    const {call, tool_meta} = setup({run: async()=>{ throw err; }});
    await call('get_scraper_details', {dataset_id: 'gd_1',
        method: 'collect_by_url'});
    assert.deepEqual(tool_meta, {dataset_id: 'gd_1',
        method: 'collect_by_url'});
    await assert.rejects(call('run_scraper', {dataset_id: 'gd_2',
        method: 'collect_by_url', input: [{url: 'u'}]}), err);
    assert.deepEqual(tool_meta, {dataset_id: 'gd_2',
        method: 'collect_by_url', failed_step: 'trigger', error_code: 401});
});

test('scraper errors get their own titles', ()=>{
    const http = (step, status, data)=>Object.assign(new Error('x'), {step,
        cause: {isAxiosError: true, response: {status, data, headers: {}}}});
    const cases = [
        [Object.assign(http('trigger', 404), {reason: 'scraper_not_found'}),
            'Scraper not found'],
        [Object.assign(new Error('x'), {reason: 'method_not_found'}),
            'Method not found'],
        [http('trigger', 400, {error: 'Invalid input provided'}),
            'Scraper input rejected'],
        [Object.assign(http('results', 404), {reason: 'snapshot_not_found'}),
            'Snapshot not found'],
        [Object.assign(new Error('x'), {reason: 'collection_failed'}),
            'Collection failed'],
        [http('progress', 400), 'Request rejected'],
    ];
    for (const [e, title] of cases)
        assert.equal(api_error(e, SCRAPER_RULES).split(':')[0], title);
});

test('accepted reads distinguish account, terminal and temporary failures', ()=>{
    const render = facts=>accepted_read_error({details: 'fixture', ...facts},
        'sd_accepted-1');
    for (const [facts, title] of [
        [{status: 401}, 'Sign-in failed'],
        [{status: 503, brd_code: 'client_10100'}, 'Usage limit reached'],
        [{status: 404}, 'Snapshot not found'],
        [{reason: 'collection_failed'}, 'Collection failed'],
        [{status: 403}, 'Request refused'],
    ])
    {
        const text = render(facts);
        assert.ok(text.includes(title), text);
        assert.match(text, /sd_accepted-1/);
        assert.doesNotMatch(text, /\{snapshot_id\}|get_scraper_results|Retry once/);
    }
    for (const facts of [{status: 429}, {status: 503}, {kind: 'timeout'},
        {kind: 'network'}])
    {
        const text = render(facts);
        assert.match(text, /sd_accepted-1/);
        assert.match(text, /get_scraper_results/);
        assert.doesNotMatch(text, /run_scraper|Retry once/);
    }
});

test('unusable IDs are never displayed as recovery arguments', ()=>{
    for (const id of [null, {}, 'sd_bad\ntext', 'sd_bad https://host/',
        'sd_'+'a'.repeat(600)])
    {
        const text = accepted_read_error({status: 503, details: 'busy'}, id);
        assert.doesNotMatch(text, /sd_|get_scraper_results|\[object Object\]/);
        assert.match(text, /unavailable/i);
    }
});

test('only run receives the admission time and caller signal', async()=>{
    const {by_name, calls} = setup();
    const ctx = {signal: new AbortController().signal, started_at: 0};
    await by_name.run_scraper.execute({dataset_id: 'gd_1',
        method: 'collect_by_url', input: [{}]}, ctx);
    const [, req] = calls.pop();
    assert.equal(req.signal, ctx.signal);
    assert.equal(req.started_at, 0);
    assert.deepEqual(req.headers, {token: undefined, tool: 'run_scraper'});
    await by_name.get_scraper_results.execute({snapshot_id: 'sd_1'}, ctx);
    assert.deepEqual(calls.pop(), ['results', 'sd_1',
        {token: undefined, tool: 'get_scraper_results'}]);
});

test('ambiguous submissions do not invite another purchase', ()=>{
    const render = cause=>api_error(Object.assign(new Error('private'),
        {step: 'trigger', cause}), SCRAPER_RULES);
    const http = status=>({response: {status, data: 'private'}});
    for (const cause of [http(307), http(308), http(408), http(503),
        {code: 'ECONNABORTED'}, {code: 'ERR_CANCELED'}, {isAxiosError: true},
        new Error('no snapshot_id returned')])
    {
        const message = render(cause);
        assert.match(message, /submission outcome unknown/i);
        assert.match(message, /do not start another collection automatically/i);
        assert.doesNotMatch(message, /private|retry|try again|snapshot_id/i);
    }
    assert.match(render(http(401)), /^Sign-in failed/);
    assert.match(render({response: {status: 503,
        headers: {'x-brd-err-code': 'client_10100'}}}), /^Usage limit reached/);
});
