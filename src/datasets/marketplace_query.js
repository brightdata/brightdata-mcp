'use strict'; /*jslint node:true es9:true*/
import {read_error} from '../errors.js';

// A filter job can outlast the 60 s most MCP clients wait for one call, so
// start_query starts it and collect_query waits for it in bounded steps,
// handing it to the user after 5 minutes. IO is injected for unit tests.

const HAND_OFF_MS = 5*60*1000;
// larger records go to a file; web_fetch cuts pages at the same size
export const MAX_REPLY_CHARS = 40000;
// Bright Data documents scheduled and building; the scraper API's running and
// starting are kept in case they appear here too
const RUNNING = new Set(['scheduled', 'building', 'running', 'starting']);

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

// the docs' reply to a filter that matches nothing; other 422s are errors
const no_match = e=>{
    const {status, details} = read_error(e);
    return status==422 && /did not match any records|matched 0 records/i
        .test(details);
};

// key: what decides the records, so repeating a request reuses its file.
// save returns where the records are and how to read them.
const complete = async(dataset_id, records, {save, name, key, ...extra})=>{
    const reply = {status: 'complete', dataset_id,
        records_returned: records.length, ...extra};
    if (JSON.stringify(records).length<=MAX_REPLY_CHARS)
        return {...reply, records};
    return {...reply, fields: field_names(records),
        ...await save(records, name, key)};
};

export async function start_query({dataset_id, filter, records_limit, fields,
    is_searchable, sync_search, create, save, trim = default_trim}){
    if (is_searchable(dataset_id))
    {
        const {hits = [], total_hits} = await sync_search({dataset_id, filter,
            records_limit});
        return complete(dataset_id, trim(hits, fields), {total_hits, save,
            name: dataset_id, key: {filter, records_limit, fields}});
    }
    let snapshot_id;
    try { snapshot_id = await create({dataset_id, filter, records_limit}); }
    catch(e){
        if (no_match(e))
            return complete(dataset_id, [], {});
        throw e;
    }
    if (!snapshot_id)
        throw new Error('No snapshot_id returned from the dataset filter API');
    return {status: 'pending', dataset_id, snapshot_id,
        ...fields?.length && {fields},
        hint: `Collection started. Call collect_dataset with snapshot_id `
            +`"${snapshot_id}" to get the records.`};
}

// A failed job throws, except one whose filter matched nothing: that is an
// answer, 0 records.
export async function collect_query({snapshot_id, fields, wait_seconds = 25,
    poll, download, save, trim = default_trim, now = Date.now,
    sleep = ms=>new Promise(done=>setTimeout(done, ms)),
    poll_interval_ms = 3000}){
    const deadline = now()+wait_seconds*1000;
    for (;;)
    {
        const info = await poll(snapshot_id)||{};
        // the docs promise a 422 at creation; the API fails the job instead
        if (info.warning_code=='no_records_found')
            return complete(info.dataset_id, [], {snapshot_id});
        let status = info.status;
        if (status=='ready')
        {
            // null: the job is done, but its file is still being prepared
            const records = await download(snapshot_id);
            // 0 records is an answer, so an empty download must be one
            if (records && !records.length && info.dataset_size>0)
            {
                throw failure(`the snapshot has ${info.dataset_size} records, `
                    +'the download none', 'bad_download');
            }
            if (records)
            {
                return complete(info.dataset_id, trim(records, fields),
                    {snapshot_id, save, name: snapshot_id, key: {fields}});
            }
            status = 'preparing the download';
        }
        else if (status=='failed')
        {
            throw failure([info.error_code, info.error].filter(Boolean)
                .join(': ')||'no details', 'collection_failed');
        }
        // an expired or cancelled job must not read as still running
        else if (!RUNNING.has(status))
            throw failure(`status "${status??'missing'}"`, 'unknown_status');
        const ran_ms = now()-Date.parse(info.created);
        if (ran_ms>HAND_OFF_MS)
        {
            throw failure(`running for ${Math.floor(ran_ms/60000)} minutes, `
                +`status "${status}"`, 'still_running');
        }
        if (now()+poll_interval_ms>deadline)
        {
            return {status: 'pending', dataset_id: info.dataset_id,
                snapshot_id, hint: `Still running (status "${status}"). Call `
                    +`collect_dataset again with the same snapshot_id.`};
        }
        await sleep(poll_interval_ms);
    }
}
