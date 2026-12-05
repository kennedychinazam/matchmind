import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile, mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import vm from 'node:vm';
import {buildStoragePackage} from '../backend/collector-observability/build-candidate.mjs';

const root=process.env.MM_STORAGE_TEST_ROOT || fileURLToPath(new URL('../',import.meta.url));
const work=process.env.MM_STORAGE_TEST_OUTPUT || tmpdir();
const source=join(root,'release/collector-budget/refresh-af-v58-af47.ts');

test('packaged af-48 preserves persisted price provenance through the owning issuance consumer',async()=>{
 const dest=join(await mkdtemp(join(work,'mm-storage-')),'bundle');
 await buildStoragePackage(source,dest);
 const entry=await readFile(join(dest,'index.ts'),'utf8');
 const modules={};
 for(const match of entry.matchAll(/^import \{([^}]+)\} from "(.+?)";$/gm)){
   const mod=await import(pathToFileURL(join(dest,match[2])));
   for(const name of match[1].split(',')) modules[name]=mod[name];
 }
 assert.deepEqual(Object.keys(modules).sort(),['collectorFetch','previousSnapshots','shouldStoreCapture','toPrev']);
 // Only the provider and SDK endpoints are replaced. The bundle, handler and storage decision run intact.
 let handler, dispatch=0, previousReads=0, id=0;
 const rows=[], patches=[];
 const now=new Date(), ko=new Date(+now+3*3600000);
 const fixture={fxid:910999,lid:39,season:2026,date:ko.toISOString().slice(0,10),time:ko.toISOString().slice(11,16),
   odds_snaps:0,odds_tries:0,odds_try_at:null,odds_open_h:null};
 const response={fixture:{id:fixture.fxid},bookmakers:[{name:'Invented',bets:[{name:'Match Winner',values:[{value:'Home',odd:'2.1'},{value:'Draw',odd:'3.4'},{value:'Away',odd:'3.6'}]}]}]};
 function from(table){
   let action='select',payload,columns='',signal;
   const q=new Proxy({}, {get(_t,k){
     if(k==='then')return (ok,fail)=>Promise.resolve().then(()=>{
       if(table==='fixtures'&&action==='select'&&columns.includes('odds_open_h'))return {data:[{...fixture}],error:null};
       if(table==='odds_snapshots'&&action==='select'){assert.ok(signal instanceof AbortSignal);previousReads++;return {data:rows.slice(-1),error:null};}
       if(table==='odds_snapshots'&&action==='insert'){rows.push(...payload.map(v=>({...v,id:++id})));return {error:null};}
       if(table==='fixtures'&&action==='update'){patches.push(payload);Object.assign(fixture,payload);}
       return {data:[],error:null};
     }).then(ok,fail);
     return (...args)=>{if(k==='select')columns=args[0]||'';if(k==='insert'||k==='update'||k==='upsert'){action=k;payload=args[0];}if(k==='abortSignal')signal=args[0];return q;};
   }});return q;
 }
 const fetchImpl=async url=>{
   dispatch++;
   const odds=new URL(url).pathname==='/odds';
   return Response.json({response:odds?[response]:[],paging:{total:1},errors:[]},{headers:{'x-ratelimit-requests-remaining':'75000'}});
 };
 const {createDeadlineFetch}=await import(pathToFileURL(join(dest,'backend/collector-observability/request-deadline.mjs')));
 const fetcher=createDeadlineFetch({fetchImpl,timeoutMs:100});
 const env={AF_KEY:'test',SUPABASE_URL:'https://synthetic.invalid',SUPABASE_SERVICE_ROLE_KEY:'synthetic',MM_CRON_SECRET:'fixture-secret'};
 const context=vm.createContext({...modules,collectorFetch:fetcher,qt:(_url,_key,cfg)=>{assert.equal(cfg.global.fetch,fetcher);return {from};},
   Deno:{serve:fn=>{handler=fn;},env:{get:key=>env[key]}},console,Request,Response,Headers,URL,URLSearchParams,TextEncoder,TextDecoder,
   AbortController,setTimeout,clearTimeout,fetch:()=>{throw Error('Unbounded network call');}});
 const runnable=entry.replace(/^import \{[^}]+\} from "[^"]+";\n/gm,'').replace(/^import\{createClient as qt\}from"https:\/\/esm.sh\/@supabase\/supabase-js@2\.119\.2";/,'');
 vm.runInContext(runnable,context);
 const invoke=async()=>{
   const result=await handler(new Request('https://synthetic.invalid/',{method:'POST',headers:{'x-mm-secret':'fixture-secret','content-type':'application/json'},body:'{}'}));
   const body=await result.json();assert.equal(result.status,200,JSON.stringify(body));assert.equal(body.ok,true);return body;
 };
 const first=await invoke();assert.equal(first.fn,'af-48');assert.equal(first.oddsSnapshotsWritten,1);assert.equal(rows.length,1);
 const original={...rows[0]};assert.equal(fixture.odds_open_h,2.1);assert.equal(fixture.odds_open_at,original.captured_at);fixture.odds_try_at=null;
 const second=await invoke();assert.equal(second.oddsDedupSkipped,1);assert.equal(second.oddsSnapshotsWritten,0);
 assert.equal(fixture.odds_snaps,1);assert.ok(patches.some(p=>p.odds_last_at&&!Object.hasOwn(p,'odds_snaps')));
 assert.ok(previousReads>=2 && dispatch>0);assert.deepEqual(rows[0],original);
 const html=await readFile(join(root,'index.html'),'utf8');
 const stamp=html.match(/async function stampPublicationPrices\(rows\)\{[\s\S]*?\n\}/)?.[0];
 const selection=html.match(/const M15_SEL = \{[\s\S]*?\n\};/)?.[0];
 const lookback=html.match(/const PUB_PRICE_LOOKBACK_H = \d+;/)?.[0];assert.ok(stamp&&selection&&lookback);
 const future={...original,id:99999,h:9,captured_at:new Date(Date.now()+60000).toISOString()};
 const read={select(){return this;},in(){return this;},gte(){return this;},order(){return this;},limit:async()=>({data:[future,...rows],error:null})};
 const pick={fxid:fixture.fxid,pick:'1',made_at:new Date().toISOString()};
 const stampRows=Function('supa','fixtureTable',selection+'\n'+lookback+'\n'+stamp+'\nreturn stampPublicationPrices;')({},name=>{assert.equal(name,'odds_snapshots');return read;});
 await stampRows([pick]);assert.equal(pick.odds_at_pick,2.1);assert.equal(pick.odds_snap_id,original.id);assert.equal(pick.odds_at_pick_at,original.captured_at);
 const close=new Date(Date.now()+20*60000);
 Object.assign(fixture,{date:close.toISOString().slice(0,10),time:close.toISOString().slice(11,16),odds_try_at:null});
 const third=await invoke();assert.equal(third.oddsSnapshotsWritten,1);assert.equal(third.oddsDedupSkipped,0);
 assert.equal(fixture.odds_close_at,rows[1].captured_at);assert.equal(fixture.odds_open_at,original.captured_at);
 assert.equal(pick.odds_snap_id,original.id);assert.equal(pick.odds_at_pick_at,original.captured_at);
 // A stuck SDK transport cannot consume the run reserve even when its fetch ignores cancellation.
 const never=createDeadlineFetch({timeoutMs:1000,fetchImpl:async()=>new Promise(()=>{})});
 const stalled={select(){return this;},in(){return this;},gte(){return this;},lte(){return this;},order(){return this;},limit(){return this;},
   abortSignal:signal=>never('https://synthetic.invalid',{signal})};
 const start=Date.now();const previous=await modules.previousSnapshots({from:()=>stalled},[{r:fixture}],['h'],{},start+4040);
 assert.equal(previous.size,0);assert.ok(Date.now()-start<900);
});
