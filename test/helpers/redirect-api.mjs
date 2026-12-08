'use strict'; /*jslint node:true es9:true*/
import axios from 'axios';
import {chromium} from 'playwright';

const stub_url = process.env.__BRD_TEST_STUB_URL;
const cdp_url = process.env.__BRD_TEST_CDP_URL;

// a local Chromium stands in for the Browser API
if (cdp_url)
{
    const connect = chromium.connectOverCDP.bind(chromium);
    chromium.connectOverCDP = (endpoint, ...rest)=>connect(cdp_url, ...rest);
}

axios.interceptors.request.use(config=>{
    if (stub_url && typeof config.url=='string')
    {
        config.url = config.url.replace('https://api.brightdata.com',
            stub_url).replace('https://docs.brightdata.com', stub_url);
    }
    return config;
});
