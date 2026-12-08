'use strict'; /*jslint node:true es9:true*/
import {createHash} from 'node:crypto';
import {lstat, mkdir, mkdtemp, readdir, rm, stat, writeFile}
    from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {z} from 'zod';
import {DATASET_IDS, DATASET_RULES, filter_schema, FILTER_OPERATORS}
    from './search_dataset_schema.js';
import {start_query, collect_query} from './marketplace_query.js';
import {deep_scrub, fresh_nonce, untrusted_marker, untrusted_notice}
    from '../safety/untrusted_content.js';

const API_URL = 'https://api.brightdata.com';
const TIMEOUT_MS = 30*1000;
const MAX_BYTES = 10*1024*1024;
const LIST_MAX = 50;
const DAY_MS = 24*60*60*1000;
const JOB_FIELDS_MAX = 1000;
const enc = encodeURIComponent;

export const DATASET_NOT_FOUND = {status: 404, title: 'Dataset not found',
    what: 'No dataset has dataset_id {dataset_id}, or this account can\'t '
        +'use it',
    todo: 'Call list_marketplace_datasets for a dataset_id.'};

const FIELDS_RULE = {reason: 'unknown_fields', title: 'Fields not found',
    what: 'None of the requested fields exist in this dataset',
    todo: 'Call list_dataset_fields for valid names, then call again with '
        +'those fields or without fields.'};

const TOO_LARGE_RULE = {kind: 'too_large', title: 'Records too large',
    what: 'The records are over 10 MB',
    todo: 'Run query_dataset again with a smaller records_limit.',
    no_details: true};

const SAVE_FAILED_RULE = {reason: 'save_failed', title: 'Records too large',
    what: 'The records are over 40,000 characters and couldn\'t be saved to '
        +'a file',
    todo: 'Call again with fewer fields.'};

export const QUERY_RULES = [
    DATASET_NOT_FOUND,
    {status: 402, title: 'Not enough funds',
        what: 'The Bright Data balance doesn\'t cover this query',
        todo: 'Tell the user to add funds (https://brightdata.com/cp/'
            +'billing) or use a smaller records_limit.'},
    {status: 429, title: 'Rate limited',
        what: 'The dataset filter API allows 5 calls per minute, 120 per '
            +'hour and 25 running jobs per dataset',
        todo: 'Wait a minute, then retry.'},
    FIELDS_RULE, TOO_LARGE_RULE, SAVE_FAILED_RULE, ...DATASET_RULES,
];

export const COLLECT_RULES = [
    {status: 404, title: 'Snapshot not found',
        what: 'No query has snapshot_id {snapshot_id}, or its records '
            +'expired (Bright Data keeps them for 14 days)',
        todo: 'Use the snapshot_id that query_dataset returned. If it is '
            +'older than 14 days, run query_dataset again.'},
    {reason: 'still_running', title: 'Query still running',
        what: 'Query {snapshot_id} has run for over 5 minutes',
        todo: 'Stop calling collect_dataset now. Give the user the '
            +'snapshot_id: collect_dataset can get the records once the job '
            +'is done, for up to 14 days.'},
    {reason: 'unknown_status', title: 'Unexpected job status',
        what: 'Bright Data reports a status this tool doesn\'t know for '
            +'query {snapshot_id}',
        todo: 'Tell the user and give them the snapshot_id. Don\'t start the '
            +'query again.'},
    {reason: 'bad_download', title: 'Unexpected reply',
        what: 'Bright Data\'s download of query {snapshot_id} didn\'t contain '
            +'its records',
        todo: 'Call collect_dataset again in a minute. If it happens again, '
            +'tell the user.'},
    {reason: 'collection_failed', details: /build_snapshot_timeout/,
        title: 'Query timed out',
        what: 'Bright Data stopped query {snapshot_id} because it ran too '
            +'long',
        todo: 'Tell the user. Don\'t run the same filter again: it would '
            +'likely time out again.'},
    {reason: 'collection_failed', title: 'Query failed',
        what: 'Bright Data couldn\'t build the records of snapshot '
            +'{snapshot_id}',
        todo: 'Run query_dataset again once. If it fails again, tell the '
            +'user.'},
    FIELDS_RULE, TOO_LARGE_RULE, SAVE_FAILED_RULE, ...DATASET_RULES,
];

