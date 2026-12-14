'use strict'; /*jslint node:true es9:true*/
import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import axios from 'axios';
import {Browser_session} from '../src/browser/browser_session.js';
import {tools} from '../src/browser/browser_tools.js';

const tool = name=>tools.find(t=>t.name==name);
const navigate = args=>tool('scraping_browser_navigate')
    .execute(tool('scraping_browser_navigate').parameters.parse(args));
const get_text = (args = {})=>tool('scraping_browser_get_text')
    .execute(tool('scraping_browser_get_text').parameters.parse(args));

// a fake page per Browser_session: no Chromium, no Browser API
const opened = [];
const closed = [];
const fake_api = axios.interceptors.request.use(config=>({...config,
    adapter: async c=>({status: 200, statusText: 'OK', headers: {},
        config: c, data: c.url.includes('/zone/passwords')
            ? {passwords: ['test']} : {customer: 'test'}})}));
mock.method(Browser_session.prototype, 'get_page', function(){
    if (!this.fake)
    {
        opened.push(this);
        let url = 'about:blank';
        this.fake = {goto: async u=>{ url = u; }, title: async()=>'T',
            url: ()=>url, $eval: async()=>`text of ${url}`};
    }
    return this.fake;
});
mock.method(Browser_session.prototype, 'clear_requests', async()=>{});
mock.method(Browser_session.prototype, 'close', async function(){
    closed.push(this);
});
test.after(()=>{
    axios.interceptors.request.eject(fake_api);
    mock.restoreAll();
});

test('every browser tool takes an optional session name', ()=>{
    for (const t of tools)
    {
        assert.equal(t.parameters.shape.session.safeParse(undefined).success,
            true, t.name);
        assert.equal(t.parameters.shape.session.safeParse('a b').success,
            false, t.name);
    }
});

test('two session names give two separate browsers', async()=>{
    await navigate({url: 'https://a.example/', session: 'a'});
    await navigate({url: 'https://b.example/', session: 'b'});
    assert.equal(await get_text({session: 'a'}), 'text of https://a.example/');
    assert.equal(await get_text({session: 'b'}), 'text of https://b.example/');
    await navigate({url: 'https://c.example/'});
    assert.equal(await get_text(), 'text of https://c.example/');
    assert.equal(await get_text({session: 'a'}), 'text of https://a.example/');
});

test('a new country closes the old browser of that session', async()=>{
    await navigate({url: 'https://d.example/', session: 'geo'});
    const first = opened.at(-1);
    await navigate({url: 'https://d.example/', session: 'geo', country: 'GB'});
    assert.ok(closed.includes(first));
    assert.notEqual(opened.at(-1), first);
    await get_text({session: 'geo'});
    assert.equal(closed.filter(s=>s==opened.at(-1)).length, 0);
});
