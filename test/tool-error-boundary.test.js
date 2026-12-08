'use strict'; /*jslint node:true es9:true*/
import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {dirname, resolve} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {start_stub_server, close_stub_server}
    from './helpers/stub-server.js';

const test_dir = dirname(fileURLToPath(import.meta.url));
const repo_root = resolve(test_dir, '..');

test('tool_fn error boundary sanitizes a single-tool failure whose '
    +'response body is a JSON string, fully offline', async(t)=>{
        const stub = await start_stub_server();
        t.after(()=>close_stub_server(stub));
        const {port} = stub.address();
        const secret_token = 'boundary-canary-token-should-not-leak';
        const env = {
            ...process.env,
            API_TOKEN: secret_token,
            __BRD_TEST_STUB_URL: `http://127.0.0.1:${port}`,
        };
        delete env.GROUPS;
        delete env.TOOLS;

        const client = new Client(
            {name: 'tool-error-boundary-test', version: '0.0.1'},
            {capabilities: {tools: {}}});
        const transport = new StdioClientTransport({
            command: process.execPath,
            args: ['--import', './test/helpers/redirect-api.mjs',
                'server.js'],
            cwd: repo_root,
            env,
        });
        try {
            await client.connect(transport);
            const result = await client.callTool({name: 'web_fetch',
                arguments: {url: 'https://bad.example/fail'}});
            assert.equal(result.isError, true,
                'web_fetch must report a tool error for HTTP 400');

            const text_block = result.content.find(block=>block.type=='text');
            assert.ok(text_block, 'the tool error carries text content');

            assert.doesNotMatch(text_block.text, new RegExp(secret_token),
                'tool error text must never contain the API token');
            assert.doesNotMatch(text_block.text,
                new RegExp(`Bearer ${secret_token}`),
                'tool error text must never contain the Authorization '
                +'header value');
            assert.doesNotMatch(text_block.text, /authorization/i,
                'tool error text must never contain request headers');
            assert.doesNotMatch(text_block.text, /"config"/i,
                'tool error text must never contain raw axios config');
            assert.doesNotMatch(text_block.text, /"request"/i,
                'tool error text must never contain a raw axios request '
                +'object');
            assert.doesNotMatch(text_block.text, /"response"/i,
                'tool error text must never contain a raw axios response '
                +'object');

            assert.ok(stub.observed_requests.length>0,
                'the stub actually received the request');
            assert.ok(stub.observed_requests.every(
                req=>req.headers.authorization==`Bearer ${secret_token}`),
                'the tool really sent the API token upstream, proving the '
                +'redaction is meaningful and not just an empty header');
        } finally {
            await client.close();
        }
    });

test('tool_fn error boundary sanitizes a single-tool failure whose '
    +'response body is a JSON object, fully offline', async(t)=>{
        const stub = await start_stub_server();
        t.after(()=>close_stub_server(stub));
        const {port} = stub.address();
        const secret_token = 'boundary-canary-token-should-not-leak';
        const env = {
            ...process.env,
            API_TOKEN: secret_token,
            __BRD_TEST_STUB_URL: `http://127.0.0.1:${port}`,
            TOOLS: 'list_dataset_fields',
        };
        delete env.GROUPS;

        const client = new Client(
            {name: 'tool-error-boundary-test', version: '0.0.1'},
            {capabilities: {tools: {}}});
        const transport = new StdioClientTransport({
            command: process.execPath,
            args: ['--import', './test/helpers/redirect-api.mjs',
                'server.js'],
            cwd: repo_root,
            env,
        });
        try {
            await client.connect(transport);
            const result = await client.callTool({
                name: 'list_dataset_fields',
                arguments: {dataset_id: 'gd_l1viktl72bvl7bjuj0'},
            });
            assert.equal(result.isError, true,
                'list_dataset_fields must report a tool error for HTTP 400');

            const text_block = result.content.find(block=>block.type=='text');
            assert.ok(text_block, 'the tool error carries text content');

            assert.equal(text_block.text, 'Request rejected: Bright Data '
                +'rejected the request. Read the details, fix the input, '
                +'then retry. Details: dataset not found',
                'the API message is shown, in Details only');
            assert.doesNotMatch(text_block.text, /\[object Object\]/,
                'a stringified error object must never reach the tool '
                +'output');

            assert.doesNotMatch(text_block.text, new RegExp(secret_token),
                'tool error text must never contain the API token');
            assert.doesNotMatch(text_block.text,
                new RegExp(`Bearer ${secret_token}`),
                'tool error text must never contain the Authorization '
                +'header value');
            assert.doesNotMatch(text_block.text, /authorization/i,
                'tool error text must never contain request headers');
            assert.doesNotMatch(text_block.text, /"config"/i,
                'tool error text must never contain raw axios config');
            assert.doesNotMatch(text_block.text, /"request"/i,
                'tool error text must never contain a raw axios request '
                +'object');
            assert.doesNotMatch(text_block.text, /"response"/i,
                'tool error text must never contain a raw axios response '
                +'object');

            assert.ok(stub.observed_requests.length>0,
                'the stub actually received the request');
            assert.ok(stub.observed_requests.every(
                req=>req.headers.authorization==`Bearer ${secret_token}`),
                'the tool really sent the API token upstream, proving the '
                +'redaction is meaningful and not just an empty header');
        } finally {
            await client.close();
        }
    });

