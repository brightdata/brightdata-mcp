'use strict'; /*jslint node:true es9:true*/
import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import axios from 'axios';
import {Browser_session} from '../src/browser/browser_session.js';
import {tools, sweep_browsers} from '../src/browser/browser_tools.js';

const tool = name=>tools.find(t=>t.name==name);
const navigate = args=>tool('scraping_browser_navigate')
    .execute(tool('scraping_browser_navigate').parameters.parse(args));
const get_text = (args = {})=>tool('scraping_browser_get_text')
    .execute(tool('scraping_browser_get_text').parameters.parse(args));

// a fake page per Browser_session: no Chromium, no Browser API
const opened = [];
const closed = [];
let goto_gate;
const fake_api = axios.interceptors.request.use(config=>({...config,
    adapter: async c=>({status: 200, statusText: 'OK', headers: {},
        config: c, data: c.url.includes('/zone/passwords')
            ? {passwords: ['test']} : {customer: 'test'}})}));
mock.method(Browser_session.prototype, 'get_page', function(){
    if (!this.fake)
    {
        opened.push(this);
        let url = 'about:blank';
        this.fake = {goto: async u=>{ await goto_gate; url = u; },
            title: async()=>'T', url: ()=>url,
            $eval: async()=>`text of ${url}`};
    }
    return this.fake;
});
mock.method(Browser_session.prototype, 'clear_requests', async()=>{});
mock.method(Browser_session.prototype, 'has_page', function(){
    return !!this.fake;
});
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

const MIN = 60*1000;

test('an idle browser closes at 4 min; the next call is told', async()=>{
    await navigate({url: 'https://e.example/', session: 'idle'});
    const first = opened.at(-1);
    sweep_browsers(Date.now()+3*MIN);
    assert.ok(!closed.includes(first));
    sweep_browsers(Date.now()+4*MIN);
    assert.ok(closed.includes(first));
    for (let i=0; i<2; i++)
    {
        await assert.rejects(get_text({session: 'idle'}),
            {reason: 'browser_reset',
                message: /closed after 4 minutes without use$/});
    }
    const res = await navigate({url: 'https://e.example/', session: 'idle'});
    assert.match(res, new RegExp('^Note: the earlier browser of this '
        +'session closed after 4 minutes without use; this is a new '
        +'browser\\.\\nSuccessfully navigated'));
    assert.equal(await get_text({session: 'idle'}),
        'text of https://e.example/');
    assert.doesNotMatch(await navigate({url: 'https://e.example/',
        session: 'idle'}), /^Note/);
});

test('a busy browser survives expiry and a competing country change', async()=>{
    await navigate({url: 'https://f.example/', session: 'old'});
    const first = opened.at(-1);
    let open_gate;
    goto_gate = new Promise(resolve=>{ open_gate = resolve; });
    const running = navigate({url: 'https://g.example/', session: 'old'});
    sweep_browsers(Date.now()+58*MIN);
    assert.ok(!closed.includes(first));
    const change = assert.rejects(navigate({url: 'https://g.example/',
        session: 'old', country: 'GB'}), /session is busy/);
    open_gate();
    goto_gate = undefined;
    await Promise.all([running, change]);
    assert.ok(!closed.includes(first));
    sweep_browsers(Date.now()+58*MIN);
    assert.ok(closed.includes(first));
    assert.match(await navigate({url: 'https://f.example/', session: 'old'}),
        /^Note: .* closed after 58 minutes; this is a new browser/);
});

test('the 51st session name of an API key is refused', async()=>{
    sweep_browsers(Date.now()+60*MIN);
    for (let i=0; i<50; i++)
        await navigate({url: 'https://h.example/', session: `n${i}`});
    await assert.rejects(navigate({url: 'https://h.example/', session: 'n50'}),
        {reason: 'browser_limit',
            message: /^this API key has 50 browsers open; /});
    await navigate({url: 'https://i.example/', session: 'n0', country: 'DE'});
    assert.equal(await get_text({session: 'n0'}), 'text of https://i.example/');
    sweep_browsers(Date.now()+60*MIN);
    await navigate({url: 'https://h.example/', session: 'n50'});
});

test('overlapping calls on one name leave the first browser usable', async()=>{
    const before = opened.length;
    const first = navigate({url: 'https://o.example/', session: 'overlap'});
    await assert.rejects(get_text({session: 'overlap'}), /session is busy/);
    await first;
    assert.equal(await get_text({session: 'overlap'}),
        'text of https://o.example/');
    assert.equal(opened.length, before+1);
});

test('concurrent first calls reserve capacity before setup', async()=>{
    sweep_browsers(Date.now()+60*MIN);
    const results = await Promise.allSettled(Array.from({length: 51},
        (_, i)=>navigate({url: 'https://p.example/',
            session: 'parallel'+i})));
    assert.equal(results.filter(r=>r.status=='fulfilled').length, 50);
    assert.equal(results[50].reason.reason, 'browser_limit');
});

test('a tool before navigate fails, it does not open a blank browser',
    async()=>{
        const before = opened.length;
        await assert.rejects(get_text({session: 'never_navigated'}),
            {reason: 'browser_reset',
                message: /no page was opened/});
        assert.equal(opened.length, before);
    });
