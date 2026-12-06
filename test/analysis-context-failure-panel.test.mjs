/* Agent C: when the bounded match-context read FAILS, every panel that renderMatchContext
   reports as unavailable must actually be on screen.
   showPublishedFixture() hides all detail accordions through showNoAnalysis(), then
   renderPublishedAnalysis() unhides each one it fills. If matchContextLoad() rejects, the
   catch block writes honest "unavailable" text into the panel bodies but never unhides the
   accordion, so the reader sees a panel header with nothing under it and no explanation.
   Synthetic offline Chromium. No backend, no provider, no credential, no production row. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
let chromium;
for(const id of [process.env.PWA_PLAYWRIGHT,'playwright','playwright-core'])
  if(id){try{chromium=require(id).chromium;break;}catch{}}
const executablePath=[process.env.MM_TEST_CHROMIUM,process.env.PWA_CHROMIUM,
  '/opt/pw-browsers/chromium','/usr/bin/chromium','/usr/bin/google-chrome'].find(p=>p&&existsSync(p));
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');

async function open(t){
  assert.ok(chromium&&executablePath,'local offline Chromium required');
  const browser=await chromium.launch({executablePath,args:['--no-sandbox','--disable-background-networking','--disable-sync']});
  const errors=[];
  t.after(async()=>{await browser.close();assert.deepEqual(errors,[],'no page runtime errors');});
  const context=await browser.newContext({serviceWorkers:'block',viewport:{width:390,height:844}});
  await context.route('**/*',r=>r.request().url()==='http://analysis-context.test/'
    ?r.fulfill({status:200,contentType:'text/html',body:html}):r.abort());
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://analysis-context.test/');
  return page;
}

/* A valid bounded edition with one fixture and a published 1X2 vector, but NO analysis object,
   so every context panel must come from the bounded match-context read. */
async function publish(page){await page.evaluate(()=>{
  const date=new Date().toISOString().slice(0,10);
  const asof=new Date(Date.now()-1000).toISOString(),expires=new Date(Date.now()+60000).toISOString();
  const lid=39,lname='Synthetic Premier',home='Alpha FC',away='Beta FC',time='20:00';
  const card={fxid:990501,lid,lname,lcountry:'Synthetic',date,time,status:'NS',elapsed:null,
    home,away,gh:null,ga:null,ft_h:null,ft_a:null,ht_h:null,ht_a:null,updated_at:asof,provider:'af',
    prediction:{lid,lname,home,away,pick:'1',pick_prob:.6,market:'Winner',p_home:.6,p_draw:.25,
      p_away:.15,xg_home:1.8,xg_away:.9,kickoff:date,ktime:time,made_at:asof,withheld_at:null,
      final_pick:null,build:369}};
  const board={v:1,ahead:7,builtAt:asof,n:1,notPassed:0,noBars:0,
    rows:[{f:990501,l:lid,n:lname,d:date,t:time,h:home,a:away,p:'1',q:.6,m:'Winner',g:null,
      z:true,pw:.6,pd:.25,pq:.15,xh:1.8,xa:.9}]};
  window.rawCalls=[];
  const q=()=>{const x={then:ok=>Promise.resolve({data:[],error:null}).then(ok)};
    for(const n of ['select','eq','in','gte','lte','order','range','limit'])x[n]=()=>x;return x;};
  supa={rpc:async(name,args)=>name==='matchmind_fixture_access_v1'
      ?{data:{version:'matchmind-fixture-access/1',raw_allowed:false},error:null}
      :{data:{version:'matchmind-display/1',edition_id:'33333333-3333-4333-8333-333333333333',
          as_of:asof,expires_at:expires,screen:args.screen,
          cards:['predictions','scores','history'].includes(args.screen)?[card]:[],
          board:args.screen==='predictions'?board:null,records:{engine:null,clv:null},slips:[]},error:null},
    from:name=>{rawCalls.push(name);return q();},
    auth:{getSession:async()=>({data:{session:null},error:null})}};
});}

test('a failed context read still shows every unavailable panel, never an empty header',async t=>{
  const page=await open(t);await publish(page);
  const seen=await page.evaluate(async()=>{
    await loadCloudLeagues(true);
    /* Force the bounded context read to fail. matchContextLoad() calls exactly
       'matchmind_match_context_v1'. The edition itself stays valid, so the hero, the result
       probabilities and the pick all still render from the edition. */
    window.contextCalls=[];
    const realRpc=supa.rpc;
    supa.rpc=async(name,args)=>{
      window.contextCalls.push(String(name));
      if(String(name)==='matchmind_match_context_v1')
        return {data:null,error:{message:'synthetic context read failure'}};
      return realRpc(name,args);
    };
    const L=afState.leagues[39];
    await openFixture(39,L.upcoming.find(f=>f.fxid===990501));
    /* Let the pending context render settle either way. */
    try{await _matchContextPending;}catch{}
    const acc=id=>{const el=$(id);return el?!el.classList.contains('hidden'):null;};
    const txt=id=>{const el=$(id);return el?el.textContent.trim():null;};
    return {
      goalsVisible:acc('acc-goals'),htftVisible:acc('acc-htft'),scorersVisible:acc('acc-scorers'),
      formVisible:acc('acc-form'),standingsVisible:acc('acc-standings'),
      goalsText:txt('goalsRows'),htftText:txt('htftBox'),scorersText:txt('scorerRows'),
      formText:txt('formBox'),standingsText:txt('standingsBox'),
      heroPick:$('heroPick').textContent,
      contextCalls:window.contextCalls
    };
  });
  /* Prove the failure path actually ran, otherwise this test proves nothing. */
  assert.ok(seen.contextCalls.includes('matchmind_match_context_v1'),
    'the bounded context read was never attempted; the failure path is untested');
  /* The edition still published a pick; only the context read failed. */
  assert.match(seen.heroPick,/Alpha FC/,'the published pick disappeared with the context read');
  /* And each panel must say why it is empty, not merely be present. */
  for(const [text,name] of [[seen.goalsText,'Goals Markets'],[seen.htftText,'Half-time / Full-time'],
    [seen.scorersText,'Likely Scorers'],[seen.formText,'Form & Head to Head'],
    [seen.standingsText,'League Table']]){
    assert.match(text,/unavailable/i,name+' does not explain that its read failed');
  }
  /* Every panel renderMatchContext reports must be visible AND explain itself. */
  for(const [visible,text,name] of [
    [seen.goalsVisible,seen.goalsText,'Goals Markets'],
    [seen.htftVisible,seen.htftText,'Half-time / Full-time'],
    [seen.scorersVisible,seen.scorersText,'Likely Scorers'],
    [seen.formVisible,seen.formText,'Form & Head to Head'],
    [seen.standingsVisible,seen.standingsText,'League Table'],
  ]){
    assert.equal(visible,true,name+' accordion stayed hidden while its read failed');
    assert.ok(text&&text.length>0,name+' shows a header with nothing under it');
  }
});