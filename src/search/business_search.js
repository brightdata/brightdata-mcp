'use strict'; /*jslint node:true es9:true*/
import {z} from 'zod';
import {tool_error} from '../errors.js';

const BUSINESS_SEARCH_TIMEOUT_MS = 50*1000;

export const BUSINESS_SEARCH_RULES = [
    {kind: 'timeout', title: 'Search timed out',
        what: 'Business Search didn\'t answer within 50 s',
        todo: 'Narrow the query, or use mode ludicrous with exact filters.'},
    {status: 403, details: /Access denied/,
        title: 'Business Search not enabled',
        what: 'this account cannot use Business Search (beta, needs an '
            +'account with a business email)',
        todo: 'To find companies or people, use search_dataset (exact '
            +'filters on LinkedIn company and people datasets); for one '
            +'known profile, use run_scraper with its URL.'},
    {status: 500, details: /search backend request failed/,
        title: 'Search failed',
        what: 'Business Search couldn\'t run this query',
        todo: 'Rephrase the query, or use mode ludicrous with exact '
            +'filters. Don\'t retry the same request.'},
    {status: 502, title: 'Query not understood',
        what: 'Business Search couldn\'t interpret the query',
        todo: 'Rephrase the query, or use mode ludicrous with exact '
            +'filters.'},
    {status: 504, title: 'Search timed out',
        what: 'Business Search didn\'t finish in time',
        todo: 'Narrow the query, for example add a filter.'},
];

// Web errors are tagged step web, company and people errors step business
// (see run_search), so each category gets its own advice.
const WEB_RULES = [
    {kind: 'timeout', step: 'web', title: 'Search timed out',
        what: 'Search didn\'t answer within 50 s',
        todo: 'Use fewer filters or a shorter query.'},
    {status: 500, step: 'web', details: /search backend request failed/,
        title: 'Search failed', what: 'Search couldn\'t run this query',
        todo: 'Rephrase the query or use fewer filters. Don\'t retry the '
            +'same request.'},
    {status: 504, step: 'web', title: 'Search timed out',
        what: 'Search didn\'t finish in time',
        todo: 'Use fewer filters, for example fewer domains.'},
];

export const SEARCH_RULES = [...WEB_RULES,
    {status: 403, details: /Access denied/, title: 'Search not enabled',
        what: 'this account cannot use Bright Data search',
        todo: 'For web pages, use search_engine. To find companies or '
            +'people, use search_dataset (exact filters on LinkedIn company '
            +'and people datasets).'},
    ...BUSINESS_SEARCH_RULES.filter(r=>r.status!=403)
        .map(r=>({...r, step: 'business'})),
];

const ARG_RULES = {
    query: {title: 'Invalid argument',
        what: 'mode ludicrous takes a JSON object; instant and smart take '
            +'plain text',
        todo: 'Change the query or the mode.'},
    long: {title: 'Invalid argument',
        what: 'instant and smart take a query of 200 characters or less',
        todo: 'Shorten the query, or use mode ludicrous.'},
    window: {title: 'Invalid argument',
        what: 'Instant and Smart reach only the first 100 matches',
        todo: 'Use mode ludicrous to page further.'},
    full: {title: 'Invalid argument',
        what: 'view full allows limit 5 or less',
        todo: 'Use summary or a field list for more records.'},
    web_only: {title: 'Invalid argument',
        what: 'mode and view apply to company and people only',
        todo: 'Remove them for web search.'},
    web_query: {title: 'Invalid argument',
        what: 'web search takes plain text of 1024 characters or less',
        todo: 'Send the query as shorter text.'},
    filters: {title: 'Invalid argument',
        what: 'filters apply to web search only',
        todo: 'Remove filters, or use category web.'},
    domain: {title: 'Invalid argument',
        what: 'domains take host names such as bbc.com; wildcards and '
            +'top-level domains are not supported',
        todo: 'Fix the domain.'},
    overlap: {title: 'Invalid argument',
        what: 'a domain is in both domains and exclude_domains',
        todo: 'Remove it from one list.'},
    dates: {title: 'Invalid argument',
        what: 'published_after must be earlier than published_before',
        todo: 'Fix the dates.'},
};

const description = [
    'Deprecated: use search with category company or people.',
    'Find companies or people (LinkedIn data) by description or criteria. '
        +'Ranked results in one call. First choice to find companies or '
        +'people.',
    'Up to 10 records per call; each call is billed.',
    'Result: JSON with meta and documents. meta.matched is a lower bound, '
        +'not a total. meta.coverage_percent below 100 means a partial '
        +'result. Empty documents means no match, not that the company or '
        +'person does not exist. A missing field means no stored value.',
].join('\n');

