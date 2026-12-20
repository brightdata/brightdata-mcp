'use strict'; /*jslint node:true es9:true*/
import {setTimeout as delay} from 'node:timers/promises';

// All windows share the same monotonic origin. Only the hard limit aborts I/O.
export function open_budget({parent, limit, now = ()=>performance.now(),
    started_at = now()})
{
    const controller = new AbortController();
    const {signal} = controller;
    const expire = ()=>controller.abort(new DOMException(
        'Call deadline reached', 'TimeoutError'));
    const cancel = ()=>controller.abort(new DOMException(
        'Caller canceled', 'AbortError'));
    if (parent?.aborted)
        cancel();
    else
        parent?.addEventListener('abort', cancel, {once: true});

    const remaining = (window_ms = limit)=>{
        const elapsed = now()-started_at;
        if (elapsed>=limit && !signal.aborted)
            expire();
        return signal.aborted ? 0 : Math.max(0, Math.min(window_ms, limit)-elapsed);
    };
    const left = remaining();
    const timer = left>0 ? setTimeout(expire, Math.ceil(left)) : undefined;
    const check = ()=>{
        remaining();
        signal.throwIfAborted();
    };
    const sleep = async ms=>{
        check();
        try { await delay(ms, undefined, {signal}); }
        catch(e){
            // Node wraps either cause in AbortError. Keep the distinction.
            signal.throwIfAborted();
            throw e;
        }
        check();
    };
    const close = ()=>{
        clearTimeout(timer);
        parent?.removeEventListener('abort', cancel);
    };
    return {signal, remaining, check, sleep, close};
}