const not_live = 'Records are pre-collected, not live; for current data use '
    +'search_scrapers and run_scraper.';

const fields = z.array(z.string()).optional();

// Sent with the path so the agent can read the file at once. No marker-shaped
// text here: the reply's wrapper would scrub it.
const RECORDS_FORMAT = 'A security notice, then a JSON array of the records '
    +'between the BEGIN and END marker lines';

// A folder only this user can open (mode 0700). If another user made it
// first, or it is a link, a fresh private folder is used instead.
const private_folder = async base=>{
    const uid = process.getuid?.();
    const dir = path.join(base, `brightdata-mcp-${uid??'user'}`);
    try {
        await mkdir(dir, {recursive: true, mode: 0o700});
        const s = await lstat(dir);
        if (s.isDirectory() && (uid===undefined
            || s.uid===uid && !(s.mode & 0o077)))
        {
            return dir;
        }
    } catch(e){ /* not usable, so make a fresh one */ }
    return mkdtemp(path.join(base, 'brightdata-mcp-'));
};

// Saves records too large for one reply, in the reply's untrusted wrapper,
// pretty-printed for line-based readers. The same request reuses its file;
// files older than ttl_ms are deleted.
export function create_records_saver({base = tmpdir(), ttl_ms = DAY_MS} = {}){
    let folder;
    const prune = async dir=>{
        const now = Date.now();
        for (const name of await readdir(dir))
        {
            const file = path.join(dir, name);
            const s = await stat(file).catch(()=>null);
            if (s && now-s.mtimeMs>ttl_ms)
                await rm(file, {force: true});
        }
    };
    return async(records, name, key)=>{
        try {
            folder ??= private_folder(base);
            const dir = await folder;
            await prune(dir);
            const tag = createHash('sha256').update(JSON.stringify(key??null))
                .digest('hex').slice(0, 12);
            // name is the agent's snapshot_id or dataset_id: keep it in dir
            const file = path.join(dir,
                `${String(name).replace(/[^\w-]/g, '_')}-${tag}.txt`);
            const nonce = fresh_nonce();
            await writeFile(file, `${untrusted_notice(nonce)}\n`
                +`${untrusted_marker(nonce, 'BEGIN')}\n`
                +`${JSON.stringify(deep_scrub(records), null, 2)}\n`
                +untrusted_marker(nonce, 'END'), {mode: 0o600});
            return {records_file: file, records_format: RECORDS_FORMAT};
        } catch(e){
            folder = undefined;
            throw Object.assign(new Error('couldn\'t save the records: '
                +e.message), {reason: 'save_failed'});
        }
    };
}

export const save_records = create_records_saver();