test('tool_fn caps a long upstream error body', async t=>{
    const stub = await start_stub_server();
    t.after(()=>close_stub_server(stub));
    const env = {...process.env, API_TOKEN: 'long-error-token',
        __BRD_TEST_STUB_URL: `http://127.0.0.1:${stub.address().port}`};
    delete env.GROUPS;
    delete env.TOOLS;
    const client = new Client({name: 'long-error-test', version: '0'},
        {capabilities: {tools: {}}});
    t.after(()=>client.close());
    await client.connect(new StdioClientTransport({cwd: repo_root, env,
        command: process.execPath,
        args: ['--import', './test/helpers/redirect-api.mjs', 'server.js']}));
    const res = await client.callTool({name: 'web_fetch',
        arguments: {url: 'https://long-error.example/'}});
    const text = res.content.find(b=>b.type=='text').text;
    assert.equal(res.isError, true);
    assert.match(text, /^URL rejected: .* Details: /);
    assert.doesNotMatch(text, /UNTRUSTED_\w+_BEGIN/);
    assert.match(text, /x{290}/);
    assert.doesNotMatch(text, /x{295}/);
});

test('tool errors and logs never carry URL credentials', async t=>{
    const stub = await start_stub_server();
    t.after(()=>close_stub_server(stub));
    const env = {...process.env, API_TOKEN: 'cred-test-token',
        __BRD_TEST_STUB_URL: `http://127.0.0.1:${stub.address().port}`};
    delete env.GROUPS;
    delete env.TOOLS;
    const client = new Client({name: 'cred-redaction-test', version: '0'},
        {capabilities: {tools: {}}});
    const transport = new StdioClientTransport({cwd: repo_root, env,
        command: process.execPath, stderr: 'pipe',
        args: ['--import', './test/helpers/redirect-api.mjs', 'server.js']});
    let logs = '';
    transport.stderr.on('data', d=>{ logs += d; });
    t.after(()=>client.close());
    await client.connect(transport);
    const result = await client.callTool({name: 'web_fetch',
        arguments: {url: 'https://cred-error.example/'}});
    const text = result.content.find(b=>b.type=='text').text;
    assert.equal(result.isError, true);
    assert.match(text, /wss:\/\/\[REDACTED\]@brd\.superproxy\.io/);
    assert.doesNotMatch(text, /zone-pass-canary/);
    assert.match(logs, /\[REDACTED\]@/);
    assert.doesNotMatch(logs, /zone-pass-canary/);
});

test('a usage limit names both causes', async t=>{
    const stub = await start_stub_server();
    t.after(()=>close_stub_server(stub));
    const env = {...process.env, API_TOKEN: 'quota-token',
        __BRD_TEST_STUB_URL: `http://127.0.0.1:${stub.address().port}`};
    delete env.GROUPS;
    delete env.TOOLS;
    const client = new Client({name: 'quota-test', version: '0'},
        {capabilities: {tools: {}}});
    t.after(()=>client.close());
    await client.connect(new StdioClientTransport({cwd: repo_root, env,
        command: process.execPath,
        args: ['--import', './test/helpers/redirect-api.mjs', 'server.js']}));
    const res = await client.callTool({name: 'web_fetch',
        arguments: {url: 'https://quota.example/'}});
    const text = res.content.find(b=>b.type=='text').text;
    assert.equal(res.isError, true);
    assert.match(text, /^Usage limit reached: .*free credits or funds, /);
    assert.match(text, /zone hit a limit .*cp\/zones.* Details: /);
});

