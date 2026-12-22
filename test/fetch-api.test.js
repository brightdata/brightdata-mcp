'use strict'; /*jslint node:true es9:true*/
import test from 'node:test';
import assert from 'node:assert/strict';
import {to_page, to_items, max_chars, FETCH_RULES,
    ascii_url, fair_shares, fetch_formats, output_fields, SNAPSHOT_RULES}
    from '../src/fetch/fetch_api.js';
import {api_error} from '../src/errors.js';

const long_md = '# Title\n\n'+'Some text. '.repeat(20);
const record = (extra = {})=>({url: 'https://a.example/',
    input: {url: 'https://a.example/'}, final_url: 'https://a.example/',
    page_title: 'A', markdown: long_md, html2text: 'Title Some text',
    page_html: '<html></html>', ld_json: [], ...extra});

test('to_page returns markdown by default', ()=>{
    assert.deepEqual(to_page(record()), {url: 'https://a.example/',
        title: 'A', format: 'markdown', content: long_md});
});

test('to_page returns the requested format', ()=>{
    const page = to_page(record({ld_json: [{'@type': 'Product'}]}),
        'ld_json');
    assert.equal(page.format, 'ld_json');
    assert.equal(page.content, '[{"@type":"Product"}]');
});

test('to_page drops final_url', ()=>{
    const page = to_page(record({final_url: 'https://b.example/'}));
    assert.equal('final_url' in page, false);
});

test('to_page falls back to plain text when markdown is nearly empty', ()=>{
    const text = 'THE DASHBOARD NEEDS JAVASCRIPT. '.repeat(5);
    const page = to_page(record({markdown: 'Opens in a new tab',
        html2text: text}));
    assert.equal(page.format, 'text');
    assert.equal(page.content, text);
    assert.match(page.note, /markdown was nearly empty/);
});

test('to_page adds a note on a short page', ()=>{
    const page = to_page(record({markdown: 'Hello', html2text: 'Hello'}));
    assert.equal(page.content, 'Hello');
    assert.match(page.note, /^Note: only 5 characters/);
});

test('to_page maps API error codes', ()=>{
    const err = (error_code, error)=>to_page(record({error_code, error,
        markdown: null})).error;
    assert.equal(err('dead_page', 'dead page (404)'), 'Page not found: '
        +'https://a.example/ does not exist (404). Check the URL; retrying '
        +'won\'t help. Details: dead page (404)');
    assert.match(err('proxy', 'Access denied'),
        /^Fetch failed: .* Details: Access denied$/);
    assert.match(err('bad_cmd_arg'), /^URL not allowed: /);
    assert.match(err('proxy_config', 'Crawler error: tunneling socket could '
        +'not be established, statusCode=403'),
        /^Domain blocked: .* blocked on the Bright Data platform\. Retrying/);
    assert.match(err('bucket_rate_limit'),
        /^Site rate limited: a.example is/);
    assert.equal(err('weird', 'raw text'), 'Fetch failed: https://a.example/ '
        +'could not be fetched. Read the details. Retry once. Details: raw '
        +'text');
});

test('to_page names the country when a country request fails', ()=>{
    const err = (country, error_code, error)=>to_page(record({error_code,
        error, markdown: null, input: {url: 'https://a.example/',
        country}})).error;
    assert.match(err('zz', 'bad_cmd_arg', 'Crawler error: country '
        +'validation error: country code does not belong to a country'),
        /^Country not supported: .* country "zz"/);
    assert.match(err('aq', 'proxy', 'Crawler error: Navigation failed for '
        +'https://a.example/: Unexpected Status 502 (no_peer)'),
        /^Country not available: No proxy IPs .* "aq"/);
    assert.match(err('kp', 'proxy_config', 'Crawler error: tunneling socket '
        +'could not be established, statusCode=403'),
        /^Country not available: Fetching from "kp" is not allowed/);
    assert.match(err('de', 'proxy', 'Access denied'), /^Fetch failed: /);
    assert.match(err('de', 'bad_cmd_arg', 'Local host'), /^URL not allowed: /);
    assert.match(err(undefined, 'proxy', '502 (no_peer)'), /^Fetch failed: /);
});

test('to_page flags empty and binary pages', ()=>{
    const err = extra=>to_page(record(extra)).error;
    assert.match(err({markdown: '', html2text: ' '}), /^Empty page: /);
    assert.match(err({markdown: '%PDF-1.4 '+'x'.repeat(200)}),
        /^Not a web page: /);
});

