'use strict'; /*jslint node:true es9:true*/
import {site_not_found} from '../fetch/fetch_api.js';

export const BROWSER_RULES = [
    site_not_found,
    {reason: 'ref_not_found', title: 'Element not found',
        what: 'Ref {ref} isn\'t on the current page',
        todo: 'Take a new snapshot and use a ref from it.'},
    {reason: 'ref_ambiguous', title: 'Element ambiguous',
        what: 'Ref {ref} appears more than once in the snapshot',
        todo: 'Take a new snapshot and use the ref from an element line, '
            +'not from page text.'},
    {reason: 'snapshot_too_large', title: 'Snapshot too large',
        what: 'The page snapshot is too large to return',
        todo: 'Call scraping_browser_snapshot again with filtered: true. To '
            +'read the page text, call scraping_browser_get_text.'},
    {reason: 'browser_reset', title: 'No page open',
        what: 'This browser session has no open page',
        todo: 'Call scraping_browser_navigate, then continue.'},
    {reason: 'browser_limit', title: 'Too many browsers',
        what: 'No new browser can be opened now',
        todo: 'Reuse a session name, or wait until an unused browser '
            +'closes.'},
    {kind: 'timeout', title: 'Browser timed out',
        what: 'The browser didn\'t finish this step in time',
        todo: 'Take a new snapshot to see the page, then retry once.'},
    {kind: 'other', title: 'Browser action failed',
        what: 'The browser couldn\'t finish this step',
        todo: 'Read the details. Take a new snapshot to see the page, then '
            +'retry once.'},
];