export function marketplace_tools({catalog, tool_fn, headers, request,
    save = save_records}){
    const call = (ctx, name, config)=>request({timeout: TIMEOUT_MS,
        ...config, headers: {...headers(ctx, name), ...config.headers}});
    const json = {'Content-Type': 'application/json'};
    // Most queries only start a job, and the filter API can't pick fields:
    // remember them so collect_dataset applies them when the agent doesn't
    // repeat them. A restart forgets them, and all fields come back.
    const job_fields = new Map();
    return [{
        name: 'list_marketplace_datasets',
        description: 'Find a Bright Data Marketplace dataset for '
            +'query_dataset. '+not_live+' Returns dataset_id, name and size '
            +`(number of records), at most ${LIST_MAX} matches. Next: `
            +'list_dataset_fields, then query_dataset.',
        annotations: {title: 'List Marketplace Datasets', readOnlyHint: true,
            destructiveHint: false, openWorldHint: false,
            idempotentHint: true},
        parameters: z.object({search: z.string().optional()
            .describe('Words that must all appear in the dataset name or '
                +'id, e.g. "amazon reviews".')}),
        execute: tool_fn('list_marketplace_datasets', async({search}, ctx)=>{
            const found = await catalog.search(search,
                headers(ctx, 'list_marketplace_datasets'));
            return JSON.stringify({total: found.length,
                datasets: found.slice(0, LIST_MAX)});
        }, DATASET_RULES),
    }, {
        name: 'query_dataset',
        description: 'Find records in a Bright Data Marketplace dataset by '
            +'exact filters on its fields. '+not_live+' Each record is '
            +'billed, and the filter API allows 5 calls per minute.\n'
            +'Call list_marketplace_datasets for a dataset_id, then '
            +'list_dataset_fields for field names.\n'
            +'A filter is a tree: a group {operator:"and"|"or", '
            +'filters:[...]} or a leaf {name, value, operator}. Max nesting '
            +'depth 3.\n'
            +'Leaf operators: '+FILTER_OPERATORS.join(', ')+'.\n'
            +'Most datasets start a job: this returns a snapshot_id at once, '
            +'then call collect_dataset for the records. A job takes a '
            +'minute to over an hour, and may time out on very large '
            +'datasets. The 3 LinkedIn datasets of search_dataset return '
            +'records here, with total_hits.',
        annotations: {title: 'Query Dataset', readOnlyHint: false,
            destructiveHint: false, openWorldHint: true,
            idempotentHint: false},
        parameters: z.object({
            dataset_id: z.string()
                .describe('dataset_id from list_marketplace_datasets'),
            filter: filter_schema.describe('Filter tree describing which '
                +'records to match. Required, cannot be empty.'),
            records_limit: z.number().int().positive().max(25)
                .describe('Maximum records to return. Each record is billed '
                    +'and can be large, so 5-10 is usually right.'),
            fields: fields.describe('Only keep these fields of each record '
                +'(names from list_dataset_fields). Strongly recommended: '
                +'records can have 100+ fields.'),
        }),
        execute: tool_fn('query_dataset', async(args, ctx)=>{
            const out = await start_query({...args, save,
                is_searchable: id=>DATASET_IDS.includes(id),
                sync_search: async({dataset_id, filter, records_limit})=>
                    (await call(ctx, 'query_dataset', {method: 'POST',
                        url: `${API_URL}/datasets/search/${enc(dataset_id)}`,
                        data: {mode: 'sync', filter, size: records_limit},
                        headers: json, maxContentLength: MAX_BYTES})).data
                        ||{},
                create: async body=>(await call(ctx, 'query_dataset',
                    {method: 'POST', url: `${API_URL}/datasets/filter`,
                        data: body, headers: json})).data?.snapshot_id,
            });
            if (out.status=='pending' && args.fields?.length)
            {
                if (job_fields.size>=JOB_FIELDS_MAX)
                    job_fields.delete(job_fields.keys().next().value);
                job_fields.set(out.snapshot_id, args.fields);
            }
            return JSON.stringify(out);
        }, QUERY_RULES),
    }, {
        name: 'collect_dataset',
        description: 'Get the records of a query_dataset job by its '
            +'snapshot_id. Waits up to wait_seconds; if the job is still '
            +'running it returns status "pending": call again. Results over '
            +'40,000 characters are saved to a file (records_file); if you '
            +'can\'t read it, call again with fewer fields.',
        annotations: {title: 'Collect Dataset Records', readOnlyHint: true,
            destructiveHint: false, openWorldHint: true,
            idempotentHint: true},
        parameters: z.object({
            snapshot_id: z.string()
                .describe('snapshot_id from query_dataset'),
            fields: fields.describe('Only keep these fields of each record. '
                +'Default: those given to query_dataset.'),
            // stays under the 60 s most MCP clients wait for one call
            wait_seconds: z.number().int().min(0).max(45).optional()
                .default(25).describe('Seconds to wait for the job.'),
        }),
        execute: tool_fn('collect_dataset', async(args, ctx)=>JSON.stringify(
            await collect_query({...args, save,
                fields: args.fields??job_fields.get(args.snapshot_id),
                poll: async id=>(await call(ctx, 'collect_dataset',
                    {method: 'GET',
                        url: `${API_URL}/datasets/snapshots/${enc(id)}`}))
                    .data,
                download: async id=>{
                    const res = await call(ctx, 'collect_dataset',
                        {method: 'GET', params: {format: 'json'},
                            url: `${API_URL}/datasets/snapshots/${enc(id)}`
                                +'/download',
                            maxContentLength: MAX_BYTES});
                    // 202: the file is still being prepared
                    if (res.status==202)
                        return null;
                    const records = Array.isArray(res.data) ? res.data
                        : res.data?.data;
                    if (!Array.isArray(records))
                    {
                        throw Object.assign(new Error('not a list of '
                            +'records: '+String(JSON.stringify(res.data))
                                .slice(0, 200)), {reason: 'bad_download'});
                    }
                    return records;
                },
            })), COLLECT_RULES),
    }];
}
