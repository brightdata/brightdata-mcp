'use strict'; /*jslint node:true es9:true*/
import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {dirname, resolve} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {Client as Client_2026} from '@modelcontextprotocol/client';
import {StdioClientTransport as Stdio_2026}
    from '@modelcontextprotocol/client/stdio';
import {unwrap} from './helpers/untrusted.js';
import {output_fields} from '../src/fetch/fetch_api.js';
import {start_stub_server, close_stub_server, long_text}
    from './helpers/stub-server.js';

const repo_root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('web_fetch on the Fetch API, fully offline', async t=>{
    const stub = await start_stub_server();
    t.after(()=>close_stub_server(stub));
    const env = {...process.env, API_TOKEN: 'fetch-test-token',
        __BRD_TEST_STUB_URL: `http://127.0.0.1:${stub.address().port}`};
    delete env.GROUPS;
    delete env.TOOLS;
    const client = new Client({name: 'fetch-test', version: '0'},
        {capabilities: {tools: {}}});
    const transport = new StdioClientTransport({cwd: repo_root, env,
        command: process.execPath,
        args: ['--import', './test/helpers/redirect-api.mjs', 'server.js']});
    t.after(()=>client.close());
    await client.connect(transport);
    const scrape = async(url, more = {})=>{
        const res = await client.callTool({name: 'web_fetch',
            arguments: {url, ...more}});
        return {is_error: !!res.isError, text: res.content[0].text};
    };
    const calls = url=>stub.observed_requests
        .filter(r=>r.body?.[0]?.url==url).length;

    const ok = await scrape('https://good.example/');
    assert.equal(ok.is_error, false);
    assert.deepEqual(JSON.parse(unwrap(ok.text)), {
        url: 'https://good.example/', title: 'Stub', format: 'markdown',
        content: '# Example\n\nHello world.',
        note: 'Note: only 23 characters of text. If you expected more, the '
            +'page needs JavaScript.'});
    const sent = stub.observed_requests.find(r=>
        r.body?.[0]?.url=='https://good.example/');
    assert.equal(new URL(sent.url, 'http://x').searchParams
        .get('custom_output_fields'), output_fields('markdown'));
    assert.equal('country' in sent.body[0], false);

    const de = await scrape('https://good.example/', {country: 'de'});
    assert.equal(de.is_error, false);
    assert.deepEqual(stub.observed_requests.at(-1).body,
        [{url: 'https://good.example/', country: 'de'}]);
    const sent_count = stub.observed_requests.length;
    const usa = await client.callTool({name: 'web_fetch', arguments:
        {url: 'https://good.example/', country: 'usa'}})
        .then(r=>r.isError && r.content[0].text, e=>e.message);
    assert.match(usa, /country/);
    assert.equal(stub.observed_requests.length, sent_count,
        'a bad country never reaches the API');

    const slow = await scrape('https://slow.example/');
    assert.equal(slow.is_error, true);
    assert.match(slow.text,
        /^Page timed out: https:\/\/slow.example\/ did not load/);

    const flaky = await scrape('https://flaky.example/');
    assert.equal(flaky.is_error, false, 'one 5xx is retried');
    assert.equal(calls('https://flaky.example/'), 2);

    const busy = await scrape('https://busy.example/');
    assert.match(busy.text, /^Rate limited: .* Details: /);
    assert.equal(calls('https://busy.example/'), 1, '429 is never retried');

    const long = 'https://long.example/';
    const first = JSON.parse(unwrap((await scrape(long)).text));
    assert.deepEqual(first.next, {snapshot_id: 'sd_stub1', start: 39996});
    const rest = JSON.parse(unwrap((await scrape(long, first.next)).text));
    assert.equal(first.content+rest.content, long_text.slice(0, 79984));
    assert.equal(calls(long), 1, 'the rest is read from the snapshot');
    assert.ok(stub.observed_requests.some(r=>
        r.url?.startsWith('/datasets/v3/snapshot/sd_stub1')));

    const gone = await scrape(long, {snapshot_id: 'sd_gone', start: 10});
    assert.equal(gone.is_error, true);
    assert.match(gone.text, /^Snapshot not found: Snapshot sd_gone is gone/);

    const busy_snap = await scrape(long, {snapshot_id: 'sd_running'});
    assert.match(busy_snap.text, /^Snapshot not ready: .*Retry in a few/);

    const res = await client.callTool({name: 'scrape_batch',
        arguments: {urls: ['https://good.example/', long]}});
    const [short, cut] = JSON.parse(unwrap(res.content[0].text));
    assert.equal(short.content, '# Example\n\nHello world.');
    assert.equal(short.content.length+cut.content.length<=40000, true);
    assert.deepEqual(cut.next, {snapshot_id: 'sd_batch',
        start: cut.content.length});
    const more = JSON.parse(unwrap((await scrape(long, cut.next)).text));
    assert.equal(cut.content+more.content,
        long_text.slice(0, more.next.start), 'picks long.example from the '
        +'2-record batch snapshot');
});

test('a 2026 client gets web_fetch and its name reaches the API', async t=>{
    const stub = await start_stub_server();
    t.after(()=>close_stub_server(stub));
    const env = {...process.env, API_TOKEN: 'fetch-test-token',
        __BRD_TEST_STUB_URL: `http://127.0.0.1:${stub.address().port}`};
    delete env.GROUPS;
    delete env.TOOLS;
    // pinned: connect fails if the server does not serve 2026-07-28
    const client = new Client_2026({name: 'fetch-test-2026', version: '0'},
        {versionNegotiation: {mode: {pin: '2026-07-28'}}});
    t.after(()=>client.close());
    await client.connect(new Stdio_2026({cwd: repo_root, env,
        command: process.execPath,
        args: ['--import', './test/helpers/redirect-api.mjs', 'server.js']}));
    const res = await client.callTool({name: 'web_fetch',
        arguments: {url: 'https://good.example/'}});
    assert.ok(!res.isError, res.content[0].text);
    assert.equal(JSON.parse(unwrap(res.content[0].text)).content,
        '# Example\n\nHello world.');
    const sent = stub.observed_requests.find(r=>
        r.body?.[0]?.url=='https://good.example/');
    assert.equal(sent.headers['x-mcp-client-name'], 'fetch-test-2026');
});
