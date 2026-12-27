'use strict'; /*jslint node:true es9:true*/
import {UserError, api_error, describe, domain_blocked, read_error,
    read_record} from '../errors.js';

export const fetch_dataset_id = 'gd_m6gjtfmeh43we6cqc';
export const fetch_formats = {markdown: 'markdown', text: 'html2text',
    html: 'page_html', ld_json: 'ld_json'};
const fallback_formats = ['markdown', 'text'];
// input is the only url of an error record, to_items matches by it
const base_fields = ['url', 'final_url', 'page_title', 'input'];
// the other formats can be large (page_html is often most of the record)
export const output_fields = format=>[...new Set([...base_fields,
    ...[format, ...fallback_formats].map(f=>fetch_formats[f])])].join('|');
const short_len = 100;
export const max_chars = 40000;
export const batch_cancel_s = 35;
// a response is held 4-6 times while it is parsed; a batch has up to 5 pages
export const max_page_bytes = 20*1024*1024;
export const max_snapshot_bytes = 30*1024*1024;
const mb = bytes=>`${bytes/1024/1024} MB`;

const field_text = (record, format)=>{
    const value = record[fetch_formats[format]];
    if (value==null || Array.isArray(value) && !value.length)
        return '';
    return typeof value=='string' ? value : JSON.stringify(value);
};

