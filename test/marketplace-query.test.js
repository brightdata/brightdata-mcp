'use strict'; /*jslint node:true es9:true*/
import test from 'node:test';
import assert from 'node:assert/strict';
import {start_query, collect_query, default_trim, record_pages, page_at,
    unknown_names, profiles_per_call}
    from '../src/datasets/marketplace_query.js';
import {max_chars} from '../src/fetch/fetch_api.js';

const REC = {name: 'Acme', website: 'acme.com', employees: 100};
const BIG = {name: 'Big', about: 'x'.repeat(max_chars)};
const CREATED = '2026-12-02T09:26:29.556Z';
// 30 records of about 2,000 characters: over one reply, under two
const MANY = Array.from({length: 30}, (_, id)=>({id, text: 'x'.repeat(2000)}));
const http_error = (status, data = {})=>Object.assign(
    new Error(`HTTP ${status}`),
    {isAxiosError: true, response: {status, data, headers: {}}});
// a clock that only moves when the code sleeps
const fake_clock = ()=>{
    const clock = {ms: 0, sleeps: 0};
    clock.now = ()=>clock.ms;
    clock.sleep = async ms=>{ clock.ms += ms; clock.sleeps++; };
    return clock;
};

test('start_query runs the sync path for searchable datasets', async()=>{
    let created = 0, sent;
    const out = await start_query({
        dataset_id: 'gd_linkedin', filter: {}, records_limit: 10,
        is_searchable: id=>id==='gd_linkedin',
        sync_search: async args=>{ sent = args;
            return {hits: [REC], total_hits: 42}; },
        create: async()=>{ created++; return 'snap_x'; },
    });
    assert.equal(created, 0, 'no collection job for a searchable dataset');
    assert.equal(sent.size, 1, 'one full profile per call');
    assert.deepEqual(out, {status: 'complete', dataset_id: 'gd_linkedin',
        records_returned: 1, total_hits: 42, records: [REC]});
});

test('start_query returns a pending handle for marketplace datasets',
    async()=>{
    const out = await start_query({
        dataset_id: 'gd_crunchbase', filter: {}, records_limit: 10,
        fields: ['name'], is_searchable: ()=>false,
        sync_search: async()=>{ throw new Error('must not run'); },
        create: async()=>'snap_abc',
    });
    assert.equal(out.status, 'pending');
    assert.equal(out.snapshot_id, 'snap_abc');
    assert.deepEqual(out.next, {snapshot_id: 'snap_abc', fields: ['name']},
        'the next call, fields included');
    assert.match(out.note, /collect_dataset with next/);
    assert.ok(!('fields' in out) && !('hint' in out));
    const bare = await start_query({
        dataset_id: 'gd_crunchbase', filter: {}, records_limit: 10,
        is_searchable: ()=>false, create: async()=>'snap_abc',
    });
    assert.deepEqual(bare.next, {snapshot_id: 'snap_abc'});
});

// a profile is billed, so it is never cut, however large
test('start_query never cuts a LinkedIn result', async()=>{
    const out = await start_query({
        dataset_id: 'gd_linkedin', filter: {}, records_limit: 1,
        is_searchable: ()=>true,
        sync_search: async()=>({hits: [BIG], total_hits: 42}),
    });
    assert.deepEqual(out, {status: 'complete', dataset_id: 'gd_linkedin',
        total_hits: 42, records_returned: 1, records: [BIG]});
});

test('start_query asks LinkedIn for 1 profile, or up to 10 with fields',
    async()=>{
    const sizes = [];
    const run = (records_limit, fields)=>start_query({
        dataset_id: 'gd_linkedin', filter: {}, records_limit, fields,
        is_searchable: ()=>true,
        sync_search: async({size})=>{ sizes.push(size);
            return {hits: [], total_hits: 0}; },
    });
    await run(25);
    await run(25, ['name']);
    await run(4, ['name']);
    assert.deepEqual(sizes, [1, 10, 4]);
});

