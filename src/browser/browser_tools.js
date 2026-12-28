'use strict'; /*jslint node:true es9:true*/
import {AsyncLocalStorage} from 'node:async_hooks';
import {z} from 'zod';
import axios from 'axios';
import {UserError} from '../errors.js';
import {Browser_session} from './browser_session.js';
import {max_chars} from '../fetch/fetch_api.js';
let browser_zone = process.env.BROWSER_ZONE || 'mcp_browser';
const browser_filtered_snapshot = process.env.BROWSER_FILTERED_SNAPSHOT=='on';

// Browser API closes a browser after 5 min without use and after 60 min;
// close it first, so the agent can be told
const IDLE_MS = Number(process.env.MCP_BROWSER_IDLE_MS || 4*60*1000);
const MAX_AGE_MS = Number(process.env.MCP_BROWSER_MAX_AGE_MS || 58*60*1000);
const RESET_KEEP_MS = 30*60*1000;
const MAX_PER_TOKEN = Number(process.env.MCP_BROWSER_MAX_PER_TOKEN || 50);

// one browser per session name; the name of the running tool call
const browsers = new Map();
const resets = new Map();
const busy = new Set();
const current_name = new AsyncLocalStorage();

const require_browser = async country=>{
    const name = current_name.getStore();
    const entry = browsers.get(name);
    const want = country ? country.toLowerCase() : entry?.country ?? null;
    if (entry && want===entry.country)
        return entry.session;
    if (entry)
        await entry.session.close();
    const session = new Browser_session({
        cdp_endpoint: await calculate_cdp_endpoint(want),
    });
    const now = Date.now();
    browsers.set(name, {session, country: want, opened_at: now,
        last_used: now});
    return session;
};

export const sweep_browsers = now=>{
    for (const [name, entry] of browsers)
    {
        const reason = busy.has(name) ? null
            : now-entry.opened_at>=MAX_AGE_MS ? 'max_age'
            : now-entry.last_used>=IDLE_MS ? 'idle' : null;
        if (!reason)
            continue;
        browsers.delete(name);
        resets.set(name, {reason, at: now});
        entry.session.close();
    }
    for (const [name, reset] of resets)
    {
        if (now-reset.at>=RESET_KEEP_MS)
            resets.delete(name);
    }
};
setInterval(()=>sweep_browsers(Date.now()), 30*1000).unref();

const minutes = ms=>`${Math.round(ms/60000)} minutes`;
const reset_reason = reset=>reset.reason=='idle'
    ? `${minutes(IDLE_MS)} without use` : minutes(MAX_AGE_MS);

const calculate_cdp_endpoint = async country=>{
    try {
        const status_response = await axios({
            url: 'https://api.brightdata.com/status',
            method: 'GET',
            headers: {authorization: `Bearer ${process.env.API_TOKEN}`},
        });
        const customer = status_response.data.customer;
        const password_response = await axios({
            url: `https://api.brightdata.com/zone/passwords?zone=${browser_zone}`,
            method: 'GET',
            headers: {authorization: `Bearer ${process.env.API_TOKEN}`},
        });
        const password = password_response.data.passwords[0];

        const country_suffix = country ? `-country-${country}` : '';
        return `wss://brd-customer-${customer}-zone-${browser_zone}`
            +`${country_suffix}:${password}@brd.superproxy.io:9222`;
    } catch(e){
        if (e.response?.status===422)
            throw new Error(`Browser zone "${browser_zone}" not found`);
        throw new Error(`Error retrieving browser credentials: ${e.message}`,
            {cause: e});
    }
};

