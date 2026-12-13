'use strict'; /*jslint node:true es9:true*/
import {read_error} from '../errors.js';
import {max_chars} from '../fetch/fetch_api.js';

// A filter job can outlast the 60 s MCP clients wait, so start_query starts
// it and collect_query waits in bounded steps, handing it over after 5 min.
// A reply that isn't the last carries next. IO is injected for unit tests.

const HAND_OFF_MS = 5*60*1000;
// the statuses Bright Data documents for a job still running
const RUNNING = new Set(['scheduled', 'building']);
// A full LinkedIn profile is 6K-27K characters, so 1 fits a page; chosen
// simple values are small, so up to search_dataset's 10
const PROFILES_ALL_FIELDS = 1;
const PROFILES_CHOSEN_FIELDS = 10;
const SIMPLE_TYPES = new Set(['text', 'number', 'boolean', 'url', 'price']);

const failure = (message, reason)=>Object.assign(new Error(message),
    {reason});

// The API has no field projection, so fields are kept here. This saves the
// model's context, not bandwidth.
export function default_trim(records, fields){
    if (!fields?.length || !records.length)
        return records;
    const present = new Set(records.flatMap(r=>Object.keys(r||{}))
        .filter(k=>fields.includes(k)));
    if (!present.size)
    {
        throw Object.assign(new Error(`fields: ${fields.join(', ')}`),
            {reason: 'unknown_fields'});
    }
    return records.map(r=>Object.fromEntries(fields
        .filter(k=>present.has(k) && k in (r||{})).map(k=>[k, r[k]])));
}

const field_names = records=>[...new Set(records
    .flatMap(r=>Object.keys(r||{})))];

// a filter leaf names a field; a.b is checked by its top-level part a
const filter_names = node=>node?.filters
    ? node.filters.flatMap(filter_names)
    : typeof node?.name=='string' ? [node.name.split('.')[0]] : [];

export function unknown_names({fields, filter}, types){
    const missing = names=>[...new Set(names)].filter(n=>!types.has(n));
    const bad = {fields: missing(fields||[]),
        filter: missing(filter_names(filter))};
    return bad.fields.length || bad.filter.length ? bad : null;
}

export function profiles_per_call(fields, types){
    if (!fields?.length)
        return PROFILES_ALL_FIELDS;
    if (!types) // no field list: trust that chosen fields are small
        return PROFILES_CHOSEN_FIELDS;
    return fields.every(f=>SIMPLE_TYPES.has(types.get(f)))
        ? PROFILES_CHOSEN_FIELDS : PROFILES_ALL_FIELDS;
}

// the docs' reply to a filter that matches nothing; other 422s are errors
const no_match = e=>{
    const {status, details} = read_error(e);
    return status==422 && /did not match any records/i.test(details);
};

const num = n=>n.toLocaleString('en-US');

// Lays records out one per line (JSON) and cuts parts of at most max chars,
// like web_fetch: whole records, or a slice of one record longer than max.
// Downloads repeat in the same order, so a start always finds the same part.
export function record_pages(records, max = max_chars){
    const lines = records.map(r=>JSON.stringify(r));
    const parts = [];
    let pos = 0;
    for (let i = 0; i<lines.length; i++)
    {
        const len = lines[i].length;
        if (len>max)
        {
            for (let from = 0; from<len; from += max)
            {
                const to = Math.min(len, from+max);
                parts.push({start: pos+from, end: pos+to, record: i, from, to,
                    record_chars: len});
            }
            pos += len+1;
            continue;
        }
        let last = i, size = len;
        while (last+1<lines.length && size+1+lines[last+1].length<=max)
            size += 1+lines[++last].length;
        parts.push({start: pos, end: pos+size, first: i, last});
        pos += size+1;
        i = last;
    }
    return {lines, parts, chars: Math.max(0, pos-1)};
}