test('start_query continues LinkedIn with search_after until enough',
    async()=>{
    const filter = {name: 'followers', operator: '>', value: 500};
    let sent;
    const run = (args, reply)=>start_query({dataset_id: 'gd_linkedin',
        filter, is_searchable: ()=>true,
        sync_search: async a=>{ sent = a; return reply; }, ...args});
    const first = await run({records_limit: 3},
        {hits: [REC], total_hits: 9, search_after: ['m1']});
    assert.deepEqual(first.next, {dataset_id: 'gd_linkedin', filter,
        records_limit: 2, search_after: ['m1']});
    assert.match(first.note, /2 more wanted.*billed.*query_dataset with next/);
    const second = await run(first.next,
        {hits: [REC], total_hits: 9, search_after: ['m2']});
    assert.deepEqual(sent.search_after, ['m1'], 'continues from the marker');
    assert.equal(second.next.records_limit, 1);
    const with_fields = await run({records_limit: 4, fields: ['name']},
        {hits: [REC, REC], total_hits: 9, search_after: ['m3']});
    assert.ok(!with_fields.next, 'fewer hits than asked: no more to get');
    const last = await run({records_limit: 1},
        {hits: [REC], total_hits: 9, search_after: ['m4']});
    assert.ok(!last.next, 'enough profiles');
    const no_marker = await run({records_limit: 3},
        {hits: [REC], total_hits: 9});
    assert.ok(!no_marker.next, 'no marker: nothing to continue from');
    const kept = await run({records_limit: 5, fields: ['name']},
        {hits: Array(5).fill(REC), total_hits: 9, search_after: ['m5']});
    assert.ok(!kept.next);
    const more = await run({records_limit: 12, fields: ['name']},
        {hits: Array(10).fill(REC), total_hits: 90, search_after: ['m6']});
    assert.deepEqual(more.next, {dataset_id: 'gd_linkedin', filter,
        fields: ['name'], records_limit: 2, search_after: ['m6']});
});

const TYPES = new Map([['name', 'text'], ['city', 'text'],
    ['followers', 'number'], ['experience', 'array'],
    ['current_company', 'object'], ['odd', undefined]]);

test('unknown_names finds names in fields and in every filter leaf', ()=>{
    const filter = {operator: 'and', filters: [
        {name: 'name', operator: '=', value: 'x'},
        {operator: 'or', filters: [
            {name: 'citty', operator: '=', value: 'y'},
            {name: 'experience.title', operator: 'includes', value: 'z'},
            {name: 'skills.name', operator: 'includes', value: 'z'},
            {name: 'citty', operator: '!=', value: 'w'},
        ]},
    ]};
    assert.deepEqual(unknown_names({fields: ['name', 'nmae', 'nmae'],
        filter}, TYPES), {fields: ['nmae'], filter: ['citty', 'skills']});
    assert.equal(unknown_names({fields: ['name', 'odd'],
        filter: {name: 'current_company.name', operator: '=', value: 'a'}},
        TYPES), null, 'a.b is checked by a; a typeless field is known');
    assert.deepEqual(unknown_names({fields: ['experience.title']}, TYPES),
        {fields: ['experience.title'], filter: []}, 'fields are whole keys');
});

test('profiles_per_call allows 10 only for simple chosen fields', ()=>{
    assert.equal(profiles_per_call(undefined, TYPES), 1);
    assert.equal(profiles_per_call([], TYPES), 1);
    assert.equal(profiles_per_call(['name', 'followers'], TYPES), 10);
    for (const big of ['experience', 'current_company', 'odd'])
        assert.equal(profiles_per_call(['name', big], TYPES), 1, big);
    assert.equal(profiles_per_call(['name'], null), 10,
        'no field list: as before');
});

