'use strict'; /*jslint node:true es9:true*/
import test from 'node:test';
import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {open_budget} from '../src/call_budget.js';

test('shorter windows count from admission without extending the deadline', ()=>{
    let now = 100;
    const budget = open_budget({started_at: 10, now: ()=>now, limit: 100});
    try {
        assert.equal(budget.remaining(95), 5);
        assert.equal(budget.remaining(200), 10);
        now = 105;
        assert.equal(budget.remaining(95), 0);
        budget.check();
        now = 110;
        assert.throws(budget.check, {name: 'TimeoutError'});
        assert.equal(budget.signal.aborted, true);
    } finally { budget.close(); }
});

test('caller abort interrupts sleep and keeps its reason private', async()=>{
    const parent = new AbortController();
    const budget = open_budget({parent: parent.signal, limit: 5000});
    try {
        const sleeping = budget.sleep(1000);
        parent.abort(new Error('private'));
        await assert.rejects(sleeping, e=>e.name=='AbortError'
            && !e.message.includes('private'));
        assert.equal(getEventListeners(budget.signal, 'abort').length, 0);
    } finally { budget.close(); }
});

test('deadline interrupts a longer sleep', async()=>{
    const budget = open_budget({limit: 20});
    try {
        await assert.rejects(budget.sleep(1000), {name: 'TimeoutError'});
    } finally { budget.close(); }
});

test('close removes the listener and disarms the deadline', async()=>{
    const parent = new AbortController();
    const budget = open_budget({parent: parent.signal, limit: 20});
    budget.close();
    assert.equal(getEventListeners(parent.signal, 'abort').length, 0);
    parent.abort();
    await delay(40);
    assert.equal(budget.signal.aborted, false);
});