// The part that begins at start; any other start is an error, since it was
// not taken from a next (or the fields changed since).
export function page_at(records, start, {max = max_chars, fields} = {}){
    const {lines, parts, chars} = record_pages(records, max);
    const index = parts.findIndex(p=>p.start===start);
    if (index<0)
    {
        const used = fields?.length ? `fields [${fields.join(', ')}]`
            : 'all fields';
        throw failure(`start ${start} is not where a part begins (${chars} `
            +`characters, with ${used})`, 'bad_start');
    }
    const part = parts[index];
    return {part, index, count: parts.length, chars,
        text: 'record' in part ? lines[part.record].slice(part.from, part.to)
            : undefined,
        next_start: parts[index+1]?.start};
}

const next_of = (snapshot_id, fields, start)=>({snapshot_id,
    ...start && {start}, ...fields?.length && {fields}});

// Records that fit in one reply come back as they are. Larger results come
// in parts; each part but the last has a next to continue from.
const complete = (dataset_id, records, {start = 0, snapshot_id, fields,
    ...extra} = {})=>
{
    const ids = {...dataset_id && {dataset_id},
        ...snapshot_id && {snapshot_id}};
    if (!start && JSON.stringify(records).length<=max_chars)
    {
        return {status: 'complete', ...ids, records_returned: records.length,
            ...extra, records};
    }
    const {part, index, count, chars, text, next_start} = page_at(records,
        start, {fields});
    const total = records.length;
    const sliced = 'record' in part;
    const where = sliced
        ? `Record ${part.record+1} of ${total} is too large for one part: `
            +`characters ${num(part.from)}-${num(part.to)} of its `
            +`${num(part.record_chars)} (part ${index+1} of ${count}). Read `
            +'the parts in order; joined, they form the record\'s JSON.'
        : `Records ${part.first+1}-${part.last+1} of ${total} (part `
            +`${index+1} of ${count}).`;
    const more = next_start!==undefined;
    return {status: 'complete', ...ids, ...extra,
        size: {records: total, chars},
        ...index==0 && {fields: field_names(records)},
        ...sliced ? {record_part: text}
            : {records_returned: part.last-part.first+1,
                records: records.slice(part.first, part.last+1)},
        note: where+(more ? ' Call collect_dataset with next for the rest.'
            : ' This is the last part.'),
        ...more && {next: next_of(snapshot_id, fields, next_start)}};
};

export async function start_query({dataset_id, filter, records_limit, fields,
    search_after, is_searchable, sync_search, create, trim = default_trim,
    field_types = async()=>null}){
    let types = await field_types(dataset_id);
    let bad = types && unknown_names({fields, filter}, types);
    // a cached list may be old: refuse only after a fresh read
    if (bad)
    {
        types = await field_types(dataset_id, {fresh: true});
        bad = types && unknown_names({fields, filter}, types);
    }
    if (bad)
    {
        throw failure([bad.fields.length && `fields: ${bad.fields.join(', ')}`,
            bad.filter.length && `filter: ${bad.filter.join(', ')}`]
            .filter(Boolean).join('; '), 'unknown_names');
    }
    if (is_searchable(dataset_id))
    {
        // a paid profile is never cut, so these records skip the pager
        const size = Math.min(records_limit,
            profiles_per_call(fields, types));
        const {hits = [], total_hits, search_after: marker} =
            await sync_search({dataset_id, filter, size, search_after});
        const records = trim(hits, fields);
        const wanted = records_limit-hits.length;
        const more = wanted>0 && hits.length>=size && marker!==undefined;
        return {status: 'complete', dataset_id, total_hits,
            records_returned: records.length, records,
            ...more && {note: `${wanted} more wanted. Each profile is billed. `
                +'Call query_dataset with next to continue.',
                next: {dataset_id, filter, ...fields?.length && {fields},
                    records_limit: wanted, search_after: marker}}};
    }
    let snapshot_id;
    try { snapshot_id = await create({dataset_id, filter, records_limit}); }
    catch(e){
        if (no_match(e))
            return complete(dataset_id, []);
        throw e;
    }
    if (!snapshot_id)
        throw new Error('No snapshot_id returned from the dataset filter API');
    return {status: 'pending', dataset_id, snapshot_id,
        note: 'Collection started. Call collect_dataset with next.',
        next: next_of(snapshot_id, fields)};
}