let scraping_browser_navigate = {
    name: 'scraping_browser_navigate',
    description: 'Navigate a scraping browser session to a new URL',
    annotations: {
        title: 'Browser Navigate',
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
        idempotentHint: true,
    },
    parameters: z.object({
        url: z.url()
            .regex(/^https?:\/\//i, 'Only http and https URLs are supported')
            .describe('The URL to navigate to'),
        country: z.string().regex(/^[A-Za-z]{2}$/)
            .optional()
            .describe('Optional 2-letter ISO country code to route the '
            +'browser session (e.g., "US", "GB")'),
    }),
    execute: async({url, country})=>{
        const normalized_country = country?.toLowerCase();
        const browser_session = await require_browser(normalized_country);
        const page = await browser_session.get_page({url});
        await browser_session.clear_requests();
        await page.goto(url, {
            timeout: 120000,
            waitUntil: 'domcontentloaded',
        });
        return [
            `Successfully navigated to ${url}`,
            `Title: ${await page.title()}`,
            `URL: ${page.url()}`,
        ].join('\n');
    },
};

let scraping_browser_go_back = {
    name: 'scraping_browser_go_back',
    description: 'Go back to the previous page',
    annotations: {
        title: 'Browser Go Back',
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
        idempotentHint: false,
    },
    parameters: z.object({}),
    execute: async()=>{
        const page = await (await require_browser()).get_page();
        await page.goBack();
        return [
            'Successfully navigated back',
            `Title: ${await page.title()}`,
            `URL: ${page.url()}`,
        ].join('\n');
    },
};

const scraping_browser_go_forward = {
    name: 'scraping_browser_go_forward',
    description: 'Go forward to the next page',
    annotations: {
        title: 'Browser Go Forward',
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
        idempotentHint: false,
    },
    parameters: z.object({}),
    execute: async()=>{
        const page = await (await require_browser()).get_page();
        await page.goForward();
        return [
            'Successfully navigated forward',
            `Title: ${await page.title()}`,
            `URL: ${page.url()}`,
        ].join('\n');
    },
};

let scraping_browser_snapshot = {
    name: 'scraping_browser_snapshot',
    description: [
        'Capture an ARIA snapshot of the current page showing all interactive '
        +'elements with their refs.',
        'This provides accurate element references that can be used with '
        +'ref-based tools.',
        'Use this before interacting with elements to get proper refs instead '
        +'of guessing selectors.',
        'A filtered snapshot does not include page text; If necessary, call '
        +'scraping_browser_get_text to read it.',
    ].join('\n'),
    annotations: {
        title: 'Browser Snapshot',
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
        idempotentHint: true,
    },
    parameters: z.object({
        filtered: z.boolean().optional().describe(
            'List only buttons, links and fields (default: false). '
            +'Saves tokens. Use true for sensitive actions (payments, '
            +'account changes) so page text cannot pose as an element.'),
    }),
    execute: async({filtered=false})=>{
        const browser_session = await require_browser();
        const page = await browser_session.get_page();
        const use_filtered = browser_filtered_snapshot || filtered;
        const snapshot = await browser_session.capture_snapshot(
            {filtered: use_filtered});
        const lines = [
            `Page: ${snapshot.url}`,
            `Title: ${snapshot.title}`,
            '',
            'Interactive Elements:',
            snapshot.aria_snapshot,
        ];
        if (snapshot.dom_snapshot)
        {
            lines.push('');
            lines.push('DOM Interactive Elements:');
            lines.push(snapshot.dom_snapshot);
        }
        const text = lines.join('\n');
        if (!use_filtered && text.length>max_chars)
        {
            throw Object.assign(new Error(`snapshot is ${text.length} `
                +'characters'), {reason: 'snapshot_too_large'});
        }
        return text;
    },
};

let scraping_browser_click_ref = {
    name: 'scraping_browser_click_ref',
    description: [
        'Click on an element using its ref from the ARIA snapshot.',
        'Use scraping_browser_snapshot first to get the correct ref values.',
        'This is more reliable than CSS selectors.'
    ].join('\n'),
    annotations: {
        title: 'Browser Click Element',
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
        idempotentHint: false,
    },
    parameters: z.object({
        ref: z.string().describe('The ref attribute from the ARIA snapshot (e.g., "23")'),
        element: z.string().describe('Description of the element being clicked for context'),
        force: z.boolean().optional().describe('Skip the checks that the '
            +'element is stable, enabled and not covered by another '
            +'element. The click is still sent at the element\'s position, '
            +'so an element covering it receives the click. Default false'),
    }),
    execute: async({ref, element, force})=>{
        const browser_session = await require_browser();
        const locator = await browser_session.ref_locator({element, ref});
        await locator.click({timeout: 30000, force: !!force});
        return `Successfully clicked element: ${element} (ref=${ref})`;
    },
};

let scraping_browser_hover_ref = {
    name: 'scraping_browser_hover_ref',
    description: [
        'Move the mouse over an element using its ref from the ARIA snapshot.',
        'Use it to open menus, tooltips and other content shown on hover, '
            +'then take a new snapshot to see it.',
        'Use scraping_browser_snapshot first to get the correct ref values.',
    ].join('\n'),
    annotations: {
        title: 'Browser Hover Element',
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
        idempotentHint: true,
    },
    parameters: z.object({
        ref: z.string().describe('The ref attribute from the ARIA snapshot (e.g., "23")'),
        element: z.string().describe('Description of the element to hover over'),
    }),
    execute: async({ref, element})=>{
        const browser_session = await require_browser();
        const locator = await browser_session.ref_locator({element, ref});
        await locator.hover({timeout: 30000});
        return `Successfully hovered over element: ${element} (ref=${ref})`;
    },
};

let scraping_browser_type_ref = {
    name: 'scraping_browser_type_ref',
    description: [
        'Type text into an element using its ref from the ARIA snapshot.',
        'Use scraping_browser_snapshot first to get the correct ref values.',
        'This is more reliable than CSS selectors.'
    ].join('\n'),
    annotations: {
        title: 'Browser Type Text',
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
        idempotentHint: false,
    },
    parameters: z.object({
        ref: z.string().describe('The ref attribute from the ARIA snapshot (e.g., "23")'),
        element: z.string().describe('Description of the element being typed into for context'),
        text: z.string().describe('Text to type'),
        submit: z.boolean().optional()
            .describe('Whether to submit the form after typing (press Enter)'),
    }),
    execute: async({ref, element, text, submit})=>{
        const browser_session = await require_browser();
        const locator = await browser_session.ref_locator({element, ref});
        await locator.fill(text);
        if (submit)
            await locator.press('Enter');
        const suffix = submit ? ' and submitted the form' : '';
        return 'Successfully typed "'+text+'" into element: '+element
            +' (ref='+ref+')'+suffix;
    },
};

let scraping_browser_screenshot = {
    name: 'scraping_browser_screenshot',
    description: 'Take a screenshot of the current page. Set '
        +'full_page to capture the whole scrollable page.',
    annotations: {
        title: 'Browser Screenshot',
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
        idempotentHint: true,
    },
    parameters: z.object({
        full_page: z.boolean().optional().describe([
            'Whether to screenshot the full page (default: false)',
            'You should avoid fullscreen if it\'s not important, since the '
            +'images can be quite large',
        ].join('\n')),
    }),
    execute: async({full_page=false})=>{
        const page = await (await require_browser()).get_page();
        const buffer = await page.screenshot({fullPage: full_page});
        return {type: 'image', mimeType: 'image/png',
            data: buffer.toString('base64')};
    },
};

let scraping_browser_get_html = {
    name: 'scraping_browser_get_html',
    description: 'Get the HTML content of the current page. Avoid using this '
    +'tool and if used, use full_page option unless it is important to see '
    +'things like script tags since this can be large',
    annotations: {
        title: 'Browser Get HTML',
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
        idempotentHint: true,
    },
    parameters: z.object({
        full_page: z.boolean().optional().describe([
            'Whether to get the full page HTML including head and script tags',
            'Avoid this if you only need the extra HTML, since it can be '
            +'quite large',
        ].join('\n')),
    }),
    execute: async({full_page=false})=>{
        const page = await (await require_browser()).get_page();
        if (!full_page)
            return await page.$eval('body', body=>body.innerHTML);
        const html = await page.content();
        if (!full_page && html)
            return html.split('<body>')[1].split('</body>')[0];
        return html;
    },
};

let scraping_browser_get_text = {
    name: 'scraping_browser_get_text',
    description: 'Get the text content of the current page',
    annotations: {
        title: 'Browser Get Text',
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
        idempotentHint: true,
    },
    parameters: z.object({}),
    execute: async()=>{
        const page = await (await require_browser()).get_page();
        return await page.$eval('body', body=>body.innerText);
    },
};

let scraping_browser_scroll = {
    name: 'scraping_browser_scroll',
    description: 'Scroll to the bottom of the current page',
    annotations: {
        title: 'Browser Scroll',
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
        idempotentHint: true,
    },
    parameters: z.object({}),
    execute: async()=>{
        const page = await (await require_browser()).get_page();
        await page.evaluate(()=>{
            window.scrollTo(0, document.body.scrollHeight);
        });
        return 'Successfully scrolled to the bottom of the page';
    },
};

let scraping_browser_scroll_to_ref = {
    name: 'scraping_browser_scroll_to_ref',
    description: [
        'Scroll to a specific element using its ref from the ARIA snapshot.',
        'Use scraping_browser_snapshot first to get the correct ref values.',
        'This is more reliable than CSS selectors.'
    ].join('\n'),
    annotations: {
        title: 'Browser Scroll to Element',
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
        idempotentHint: true,
    },
    parameters: z.object({
        ref: z.string().describe('The ref attribute from the ARIA snapshot (e.g., "23")'),
        element: z.string().describe('Description of the element to scroll to'),
    }),
    execute: async({ref, element})=>{
        const browser_session = await require_browser();
        const locator = await browser_session.ref_locator({element, ref});
        await locator.scrollIntoViewIfNeeded();
        return `Successfully scrolled to element: ${element} (ref=${ref})`;
    },
};

let scraping_browser_network_requests = {
    name: 'scraping_browser_network_requests',
    description: [
        'Get all network requests made since loading the current page.',
        'Shows HTTP method, URL, status code and status text for each request.',
        'Useful for debugging API calls, tracking data fetching, and '
        +'understanding page behavior.'
    ].join('\n'),
    annotations: {
        title: 'Browser Network Requests',
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
        idempotentHint: true,
    },
    parameters: z.object({}),
    execute: async()=>{
        const browser_session = await require_browser();
        const requests = await browser_session.get_requests();
        if (requests.size==0) 
            return 'No network requests recorded for the current page.';

        const results = [];
        requests.forEach((response, request)=>{
            const result = [];
            result.push(`[${request.method().toUpperCase()}] ${request.url()}`);
            if (response)
                result.push(`=> [${response.status()}] ${response.statusText()}`);

            results.push(result.join(' '));
        });
        
        return [
            `Network Requests (${results.length} total):`,
            '',
            ...results
        ].join('\n');
    },
};

let scraping_browser_wait_for_ref = {
    name: 'scraping_browser_wait_for_ref',
    description: [
        'Wait for an element to be visible using its ref from the ARIA snapshot.',
        'Use scraping_browser_snapshot first to get the correct ref values.',
        'This is more reliable than CSS selectors.'
    ].join('\n'),
    annotations: {
        title: 'Browser Wait for Element',
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
        idempotentHint: true,
    },
    parameters: z.object({
        ref: z.string().describe('The ref attribute from the ARIA snapshot (e.g., "23")'),
        element: z.string().describe('Description of the element being waited for'),
        timeout: z.number().optional()
            .describe('Maximum time to wait in milliseconds (default: 30000)'),
    }),
    execute: async({ref, element, timeout})=>{
        const browser_session = await require_browser();
        const locator = await browser_session.ref_locator({element, ref});
        await locator.waitFor({timeout: timeout || 30000});
        return `Successfully waited for element: ${element} (ref=${ref})`;
    },
};

let scraping_browser_fill_form = {
    name: 'scraping_browser_fill_form',
    description: [
        'Fill multiple form fields in one operation.',
        'Use scraping_browser_snapshot first to get the correct ref values.',
        'This is more efficient than filling fields one by one.'
    ].join('\n'),
    annotations: {
        title: 'Browser Fill Form',
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
        idempotentHint: false,
    },
    parameters: z.object({
        fields: z.array(z.object({
            name: z.string().describe('Human-readable field name'),
            type: z.enum(['textbox', 'checkbox', 'radio', 'combobox',
                'slider']).describe('Type of the field'),
            ref: z.string().describe(
                'Exact target field reference from the page snapshot'),
            value: z.string().describe([
                'Value to fill in the field.',
                'For checkbox: use "true" or "false".',
                'For radio: use "true" to select the option. Any nonblank '
                +'value except "false" (case-insensitive) selects the option '
                +'identified by ref.',
                'For combobox: use the text of the option to select.'
            ].join(' ')),
        })).describe('Fields to fill in'),
    }),
    execute: async({fields})=>{
        const browser_session = await require_browser();
        const results = [];
        for (const field of fields)
        {
            const locator = await browser_session.ref_locator({
                element: field.name,
                ref: field.ref,
            });
            if (field.type=='textbox' || field.type=='slider')
            {
                await locator.fill(field.value);
                results.push(`Filled ${field.name} with "${field.value}"`);
            }
            else if (field.type=='checkbox' || field.type=='radio')
            {
                const radio = field.type=='radio';
                const value = radio ? field.value.trim().toLowerCase()
                    : field.value;
                if (radio && !value)
                {
                    throw new UserError('Radio value cannot be blank. '
                        +'Use "true" to select the option.');
                }
                if (!radio && value!='true' && value!='false')
                    throw new UserError('For checkbox, use "true" or "false".');
                const checked = value!='false';
                await locator.setChecked(checked);
                results.push(`Set ${field.name} to ${checked ? 'checked'
                    : 'unchecked'}`);
            }
            else if (field.type=='combobox')
            {
                await locator.selectOption({label: field.value});
                results.push(`Selected "${field.value}" in ${field.name}`);
            }
        }
        return 'Successfully filled form:\n'+results.join('\n');
    },
};

const session_param = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/).optional()
    .describe('Name of a separate browser for this API key. Use a different '
    +'name for each parallel task. Without it, all calls of this API key '
    +'share one browser.');

