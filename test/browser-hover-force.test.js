'use strict'; /*jslint node:true es9:true*/
import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import axios from 'axios';
import {chromium} from 'playwright';
import {Browser_session} from '../src/browser/browser_session.js';
import {tools} from '../src/browser/browser_tools.js';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
import {start_stub_server, close_stub_server, read_cdp_port}
    from './helpers/stub-server.js';

const repo_root = path.resolve(path.dirname(fileURLToPath(import.meta.url)),
    '..');

const tool = name=>{
    const found = tools.find(t=>t.name==name);
    assert.ok(found, `missing tool ${name}`);
    return found;
};
const click_ref = tool('scraping_browser_click_ref');
const hover_ref = tool('scraping_browser_hover_ref');

test('hover_ref and click_ref force are declared tool parameters', ()=>{
    assert.deepEqual(click_ref.parameters.parse({ref: '1', element: 'x'}),
        {ref: '1', element: 'x'});
    assert.equal(click_ref.parameters.parse({ref: '1', element: 'x',
        force: true}).force, true);
    assert.throws(()=>click_ref.parameters.parse({ref: '1', element: 'x',
        force: 'yes'}));
    assert.deepEqual(hover_ref.parameters.parse({ref: '1', element: 'x'}),
        {ref: '1', element: 'x'});
    assert.throws(()=>hover_ref.parameters.parse({element: 'x'}));
});

const refs_from = snapshot=>{
    assert.ok(snapshot.dom_snapshot, 'fixture must emit DOM references');
    return new Map(snapshot.dom_snapshot.split('\n').map(line=>{
        const match = line.match(/^\[([^\]]+)\] \S+ "([^"]+)"$/);
        assert.ok(match, `Unexpected fixture snapshot line: ${line}`);
        return [match[2], match[1]];
    }));
};
const have_browser = existsSync(chromium.executablePath());

test('hover_ref and click_ref force act on a real page', {
    skip: !have_browser && !process.env.CI
        ? 'no Chromium available; run npx playwright install chromium' : false,
    timeout: 120000,
}, async t=>{
    assert.ok(have_browser, 'Chromium is required in CI; run '
        +'npx playwright install --with-deps chromium');
    const profile = await mkdtemp(path.join(tmpdir(), 'bd-hover-test-'));
    let host, session;
    t.after(async()=>{
        try {
            await session?.close();
            await host?.close();
        } finally { await rm(profile, {recursive: true, force: true}); }
    });
    host = await chromium.launchPersistentContext(profile, {
        headless: true,
        args: ['--remote-debugging-port=0'],
    });
    const port = await read_cdp_port(profile);
    session = new Browser_session({cdp_endpoint: `http://127.0.0.1:${port}`});
    const page = await session.get_page();
    await page.setViewportSize({width: 1100, height: 800});

    // The tools open their own remote session. Answer its credential
    // lookups without a network call and resolve refs on the local page.
    const fake_api = axios.interceptors.request.use(config=>({...config,
        adapter: async c=>({status: 200, statusText: 'OK', headers: {},
            config: c, data: c.url.includes('/zone/passwords')
                ? {passwords: ['test']} : {customer: 'test'}})}));
    t.after(()=>axios.interceptors.request.eject(fake_api));
    const ref_locator = Browser_session.prototype.ref_locator;
    mock.method(Browser_session.prototype, 'ref_locator',
        args=>ref_locator.call(session, args));
    // tools refuse to run before a navigate: open theirs on the local page
    mock.method(Browser_session.prototype, 'get_page', async()=>page);
    mock.method(Browser_session.prototype, 'has_page', ()=>true);
    mock.method(Browser_session.prototype, 'clear_requests', async()=>{});
    await tool('scraping_browser_navigate').execute({url: 'about:blank'});
    t.after(()=>mock.restoreAll());

    const setup = async html=>{
        await page.goto('data:text/html,'+encodeURIComponent(html));
        await page.evaluate(()=>{
            window.clicked = [];
            document.addEventListener('click', e=>{
                window.clicked.push(e.target.id);
            });
        });
    };
    const refs = async()=>refs_from(
        await session.capture_snapshot({filtered: true}));
    const clicked = ()=>page.evaluate(()=>window.clicked);

    await t.test('hover reveals content shown only on :hover', async()=>{
        await setup('<style>#items{display:none}'
            +'#menu:hover #items{display:block}</style>'
            +'<div id="menu"><button id="account">Account</button>'
            +'<div id="items"><button id="settings">Settings</button></div>'
            +'</div>');
        const before = await refs();
        assert.equal(before.has('Settings'), false);
        const result = await hover_ref.execute({ref: before.get('Account'),
            element: 'Account'});
        assert.match(result, /Successfully hovered over element: Account/);
        const after = await refs();
        assert.ok(after.has('Settings'), 'hover must reveal the menu item');
        await click_ref.execute({ref: after.get('Settings'),
            element: 'Settings'});
        assert.deepEqual(await clicked(), ['settings']);
    });

    await t.test('hover fires mouseenter handlers', async()=>{
        await setup('<span id="badge" role="button" tabindex="0" '
            +'onmouseenter="this.textContent=\'Badge open\'">Badge</span>');
        const before = await refs();
        await hover_ref.execute({ref: before.get('Badge'), element: 'Badge'});
        assert.equal(await page.locator('#badge').textContent(),
            'Badge open');
    });

    await t.test('force clicks an element that fails the enabled check',
    async()=>{
        await setup('<button id="custom" aria-disabled="true">Custom</button>');
        const ref = (await refs()).get('Custom');
        await assert.rejects(()=>click_ref.execute({ref, element: 'Custom'}),
            /not enabled/);
        assert.deepEqual(await clicked(), []);
        await click_ref.execute({ref, element: 'Custom', force: true});
        assert.deepEqual(await clicked(), ['custom']);
    });

    await t.test('force does not reach an element under a cover',
    async()=>{
        await setup('<button id="target">Target</button>'
            +'<div id="cover" style="position:fixed;inset:0"></div>');
        const ref = (await refs()).get('Target');
        await assert.rejects(()=>click_ref.execute({ref, element: 'Target'}),
            /intercepts pointer events/);
        await click_ref.execute({ref, element: 'Target', force: true});
        assert.deepEqual(await clicked(), ['cover']);
    });
});