const host_re = /^(\w+:\/\/)([^/?#]+)/;

export const ascii_url = url=>{
    const host = url.match(host_re)?.[2];
    if (!host || /^[ -~]*$/.test(host))
        return url;
    try { return url.replace(host_re, `$1${new URL(url).host}`); }
    catch(e){ return url; }
};

export const with_url = (record, url)=>({...record,
    input: {...record.input, url}});

const garbled_note = content=>{
    const count = content.split('\ufffd').length-1;
    return count/content.length>0.02 ? `${count} characters could not be `
        +'decoded: the site\'s character encoding was misread, so non-Latin '
        +'text is garbled' : null;
};

const is_binary = text=>{
    if (text.startsWith('%PDF'))
        return true;
    const sample = text.slice(0, 2000);
    const bad = [...sample].filter(c=>c<'\t' || c>'\r' && c<' ').length;
    return sample.length>0 && bad/sample.length>0.1;
};

export const FETCH_RULES = [
    {kind: 'timeout', title: 'Page timed out',
        what: '{url} did not load within 45 s',
        todo: 'The page is likely blocked or very slow.'},
    {status: 400, title: 'URL rejected',
        what: 'Bright Data rejected the request for {url}',
        todo: 'Read the details. Check the URL and retry.'},
    {kind: 'too_large', title: 'Page too large',
        what: `{url} is over ${mb(max_page_bytes)} in {format}`,
        todo: 'Use format markdown or text.', no_details: true},
];

export const site_not_found = {details: /could not resolve host/i,
    title: 'Site not found', what: '{host} doesn\'t resolve',
    todo: 'Check the URL spelling; retrying won\'t help.'};

// checked before PAGE_RULES only when the request set a country
const COUNTRY_RULES = [
    {page: 'bad_cmd_arg', details: /country/i, title: 'Country not supported',
        what: 'Bright Data does not accept country "{country}"',
        todo: 'Use a 2-letter ISO code such as us, de, jp, or omit country.'},
    {page: 'proxy', details: /no_peer/, title: 'Country not available',
        what: 'No proxy IPs are available in "{country}"',
        todo: 'Use another country or omit country.'},
    {page: 'proxy_config', title: 'Country not available',
        what: 'Fetching from "{country}" is not allowed',
        todo: 'Use another country or omit country.'},
];

const PAGE_RULES = [
    site_not_found,
    domain_blocked,
    {page: 'dead_page', title: 'Page not found',
        what: '{url} does not exist (404)',
        todo: 'Check the URL; retrying won\'t help.'},
    {page: 'proxy', title: 'Fetch failed', what: '{url} could not be fetched',
        todo: 'The site blocked the request or the page was empty. Retry '
            +'once; if it fails again, use another source.'},
    {page: 'bad_cmd_arg', title: 'URL not allowed',
        what: '{url} is an IP address or a local host',
        todo: 'Use a public domain name.'},
    {page: 'aborted_page', title: 'Page timed out',
        what: `{url} did not load within ${batch_cancel_s} s`,
        todo: 'The page is likely blocked or very slow.'},
    {page: 'uncrawled_page', title: 'Page timed out',
        what: `{url} was not reached within ${batch_cancel_s} s`,
        todo: 'Retry it in a smaller batch.'},
    {page: /^(bucket|global)_rate_limit$/, title: 'Site rate limited',
        what: '{host} is limiting requests',
        todo: 'Wait about a minute before fetching this site again.'},
    {page: 'empty_page', title: 'Empty page', what: '{url} returned no text',
        todo: 'It probably needs JavaScript or blocked the request.'},
    {page: 'binary', title: 'Not a web page',
        what: '{url} is a PDF or binary file',
        todo: 'This tool reads web pages only.'},
    {page: 'no_data', title: 'No data', what: '{url} returned nothing',
        todo: 'Retry once.'},
    {kind: 'page', title: 'Fetch failed', what: '{url} could not be fetched',
        todo: 'Read the details. Retry once.'},
];

const BATCH_RULES = [
    {reason: 'batch_failed', title: 'Batch failed',
        what: 'The batch job failed on Bright Data\'s side',
        todo: 'Retry once.'},
    {reason: 'batch_timeout', title: 'Batch timed out',
        what: `No page finished within ${batch_cancel_s} s`,
        todo: 'The pages are likely blocked or very slow. Retry with fewer '
            +'URLs.'},
    {status: 400, title: 'Batch rejected',
        what: 'Bright Data rejected the batch',
        todo: 'Read the details. Check the URLs and retry.'},
    {reason: 'too_large', title: 'Pages too large',
        what: `The pages are over ${mb(max_snapshot_bytes)} together in `
            +'{format}',
        todo: 'Use format markdown; if it still fails, fetch them one at a '
            +'time with web_fetch.', no_details: true},
    {reason: 'too_large_markdown', title: 'Pages too large',
        what: `The pages are over ${mb(max_snapshot_bytes)} together`,
        todo: 'Fetch them one at a time with web_fetch.', no_details: true},
];

const batch_error = (reason, details)=>new UserError(describe({kind: 'other',
    reason, details}, BATCH_RULES));

export const SNAPSHOT_RULES = [
    {reason: /^(snapshot_not_found|collection_failed|canceled)$/,
        title: 'Snapshot not found',
        what: 'Snapshot {snapshot_id} is gone or unreadable',
        todo: 'Call web_fetch with {url} and no snapshot_id to '
            +'fetch the page again.'},
    {reason: 'running', title: 'Snapshot not ready',
        what: 'Snapshot {snapshot_id} is still being written',
        todo: 'Retry in a few seconds.'},
    {kind: 'too_large', title: 'Pages too large',
        what: `Snapshot {snapshot_id} is over ${mb(max_snapshot_bytes)}`,
        todo: 'Call web_fetch with {url} and no snapshot_id to fetch the '
            +'page alone.', no_details: true},
];

export const snapshot_id_of = headers=>/filename="?(sd_\w+)\.json/
    .exec(headers?.['content-disposition']||'')?.[1];

export const page_error = (page, url, details)=>
    describe({kind: 'page', page, details}, PAGE_RULES, {url});

const short_note = len=>`Note: only ${len} characters of text. If you `
    +'expected more, the page needs JavaScript.';

const chunk_end = (content, start, max)=>{
    const end = start+max;
    if (end>=content.length)
        return content.length;
    const nl = content.lastIndexOf('\n', end-1);
    return nl+1>start+max*0.8 ? nl+1 : end;
};

// max-min fair: short pages keep all their text, the rest share what's left
export const fair_shares = (lens, budget = max_chars)=>{
    const shares = lens.map(()=>0);
    let left = budget, open = lens.map((_len, i)=>i);
    while (open.length)
    {
        const share = Math.floor(left/open.length);
        const small = open.filter(i=>lens[i]<=share);
        if (!small.length)
        {
            open.forEach(i=>{ shares[i] = share; });
            break;
        }
        small.forEach(i=>{ shares[i] = lens[i]; left -= lens[i]; });
        open = open.filter(i=>lens[i]>share);
    }
    return shares;
};

const num = n=>n.toLocaleString('en-US');

const cut_note = (start, end, len, snapshot_id)=>{
    const shown = start ? `Showing ${num(start)}-${num(end)} of ${num(len)} `
        +'characters' : `Cut at ${num(end)} of ${num(len)} characters `
        +`(${Math.round(end/len*100)}%)`;
    if (end==len || !snapshot_id)
        return shown;
    return `${shown}. To read the rest at no extra cost, call `
        +`web_fetch with snapshot_id "${snapshot_id}" and `
        +`start ${end}`;
};

export const to_page = (record, format = 'markdown', paging = {})=>{
    const {start = 0, snapshot_id, max = max_chars} = paging;
    const url = record.input?.url||record.url;
    const country = record.input?.country;
    if (record.error_code)
    {
        const rules = country ? [...COUNTRY_RULES, ...PAGE_RULES] : PAGE_RULES;
        return {url, error: describe(read_record(record), rules,
            {url, country})};
    }
    let content = field_text(record, format);
    const notes = [];
    const alt = !content.trim() && fallback_formats
        .find(f=>f!=format && field_text(record, f).trim());
    if (alt)
    {
        notes.push(`${format} is not available on this page; returned ${alt}`);
        format = alt;
        content = field_text(record, alt);
    }
    if (format=='markdown' && content.trim().length<short_len)
    {
        const text = field_text(record, 'text');
        if (text.trim().length>content.trim().length)
        {
            format = 'text';
            content = text;
            notes.push('markdown was nearly empty; showing plain text');
        }
    }
    const len = content.trim().length;
    if (!len)
    {
        return {url, error: page_error('empty_page', url,
            `no text in ${format}`)};
    }
    if (is_binary(content))
    {
        return {url, error: page_error('binary', url,
            'the content is not text')};
    }
    const garbled = garbled_note(content);
    if (garbled)
        notes.push(garbled);
    if (len<short_len && (format=='markdown' || format=='text'))
        notes.push(short_note(len));
    const full = content.length;
    if (start>=full)
    {
        return {url, error: `Start out of range: start ${start} is past the `
            +`end of ${url} (${full} characters). Use a start below `
            +`${full}.`};
    }
    const end = chunk_end(content, start, max);
    if (start || end<full)
    {
        notes.push(cut_note(start, end, full, snapshot_id));
        content = content.slice(start, end);
    }
    const page = {url};
    if (record.page_title)
        page.title = record.page_title;
    Object.assign(page, {format, content});
    if (notes.length)
        page.note = notes.join('. ');
    if (end<full && snapshot_id)
        page.next = {snapshot_id, start: end};
    return page;
};

export const to_items = (urls, records, format, snapshot_id)=>{
    const by_url = new Map(records.map(r=>[r.input?.url||r.url, r]));
    const found = urls.map(url=>by_url.get(ascii_url(url)));
    const lens = found.map((record, i)=>!record ? 0 : to_page(
        with_url(record, urls[i]), format, {max: Infinity}).content?.length
        ||0);
    const shares = fair_shares(lens);
    return urls.map((url, i)=>found[i] ? to_page(with_url(found[i], url),
        format, {snapshot_id, max: shares[i]})
        : {url, error: page_error('no_data', url, 'no record for this URL')});
};

const batch_timing = {cancel_ms: batch_cancel_s*1000,
    deadline_ms: 57000, poll_ms: 1000};
const sleep = ms=>new Promise(done=>setTimeout(done, ms));

const batch_records = async(runner, snapshot_id, headers, timing, start)=>{
    const {cancel_ms, deadline_ms, poll_ms} = timing;
    let status;
    for (;;)
    {
        status = (await runner.progress(snapshot_id, headers)
            .catch(()=>null))?.status;
        if (status=='ready' || status=='failed'
            || Date.now()-start>=cancel_ms)
        {
            break;
        }
        await sleep(poll_ms);
    }
    if (status=='failed')
        return null;
    if (status!='ready')
        await runner.cancel(snapshot_id, headers).catch(()=>null);
    while (Date.now()-start<deadline_ms)
    {
        // a retry would download the same oversized snapshot again
        // nor does a refused read get better with a retry
        const res = await runner.results(snapshot_id, headers).catch(e=>{
            const {kind, status} = read_error(e);
            if (kind=='too_large' || [401, 403, 404].includes(status))
                throw e;
            return null;
        });
        if (res?.status=='ready' || res?.status=='canceled')
            return res.data;
        await sleep(poll_ms);
    }
    return [];
};

export const batch_pages = async({runner, urls, format = 'markdown', headers,
    country, timing = batch_timing})=>
{
    const start = Date.now();
    let snapshot_id;
    try {
        snapshot_id = await runner.trigger({dataset_id: fetch_dataset_id,
            method: 'collect_by_url', headers,
            custom_output_fields: output_fields(format),
            input: [...new Set(urls.map(ascii_url))]
                .map(url=>({url, ...country && {country}}))});
    } catch(e){
        throw new UserError(api_error(e, BATCH_RULES));
    }
    const records = await batch_records(runner, snapshot_id, headers, timing,
        start).catch(e=>{
        if (read_error(e).kind!='too_large')
            throw new UserError(api_error(e, BATCH_RULES));
        throw new UserError(describe({kind: 'other', reason: format=='markdown'
            ? 'too_large_markdown' : 'too_large'}, BATCH_RULES, {format}));
    });
    if (!records)
        throw batch_error('batch_failed', 'snapshot status: failed');
    if (!records.length)
        throw batch_error('batch_timeout', 'no results before the deadline');
    return to_items(urls, records, format, snapshot_id);
};
