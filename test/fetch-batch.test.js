'use strict'; /*jslint node:true es9:true*/
import test from 'node:test';
import assert from 'node:assert/strict';
import {batch_pages, output_fields} from '../src/fetch/fetch_api.js';

const timing = {cancel_ms: 40, deadline_ms: 120, poll_ms: 5};
const urls = ['https://a.example/', 'https://b.example/'];
const page = url=>({url, input: {url}, page_title: 'T',
    markdown: '# Page\n\n'+'text '.repeat(30)});
const fake = (opt = {})=>{
    const calls = [];
    const runner = {
        trigger: async req=>{
            calls.push(['trigger', req.input]);
            runner.trigger_req = req;
            if (opt.trigger_error)
                throw opt.trigger_error;
            return 'sd_1';
        },
        progress: async()=>{
            calls.push(['progress']);
            if (opt.progress_error && calls.length<4)
                throw new Error('poll failed');
            return {status: opt.status||'ready'};
        },
        cancel: async()=>{ calls.push(['cancel']); },
        results: async()=>{
            calls.push(['results']);
            if (opt.results_error)
                throw opt.results_error;
            return opt.results||{status: 'ready', data: urls.map(page)};
        },
    };
    return {runner, calls};
};
const run = (opt, list = urls)=>{
    const {runner, calls} = fake(opt);
    return batch_pages({runner, urls: list, timing}).then(items=>({items,
        calls}));
};

test('a ready batch returns every page in input order, one trigger', async()=>{
    const {items, calls} = await run({}, [urls[1], urls[0], urls[1]]);
    assert.deepEqual(items.map(i=>i.url), [urls[1], urls[0], urls[1]]);
    assert.ok(items.every(i=>i.content));
    assert.deepEqual(calls.filter(c=>c[0]=='trigger'),
        [['trigger', [{url: urls[1]}, {url: urls[0]}]]]);
    assert.equal(calls.some(c=>c[0]=='cancel'), false);
});

test('a batch sends its country with every URL', async()=>{
    const {runner, calls} = fake();
    await batch_pages({runner, urls, country: 'de', timing});
    assert.deepEqual(calls.find(c=>c[0]=='trigger'), ['trigger',
        [{url: urls[0], country: 'de'}, {url: urls[1], country: 'de'}]]);
});

test('a batch asks only for the output_fields of its format', async()=>{
    const {runner} = fake();
    await batch_pages({runner, urls, format: 'text', timing});
    assert.equal(runner.trigger_req.custom_output_fields,
        output_fields('text'));
});

test('a batch over the size limit fails at once, advice by format',
    async()=>{
        const results_error = Object.assign(new Error('results failed'), {
            cause: new Error('maxContentLength size of 31457280 exceeded')});
        const {runner, calls} = fake({results_error});
        await assert.rejects(batch_pages({runner, urls, format: 'html',
            timing}), {message: 'Pages too large: The pages are over 30 MB '
            +'together in html. Use format markdown; if it still fails, '
            +'fetch them one at a time with web_fetch.'});
        assert.equal(calls.filter(c=>c[0]=='results').length, 1,
            'no retry of the same download');
        await assert.rejects(batch_pages({runner, urls, format: 'markdown',
            timing}), {message: 'Pages too large: The pages are over 30 MB '
            +'together. Fetch them one at a time with web_fetch.'});
    });

test('a slow batch is cancelled and keeps the finished pages', async()=>{
    const aborted = {url: urls[1], input: {url: urls[1]},
        error_code: 'aborted_page', error: 'Crawl aborted on job cancel'};
    const {items, calls} = await run({status: 'running',
        results: {status: 'ready', data: [page(urls[0]), aborted]}});
    assert.ok(calls.some(c=>c[0]=='cancel'));
    assert.ok(items[0].content);
    assert.match(items[1].error,
        /^Page timed out: https:\/\/b.example\/ did not load within 35 s\./);
});

test('cancelled with nothing finished: one batch timeout', async()=>{
    await assert.rejects(run({status: 'running',
        results: {status: 'canceled', data: []}}),
        /^UserError: Batch timed out: /);
});

test('not downloadable by the deadline: one batch timeout', async()=>{
    await assert.rejects(run({status: 'running',
        results: {status: 'running'}}), /^UserError: Batch timed out: /);
});

test('a failed job is one batch error', async()=>{
    await assert.rejects(run({status: 'failed'}),
        /^UserError: Batch failed: .* Details: snapshot status: failed$/);
});

test('a failed progress poll is not fatal', async()=>{
    const {items} = await run({progress_error: true});
    assert.ok(items.every(i=>i.content));
});

test('a trigger error is one tool error, never retried', async()=>{
    const cause = Object.assign(new Error('x'), {isAxiosError: true,
        response: {status: 429}});
    const {runner, calls} = fake({trigger_error: Object.assign(
        new Error('trigger failed'), {cause})});
    await assert.rejects(batch_pages({runner, urls, timing}), /^UserError: Rate limited: /);
    assert.equal(calls.length, 1);
});

test('a Unicode host is sent to the API as punycode', async()=>{
    const {calls} = await run({}, ['https://münchen.de/']);
    assert.deepEqual(calls.find(c=>c[0]=='trigger'),
        ['trigger', [{url: 'https://xn--mnchen-3ya.de/'}]]);
});

test('a refused results read is its own error, not a batch timeout',
    async()=>{
        const cause = Object.assign(new Error('x'), {isAxiosError: true,
            response: {status: 401}});
        const {runner, calls} = fake({results_error: Object.assign(
            new Error('results failed'), {cause})});
        await assert.rejects(batch_pages({runner, urls, timing}),
            e=>e.name=='UserError' && !/timed out|too large/i.test(e.message));
        assert.equal(calls.filter(c=>c[0]=='results').length, 1);
    });