// Through server.js and SDK v2 with a 2026 client: text results and the
// screenshot image block. A local Chromium stands in for the Browser API.
test('browser tools answer through the server, screenshot is an image', {
    skip: !have_browser && !process.env.CI
        ? 'no Chromium available; run npx playwright install chromium' : false,
    timeout: 60000,
}, async t=>{
    const profile = await mkdtemp(path.join(tmpdir(), 'bd-server-browser-'));
    const stub = await start_stub_server();
    const host = await chromium.launchPersistentContext(profile,
        {headless: true, args: ['--remote-debugging-port=0']});
    t.after(async()=>{
        await host.close();
        close_stub_server(stub);
        await rm(profile, {recursive: true, force: true});
    });
    const port = await read_cdp_port(profile);
    const stub_url = `http://127.0.0.1:${stub.address().port}`;
    const env = {...process.env, API_TOKEN: 'browser-test-token',
        __BRD_TEST_STUB_URL: stub_url,
        __BRD_TEST_CDP_URL: `http://127.0.0.1:${port}`};
    const client = new Client({name: 'browser-test', version: '0'},
        {versionNegotiation: {mode: {pin: '2026-07-28'}}});
    t.after(()=>client.close());
    await client.connect(new StdioClientTransport({cwd: repo_root, env,
        command: process.execPath,
        args: ['--import', './test/helpers/redirect-api.mjs', 'server.js']}));
    const call = (name, args = {})=>client.callTool({name, arguments: args});
    const text = res=>{
        assert.ok(!res.isError, res.content[0].text);
        return res.content[0].text;
    };
    assert.match(text(await call('scraping_browser_navigate',
        {url: stub_url+'/browser-page'})), /Stub page/);
    assert.match(text(await call('scraping_browser_snapshot')),
        /Stub button/);
    const shot = (await call('scraping_browser_screenshot')).content[0];
    assert.equal(shot.type, 'image');
    assert.equal(shot.mimeType, 'image/png');
    assert.equal(Buffer.from(shot.data, 'base64').subarray(1, 4)
        .toString(), 'PNG');

    await t.test('fill_form selects a radio by ref and rejects invalid values',
    async()=>{
        const page = host.pages()[0];
        await page.setContent('<form>'
            +'<input type="radio" name="size" value="small" checked>'
            +'<label><input type="radio" name="size" value="large">'
            +'Large</label>'
            +'<label><input type="checkbox" name="topping" value="mushroom">'
            +'Mushroom</label></form>');
        const snapshot = text(await call('scraping_browser_snapshot',
            {filtered: true}));
        const size = {name: 'Size', type: 'radio',
            ref: snapshot.match(/\[([^\]]+)\] radio "Large"/)[1]};
        const topping = {name: 'Topping', type: 'checkbox',
            ref: snapshot.match(/\[([^\]]+)\] checkbox "Mushroom"/)[1]};
        const fill = (...fields)=>call('scraping_browser_fill_form', {fields});
        const order = ()=>page.evaluate(()=>Object.fromEntries(
            new FormData(document.forms[0])));

        text(await fill({...size, value: ' FALSE '}));
        assert.deepEqual(await order(), {size: 'small'});
        text(await fill({...size, value: 'Large'},
            {...topping, value: 'true'}));
        assert.deepEqual(await order(), {size: 'large', topping: 'mushroom'});

        const blank = await fill({...size, value: ' '});
        assert.equal(blank.isError, true);
        assert.match(blank.content[0].text, /radio.*"true"/i);
        const invalid = await fill({...topping, value: 'mushroom'});
        assert.equal(invalid.isError, true);
        assert.match(invalid.content[0].text, /checkbox.*"true".*"false"/i);
        assert.deepEqual(await order(), {size: 'large', topping: 'mushroom'});
        text(await fill({...size, value: 'true'},
            {...topping, value: 'false'}));
        assert.deepEqual(await order(), {size: 'large'});
    });
});
