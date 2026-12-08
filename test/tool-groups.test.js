'use strict'; /*jslint node:true es9:true*/
import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve_tool} from '../src/tool_groups.js';

test('resolve_tool keeps plain names; scrape_as_markdown is not mapped', ()=>{
    assert.deepEqual(resolve_tool('web_fetch'), ['web_fetch']);
    assert.deepEqual(resolve_tool('scrape_as_markdown'),
        ['scrape_as_markdown']);
});
