'use strict'; /*jslint node:true es9:true*/
import {z} from 'zod';
import {DATASET_IDS, DATASET_RULES, filter_schema, FILTER_OPERATORS,
    field_types} from './search_dataset_schema.js';
import {start_query, collect_query} from './marketplace_query.js';

const API_URL = 'https://api.brightdata.com';
// one hard stop per call, under the 60 s most MCP clients wait for one
const CALL_MS = 55*1000;
const DAY_MS = 24*60*60*1000;
const MAX_BYTES = 10*1024*1024;
const LIST_MAX = 50;
const enc = encodeURIComponent;

export const DATASET_NOT_FOUND = {status: 404, title: 'Dataset not found',
    what: 'No dataset has dataset_id {dataset_id}, or this account can\'t '
        +'use it',
    todo: 'Call list_marketplace_datasets for a dataset_id.'};

const FIELDS_RULE = {reason: 'unknown_fields', title: 'Fields not found',
    what: 'None of the requested fields exist in this dataset',
    todo: 'Call list_dataset_fields for valid names, then call again with '
        +'those fields or without fields.'};

const UNKNOWN_NAMES_RULE = {reason: 'unknown_names',
    title: 'Unknown field names',
    what: 'Dataset {dataset_id} has no field with the names in Details; '
        +'nothing was billed',
    todo: 'Call list_dataset_fields for the names, then call again. For a '
        +'field seen in records but not listed, leave fields out.'};

const TOO_LARGE_RULE = {kind: 'too_large', title: 'Records too large',
    what: 'The records are over 10 MB',
    todo: 'Run query_dataset again with a smaller records_limit.',
    no_details: true};

