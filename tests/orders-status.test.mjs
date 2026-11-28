import test from 'node:test';import assert from 'node:assert/strict';import {orderServiceStatus} from '../worker/orders-status.js';
const now=1800000000000,health={version:2,executor:'0x1111111111111111111111111111111111111111',lastPollAt:now,acceptingPayments:false};
test('order status accepts only a recent versioned public heartbeat',async()=>{const r=await orderServiceStatus({clock:()=>now,fetcher:async(_url,options)=>{assert.equal(options.redirect,'manual');return Response.json(health);}});assert.equal(r.available,true);assert.equal(r.acceptingPayments,false);assert.equal(r.checkedAt,now);});
test('order status fails closed for an offline or stale executor',async()=>{await assert.rejects(()=>orderServiceStatus({clock:()=>now,fetcher:async()=>new Response('',{status:503})}),/unavailable/);await assert.rejects(()=>orderServiceStatus({clock:()=>now,fetcher:async()=>Response.json({...health,lastPollAt:now-90001})}),/stale/);});
test('order status rejects malformed address and oversized responses',async()=>{await assert.rejects(()=>orderServiceStatus({clock:()=>now,fetcher:async()=>Response.json({...health,executor:'bad'})}),/invalid/);await assert.rejects(()=>orderServiceStatus({clock:()=>now,fetcher:async()=>new Response('x'.repeat(12001))}),/Invalid/);});

test('order status refuses redirects instead of following a different source',async()=>{await assert.rejects(()=>orderServiceStatus({clock:()=>now,fetcher:async()=>new Response('',{status:302,headers:{location:'https://example.com'}})}),/unavailable/);});
import statusHandler from '../api/status.js';
test('existing status function serves order health and refuses a write method',async()=>{
 const old=globalThis.fetch;globalThis.fetch=async()=>Response.json({...health,lastPollAt:Date.now()});try{const response=await statusHandler.fetch(new Request('https://www.hoodset.space/api/status?section=orders'));assert.equal(response.status,200);assert.equal((await response.json()).available,true);const write=await statusHandler.fetch(new Request('https://www.hoodset.space/api/status?section=orders',{method:'POST'}));assert.equal(write.status,405);}finally{globalThis.fetch=old;}
});
