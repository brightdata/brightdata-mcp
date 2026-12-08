'use strict'; /*jslint node:true es9:true*/
import test from 'node:test';
import assert from 'node:assert/strict';
import {start_query, collect_query, default_trim, MAX_REPLY_CHARS}
    from '../src/datasets/marketplace_query.js';

const REC = {name: 'Acme', website: 'acme.com', employees: 100};
const BIG = {name: 'Big', about: 'x'.repeat(MAX_REPLY_CHARS)};
const CREATED = '2026-12-02T09:26:29.556Z';
const SAVED = {records_file: '/tmp/r.txt', records_format: 'fmt'};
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
    let created = 0;
    const out = await start_query({
        dataset_id: 'gd_linkedin', filter: {}, records_limit: 10,
        is_searchable: id=>id==='gd_linkedin',
        sync_search: async()=>({hits: [REC], total_hits: 42}),
        create: async()=>{ created++; return 'snap_x'; },
    });
    assert.equal(created, 0, 'no collection job for a searchable dataset');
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
    assert.deepEqual(out.fields, ['name'], 'the fields to collect with');
    assert.match(out.hint, /collect_dataset/);
});

test('start_query saves a large LinkedIn result to a file', async()=>{
    let saved;
    const out = await start_query({
        dataset_id: 'gd_linkedin', filter: {}, records_limit: 10,
        is_searchable: ()=>true,
        sync_search: async()=>({hits: [BIG], total_hits: 42}),
        save: async(records, name, key)=>{ saved = {records, name, key};
            return SAVED; },
    });
    // the key holds the whole request, so other queries get other files
    assert.deepEqual(saved, {records: [BIG], name: 'gd_linkedin',
        key: {filter: {}, records_limit: 10, fields: undefined}});
    assert.deepEqual(out, {status: 'complete', dataset_id: 'gd_linkedin',
        records_returned: 1, total_hits: 42, fields: ['name', 'about'],
        ...SAVED});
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
        [422, {error: 'Unprocessable filter'}]])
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
        poll: async()=>(++polls<2 ? {status: 'running'}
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
        poll: async()=>({status: 'building'}),
        download: async()=>{ throw new Error('must not download'); },
    });
    assert.equal(out.status, 'pending');
    assert.equal(out.snapshot_id, 'snap_2');
    assert.match(out.hint, /"building".*call collect_dataset again/i);
    assert.equal(clock.ms, 6000, 'waited wait_seconds, no longer');
});

test('collect_query counts the time its API calls take', async()=>{
    const clock = fake_clock();
    let polls = 0;
    await collect_query({
        snapshot_id: 'snap_3', wait_seconds: 10, poll_interval_ms: 1000,
        now: clock.now, sleep: clock.sleep,
        poll: async()=>{ polls++; clock.ms += 4000;
            return {status: 'building'}; },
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
        poll: async()=>({status: 'scheduled'}), download: async()=>[],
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

test('collect_query saves a result over MAX_REPLY_CHARS to a file',
    async()=>{
    let saved;
    const out = await collect_query({
        snapshot_id: 'snap_9', sleep: async()=>{},
        poll: async()=>({status: 'ready', dataset_id: 'gd_x'}),
        download: async()=>[BIG, REC],
        save: async(records, name, key)=>{ saved = {records, name, key};
            return SAVED; },
    });
    assert.deepEqual(saved, {records: [BIG, REC], name: 'snap_9',
        key: {fields: undefined}});
    assert.deepEqual(out, {status: 'complete', dataset_id: 'gd_x',
        records_returned: 2, snapshot_id: 'snap_9',
        fields: ['name', 'about', 'website', 'employees'], ...SAVED});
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