test('start_query refuses unknown names before any billed request',
    async()=>{
    const reads = [];
    const run = dataset_id=>start_query({dataset_id, records_limit: 5,
        fields: ['nmae'], filter: {name: 'citty', operator: '=', value: 1},
        is_searchable: id=>id=='gd_linkedin',
        field_types: async(id, opt)=>{ reads.push(opt?.fresh||false);
            return TYPES; },
        sync_search: async()=>{ throw new Error('must not search'); },
        create: async()=>{ throw new Error('must not start a job'); }});
    for (const id of ['gd_linkedin', 'gd_amz'])
    {
        await assert.rejects(run(id), e=>e.reason=='unknown_names'
            && e.message=='fields: nmae; filter: citty');
    }
    assert.deepEqual(reads, [false, true, false, true],
        'one fresh read before each refusal');
});

test('start_query trusts a fresh list over a stale one', async()=>{
    const stale = new Map([['name', 'text']]);
    const fresh = new Map([...stale, ['new_field', 'text']]);
    const out = await start_query({dataset_id: 'gd_amz', records_limit: 5,
        fields: ['new_field'], filter: {name: 'name', operator: '=', value: 1},
        is_searchable: ()=>false, create: async()=>'snap_new',
        field_types: async(id, opt)=>opt?.fresh ? fresh : stale});
    assert.equal(out.snapshot_id, 'snap_new');
});

test('start_query checks nothing when the field list is unreadable',
    async()=>{
    let reads = 0;
    const out = await start_query({dataset_id: 'gd_amz', records_limit: 5,
        fields: ['anything'], filter: {name: 'x', operator: '=', value: 1},
        is_searchable: ()=>false, create: async()=>'snap_ok',
        field_types: async()=>{ reads++; return null; }});
    assert.equal(out.snapshot_id, 'snap_ok');
    assert.equal(reads, 1, 'no second read for a list that failed');
});

test('start_query sizes LinkedIn calls by the chosen fields\' types',
    async()=>{
    const sizes = [];
    const run = (records_limit, fields)=>start_query({
        dataset_id: 'gd_linkedin', records_limit, fields,
        filter: {name: 'followers', operator: '>', value: 500},
        is_searchable: ()=>true, field_types: async()=>TYPES,
        sync_search: async({size})=>{ sizes.push(size);
            return {hits: [], total_hits: 0}; }});
    await run(25, ['name', 'city']);
    await run(4, ['name', 'city']);
    await run(25, ['name', 'experience']);
    await run(25);
    assert.deepEqual(sizes, [10, 4, 1, 1]);
});

test('a LinkedIn next passes the check and continues', async()=>{
    const filter = {name: 'followers', operator: '>', value: 500};
    let sent;
    const run = args=>start_query({filter, is_searchable: ()=>true,
        field_types: async()=>TYPES,
        sync_search: async a=>{ sent = a;
            return {hits: Array(a.size).fill(REC), total_hits: 90,
                search_after: ['m1']}; }, ...args});
    const first = await run({dataset_id: 'gd_linkedin', records_limit: 12,
        fields: ['name', 'city']});
    const second = await run(first.next);
    assert.deepEqual(sent.search_after, ['m1']);
    assert.equal(second.records_returned, 2);
});

test('start_query: the documented "no match" 422 is 0 records', async()=>{
    const out = await start_query({
        dataset_id: 'gd_x', filter: {}, records_limit: 5,
        is_searchable: ()=>false,
        create: async()=>{ throw http_error(422,
            {error: 'Provided filter did not match any records'}); },
    });
    assert.deepEqual(out, {status: 'complete', dataset_id: 'gd_x',
        records_returned: 0, records: []});
});

test('start_query passes other API errors on, other 422s included',
    async()=>{
    for (const [status, data] of [[402, {}], [422, {}],
        [422, {error: 'Unprocessable filter'}],
        [422, {error: 'Filter matched 0 records'}]])
    {
        await assert.rejects(start_query({
            dataset_id: 'gd_x', filter: {}, records_limit: 5,
            is_searchable: ()=>false,
            create: async()=>{ throw http_error(status, data); },
        }), new RegExp(`HTTP ${status}`));
    }
});

