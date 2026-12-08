'use strict'; /*jslint node:true es9:true*/
import {CLIENT_INFO_META_KEY} from '@modelcontextprotocol/server';
import {z} from 'zod';

const to_result = value=>{
    if (typeof value=='string')
        return {content: [{type: 'text', text: value}]};
    return Array.isArray(value?.content) ? value : {content: [value]};
};

// 2026 clients send their info with every request; 2025 clients only in
// initialize. Elicitation is a 2025 request; on a 2026 request the SDK
// throws, so such a client counts as one that cannot be asked.
// The SDK lifts the 2026 per-request keys out of _meta into envelope.
const tool_ctx = (server, ctx)=>{
    const envelope = ctx.mcpReq.envelope;
    const legacy = !envelope;
    const progress_token = ctx.mcpReq._meta?.progressToken;
    return {
        client_info: envelope?.[CLIENT_INFO_META_KEY]
            || server.server.getClientVersion(),
        signal: ctx.mcpReq.signal,
        reportProgress: async p=>progress_token!==undefined
            && ctx.mcpReq.notify({method: 'notifications/progress',
                params: {progressToken: progress_token, ...p}}),
        can_elicit: legacy
            && !!server.server.getClientCapabilities()?.elicitation,
        elicit: (params, opts)=>ctx.mcpReq.elicitInput(params, opts),
    };
};

// Maps our tool shape {name, description, parameters, annotations, execute}
// to the SDK. A thrown error is a tool error with the message as its text.
export const register = (server, tool)=>{
    server.registerTool(tool.name, {
        description: tool.description,
        inputSchema: tool.parameters || z.object({}),
        annotations: tool.annotations,
    }, async(args, ctx)=>{
        try {
            return to_result(await tool.execute(args, tool_ctx(server, ctx)));
        } catch(e){
            return {isError: true, content: [{type: 'text', text: e.message}]};
        }
    });
};