test('Bright Data error details are not marked as untrusted site text',
    async t=>{
    const stub = await start_stub_server();
    t.after(()=>close_stub_server(stub));
    const env = {...process.env, API_TOKEN: 'wrap-token',
        __BRD_TEST_STUB_URL: `http://127.0.0.1:${stub.address().port}`};
    delete env.GROUPS;
    delete env.TOOLS;
    const client = new Client({name: 'wrap-test', version: '0'},
        {capabilities: {tools: {}}});
    t.after(()=>client.close());
    await client.connect(new StdioClientTransport({cwd: repo_root, env,
        command: process.execPath,
        args: ['--import', './test/helpers/redirect-api.mjs', 'server.js']}));
    const res = await client.callTool({name: 'search_engine',
        arguments: {query: 'bad.example'}});
    const text = res.content.find(b=>b.type=='text').text;
    assert.equal(res.isError, true);
    assert.equal(text, 'Search rejected: Bright Data rejected the search for '
        +'"bad.example". Read the details. Check the query and its options, '
        +'then retry. Details: zone not found');
});

test('the RATE_LIMIT cap is a titled error, not "execution failed"',
    async t=>{
    const stub = await start_stub_server();
    t.after(()=>close_stub_server(stub));
    const env = {...process.env, API_TOKEN: 'limit-token', RATE_LIMIT: '1/1h',
        __BRD_TEST_STUB_URL: `http://127.0.0.1:${stub.address().port}`};
    delete env.GROUPS;
    delete env.TOOLS;
    const client = new Client({name: 'limit-test', version: '0'},
        {capabilities: {tools: {}}});
    t.after(()=>client.close());
    await client.connect(new StdioClientTransport({cwd: repo_root, env,
        command: process.execPath,
        args: ['--import', './test/helpers/redirect-api.mjs', 'server.js']}));
    await client.callTool({name: 'search_scrapers', arguments: {query: 'x'}});
    const res = await client.callTool({name: 'search_scrapers',
        arguments: {query: 'x'}});
    assert.equal(res.isError, true);
    assert.equal(res.content[0].text, 'Call limit reached: This MCP '
        +'server\'s RATE_LIMIT setting allows no more tool calls right now. '
        +'Tell the user. Wait for the limit window to pass, or ask the user '
        +'to raise RATE_LIMIT. Details: RATE_LIMIT is 1/1h');
});

test('browser tools count toward RATE_LIMIT and typed text is not logged',
    async t=>{
    const stub = await start_stub_server();
    t.after(()=>close_stub_server(stub));
    const env = {...process.env, API_TOKEN: 'limit-token', RATE_LIMIT: '1/1h',
        __BRD_TEST_STUB_URL: `http://127.0.0.1:${stub.address().port}`};
    delete env.GROUPS;
    delete env.TOOLS;
    const client = new Client({name: 'browser-limit-test', version: '0'},
        {capabilities: {tools: {}}});
    const transport = new StdioClientTransport({cwd: repo_root, env,
        command: process.execPath, stderr: 'pipe',
        args: ['--import', './test/helpers/redirect-api.mjs', 'server.js']});
    let logs = '';
    transport.stderr.on('data', d=>{ logs += d; });
    t.after(()=>client.close());
    await client.connect(transport);
    await client.callTool({name: 'search_scrapers', arguments: {query: 'x'}});
    const res = await client.callTool({name: 'scraping_browser_type_ref',
        arguments: {ref: '1', element: 'password box',
            text: 'typed-secret-canary'}});
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /^Call limit reached: /);
    assert.match(logs, /\[scraping_browser_type_ref\] executing .*password box/);
    assert.match(logs, /"text":"\[redacted\]"/);
    assert.doesNotMatch(logs, /typed-secret-canary/);
});
