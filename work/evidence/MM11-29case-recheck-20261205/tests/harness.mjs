/* MM11 Stage 5B — shared harness for the FINAL focused tests (isolated directory).
   Same shape as the accepted offline suites: one real Chromium page, the chosen source file
   served as the only document, every other request aborted. No backend, provider or credential.
   MM_SOURCE selects the file under test so the identical assertions run against exact R2 and the
   final candidate without touching canonical index.html:
     MM_SOURCE=<repo>/index.html                                                   (baseline R2)
     MM_SOURCE=<evidence>/MM11-Stage5B-Followup-DirectorRevision-20261202.html      (candidate)
   Every test file in this directory imports this module; nothing runs by itself. */
import {readFileSync,existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import path from 'node:path';

const require=createRequire(import.meta.url);
let chromium;
for(const id of [process.env.PWA_PLAYWRIGHT,'playwright','playwright-core'])
  if(id){try{chromium=require(id).chromium;break}catch{}}

export const executablePath=[process.env.MM_TEST_CHROMIUM,process.env.PWA_CHROMIUM,
  '/opt/pw-browsers/chromium','/usr/bin/chromium','/usr/bin/google-chrome']
  .find(p=>p&&existsSync(p));

const allowedSources=new Map([
  /* RECHECK 2026-12-05: the canonical index.html has moved on since this pin (Build 369), so the
 baseline is the byte-identical R2 document extracted from commit 3507d30. The expected SHA256
 below is unchanged, so the exact frozen baseline bytes are still what runs. */
 ["C:\\Users\\ZBOOK\\Documents\\Codex\\2026-11-25\\read-only-inspection-of-https-kennedychinazam\\work\\matchmind\\work\\evidence\\MM11-29case-recheck-20261205\\sources\\r2-3507d30\\index.html",'3c8a7605f0bfe87653f9bcfdae3fff2a8ffd150493898b5b7b84259319e0da10'],
  ["C:\\Users\\ZBOOK\\Documents\\Codex\\2026-11-25\\read-only-inspection-of-https-kennedychinazam\\work\\matchmind\\work\\evidence\\MM11-Stage5B-Followup-DirectorRevision-20261202\\MM11-Stage5B-Followup-DirectorRevision-20261202.html",'4bebd3481e40e85a1d6f602d6f6cc81cbc8d7ed7eb8a73636f24b25dbc28929a']
]);
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');

export function sourceUnderTest(){
  const selected=process.env.MM_SOURCE;
  assert.ok(selected && path.isAbsolute(selected),'MM_SOURCE must be an absolute path');
  const file=path.normalize(selected);
  const expected=allowedSources.get(file);
  assert.ok(expected,'MM_SOURCE must select an authorized source');
  const html=readFileSync(file);
  assert.equal(sha256(html),expected,'selected file SHA256');
  return {file,html,expected};
}

let originSeq=0;
export async function open(t,{width=390,height=844}={}){
  const {file,html,expected}=sourceUnderTest();
  const origin='http://stage5b-'+process.pid+'-'+(++originSeq)+'.test/';
  const browser=await chromium.launch({executablePath,chromiumSandbox:true,
    args:['--disable-background-networking','--disable-component-update','--disable-sync']});
  const errors=[];
  t.after(async()=>{await browser.close();assertNoErrors(errors);});
  const context=await browser.newContext({serviceWorkers:'block',viewport:{width,height}});
  await context.route('**/*',r=>r.request().url()===origin
    ?r.fulfill({status:200,contentType:'text/html',body:html}):r.abort());
  await context.addInitScript(()=>localStorage.setItem('mm_intro','1'));
  const page=await context.newPage();
  page.on('pageerror',e=>errors.push(e.message));
  const response=await page.goto(origin,{waitUntil:'load'});
  assert.ok(response,'main document response is required');
  assert.equal(response.url(),origin);
  assert.equal(response.status(),200);
  assert.equal(response.request().resourceType(),'document');
  const served=await response.body();
  const observed=sha256(served);
  assert.equal(observed,expected,'served main document SHA256');
  t.diagnostic(JSON.stringify({file,origin,servedBytes:served.length,servedSHA256:observed}));
  return page;
}
function assertNoErrors(errors){
  if(errors.length)throw new Error('page runtime errors: '+errors.join(' | '));
}

/* Raw authority granted to an ordinary signed-in device, as the accepted
   display-read-truthfulness suite grants it: rpc admits the access token and `from` serves
   empty bounded rows. `fixtureRawCurrent()` then holds, which is the precondition of the
   archive branch in pickStatusCode. The expiry must sit inside the delivery window the app
   enforces (`expires>now && expires<=now+61000`, index.html:3311), so it is 60 s, the same
   margin the accepted suite uses; a longer one leaves `rawAllowed` false and every archive
   case would answer `noauthority` before reaching the branch under test. */
export const RAW_AUTHORITY=`
  cloudEnabled=()=>true;
  const mmChain=rows=>{const q={then:ok=>ok(rows)};
    for(const m of ['select','eq','neq','in','gte','gt','lte','lt','order','range','limit','is','not'])q[m]=()=>q;
    return q;};
  supa={rpc:async name=>name==='matchmind_fixture_access_v1'
      ?{error:null,data:{version:'matchmind-fixture-access/1',raw_allowed:true,
          expires_at:new Date(Date.now()+60000).toISOString()}}
      :{error:{message:'synthetic denied'},data:null},
    from:table=>mmChain({data:[],error:null,count:0})};
  onAuth({id:'reviewer'});
  await fixtureAccess();
  _leans={state:'loaded',byFx:new Map(),record:null,edition:null};
`;

/* A bare fixture row and its league: the shape pickStatusCode's archive branch speaks for.
   It deliberately carries NO _presentation and NO _displayCard, because a presentation row
   is decided before the archive states are ever consulted. */
export const BARE_ROW=`
  globalThis.mmBare=(fxid,lid)=>({
    L:{id:lid||39,name:'Synthetic Premier',country:'Synthetic',matches:[],upcoming:[]},
    f:{fxid:fxid||424242,date:'2026-11-20',time:'20:00',home:'Northside',away:'Riverside',
       status:'NS',elapsed:null,pick:null,prob:null,market:null}});
`;