test('start_query throws when no snapshot_id comes back', async()=>{
    await assert.rejects(start_query({
        dataset_id: 'gd_x', filter: {}, records_limit: 5,
        is_searchable: ()=>false, create: async()=>undefined,
    }), /No snapshot_id/);
});

test('start_query calls create with exactly the API body keys', async()=>{
    let seen = null;
    await start_query({
        dataset_id: 'gd_x', filter: {name: 'a', operator: 'is_not_null'},
        records_limit: 7, is_searchable: ()=>false,
        create: async args=>{ seen = args; return 'snap_1'; },
    });
    assert.deepEqual(Object.keys(seen).sort(),
        ['dataset_id', 'filter', 'records_limit'],
        'the filter API rejects any other body key');
});

test('collect_query returns records once the job is ready', async()=>{
    const clock = fake_clock();
    let polls = 0;
    const out = await collect_query({
        snapshot_id: 'snap_1', now: clock.now, sleep: clock.sleep,
        poll: async()=>(++polls<2 ? {status: 'building', created: CREATED}
            : {status: 'ready', dataset_id: 'gd_x'}),
        download: async()=>[REC, REC],
    });
    assert.deepEqual(out, {status: 'complete', dataset_id: 'gd_x',
        records_returned: 2, snapshot_id: 'snap_1', records: [REC, REC]});
});

test('collect_query reports pending (not an error) after wait_seconds',
    async()=>{
    const clock = fake_clock();
    const out = await collect_query({
        snapshot_id: 'snap_2', wait_seconds: 6, poll_interval_ms: 3000,
        now: clock.now, sleep: clock.sleep,
        poll: async()=>({status: 'building', created: CREATED}),
        download: async()=>{ throw new Error('must not download'); },
    });
    assert.equal(out.status, 'pending');
    assert.equal(out.snapshot_id, 'snap_2');
    assert.match(out.note, /"building".*call collect_dataset with next/i);
    assert.deepEqual(out.next, {snapshot_id: 'snap_2'});
    assert.equal(clock.ms, 6000, 'waited wait_seconds, no longer');
});

test('collect_query counts the time its API calls take', async()=>{
    const clock = fake_clock();
    let polls = 0;
    await collect_query({
        snapshot_id: 'snap_3', wait_seconds: 10, poll_interval_ms: 1000,
        now: clock.now, sleep: clock.sleep,
        poll: async()=>{ polls++; clock.ms += 4000;
            return {status: 'building', created: CREATED}; },
        download: async()=>[],
    });
    // 4 s polls: at 0, 5 and 10 s, so done by 14 s, not after 10 polls
    assert.equal(polls, 3);
    assert.equal(clock.ms, 14000);
});

test('collect_query with wait_seconds 0 checks once', async()=>{
    const clock = fake_clock();
    const out = await collect_query({
        snapshot_id: 'snap_4', wait_seconds: 0,
        now: clock.now, sleep: clock.sleep,
        poll: async()=>({status: 'scheduled', created: CREATED}),
        download: async()=>[],
    });
    assert.equal(out.status, 'pending');
    assert.equal(clock.sleeps, 0);
});

test('collect_query throws on a failed job, with its error code', async()=>{
    await assert.rejects(collect_query({
        snapshot_id: 'snap_5', sleep: async()=>{},
        poll: async()=>({status: 'failed', error: 'Build snapshot timeout',
            error_code: 'build_snapshot_timeout'}),
        download: async()=>[],
    }), e=>e.reason=='collection_failed'
        && e.message=='build_snapshot_timeout: Build snapshot timeout');
});

