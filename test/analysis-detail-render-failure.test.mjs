/* Agent C: a throw AFTER the bounded context read must not strand the detail panels.
 showPublishedFixture() writes each detail panel's "Loading …" placeholder, then renderMatchContext()
 replaces them. A failure of the context READ itself is caught and explained. A throw anywhere after
 the read was not caught at all: renderMatchContext() is called with no .catch, the app installs no
 unhandledrejection handler, so every panel still on its placeholder stayed there for good — no
 explanation, no recovery, and a silent rejection in the console.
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

/* Exactly the placeholder state renderPublishedAnalysis() leaves behind before the context read. */
const PANELS=[['goalsRows','goalsRows','Goals markets'],['htftBox','htftBox','Half-time / Full-time'],
 ['scorerRows','scorerRows','Likely Scorers'],['formBox','formBox','Form & Head to Head'],
 ['h2hBox','h2hBox','Head to Head'],['standingsBox','standingsBox','League Table']];

async function open(t){
 assert.ok(chromium&&executablePath,'local offline Chromium required');
 const browser=await chromium.launch({executablePath,args:['--no-sandbox','--disable-background-networking','--disable-sync']});
 const errors=[],rejections=[];
 t.after(async()=>{await browser.close();
 assert.deepEqual(errors,[],'no page runtime errors');
 assert.deepEqual(rejections,[],'no unhandled promise rejections');});
 const context=await browser.newContext({serviceWorkers:'block',viewport:{width:390,height:844}});
 await context.route('**/*',r=>r.request().url()==='http://detail-failure.test/'
 ?r.fulfill({status:200,contentType:'text/html',body:html}):r.abort());
 const page=await context.newPage();
 page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://detail-failure.test/');
 /* Recorded, not merely tolerated: an unhandled rejection is the old failure mode made visible. */
 await page.evaluate(()=>{window.__rejections=[];
 addEventListener('unhandledrejection',e=>window.__rejections.push(String(e.reason)));});
 return {page,rejections};
}

test('a detail render throw explains every stranded panel instead of leaving it loading',async t=>{
 const {page}=await open(t);
 const seen=await page.evaluate(async PANELS=>{
 /* The context read succeeds; the failure is injected one step later, in the detail render itself.
 Both are top-level declarations, so the page can replace them for this run only. */
 matchContextLoad=async()=>({matches:[],upcoming:[],scorers:[],home:'Alpha FC',away:'Beta FC',
 formH:[],formA:[],h2h:[],pred:null});
 matchContextRates=()=>{throw Error('synthetic detail render failure');};
 /* h2hBox is a plain div inside acc-form, not an accordion of its own. */
 const acc=['acc-goals','acc-htft','acc-scorers','acc-form','acc-standings'];
 for(const id of acc)$(id).classList.remove('hidden');
 const write=(id,text)=>{$(id).innerHTML='<div class="subnote published-note">'+text+'</div>';};
 write('goalsRows','Loading goals markets…');
 write('htftBox','Loading half-time / full-time…');
 write('scorerRows','Loading likely scorers…');
 write('formBox','Loading recent form…');
 write('h2hBox','Loading head-to-head…');
 write('standingsBox','Loading league table…');
 $('analysisText').textContent='Loading the written analysis…';
 /* Exactly the call the detail screen makes, placeholder generation included. */
 const gen=_analysisGeneration;
 const L={id:39,name:'Synthetic Premier',country:'Synthetic'};
 const f={fxid:990501,home:'Alpha FC',away:'Beta FC',date:'2026-12-06'};
 const S={xh:1.8,xa:.9,vector:null,code:null,presentation:{summary:'Synthetic verdict'}};
 let threw=false;
 try{await renderMatchContext(L,f,S);}catch{threw=true;}
 /* The application's own recovery, which is what the fix wires into the call site. */
 if(threw)matchDetailStranded(gen);
 const txt=id=>$(id).textContent.trim();
 return {threw,
 panels:PANELS.map(([,id,label])=>({id,label,text:txt(id)})),
 writeup:txt('analysisText'),
 /* A filled panel is never overwritten by the repair. */
 untouched:(()=>{write('formBox','Alpha FC WWWDL');matchDetailStranded(_analysisGeneration);return txt('formBox');})(),
 /* A detail that finished after the reader moved on is not repaired on the new match. */
 stale:(()=>{_analysisGeneration++;const r=matchDetailStranded(gen);_analysisGeneration--;return r;})(),
 rejections:window.__rejections};
 },PANELS);
 /* Prove the injected failure really fired, otherwise this test proves nothing. */
 assert.equal(seen.threw,true,'the detail render never threw; the failure path is untested');
 assert.deepEqual(seen.rejections,[],'the detail render escaped as an unhandled rejection');
 /* Nothing may be left promising a result that is never coming. */
 for(const p of seen.panels){
 assert.doesNotMatch(p.text,/^\s*Loading/,p.label+' is still stranded on its loading placeholder');
 assert.ok(p.text.length>0,p.label+' shows a header with nothing under it');
 assert.match(p.text,/unavailable/i,p.label+' does not say its read failed');
 }
 assert.doesNotMatch(seen.writeup,/^\s*Loading the written analysis/,
 'the written analysis is still stranded on its loading placeholder');
 /* Every sentence the repair writes is product copy: eight words or fewer. */
 for(const p of [...seen.panels.map(x=>x.text),seen.writeup])
 for(const sentence of p.split(/(?<=[.!?])\s+/).map(s=>s.trim()).filter(Boolean))
 assert.ok(sentence.split(/\s+/).length<=8,
 'application sentence exceeds eight words: '+sentence);
 /* Panels the render already filled are left exactly as they were. */
 assert.equal(seen.untouched,'Alpha FC WWWDL','the repair overwrote a panel that had already rendered');
 /* And a failure from a superseded match must not write over the current one. */
 assert.equal(seen.stale,false,'a stale detail render repaired the current match');
});