const query_desc = [
    'instant and smart: plain text, 1-200 characters, for example '
        +'"fintech startups in Berlin". ludicrous: a JSON object.',
    'Operators: {"and": [..]}, {"or": [..]}, {"not": cond}, '
        +'{"equals": {field: value}}, {"in": {field: [values]}}, '
        +'{"range": {field: {">=": n, "<=": n}}}, '
        +'{"text": {field: "words"}} or '
        +'{"text": {field: {"value": "words", "mode": "all"}}}.',
    'Text modes: top-bm25 (default, ranked partial match), all (every word '
        +'must match), all-or-top-bm25 (all words first, then partial '
        +'matches). No phrase match.',
    'Example: {"and": [{"text": {"industry": "software"}}, '
        +'{"in": {"headquarters_country_code": ["US", "GB"]}}]}',
    'Company fields. text: name industry about slogan specialties '
        +'headquarters_location. equals/in: headquarters_country_code '
        +'funding_stage. equals: headquarters_city organization_type. in: '
        +'offices_country_codes offices_cities. range: employees_in_linkedin '
        +'company_size_from company_size_to funding_raised '
        +'linkedin_followers. range/equals: founded_year.',
    'funding_stage values: pre-seed seed angel series-a series-b series-c '
        +'series-d series-e series-unknown grant debt convertible-note '
        +'crowdfunding non-equity-assistance corporate-round private-equity '
        +'undisclosed.',
    'People fields. text: name current_title about location '
        +'current_company_name current_company_industry past_job_titles '
        +'past_company_names certification_names education_schools '
        +'education_details all_text role company skill. equals/in: city '
        +'country_code linkedin_person_id. range: current_tenure_months '
        +'followers. range/equals/in: experience_years.',
    'Each field list belongs to one category.',
].join('\n');

const mode_desc = [
    'How the query runs. Default instant.',
    'instant: query is plain text. An AI planner turns it into filters and '
        +'ranks the matches. Use it for most questions.',
    'smart: as instant, then an AI reranks the best 50 matches for fit to '
        +'the question. Slower and costs more. Use it when the order '
        +'matters, for example "the best fit" or "the most relevant".',
    'ludicrous: query is a JSON object (see query). Exact filters, no AI, '
        +'fastest. Use it when you know the fields and values, when '
        +'instant gives wrong matches, or to page past 100 matches.',
].join('\n');

const view_desc = [
    'Which fields each record returns. Default summary.',
    'summary: the main fields.',
    '  company: company_id url name slogan about industry specialties '
        +'organization_type company_size_from company_size_to founded_year '
        +'headquarters_location headquarters_country_code offices_cities '
        +'linkedin_followers employees_in_linkedin funding_stage '
        +'funding_raised domain website logo scraped_at.',
    '  people: name url current_title current_company_name '
        +'current_tenure_months about past_job_titles location city '
        +'country_code experience_years followers connections.',
    'full: all fields, the summary fields plus others, for example the '
        +'fields below. Records are large: use limit 5 or less.',
    '  company: headquarters_city offices_country_codes offices_addresses '
        +'directions_urls alumni_count alumni_information '
        +'linkedin_follower_to_employee_ratio investor_names crunchbase_id '
        +'image linkedin_id.',
    '  people: first_name recommendations_count recommendations influencer '
        +'patent_count past_company_names education_schools '
        +'education_details certification_names languages '
        +'current_company_industry current_company_specialties '
        +'current_company_description current_company_slogan '
        +'current_company_headquarters current_company_country_code '
        +'current_company_size_from current_company_size_to '
        +'current_company_funding_stage current_company_funding_raised '
        +'avatar linkedin_num_id linkedin_person_id.',
    '{"fields": [..]}: only the named fields, any of the summary or full '
        +'fields of the category. The smallest result. Example for people: '
        +'{"fields": ["name", "url", "current_title", '
        +'"current_company_name"]}.',
].join('\n');

const default_limit = view=>view=='full' ? 5 : 10;

// some clients send an object argument as a JSON string
const as_query = (query, mode)=>{
    if (mode!='ludicrous' || typeof query!='string')
        return query;
    try {
        const parsed = JSON.parse(query);
        return parsed?.constructor==Object ? parsed : query;
    } catch(e){ return query; }
};

