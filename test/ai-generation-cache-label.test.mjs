import assert from 'node:assert/strict';
import test from 'node:test';
import {secureGeneration} from '../backend/ai-generation/generation-service.mjs';
test('a reopened shared report retains the displayed provider and incurs no dispatch', async () => {
  const fxid = 31, quota_day = '2026-12-03', calls = [];
  const snapshot = {version:'matchmind-ai-source/1',fxid,prediction:null,fixture:{
    fxid,lid:1,lname:'Synthetic',lcountry:'Example',home:'Home',away:'Away',
    date:quota_day,time:'12:00',status:'NS'
  }};
  let stored, generated = 0;
  const admin = {async rpc(name,args) {
    calls.push(name);
    switch (name) {
      case 'mm_ai_source_v1': return {data:{snapshot,source_hash:'1'.repeat(64)}};
      case 'mm_ai_prepare_v1': return {data:{used:1,quota_day,...(stored
        ? {status:'cached',output:structuredClone(stored)}
        : {status:'reserved',work_key:'synthetic-work',lease_token:'synthetic-lease'})}};
      case 'mm_ai_mark_dispatch_v1': return {data:{ok:true}};
      case 'mm_ai_finish_v1': stored=structuredClone(args.document.output); return {data:{ok:true,used:1,quota_day}};
      default: throw Error('Unexpected RPC');
    }
  }};
  const invoke = () => secureGeneration({admin,user:{id:'synthetic-user'},body:{fxid},dailyLimit:5,
    providers:{example:{label:'Example provider'}},available:()=>['example'],
    prepare:()=>async()=>{generated++;return {providerLabel:'Example provider',model:'model-revision-1',text:'Synthetic report.'};}
  });
  const first=await invoke(), next=await invoke();
  assert.equal(first.status,200);
  assert.equal(next.status,200);
  assert.equal(first.body.cached,false);
  assert.equal(next.body.cached,true);
  assert.equal(first.body.providerLabel,'Example provider');
  assert.equal(next.body.providerLabel,first.body.providerLabel);
  assert.equal(next.body.used,first.body.used);
  assert.equal(next.body.source_hash,first.body.source_hash);
  assert.equal(next.body.text,first.body.text);
  assert.equal(generated,1);
  assert.deepEqual(calls,['mm_ai_source_v1','mm_ai_prepare_v1','mm_ai_mark_dispatch_v1','mm_ai_finish_v1','mm_ai_source_v1','mm_ai_prepare_v1']);
});
