'use strict'; /*jslint node:true es9:true*/
import './redirect-api.mjs';
import axios from 'axios';

// Count entries into Axios, including retries rejected before network I/O.
axios.interceptors.request.use(config=>{
    if (config.url.endsWith('/request'))
        console.error('[test] search attempt');
    return config;
});

// Advance only this test process past the deadline before a retry. The
// real timer cannot fire between this response and the next microtask.
axios.interceptors.response.use(undefined, err=>{
    if (err.response?.headers['x-test-expire'])
    {
        const now = performance.now.bind(performance);
        Object.defineProperty(performance, 'now', {value: ()=>now()+55000});
    }
    throw err;
});
