'use strict'; /*jslint node:true es9:true*/
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import url from 'node:url';
import {dirname, resolve, posix} from 'node:path';

const repo_root = resolve(dirname(url.fileURLToPath(import.meta.url)), '..');
const read = f=>readFileSync(resolve(repo_root, f), 'utf8');

test('every local module a shipped file imports is shipped too', ()=>{
    const files = JSON.parse(read('package.json')).files;
    const shipped = f=>files.some(e=>e.endsWith('/')
        ? f.startsWith(e) : f==e);
    const seen = new Set();
    const visit = file=>{
        if (seen.has(file))
            return;
        seen.add(file);
        for (const [, dep] of read(file).matchAll(/from '(\.{1,2}\/[^']+)'/g))
        {
            const target = posix.join(posix.dirname(file), dep);
            if (target=='package.json')
                continue;
            assert.ok(shipped(target), `${file} imports ${target}`);
            visit(target);
        }
    };
    visit('server.js');
    assert.ok(seen.size>10, 'import walk found the src/ modules');
});
