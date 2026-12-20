'use strict'; /*jslint node:true es9:true*/
import axios from 'axios';
import {open_budget} from '../call_budget.js';

const API_URL = 'https://api.brightdata.com';
const PENDING = ['starting', 'running', 'building'];
const DISCOVER = 'discover_by_';
const enc = encodeURIComponent;

class ScraperError extends Error {}

const api_error = (step, e)=>{
    const body = e.response?.data;
    const msg = typeof body=='string' ? body : JSON.stringify(body??'');
    const err = new ScraperError(`${step} failed`
        +(e.response ? ` (HTTP ${e.response.status}): ${msg.slice(0, 500)}`
        : `: ${e.message}`));
    err.step = step;
    err.cause = e;
    err.error_code = e.response?.status??e.code;
    const not_found = step=='trigger' ? 'scraper_not_found'
        : 'snapshot_not_found';
    if (e.response?.status==404)
        err.reason = not_found;
    return err;
};

const call = async(step, req)=>{
    try {
        return await axios({timeout: 30000, ...req});
    } catch(e){
        throw api_error(step, e);
    }
};

// The first read needs only hard time left. The polling window can shorten
// subsequent waits, but cannot extend the call or interrupt a read.
const observe = async(read, budget, poll_ms, wait_ms)=>{
    budget.check();
    for (;;)
    {
        const res = await read();
        if (res.status!='running' || budget.remaining(wait_ms)<=poll_ms)
            return res;
        try { await budget.sleep(poll_ms); }
        catch(e){
            if (e.name=='TimeoutError')
                return res;
            throw e;
        }
        if (!budget.remaining(wait_ms))
            return res;
    }
};

// in place: a JSON round trip copies every string of large snapshots
export const strip_nulls = data=>{
    if (Array.isArray(data))
        data.forEach(strip_nulls);
    else if (data && typeof data=='object')
    {
        for (const [k, v] of Object.entries(data))
        {
            if (v==null)
                delete data[k];
            else
                strip_nulls(v);
        }
    }
    return data;
};

export function create_scraper_run(opt = {}){
    const api_url = opt.api_url||API_URL;
    const poll_ms = opt.poll_ms||2000;
    const trigger = async({dataset_id, method, input, limit_per_input = 10,
        custom_output_fields, headers}, {signal, maxRedirects} = {})=>
    {
        const discover = method.startsWith(DISCOVER) && {type: 'discover_new',
            discover_by: method.slice(DISCOVER.length), limit_per_input};
        const res = await call('trigger', {method: 'POST', signal, maxRedirects,
            url: `${api_url}/datasets/v3/trigger`, headers,
            params: {dataset_id, include_errors: true, ...discover,
                ...custom_output_fields && {custom_output_fields}},
            data: [].concat(input)});
        if (!res.data?.snapshot_id)
            throw api_error('trigger', new Error('no snapshot_id returned'));
        return res.data.snapshot_id;
    };
    const progress = async(snapshot_id, headers)=>{
        const res = await call('progress', {headers,
            url: `${api_url}/datasets/v3/progress/${enc(snapshot_id)}`});
        return res.data;
    };
    const results = async(snapshot_id, headers, signal)=>{
        let res;
        try {
            res = await call('results', {headers, signal, params: {format: 'json'},
                url: `${api_url}/datasets/v3/snapshot/${enc(snapshot_id)}`,
                ...opt.max_bytes && {maxContentLength: opt.max_bytes}});
        } catch(e){
            if (e.error_code==422 && /canceled/i.test(e.message))
                return {snapshot_id, status: 'canceled', data: []};
            throw e;
        }
        if (res.status==202 || PENDING.includes(res.data?.status))
            return {snapshot_id, status: 'running'};
        if (res.data?.status=='failed')
        {
            throw Object.assign(api_error('results',
                new Error('data collection failed')),
                {reason: 'collection_failed'});
        }
        return {snapshot_id, status: 'ready', data: opt.strip_nulls===false
            ? res.data : strip_nulls(res.data)};
    };
    const cancel = async(snapshot_id, headers)=>{
        await call('cancel', {method: 'POST', headers,
            url: `${api_url}/datasets/v3/snapshot/${enc(snapshot_id)}/cancel`});
    };
    const run = async({wait_ms = 45000, headers, signal, started_at, ...req})=>{
        const h = {...headers, 'x-mcp-dataset-id': req.dataset_id,
            'x-mcp-method': req.method};
        const budget = open_budget({parent: signal, started_at, now: opt.now,
            limit: opt.call_ms??45000});
        let snapshot_id;
        try {
            budget.check();
            // Following a 307 or 308 would submit another paid POST.
            snapshot_id = await trigger({...req, headers: h},
                {signal: budget.signal, maxRedirects: 0});
            if (typeof snapshot_id!='string' || !snapshot_id.trim())
                throw api_error('trigger', new Error('invalid snapshot_id'));
            const read = ()=>results(snapshot_id, h, budget.signal);
            const res = await observe(read, budget, poll_ms, wait_ms);
            if (signal?.aborted)
                budget.check();
            return res;
        } catch(e){
            // A deadline can also expire between acceptance and the first GET.
            if (snapshot_id && e===budget.signal.reason)
                e = api_error('results', e);
            if (e instanceof ScraperError && e.step=='results'
                && Object.isExtensible(e))
            {
                Object.defineProperty(e, 'accepted_snapshot_id',
                    {value: snapshot_id});
            }
            throw e;
        } finally { budget.close(); }
    };
    return {trigger, progress, results, cancel, run};
}
