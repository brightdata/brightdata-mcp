'use strict'; /*jslint node:true es9:true*/
import axios from 'axios';

const API_URL = 'https://api.brightdata.com';
const DAY_MS = 24*60*60*1000;

const to_entry = d=>({dataset_id: d.id, name: String(d.name||'').trim(),
    size: d.size});

// Like scraper_catalog.js: the list loads once a day, and a failed refresh
// keeps the last good copy.
export function create_marketplace_catalog(opt = {}){
    const api_url = opt.api_url||API_URL;
    const ttl_ms = opt.ttl_ms||DAY_MS;
    const now = opt.now||Date.now;
    const request = opt.request||axios;
    let datasets = null, loaded_at = 0;
    const load = async headers=>{
        if (datasets && now()-loaded_at<ttl_ms)
            return datasets;
        try {
            const res = await request({url: `${api_url}/datasets/list`,
                method: 'GET', headers, timeout: 30000});
            if (!Array.isArray(res.data))
                throw new Error('datasets/list returned no list');
            datasets = res.data.filter(d=>d?.id).map(to_entry)
                .sort((a, b)=>a.name.localeCompare(b.name));
            loaded_at = now();
        } catch(e){
            if (!datasets)
                throw e;
            console.error(`[marketplace_catalog] refresh failed, serving `
                +`list from ${new Date(loaded_at).toISOString()}: `
                +e.message);
        }
        return datasets;
    };
    const search = async(query, headers)=>{
        const words = String(query||'').toLowerCase().split(/\s+/)
            .filter(Boolean);
        return (await load(headers)).filter(d=>words.every(w=>
            `${d.dataset_id} ${d.name}`.toLowerCase().includes(w)));
    };
    return {load, search};
}