// The API matches bare host names only: "www.bbc.com" matches nothing and
// a URL fails validation. Lists may come comma or line separated.
const clean_domain = value=>{
    const raw = value.trim().toLowerCase();
    try {
        const url = new URL(raw.includes('://') ? raw : 'http://'+raw);
        return url.hostname.replace(/^www\./, '').replace(/\.$/, '');
    } catch(e){ return raw; }
};

export const clean_domains = list=>[...new Set(list
    .flatMap(v=>v.split(/[\s,]+/)).filter(Boolean).map(clean_domain)
    .filter(Boolean))];

// a bare year is the first day of that year, not epoch seconds
const as_date = v=>/^\d{4}$/.test(String(v)) ? `${v}-01-01` : v;

const date_ms = v=>typeof v=='number' ? v*1000 : Date.parse(v);

const clean_filters = filters=>{
    const res = {...filters};
    for (const key of ['domains', 'exclude_domains'])
    {
        if (res[key])
            res[key] = clean_domains(res[key]);
    }
    for (const key of ['published_after', 'published_before'])
    {
        if (res[key]!==undefined)
            res[key] = as_date(res[key]);
    }
    return res;
};

const check_business = (args, ctx)=>{
    const limit = args.limit ?? default_limit(args.view);
    const query = as_query(args.query, args.mode);
    const issue = (path, rule)=>ctx.addIssue({code: z.ZodIssueCode.custom,
        path: [path], message: tool_error(rule, `mode ${args.mode}, `
            +`offset ${args.offset}, limit ${limit}`)});
    if ((typeof query=='string')==(args.mode=='ludicrous'))
        issue('query', ARG_RULES.query);
    else if (typeof query=='string' && query.length>200)
        issue('query', ARG_RULES.long);
    if (args.mode!='ludicrous' && args.offset+limit>100)
        issue('offset', ARG_RULES.window);
    if (args.view=='full' && limit>5)
        issue('limit', ARG_RULES.full);
};

const check_web = (args, ctx)=>{
    const issue = (path, rule, details)=>ctx.addIssue({
        code: z.ZodIssueCode.custom, path: [path],
        message: tool_error(rule, details)});
    const extra = ['mode', 'view'].filter(k=>args[k]!==undefined);
    if (extra.length)
        issue(extra[0], ARG_RULES.web_only, extra.join(', '));
    if (typeof args.query!='string' || args.query.length>1024)
        issue('query', ARG_RULES.web_query, typeof args.query=='string'
            ? `${args.query.length} characters` : 'query is an object');
    const f = clean_filters(args.filters ?? {});
    const bad = [...f.domains??[], ...f.exclude_domains??[]]
        .find(d=>!/^[\w-]+(\.[\w-]+)+$/.test(d));
    if (bad)
        issue('filters', ARG_RULES.domain, `"${bad}"`);
    const both = f.domains?.find(d=>f.exclude_domains?.includes(d));
    if (both)
        issue('filters', ARG_RULES.overlap, both);
    if (date_ms(f.published_after)>=date_ms(f.published_before))
    {
        issue('filters', ARG_RULES.dates, `${f.published_after}, `
            +`${f.published_before}`);
    }
};

const view = z.union([z.enum(['summary', 'full']),
    z.object({fields: z.array(z.string()).min(1)}).strict()]);

const query = z.union([z.string().trim().min(1),
    z.object({}).catchall(z.unknown())]);

const offset_desc = 'Records to skip, default 0. For the next page, add '
    +'limit to offset. instant and smart: offset+limit 100 or less. '
    +'ludicrous: offset 1000 or less.';

export const business_search_schema = z.object({
    category: z.enum(['company', 'people'])
        .describe('company or people. Required.'),
    query: query.describe(query_desc),
    mode: z.enum(['instant', 'smart', 'ludicrous']).default('instant')
        .describe(mode_desc),
    view: view.default('summary').describe(view_desc),
    offset: z.number().int().min(0).max(1000).default(0)
        .describe(offset_desc),
    limit: z.number().int().min(1).max(10).optional()
        .describe('Records per call, 1-10. Default 10, or 5 with view full. '
            +'With view full: 5 or less.'),
}).strict().superRefine(check_business);

const list = desc=>z.array(z.string().trim().min(1)).min(1).optional()
    .describe(desc);

const date = desc=>z.union([z.string().trim().min(1),
    z.number().int().min(0)]).optional().describe(desc);