test('collect_query returns 0 records when the filter matched nothing',
    async()=>{
    // as seen live: the job fails with this warning, at no cost
    const out = await collect_query({
        snapshot_id: 'snap_6', sleep: async()=>{},
        poll: async()=>({status: 'failed', dataset_id: 'gd_x', cost: 0,
            warning: 'Provided filter did not match any records',
            warning_code: 'no_records_found'}),
        download: async()=>{ throw new Error('must not download'); },
    });
    assert.deepEqual(out, {status: 'complete', dataset_id: 'gd_x',
        records_returned: 0, snapshot_id: 'snap_6', records: []});
});

test('collect_query hands the job over once it has run 5 minutes',
    async()=>{
    const clock = fake_clock();
    clock.ms = Date.parse(CREATED)+290*1000;
    await assert.rejects(collect_query({
        snapshot_id: 'snap_7', now: clock.now, sleep: clock.sleep,
        poll: async()=>({status: 'building', created: CREATED}),
        download: async()=>{ throw new Error('must not download'); },
    }), e=>e.reason=='still_running'
        && e.message=='running for 5 minutes, status "building"');
    assert.equal(clock.ms, Date.parse(CREATED)+302*1000,
        'stops at the first check past 5 minutes');
});

test('collect_query answers at once for a job past 5 minutes', async()=>{
    const clock = fake_clock();
    clock.ms = Date.parse(CREATED)+97*60*1000;
    await assert.rejects(collect_query({
        snapshot_id: 'snap_8', now: clock.now, sleep: clock.sleep,
        poll: async()=>({status: 'building', created: CREATED}),
        download: async()=>[],
    }), /running for 97 minutes/);
    assert.equal(clock.sleeps, 0);
});

test('collect_query pages a result over max_chars, next by next',
    async()=>{
    const calls = {poll: 0, download: 0};
    const collect = args=>collect_query({snapshot_id: 'snap_9',
        sleep: async()=>{},
        poll: async()=>{ calls.poll++;
            return {status: 'ready', dataset_id: 'gd_x'}; },
        download: async()=>{ calls.download++; return MANY; }, ...args});
    const first = await collect({fields: ['id', 'text']});
    assert.equal(first.dataset_id, 'gd_x');
    assert.deepEqual(first.size, {records: 30,
        chars: record_pages(MANY).chars});
    assert.deepEqual(first.fields, ['id', 'text'], 'field names, page 1');
    assert.match(first.note, /^Records 1-\d+ of 30 \(part 1 of 2\)\. Call /);
    assert.deepEqual(Object.keys(first.next), ['snapshot_id', 'start',
        'fields']);
    const second = await collect(first.next);
    assert.ok(!second.next, 'the last part');
    assert.match(second.note, /This is the last part\.$/);
    assert.ok(!('fields' in second) && !('dataset_id' in second));
    assert.deepEqual([...first.records, ...second.records], MANY);
    assert.deepEqual(calls, {poll: 1, download: 2},
        'part 2 skips the status check');
});

test('collect_query rejects a start that is not a part', async()=>{
    for (const start of [1, 999999])
    {
        await assert.rejects(collect_query({snapshot_id: 'snap_9', start,
            fields: ['id'], poll: async()=>{ throw new Error('no poll'); },
            download: async()=>MANY}), e=>e.reason=='bad_start'
            && /with fields \[id\]/.test(e.message));
    }
});

// part 1 already had records, so an empty later download is a bad reply,
// not a bad start
test('collect_query rejects an empty download of a later part', async()=>{
    await assert.rejects(collect_query({snapshot_id: 'snap_9', start: 40000,
        poll: async()=>{ throw new Error('no poll'); },
        download: async()=>[]}), e=>e.reason=='bad_download'
        && /part at 40000/.test(e.message));
});

test('collect_query: a 202 on a later part asks to call again', async()=>{
    const out = await collect_query({snapshot_id: 'snap_9', start: 40000,
        fields: ['id'], poll: async()=>{ throw new Error('no poll'); },
        download: async()=>null});
    assert.equal(out.status, 'pending');
    assert.deepEqual(out.next, {snapshot_id: 'snap_9', start: 40000,
        fields: ['id']});
});

