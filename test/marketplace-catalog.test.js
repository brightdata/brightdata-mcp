'use strict'; /*jslint node:true es9:true*/
import test from 'node:test';
import assert from 'node:assert/strict';
import {create_marketplace_catalog} from '../src/datasets/marketplace_catalog.js';

const DAY_MS = 24*60*60*1000;
const list = [
    {id: 'gd_zil', name: 'Zillow properties', size: 10},
    {id: 'gd_amz_rev', name: ' Amazon reviews ', size: 30},
    {id: 'gd_amz', name: 'Amazon products', size: 20},
];

const setup = ()=>{
    const state = {calls: [], fail: false, data: list};
    const clock = {ms: 1000};
    const catalog = create_marketplace_catalog({now: ()=>clock.ms,
        request: async config=>{
            state.calls.push(config);
            if (state.fail)
                throw new Error('HTTP 500');
            return {data: state.data};
        }});
    return {state, clock, catalog};
};

const ids = rows=>rows.map(d=>d.dataset_id);

test('loads GET /datasets/list with the given headers and a timeout',
    async()=>{
    const {state, catalog} = setup();
    assert.deepEqual(await catalog.load({authorization: 'Bearer t'}), [
        {dataset_id: 'gd_amz', name: 'Amazon products', size: 20},
        {dataset_id: 'gd_amz_rev', name: 'Amazon reviews', size: 30},
        {dataset_id: 'gd_zil', name: 'Zillow properties', size: 10},
    ]);
    const [call] = state.calls;
    assert.equal(call.url, 'https://api.brightdata.com/datasets/list');
    assert.equal(call.headers.authorization, 'Bearer t');
    assert.ok(call.timeout>0);
});

test('search keeps datasets that match every word', async()=>{
    const {catalog} = setup();
    assert.deepEqual(ids(await catalog.search('amazon')),
        ['gd_amz', 'gd_amz_rev']);
    assert.deepEqual(ids(await catalog.search('Reviews AMAZON')),
        ['gd_amz_rev']);
    assert.deepEqual(ids(await catalog.search('gd_zil')), ['gd_zil']);
    assert.equal((await catalog.search()).length, 3, 'no words: all');
    assert.deepEqual(await catalog.search('ebay'), []);
});

test('the list is cached for 24 hours', async()=>{
    const {state, clock, catalog} = setup();
    await catalog.load();
    clock.ms += DAY_MS-1;
    await catalog.load();
    assert.equal(state.calls.length, 1);
    clock.ms += 1;
    await catalog.load();
    assert.equal(state.calls.length, 2);
});

test('a failed refresh keeps the last good copy', async()=>{
    const {state, clock, catalog} = setup();
    await catalog.load();
    state.fail = true;
    clock.ms += DAY_MS;
    assert.equal((await catalog.load()).length, 3);
    state.fail = false;
    state.data = list.slice(0, 1);
    assert.equal((await catalog.load()).length, 1, 'next refresh works');
});

test('a failed first load throws', async()=>{
    const {state, catalog} = setup();
    state.fail = true;
    await assert.rejects(catalog.load(), /HTTP 500/);
    state.data = {error: 'not a list'};
    state.fail = false;
    await assert.rejects(catalog.load(), /no list/);
});