const filters = z.object({
    domains: list('Only pages from these sites: host names such as '
        +'bbc.com. A subdomain such as uk.example.com is a separate site.'),
    exclude_domains: list('No pages from these sites, written as for '
        +'domains.'),
    regions: list('Pages captured from these countries: ISO 3166-1 '
        +'alpha-2 codes such as US, GB.'),
    doc_languages: list('Pages in these languages: ISO 639-1 codes such as '
        +'en, de.'),
    categories: list('Page topics, lowercase keywords such as news, '
        +'technology. Not the search category. Some results carry labels '
        +'with capitals or spaces, such as "Computer and Internet Info": '
        +'those labels match nothing as a filter, in any spelling.'),
    published_after: date('Published at or after: ISO 8601 date such as '
        +'2026-01-01, a year such as 2026, or epoch seconds. Leaves out '
        +'pages without a published date.'),
    published_before: date('Published before, written as for '
        +'published_after.'),
}).strict();

export const bright_search_schema = z.object({
    query: query.describe('web: plain text, 1-1024 characters. company and '
        +'people:\n'+query_desc),
    category: z.enum(['web', 'company', 'people']).default('web')
        .describe('What to search. web (default): web pages. company or '
            +'people: LinkedIn companies or people.'),
    filters: filters.optional().describe('web only. All filters must match.'),
    mode: z.enum(['instant', 'smart', 'ludicrous']).optional()
        .describe('company and people only.\n'+mode_desc),
    view: view.optional().describe('company and people only.\n'+view_desc),
    offset: z.number().int().min(0).max(1000).default(0)
        .describe('Results to skip, default 0. For the next page, add limit '
            +'to offset. web: offset 1000 or less. company and people: '
            +offset_desc.slice(offset_desc.indexOf('instant'))),
    limit: z.number().int().min(1).max(10).optional()
        .describe('Results per call, 1-10. Default 10, or 5 with view full.'),
}).strict().superRefine((args, ctx)=>{
    if (args.category=='web')
        return check_web(args, ctx);
    if (args.filters)
    {
        ctx.addIssue({code: z.ZodIssueCode.custom, path: ['filters'],
            message: tool_error(ARG_RULES.filters, args.category)});
    }
    check_business({...args, mode: args.mode ?? 'instant',
        view: args.view ?? 'summary'}, ctx);
});

const search_description = [
    'Search with Bright Data search. category web (default): web pages '
        +'from the Bright Data index, ranked by fit to the query. category '
        +'company or people: LinkedIn companies or people by description or '
        +'criteria.',
    'For Google, Bing or Yandex results, use search_engine.',
    'Up to 10 results per call; each call is billed.',
    'Result: JSON with meta and documents. Web documents have data (title, '
        +'url, description, domain, language, category, published_at in '
        +'epoch seconds) and a snippet. meta.matched is a lower bound, not '
        +'a total. Empty documents means no match.',
].join('\n');

const web_body = args=>{
    const body = {mode: 'ludicrous', query: args.query, view: 'summary',
        snippet: true, limit: args.limit ?? 10, offset: args.offset};
    if (args.filters)
        body.filters = clean_filters(args.filters);
    return body;
};

const business_body = args=>{
    const mode = args.mode ?? 'instant', view = args.view ?? 'summary';
    return {mode, view, offset: args.offset,
        limit: args.limit ?? default_limit(view),
        query: as_query(args.query, mode)};
};

// One code path for search and the deprecated business_search
const search_tool = ({name, title, description, parameters, rules,
    openWorldHint})=>({tool_fn, headers, request})=>({
    name,
    description,
    annotations: {title, readOnlyHint: true, destructiveHint: false,
        openWorldHint, idempotentHint: true},
    parameters,
    execute: tool_fn(name, async({category = 'web', ...args}, ctx)=>{
        const web = category=='web';
        try {
            const res = await request({
                url: `https://api.brightdata.com/search/${category}`,
                method: 'POST',
                data: web ? web_body(args) : business_body(args),
                timeout: BUSINESS_SEARCH_TIMEOUT_MS,
                headers: {
                    ...headers(ctx, name),
                    'Content-Type': 'application/json',
                },
            }, ctx);
            return JSON.stringify(res.data);
        } catch(e){
            throw Object.assign(e, {step: web ? 'web' : 'business'});
        }
    }, rules),
});

export const business_search_tool = search_tool({name: 'business_search',
    title: 'Business Search', description,
    parameters: business_search_schema, rules: BUSINESS_SEARCH_RULES,
    openWorldHint: false});

export const bright_search_tool = search_tool({name: 'search',
    title: 'Search', description: search_description,
    parameters: bright_search_schema, rules: SEARCH_RULES, openWorldHint: true});