const QUERY_RULES = [
    DATASET_NOT_FOUND,
    {status: 402, title: 'Not enough funds',
        what: 'The Bright Data balance doesn\'t cover this query',
        todo: 'Tell the user to add funds (https://brightdata.com/cp/'
            +'billing) or use a smaller records_limit.'},
    {status: 429, title: 'Rate limited',
        what: 'The dataset filter API allows 5 calls per minute, 120 per '
            +'hour and 25 running jobs per dataset',
        todo: 'Wait a minute, then retry.'},
    UNKNOWN_NAMES_RULE, FIELDS_RULE, TOO_LARGE_RULE, ...DATASET_RULES,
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
    {reason: 'no_start_time', title: 'Query still running',
        what: 'Bright Data reports query {snapshot_id} as running but not '
            +'when it started',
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
    {reason: 'bad_start', title: 'Start out of range',
        what: 'start {start} is not where a part of query {snapshot_id} '
            +'begins',
        todo: 'Call collect_dataset with next exactly as returned, fields '
            +'included, or leave start out for the first part.'},
    FIELDS_RULE, TOO_LARGE_RULE, ...DATASET_RULES,
];

const not_live = 'Records are pre-collected, not live; for current data use '
    +'search_scrapers and run_scraper.';

const fields = z.array(z.string()).optional();

export function marketplace_tools({catalog, tool_fn, headers, request,
    call_ms = CALL_MS, fields_ttl_ms = DAY_MS, now = Date.now}){
    // the call's deadline and the client's cancel stop every request in it
    const begin = ctx=>{
        const timer = AbortSignal.timeout(call_ms);
        return {timed_out: ()=>timer.aborted, signal: ctx?.signal
            ? AbortSignal.any([timer, ctx.signal]) : timer};
    };
    const call = (ctx, name, signal, config)=>request({...config, signal,
        headers: {...headers(ctx, name), ...config.headers}});
    const json = {'Content-Type': 'application/json'};
    // field lists by dataset_id; a cache, not session state
    const field_lists = new Map();
    // fresh skips the cache, but one call reads a list at most once
    const read_types = (ctx, signal)=>{
        const read = new Set();
        return async(dataset_id, {fresh} = {})=>{
            const hit = field_lists.get(dataset_id);
            if (hit && (read.has(dataset_id)
                || !fresh && now()-hit.at<fields_ttl_ms))
            {
                return hit.types;
            }
            read.add(dataset_id);
            try {
                const types = field_types((await call(ctx, 'query_dataset',
                    signal, {method: 'GET', url: `${API_URL}/datasets/`
                        +`${enc(dataset_id)}/metadata`})).data);
                if (types)
                    field_lists.set(dataset_id, {types, at: now()});
                return types;
            } catch(e){
                // a cancelled call stops; any other failure skips the check
                if (signal.aborted)
                    throw e;
                return null;
            }
        };
    };
    return [{
        name: 'list_marketplace_datasets',
        description: 'Find a Bright Data Marketplace dataset for '
            +'query_dataset. '+not_live+' Search by a site\'s name (e.g. '
            +'amazon, tiktok) to see its datasets, or by what you need (e.g. '
            +'hotel listings). Returns dataset_id, name and size, best '
            +'matches first, with the total. Next: list_dataset_fields, then '
            +'query_dataset.',
        annotations: {title: 'List Marketplace Datasets', readOnlyHint: true,
            destructiveHint: false, openWorldHint: false,
            idempotentHint: true},
        parameters: z.object({
            search: z.string().trim().min(1)
                .describe('Words to find in the dataset name or id; more '
                    +'matches rank higher.'),
            limit: z.number().int().min(1).max(LIST_MAX).optional()
                .default(10),
            refresh: z.boolean().optional().describe('Reload the list first, '
                +'only if a dataset seems missing.'),
        }),
        execute: tool_fn('list_marketplace_datasets', async({search, limit,
            refresh}, ctx)=>{
            const found = await catalog.search(search,
                headers(ctx, 'list_marketplace_datasets'), {force: refresh});
            return JSON.stringify({total: found.length,
                datasets: found.slice(0, limit)});
        }, DATASET_RULES),
    }, {
        name: 'query_dataset',
        description: 'Find records in a Bright Data Marketplace dataset by '
            +'exact filters on its fields. '+not_live+' Each record is '
            +'billed, and the filter API allows 5 calls per minute.\n'
            +'Required first: list_marketplace_datasets for a dataset_id, '
            +'then list_dataset_fields for its field names; don\'t guess '
            +'them.\n'
            +'A filter is a tree: a group {operator:"and"|"or", '
            +'filters:[...]} or a leaf {name, value, operator}. Max nesting '
            +'depth 3.\n'
            +'Leaf operators: '+FILTER_OPERATORS.join(', ')+'.\n'
            +'Most datasets start a job: this returns a snapshot_id at once, '
            +'then call collect_dataset for the records. A job takes a '
            +'minute to over an hour, and may time out on very large '
            +'datasets. The 3 LinkedIn datasets of search_dataset return '
            +'records here, with total_hits, and a next to continue.',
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
            search_after: z.array(z.any()).optional()
                .describe('LinkedIn only: copy it from next.'),
        }),
        execute: tool_fn('query_dataset', async(args, ctx)=>{
            const {signal} = begin(ctx);
            return JSON.stringify(await start_query({...args,
                field_types: read_types(ctx, signal),
                is_searchable: id=>DATASET_IDS.includes(id),
                // search_after needs a sort, so every call sends one
                sync_search: async({dataset_id, filter, size, search_after})=>
                    (await call(ctx, 'query_dataset', signal, {method: 'POST',
                        url: `${API_URL}/datasets/search/${enc(dataset_id)}`,
                        data: {mode: 'sync', filter, size, sort: 'default',
                            ...search_after && {search_after}},
                        headers: json, maxContentLength: MAX_BYTES})).data
                        ||{},
                create: async body=>(await call(ctx, 'query_dataset', signal,
                    {method: 'POST', url: `${API_URL}/datasets/filter`,
                        data: body, headers: json})).data?.snapshot_id,
            }));
        }, QUERY_RULES),
    }, {
        name: 'collect_dataset',
        description: 'Get the records of a query_dataset job by its '
            +'snapshot_id. Waits up to wait_seconds; if the job is still '
            +'running it returns status "pending": call again. Large results '
            +'come in parts: to continue, call again with next.',
        annotations: {title: 'Collect Dataset Records', readOnlyHint: true,
            destructiveHint: false, openWorldHint: true,
            idempotentHint: true},
        parameters: z.object({
            snapshot_id: z.string()
                .describe('snapshot_id from query_dataset'),
            fields: fields.describe('Only keep these fields of each record. '
                +'Copy them from next.'),
            start: z.number().int().min(0).optional()
                .describe('Copy it from next.'),
            // stays under the 60 s most MCP clients wait for one call
            wait_seconds: z.number().int().min(0).max(45).optional()
                .default(25).describe('Seconds to wait for the job.'),
        }),
        execute: tool_fn('collect_dataset', async(args, ctx)=>{
            const {signal, timed_out} = begin(ctx);
            return JSON.stringify(await collect_query({...args, timed_out,
                poll: async id=>(await call(ctx, 'collect_dataset', signal,
                    {method: 'GET',
                        url: `${API_URL}/datasets/snapshots/${enc(id)}`}))
                    .data,
                download: async id=>{
                    const res = await call(ctx, 'collect_dataset', signal,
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
            }));
        }, COLLECT_RULES),
    }];
}
