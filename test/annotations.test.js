'use strict'; /*jslint node:true es9:true*/
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import url from 'node:url';
import {dirname, resolve} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {start_stub_server, close_stub_server}
    from './helpers/stub-server.js';

const repo_root = resolve(dirname(url.fileURLToPath(import.meta.url)), '..');

// idempotentHint follows the MCP definition: repeating a call with the
// same arguments has no additional effect. Pure reads and queries are
// idempotent, as are absolute browser reads (snapshot, scroll to a fixed
// target). Anything that starts a billed job, posts a message, acts on a
// page, or moves through browser history is not.
const web = {readOnlyHint: true, destructiveHint: false, openWorldHint: true,
    idempotentHint: true};
const closed = {readOnlyHint: true, destructiveHint: false,
    openWorldHint: false, idempotentHint: true};
const write = {readOnlyHint: false, destructiveHint: false,
    openWorldHint: true, idempotentHint: false};
const act = {readOnlyHint: false, destructiveHint: true, openWorldHint: true,
    idempotentHint: false};
const nav = {readOnlyHint: true, destructiveHint: false, openWorldHint: true,
    idempotentHint: false};
const assistant = {readOnlyHint: true, destructiveHint: false,
    openWorldHint: false, idempotentHint: false};

const expected = {
    search_engine: web,
    search_engine_batch: web,
    web_fetch: web,
    scrape_batch: web,
    list_dataset_fields: closed,
    search_dataset: closed,
    business_search: closed,
    list_marketplace_datasets: closed,
    query_dataset: write,
    collect_dataset: web,
    session_stats: closed,
    ask_brightdata_assistant: assistant,
    search_scrapers: closed,
    get_scraper_details: closed,
    get_scraper_progress: closed,
    get_scraper_results: web,
    refresh_scrapers: closed,
    run_scraper: write,
    chatgpt_ai_insights: write,
    scraping_browser_navigate: web,
    scraping_browser_go_back: nav,
    scraping_browser_go_forward: nav,
    scraping_browser_snapshot: web,
    scraping_browser_screenshot: web,
    scraping_browser_get_html: web,
    scraping_browser_get_text: web,
    scraping_browser_scroll: web,
    scraping_browser_scroll_to_ref: web,
    scraping_browser_hover_ref: web,
    scraping_browser_network_requests: web,
    scraping_browser_wait_for_ref: web,
    scraping_browser_fill_form: act,
    scraping_browser_click_ref: act,
    scraping_browser_type_ref: act,
};

const list_tools = async t=>{
    const stub = await start_stub_server();
    t.after(()=>close_stub_server(stub));
    const env = {...process.env, API_TOKEN: 'annotations-test-token',
        __BRD_TEST_STUB_URL: `http://127.0.0.1:${stub.address().port}`};
    delete env.GROUPS;
    delete env.TOOLS;
    const client = new Client({name: 'annotations-test', version: '0'},
        {capabilities: {tools: {}}});
    t.after(()=>client.close());
    await client.connect(new StdioClientTransport({cwd: repo_root, env,
        command: process.execPath,
        args: ['--import', './test/helpers/redirect-api.mjs', 'server.js']}));
    return (await client.listTools()).tools;
};

test('every tool sets all four hints to the expected values', async t=>{
    const tools = await list_tools(t);
    assert.deepEqual(tools.map(x=>x.name).sort(),
        Object.keys(expected).sort());
    for (const {name, annotations: a = {}} of tools)
    {
        const {readOnlyHint, destructiveHint, openWorldHint,
            idempotentHint} = a;
        assert.deepEqual({readOnlyHint, destructiveHint, openWorldHint,
            idempotentHint}, expected[name], name);
    }
});

// tools/list as the model sees it. A change here is a change for every
// client: update the file on purpose with UPDATE_SNAPSHOT=1 and review
// the diff.
test('tools/list matches test/tools-list.snapshot.json', async t=>{
    const file = resolve(repo_root, 'test/tools-list.snapshot.json');
    const tools = (await list_tools(t))
        .map(({name, title, description, inputSchema, annotations})=>
            ({name, title, description, inputSchema, annotations}))
        .sort((a, b)=>a.name.localeCompare(b.name));
    const json = JSON.stringify(tools, null, 4)+'\n';
    if (process.env.UPDATE_SNAPSHOT)
        writeFileSync(file, json);
    assert.deepEqual(JSON.parse(json),
        JSON.parse(readFileSync(file, 'utf8')));
});
