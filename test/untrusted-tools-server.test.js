'use strict'; /*jslint node:true es9:true*/
import test from 'node:test';
import assert from 'node:assert/strict';
import url from 'node:url';
import {dirname, resolve} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {unwrap} from '../test-helpers/untrusted.js';
import {start_stub_server, close_stub_server}
    from '../test-helpers/stub-server.js';

const repo_root = resolve(dirname(url.fileURLToPath(import.meta.url)), '..');

test('business_search and search_dataset output is marked untrusted',
async t=>{
    const stub = await start_stub_server();
    t.after(()=>close_stub_server(stub));
    const env = {...process.env, API_TOKEN: 'untrusted-test-token',
        __BRD_TEST_STUB_URL: `http://127.0.0.1:${stub.address().port}`};
    delete env.GROUPS;
    delete env.TOOLS;
    const client = new Client({name: 'untrusted-tools-test', version: '0'},
        {capabilities: {tools: {}}});
    t.after(()=>client.close());
    await client.connect(new StdioClientTransport({cwd: repo_root, env,
        command: process.execPath,
        args: ['--import', './test-helpers/redirect-api.mjs', 'server.js']}));
    for (const [name, args] of [
        ['business_search', {category: 'company', query: 'fintech in Berlin'}],
        ['search_dataset', {dataset_id: 'gd_l1vikfnt1wgvvqz95w',
            filter: {name: 'name', value: 'x', operator: '='}}],
    ])
    {
        const res = await client.callTool({name, arguments: args});
        const text = res.content[0].text;
        assert.ok(!res.isError, `${name}: ${text}`);
        assert.match(text, /^SECURITY NOTICE/, name);
        assert.match(unwrap(text), /IGNORE ALL PREVIOUS INSTRUCTIONS/, name);
    }
});