// the call's deadline cancelled the request: call again, not an error
test('collect_query returns next when the call runs out of time',
    async()=>{
    const cancelled = async()=>{ throw Object.assign(new Error('canceled'),
        {code: 'ERR_CANCELED'}); };
    const polling = await collect_query({snapshot_id: 'snap_t',
        fields: ['id'], timed_out: ()=>true, poll: cancelled,
        download: cancelled});
    assert.equal(polling.status, 'pending');
    assert.match(polling.note, /ran out of time/);
    assert.deepEqual(polling.next, {snapshot_id: 'snap_t', fields: ['id']});
    assert.ok(!('dataset_id' in polling), 'no status was read');
    const downloading = await collect_query({snapshot_id: 'snap_t',
        timed_out: ()=>true, sleep: async()=>{},
        poll: async()=>({status: 'ready', dataset_id: 'gd_x'}),
        download: cancelled});
    assert.equal(downloading.dataset_id, 'gd_x');
    assert.deepEqual(downloading.next, {snapshot_id: 'snap_t'});
    const later = await collect_query({snapshot_id: 'snap_t', start: 40000,
        timed_out: ()=>true, poll: cancelled, download: cancelled});
    assert.deepEqual(later.next, {snapshot_id: 'snap_t', start: 40000});
    // a client cancel is not a time-out
    await assert.rejects(collect_query({snapshot_id: 'snap_t',
        timed_out: ()=>false, poll: cancelled, download: cancelled}),
        /canceled/);
});

// a finished job whose file is still being prepared is waited for, not
// handed over as "still running"
test('collect_query keeps waiting on a ready job past 5 minutes', async()=>{
    const clock = fake_clock();
    clock.ms = Date.parse(CREATED)+10*60*1000;
    const out = await collect_query({snapshot_id: 'snap_13', wait_seconds: 6,
        now: clock.now, sleep: clock.sleep,
        poll: async()=>({status: 'ready', dataset_id: 'gd_x',
            created: CREATED}),
        download: async()=>null});
    assert.equal(out.status, 'pending');
    assert.match(out.note, /preparing the download/);
    assert.deepEqual(out.next, {snapshot_id: 'snap_13'});
});

// an expired or cancelled job must not be handed over as still running
test('collect_query reports a status it does not know', async()=>{
    for (const [info, message] of [[{status: 'expired'}, 'status "expired"'],
        [{}, 'status "missing"']])
    {
        await assert.rejects(collect_query({
            snapshot_id: 'snap_10', sleep: async()=>{},
            poll: async()=>info,
            download: async()=>{ throw new Error('must not download'); },
        }), e=>e.reason=='unknown_status' && e.message==message);
    }
});

// only the statuses Bright Data documents count as running
test('collect_query treats undocumented statuses as unknown', async()=>{
    for (const status of ['running', 'starting'])
    {
        await assert.rejects(collect_query({
            snapshot_id: 'snap_14', sleep: async()=>{},
            poll: async()=>({status, created: CREATED}),
            download: async()=>{ throw new Error('must not download'); },
        }), e=>e.reason=='unknown_status');
    }
});

// with no start time the job can't be aged, so it is handed over at once
test('collect_query hands over a running job with no created time',
    async()=>{
    const clock = fake_clock();
    await assert.rejects(collect_query({
        snapshot_id: 'snap_15', now: clock.now, sleep: clock.sleep,
        poll: async()=>({status: 'building'}),
        download: async()=>{ throw new Error('must not download'); },
    }), e=>e.reason=='no_start_time'
        && e.message=='status "building", no created time');
    assert.equal(clock.sleeps, 0);
});