const OUT_OF_TIME = Symbol('out of time');

// A failed job throws, except one that matched nothing (0 records). A request
// cut by the call's deadline returns next; other errors throw. start>0
// continues a finished job, so it skips the status check.
export async function collect_query({snapshot_id, fields, start = 0,
    wait_seconds = 25, poll, download, trim = default_trim, now = Date.now,
    sleep = ms=>new Promise(done=>setTimeout(done, ms)),
    poll_interval_ms = 3000, timed_out = ()=>false}){
    let dataset_id;
    const pending = note=>({status: 'pending', ...dataset_id && {dataset_id},
        snapshot_id, note, next: next_of(snapshot_id, fields, start)});
    const out_of_time = ()=>pending('This call ran out of time. Call '
        +'collect_dataset with next.');
    const timely = async request=>{
        try { return await request; }
        catch(e){
            if (timed_out())
                return OUT_OF_TIME;
            throw e;
        }
    };
    const page = records=>complete(dataset_id, trim(records, fields),
        {snapshot_id, start, fields});
    const preparing = ()=>pending('The records are ready, but Bright Data is '
        +'still preparing the download. Call collect_dataset with next.');
    if (start)
    {
        const records = await timely(download(snapshot_id));
        if (records===OUT_OF_TIME)
            return out_of_time();
        if (!records)
            return preparing();
        // as on part 1: the parts came from a snapshot with records
        if (!records.length)
        {
            throw failure(`part at ${start}: the download has no records`,
                'bad_download');
        }
        return page(records);
    }
    const deadline = now()+wait_seconds*1000;
    for (;;)
    {
        const polled = await timely(poll(snapshot_id));
        if (polled===OUT_OF_TIME)
            return out_of_time();
        const info = polled||{};
        dataset_id = info.dataset_id??dataset_id;
        // the docs promise a 422 at creation; the API fails the job instead
        if (info.warning_code=='no_records_found')
            return complete(info.dataset_id, [], {snapshot_id});
        const status = info.status;
        if (status=='ready')
        {
            // null: the job is done, but its file is still being prepared
            const records = await timely(download(snapshot_id));
            if (records===OUT_OF_TIME)
                return out_of_time();
            // 0 records is an answer, so an empty download must be one
            if (records && !records.length && info.dataset_size>0)
            {
                throw failure(`the snapshot has ${info.dataset_size} records, `
                    +'the download none', 'bad_download');
            }
            if (records)
                return page(records);
            if (now()+poll_interval_ms>deadline)
                return preparing();
        }
        else if (status=='failed')
        {
            throw failure([info.error_code, info.error].filter(Boolean)
                .join(': ')||'no details', 'collection_failed');
        }
        // an expired or cancelled job must not read as still running
        else if (!RUNNING.has(status))
            throw failure(`status "${status??'missing'}"`, 'unknown_status');
        else
        {
            // only a job still running is handed over, not a finished one
            // whose file is being prepared
            const ran_ms = now()-Date.parse(info.created);
            // with no start time the age is unknown: hand over, don't loop
            if (Number.isNaN(ran_ms))
            {
                throw failure(`status "${status}", no created time`,
                    'no_start_time');
            }
            if (ran_ms>HAND_OFF_MS)
            {
                throw failure(`running for ${Math.floor(ran_ms/60000)} `
                    +`minutes, status "${status}"`, 'still_running');
            }
            if (now()+poll_interval_ms>deadline)
            {
                return pending(`Still running (status "${status}"). Call `
                    +'collect_dataset with next.');
            }
        }
        await sleep(poll_interval_ms);
    }
}