// after a reset the page and its refs are gone: only navigate may go on,
// and the record stays until it does
const run_in_session = async(tool, name, args, ctx)=>{
    const reset = resets.get(name);
    if (reset && tool.name!='scraping_browser_navigate')
    {
        throw Object.assign(new Error('the browser of this session closed '
            +`after ${reset_reason(reset)}`), {reason: 'browser_reset'});
    }
    if (busy.has(name))
    {
        throw new UserError('Browser session is busy. Wait for the current '
            +'action to finish, then retry. For an independent task, use '
            +'another session name.');
    }
    // only navigate opens a browser: a blank one would return empty text
    // as a success
    if (tool.name!='scraping_browser_navigate'
        && !browsers.get(name)?.session.has_page())
    {
        throw Object.assign(new Error('no page was opened in this session'),
            {reason: 'browser_reset'});
    }
    // Count names still opening without counting active browsers twice.
    if (!browsers.has(name)
        && new Set([...browsers.keys(), ...busy]).size>=MAX_PER_TOKEN)
    {
        throw Object.assign(new Error(`this API key has ${MAX_PER_TOKEN} `
            +`browsers open; an unused one closes after ${minutes(IDLE_MS)}`),
            {reason: 'browser_limit'});
    }
    busy.add(name);
    try {
        const result = await tool.execute(args, ctx);
        if (!reset)
            return result;
        resets.delete(name);
        return 'Note: the earlier browser of this session closed after '
            +`${reset_reason(reset)}; this is a new browser.\n${result}`;
    } finally {
        busy.delete(name);
        const entry = browsers.get(name);
        if (entry)
            entry.last_used = Date.now();
    }
};

const with_session = tool=>({
    ...tool,
    parameters: tool.parameters.extend({session: session_param}),
    execute: ({session = 'default', ...args}, ctx)=>current_name.run(
        session, ()=>run_in_session(tool, session, args, ctx)),
});

export const tools = [
    scraping_browser_navigate,
    scraping_browser_go_back,
    scraping_browser_go_forward,
    scraping_browser_snapshot,
    scraping_browser_click_ref,
    scraping_browser_hover_ref,
    scraping_browser_type_ref,
    scraping_browser_screenshot,
    scraping_browser_network_requests,
    scraping_browser_wait_for_ref,
    scraping_browser_fill_form,
    scraping_browser_get_text,
    scraping_browser_get_html,
    scraping_browser_scroll,
    scraping_browser_scroll_to_ref,
].map(with_session);