test('FETCH_RULES name the URL, the rest falls to the defaults', ()=>{
    const url = 'https://a.example/';
    const err = (status, extra = {})=>api_error({isAxiosError: true,
        response: status && {status, data: 'bad'}, ...extra},
        FETCH_RULES, {url});
    assert.match(err(0, {code: 'ERR_CANCELED'}),
        /^Page timed out: https:\/\/a.example\/ did not load within 45 s/);
    assert.equal(err(400), 'URL rejected: Bright Data rejected the request '
        +'for https://a.example/. Read the details. Check the URL and retry. '
        +'Details: bad');
    assert.match(err(401), /^Sign-in failed: /);
    assert.match(api_error({isAxiosError: true, response: {status: 400,
        data: 'Customer is not active'}}, FETCH_RULES, {url}),
        /^Account not active: .* Don't retry\. Details: Customer is not /);
    assert.match(err(502), /^Service unavailable: .* Details: bad$/);
});

test('to_page returns another format when the one asked for is missing',
    ()=>{
        const page = to_page(record(), 'ld_json');
        assert.equal(page.format, 'markdown');
        assert.equal(page.content, long_md);
        assert.equal(page.note,
            'ld_json is not available on this page; returned markdown');
        const html = to_page(record({page_html: '', markdown: ''}), 'html');
        assert.equal(html.format, 'text');
        assert.match(html.note, /^html is not available/);
    });

test('to_items keeps input order and matches records by input.url', ()=>{
    const a = record(), b = record({url: 'https://b.example/',
        input: {url: 'https://b.example/'}, final_url: 'https://c.example/'});
    const items = to_items(['https://b.example/', 'https://a.example/',
        'https://b.example/', 'https://x.example/'], [a, b]);
    assert.deepEqual(items.map(i=>i.url), ['https://b.example/',
        'https://a.example/', 'https://b.example/', 'https://x.example/']);
    assert.equal(items[1].content, long_md);
    assert.match(items[3].error, /^No data: /);
});

// what the API returns for custom_output_fields: it keeps error fields
const only = (rec, format)=>Object.fromEntries(Object.entries(rec)
    .filter(([k])=>[...output_fields(format).split('|'), 'error',
        'error_code'].includes(k)));

test('output_fields asks for the format, its fallbacks and the ids', ()=>{
    assert.equal(output_fields('markdown'),
        'url|final_url|page_title|input|markdown|html2text');
    assert.equal(output_fields('html'),
        'url|final_url|page_title|input|page_html|markdown|html2text');
});

test('to_page gives the same page from only the output_fields', ()=>{
    const cases = [record(), record({ld_json: ''}), record({markdown: 'x'}),
        record({page_html: '', markdown: ''}), record({ld_json: {a: 1}})];
    for (const format of Object.keys(fetch_formats))
    {
        for (const rec of cases)
            assert.deepEqual(to_page(only(rec, format), format),
                to_page(rec, format), format);
    }
});

test('a response over the size limit names the page or the snapshot',
    ()=>{
        const e = Object.assign(new Error('maxContentLength size of 1 '
            +'exceeded'), {isAxiosError: true});
        assert.equal(api_error(e, FETCH_RULES, {url: 'https://a.example/',
            format: 'html'}), 'Page too large: https://a.example/ is over '
            +'20 MB in html. Use format markdown or text.');
        assert.equal(api_error(e, SNAPSHOT_RULES, {url: 'https://a.example/',
            snapshot_id: 'sd_1'}), 'Pages too large: Snapshot sd_1 is over '
            +'30 MB. Call web_fetch with https://a.example/ and no '
            +'snapshot_id to fetch the page alone.');
    });

test('to_items matches an error record without url by input', ()=>{
    const failed = {input: {url: 'https://a.example/'}, error_code: 'proxy',
        error: 'Crawler error: Navigation failed'};
    const [item] = to_items(['https://a.example/'],
        [only(failed, 'markdown')]);
    assert.doesNotMatch(item.error, /^No data: /);
});

test('to_items maps cancelled pages to timeouts', ()=>{
    const rec = (url, error_code)=>({url, input: {url}, error_code,
        error: 'Crawl aborted on job cancel'});
    const [aborted, uncrawled] = to_items(['https://a.example/',
        'https://b.example/'], [rec('https://a.example/', 'aborted_page'),
        rec('https://b.example/', 'uncrawled_page')]);
    assert.match(aborted.error, /^Page timed out: .* within 35 s\./);
    assert.match(uncrawled.error, /was not reached within 35 s/);
});

test('to_page cuts very large pages', ()=>{
    const page = to_page(record({markdown: 'x'.repeat(max_chars+50)}));
    assert.equal(page.content.length, max_chars);
    assert.equal(page.note, 'Cut at 40,000 of 40,050 characters (100%)');
    assert.equal('next' in page, false);
    assert.equal('note' in to_page(record()), false);
});

const line = 'word '.repeat(19)+'\n';
const big_md = line.repeat(1500);
const snap = {snapshot_id: 'sd_x'};

const read_all = (rec, format)=>{
    let text = '', next = {...snap, start: 0}, page;
    while (next)
    {
        page = to_page(rec, format, next);
        text += page.content;
        next = page.next;
    }
    return {text, last: page};
};

test('to_page cuts on a newline and says how to read on', ()=>{
    const page = to_page(record({markdown: big_md}), 'markdown', snap);
    assert.equal(page.content, line.repeat(416));
    assert.deepEqual(page.next, {snapshot_id: 'sd_x', start: 39936});
    assert.equal(page.note, 'Cut at 39,936 of 144,000 characters (28%). '
        +'To read the rest at no extra cost, call web_fetch with '
        +'snapshot_id "sd_x" and start 39936');
});

test('to_page chunks join back into the whole page', ()=>{
    const {text, last} = read_all(record({markdown: big_md}));
    assert.equal(text, big_md);
    assert.equal(last.note, 'Showing 119,808-144,000 of 144,000 characters');
});

test('to_page cuts at 40k when there is no newline', ()=>{
    const ld = [{'@type': 'Thing', name: 'n'.repeat(90000)}];
    const page = to_page(record({ld_json: ld}), 'ld_json', snap);
    assert.equal(page.content.length, max_chars);
    assert.equal(read_all(record({ld_json: ld}), 'ld_json').text,
        JSON.stringify(ld));
});

test('to_page short last chunk keeps format and gets no short note', ()=>{
    const page = to_page(record({markdown: 'x'.repeat(max_chars+50)}),
        'markdown', {...snap, start: max_chars});
    assert.equal(page.format, 'markdown');
    assert.equal(page.content, 'x'.repeat(50));
    assert.equal(page.note, 'Showing 40,000-40,050 of 40,050 characters');
});

test('to_page rejects a start past the end', ()=>{
    const page = to_page(record(), 'markdown', {...snap, start: 999});
    assert.match(page.error, /^Start out of range: start 999 is past/);
});

test('an unknown domain is "Site not found"', ()=>{
    const url = 'https://nope.example/';
    assert.match(to_page({url, input: {url}, error_code: 'proxy',
        error: 'Could not resolve host nope.example'}).error,
        /^Site not found: nope.example doesn't resolve\. /);
});

test('ascii_url turns only a Unicode host into punycode', ()=>{
    assert.equal(ascii_url('https://münchen.de/a?q=ü'),
        'https://xn--mnchen-3ya.de/a?q=ü');
    for (const url of ['https://Example.com', 'https://a.example/ü path',
        'not a url'])
    {
        assert.equal(ascii_url(url), url);
    }
});

test('to_items matches a punycode record back to the Unicode URL', ()=>{
    const idn = 'https://münchen.de/';
    const [item] = to_items([idn], [record({url: 'https://xn--mnchen-3ya.de/',
        input: {url: 'https://xn--mnchen-3ya.de/'}})]);
    assert.equal(item.url, idn);
    assert.equal(item.content, long_md);
});

test('a garbled page is text with a note, not a binary file', ()=>{
    const text = 'Price 1,200 yen '+'�'.repeat(40)+' more text '
        .repeat(10);
    const page = to_page(record({markdown: text}));
    assert.equal(page.error, undefined);
    assert.equal(page.content, text);
    assert.match(page.note, /^40 characters could not be decoded: the site/);
    assert.equal('note' in to_page(record({markdown: long_md+'�'})),
        false);
});

test('fair_shares gives short pages all they need, the rest an equal share',
    ()=>{
    assert.deepEqual(fair_shares([2000, 5000, 30000, 60000, 100000]),
        [2000, 5000, 11000, 11000, 11000]);
    assert.deepEqual(fair_shares([1000, 2000]), [1000, 2000]);
    assert.deepEqual(fair_shares([0, 90000]), [0, 40000]);
});

const page_of = (n, len)=>record({url: `https://p${n}.example/`,
    input: {url: `https://p${n}.example/`}, markdown: 'y'.repeat(len)});

test('to_items caps the whole batch at 40k, shared fairly', ()=>{
    const lens = [2000, 5000, 30000, 60000, 100000];
    const urls = lens.map((_len, n)=>`https://p${n}.example/`);
    const items = to_items(urls, lens.map((len, n)=>page_of(n, len)),
        'markdown', 'sd_batch');
    assert.deepEqual(items.map(i=>i.content.length),
        [2000, 5000, 11000, 11000, 11000]);
    assert.equal('next' in items[1], false);
    assert.deepEqual(items[4].next, {snapshot_id: 'sd_batch', start: 11000});
    assert.match(items[4].note, /^Cut at 11,000 of 100,000 characters/);
});

test('to_items: a failed page takes none of the 40k', ()=>{
    const bad = record({url: 'https://bad.example/',
        input: {url: 'https://bad.example/'}, error_code: 'dead_page',
        markdown: null});
    const [err, ok] = to_items(['https://bad.example/', 'https://p1.example/'],
        [bad, page_of(1, 90000)], 'markdown', 'sd_batch');
    assert.match(err.error, /^Page not found/);
    assert.equal(ok.content.length, max_chars);
});

test('fair_shares edges: empty, exact fit, odd split', ()=>{
    assert.deepEqual(fair_shares([]), []);
    assert.deepEqual(fair_shares([40000]), [40000]);
    assert.deepEqual(fair_shares([20000, 20000, 1]), [19999, 19999, 1]);
});

test('to_page pages through the text fallback the same way', ()=>{
    const rec = record({markdown: '', html2text: big_md});
    const first = to_page(rec, 'markdown', snap);
    assert.equal(first.format, 'text');
    assert.match(first.note, /^markdown is not available.*\. Cut at 39,936/);
    const {text} = read_all(rec, 'markdown');
    assert.equal(text, big_md);
});
