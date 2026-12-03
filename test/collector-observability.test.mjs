import test from'node:test';import assert from'node:assert/strict';
import{collectorReceiptHealth,publicationHealth}from'../backend/collector-observability/health.mjs';
const body=()=>({fn:'af-48',ok:true,provider:'api-football',fixtures:100,ms:45000,window:{from:'2026-11-27',to:'2026-12-04'},upsertError:null,oddsWriteError:null,oddsQueryError:null,detailQueryError:null,detailStampError:null,byIdError:null,WARNING:null,issues:[]});
const observation=()=>({expectedRequestId:123,receipt:{requestId:123,statusCode:200,timedOut:false,body:body()}});
test('only an exactly correlated successful normal collector response verifies completion',()=>{assert.deepEqual(collectorReceiptHealth(observation()),{state:'completed',reason:'matched_normal_response'});});
test('project-wide HTTP and successful enqueue evidence never substitute for request correlation',()=>{for(const o of[{}, {expectedRequestId:123},{...observation(),expectedRequestId:124}])assert.equal(collectorReceiptHealth(o).state,'unverified');});
test('HTTP200 with an application error is failed and raw details never escape',()=>{const o=observation();o.receipt.body={fn:'af-48',ok:false,error:'invented-private',stack:'invented-private'};assert.deepEqual(collectorReceiptHealth(o),{state:'failed',reason:'collector_rejected'});});
test('timed out and non-2xx matched responses are failures even with success JSON',()=>{for(const change of[{timedOut:true},{statusCode:500},{statusCode:429}])assert.equal(collectorReceiptHealth({...observation(),receipt:{...observation().receipt,...change}}).state,'failed');});
test('successful diagnostic/probe/history response is not normal collection completion',()=>{for(const b of[{fn:'af-48',ok:true,probe:true},{fn:'af-48',ok:true,history:true},{fn:'unrecognized',ok:true}])assert.equal(collectorReceiptHealth({...observation(),receipt:{...observation().receipt,body:b}}).state,'unverified');});
test('partial ingestion remains partial even when inherited collector returns ok true',()=>{for(const field of['upsertError','oddsWriteError','oddsQueryError','detailQueryError','detailStampError','byIdError','WARNING']){const o=observation();o.receipt.body[field]='invented-private';const result=collectorReceiptHealth(o);assert.equal(result.state,'partial');assert.doesNotMatch(JSON.stringify(result),/invented-private/);}});
test('missing fields and retained issues cannot become a clean collector completion',()=>{const o=observation();delete o.receipt.body.upsertError;assert.equal(collectorReceiptHealth(o).state,'unverified');o.receipt.body=body();o.receipt.body.issues=['invented-private'];assert.equal(collectorReceiptHealth(o).state,'partial');});
test('newest edition freshness is checked independently of publisher SQL success',()=>{const result=publicationHealth({observedAt:'2026-11-27T15:00:00Z',newestAsOf:'2026-11-27T14:40:00Z',lastPublisherSqlSuccess:'2026-11-27T14:59:59Z'});assert.equal(result.publisher.state,'stale');assert.equal(result.publisherSql,'observed');assert.equal(result.collector.state,'unverified');});
test('a fresh edition does not imply verified downstream collection',()=>{const result=publicationHealth({observedAt:'2026-11-27T15:00:00Z',newestAsOf:'2026-11-27T14:58:00Z'});assert.equal(result.publisher.state,'fresh');assert.equal(result.collector.state,'unverified');});
test('invalid/future timestamps fail closed, and freshness threshold is explicit',()=>{for(const newestAsOf of['invalid','2026-11-27T15:00:01Z'])assert.equal(publicationHealth({observedAt:'2026-11-27T15:00:00Z',newestAsOf}).publisher.state,'unknown');assert.equal(publicationHealth({observedAt:'2026-11-27T15:00:00Z',newestAsOf:'2026-11-27T14:58:00Z',maxEditionAgeSeconds:100}).publisher.state,'stale');
 const observedAt='2026-03-02T12:00:30Z', invalid='2026-02-30T12:00:00Z';
 const badEdition=publicationHealth({observedAt,newestAsOf:invalid,lastPublisherSqlSuccess:invalid});
 assert.deepEqual(badEdition.publisher,{state:'unknown',reason:'edition_unavailable'});
 assert.equal(badEdition.publisherSql,'unverified');
 assert.deepEqual(publicationHealth({observedAt:invalid}).publisher,{state:'unknown',reason:'observation_invalid'});
 const leap=publicationHealth({observedAt:'2024-03-01T01:01:00Z',newestAsOf:'2024-02-29T23:00:00-02:00'});
 assert.deepEqual(leap.publisher,{state:'fresh',reason:'edition_age',ageSeconds:60});
});

test('missing transport timeout flag and invalid/reversed date windows stay unverified',()=>{
 const o=observation();delete o.receipt.timedOut;assert.equal(collectorReceiptHealth(o).state,'unverified');
 for(const window of[{from:'2026-11-31',to:'2026-12-04'},{from:'2026-12-04',to:'2026-11-27'}]){const x=observation();x.receipt.body.window=window;assert.equal(collectorReceiptHealth(x).state,'unverified');}
});

for(const field of ['detailFetchFails','injFetchFails']){
 test(field+' prevents a clean receipt after a failed fetch',()=>{
  const o=observation();
  Object.assign(o.receipt.body,{detailFetchFails:0,injFetchFails:0});
  assert.deepEqual(collectorReceiptHealth(o),{state:'completed',reason:'matched_normal_response'});
  o.receipt.body[field]=1;
  o.receipt.body.detailLastFetchFail='invented private detail';
  o.receipt.body.injLastFail='invented private injury';
  assert.deepEqual(collectorReceiptHealth(o),{state:'partial',reason:'collector_warning'});
 });
 test(field+' rejects malformed counters',()=>{
  for(const count of [-1,0.5,'1',null,Number.MAX_SAFE_INTEGER+1]){
   const o=observation();
   o.receipt.body[field]=count;
   assert.deepEqual(collectorReceiptHealth(o),{state:'unverified',reason:'response_contract'});
  }
 });
}
