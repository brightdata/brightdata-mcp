'use strict'; /*jslint node:true es9:true*/
import axios from 'axios';
import {setTimeout as sleep} from 'node:timers/promises';

const API_URL = 'https://api.brightdata.com';
const RUN_MS = 45000;
const PENDING = ['starting', 'running', 'building'];
const DISCOVER = 'discover_by_';
const enc = encodeURIComponent;

const api_error = (step, e)=>{
    const body = e.response?.data;
    const msg = typeof body=='string' ? body : JSON.stringify(body??'');
    const err = new Error(`${step} failed`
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
        const id = res.data?.snapshot_id;
        if (typeof id!='string' || !id || /\s/.test(id))
            throw api_error('trigger', new Error('no snapshot_id returned'));
        return id;
    };
    const progress = async(snapshot_id, headers)=>{
        const res = await call('progress', {headers,
            url: `${api_url}/datasets/v3/progress/${enc(snapshot_id)}`});
        return res.data;
    };
    const results = async(snapshot_id, headers, signal)=>{
        let res;
        try {
            res = await call('results', {headers, signal,
                params: {format: 'json'},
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
    const run = async({wait_ms = RUN_MS, headers, signal: parent, ...req})=>{
        const start = performance.now();
        const timer = AbortSignal.timeout(RUN_MS);
        const signal = parent ? AbortSignal.any([parent, timer]) : timer;
        // A short polling window still permits the first result read.
        const poll_until = start+Math.min(wait_ms, RUN_MS);
        const h = {...headers, 'x-mcp-dataset-id': req.dataset_id,
            'x-mcp-method': req.method};
        const snapshot_id = await trigger({...req, headers: h},
            {signal, maxRedirects: 0});
        for (;;)
        {
            let res;
            try {
                if (performance.now()>=start+RUN_MS)
                    throw new DOMException('Read timed out', 'TimeoutError');
                res = await results(snapshot_id, h, signal);
            } catch(e){
                e.snapshot_id = snapshot_id;
                throw e;
            }
            if (res.status!='running' || performance.now()+poll_ms>=poll_until)
                return res;
            try { await sleep(poll_ms, undefined, {signal}); }
            catch(e){
                if (parent?.aborted || !timer.aborted)
                    throw e;
                return res;
            }
            if (performance.now()>=poll_until)
                return res;
        }
    };
    return {trigger, progress, results, cancel, run};
}