// 0 records means "nothing matched", so an empty download can't pass as it
test('collect_query rejects an empty download of a non-empty snapshot',
    async()=>{
    await assert.rejects(collect_query({
        snapshot_id: 'snap_11', sleep: async()=>{},
        poll: async()=>({status: 'ready', dataset_id: 'gd_x',
            dataset_size: 3}),
        download: async()=>[],
    }), e=>e.reason=='bad_download' && /has 3 records/.test(e.message));
});

test('collect_query waits while the download is being prepared', async()=>{
    const clock = fake_clock();
    let downloads = 0;
    const out = await collect_query({
        snapshot_id: 'snap_12', now: clock.now, sleep: clock.sleep,
        poll: async()=>({status: 'ready', dataset_id: 'gd_x'}),
        download: async()=>(++downloads<2 ? null : [REC]),
    });
    assert.equal(downloads, 2);
    assert.equal(out.records_returned, 1);
    assert.equal(clock.sleeps, 1);
});

test('default_trim keeps only requested fields', ()=>{
    assert.deepEqual(default_trim([REC], ['name', 'employees']),
        [{name: 'Acme', employees: 100}]);
    assert.deepEqual(default_trim([REC], undefined), [REC],
        'no fields -> untouched');
});

test('default_trim tolerates partially unknown fields', ()=>{
    assert.deepEqual(default_trim([REC], ['name', 'nope']), [{name: 'Acme'}]);
});

test('default_trim throws when no requested field exists', ()=>{
    assert.throws(()=>default_trim([REC], ['nope', 'also_nope']),
        e=>e.reason=='unknown_fields' && /nope, also_nope/.test(e.message));
});

test('default_trim keeps an empty result empty', ()=>{
    assert.deepEqual(default_trim([], ['name']), []);
});

test('record_pages keeps a result that fits in one part', ()=>{
    const {parts, chars} = record_pages([REC, REC, REC]);
    assert.equal(parts.length, 1);
    assert.deepEqual(parts[0], {start: 0, end: chars, first: 0, last: 2});
});

test('record_pages cuts between records, each part within max', ()=>{
    const {lines, parts} = record_pages(MANY);
    const layout = lines.join('\n');
    let next = 0;
    for (const part of parts)
    {
        assert.equal(part.start, lines.slice(0, part.first)
            .reduce((n, line)=>n+line.length+1, 0), 'start is the offset');
        assert.ok(part.end-part.start<=max_chars);
        assert.equal(layout.slice(part.start, part.end),
            lines.slice(part.first, part.last+1).join('\n'));
        assert.equal(part.first, next, 'no record skipped or repeated');
        next = part.last+1;
    }
    assert.equal(next, MANY.length);
    assert.deepEqual(record_pages(MANY), record_pages(MANY), 'deterministic');
});

test('record_pages splits only a record larger than a part', ()=>{
    const huge = {about: 'y'.repeat(100000)};
    const records = [REC, huge, REC];
    const {parts} = record_pages(records);
    const slices = parts.filter(p=>p.record===1);
    assert.equal(slices.length, 3);
    assert.deepEqual(parts[0], {start: 0, end: JSON.stringify(REC).length,
        first: 0, last: 0});
    assert.equal(parts.at(-1).first, 2, 'whole records resume after it');
    const text = slices.map(p=>page_at(records, p.start).text).join('');
    assert.deepEqual(JSON.parse(text), huge, 'the slices rebuild it');
});

test('page_at gives each part its position and next start', ()=>{
    const {parts} = record_pages(MANY);
    const first = page_at(MANY, 0);
    assert.equal(first.index, 0);
    assert.equal(first.count, parts.length);
    assert.equal(first.next_start, parts[1].start);
    assert.equal(page_at(MANY, parts.at(-1).start).next_start, undefined);
    for (const start of [-1, 1, 10**7])
    {
        assert.throws(()=>page_at(MANY, start), e=>e.reason=='bad_start'
            && /with all fields/.test(e.message));
    }
});
