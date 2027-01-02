/* MatchMind control room. This page holds no data and no rights of its own: every request goes to matchmind_control_v1, which answers only the signed-in owner
   and writes every change in its log. Names and emails come from strangers, so everything is put on the page as text, never as HTML. */
'use strict';
(async()=>{
const $=id=>document.getElementById(id),page=$('page');
if(window.top!==window.self){page.textContent='';return;}                       // never inside somebody else's page
const el=(t,a,...k)=>{const e=document.createElement(t);for(const[n,v]of Object.entries(a||{})){if(n==='on')e.addEventListener('click',v);else if(v===false||v==null)continue;else if(n==='value')e.value=v;else e.setAttribute(n,v===true?'':v);}for(const c of k.flat())if(c!=null&&c!==false)e.append(c);return e;};
const box=(t,...k)=>el('section',{},t?el('h2',{},t):null,...k),tag=(t,c)=>el('span',{class:'tag '+(c||'')},t),btn=(t,f,c)=>el('button',{type:'button',class:'b '+(c||''),on:f},t);
const row=(a,b,...k)=>el('div',{class:'row'},el('div',{},el('b',{},a),b?el('small',{},b):null),...k),sw=(on,name,f)=>el('button',{type:'button',class:'sw',role:'switch','aria-checked':String(!!on),'aria-label':name,on:f});
const money=k=>'₦'+(Number(k||0)/100).toLocaleString('en-NG'),num=n=>Number(n||0).toLocaleString('en-NG');
const when=t=>t?new Date(t).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}):'never',day=t=>new Date(t).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'});
const ago=t=>{if(!t)return'never';const m=Math.max(0,Math.round((Date.now()-Date.parse(t))/6e4));return m<60?m+' min ago':m<2880?Math.round(m/60)+' h ago':Math.round(m/1440)+' days ago';};
let timer;const say=t=>{$('say').textContent=t;clearTimeout(timer);timer=setTimeout(()=>{$('say').textContent='';},4500);};
const ask=(t,b,yes)=>new Promise(r=>{const d=$('ask');$('askT').textContent=t;$('askB').textContent=b;$('askYes').textContent=yes;const end=v=>{$('askYes').onclick=$('askNo').onclick=d.oncancel=null;if(d.open)d.close();r(v);};$('askYes').onclick=()=>end(true);$('askNo').onclick=()=>end(false);d.oncancel=e=>{e.preventDefault();end(false);};d.showModal();$('askNo').focus();});
const stop=(t,b)=>{page.replaceChildren(box(t,el('p',{},b),el('a',{href:'./'},'Open MatchMind')));};
if(!window.supabase)return stop('No connection','Check the internet and open this page again.');
const db=window.supabase.createClient('https://toqfdrcjzwnlydqekude.supabase.co','sb_publishable_wrXk5NFfWkrCdLgiQsaMHg_7lRPeO4-',{auth:{persistSession:true,autoRefreshToken:true}});
const{data:{session}}=await db.auth.getSession();
if(!session)return stop('Sign in first','Open MatchMind, sign in with the owner account, then come back here.');
const get=async(what,p)=>{const{data,error}=await db.rpc('matchmind_control_v1',{p_do:what,p:p||{}});if(error)throw Error(error.code==='42501'?'owner':error.code==='22023'?error.message:'The server did not answer. Try again.');return data;};
let cur='home',busy=false;
const act=async(what,p,done,q)=>{if(busy||(q&&!(await ask(...q))))return;busy=true;try{await get(what,p);say(done);await show(cur);}catch(e){say(e.message==='owner'?'Only the owner can do this.':e.message);}finally{busy=false;}};
const field=(t,a,tagName)=>{const i=el(tagName||'input',a);return[el('label',{},t,i),i];},pick=(t,o,v)=>{const s=el('select',{},o.map(([k,n])=>el('option',{value:k},n)));if(v)s.value=v;return[el('label',{},t,s),s];};

const P={
home:['Today',async()=>{
  const[h,j]=await Promise.all([get('home'),get('jobs')]),w=[],has=(d,t)=>h.cards.some(c=>c.day===d&&c.tier===t),H=36e5,since=t=>t?(Date.now()-Date.parse(t))/H:1e9;
  for(const t of['safe','value'])if(!has(h.today,t))w.push('No '+(t==='safe'?'Safe':'Value')+' card today');
  if(since(h.published)>14)w.push('Tips were last published '+ago(h.published));
  for(const p of h.predictors)if(p.on&&since(p.last)>24)w.push(p.name+' has not answered for a day');
  for(const x of j.rows){if(x.state==='failed')w.push('Background job failed: '+x.name);if(!x.on)w.push('Background job is off: '+x.name);}
  if(h.mode==='test')w.push('Payments are in test mode: no real money');
  else if(!h.lock)w.push('The lock is off: everybody has Pro free');
  const name={safe:'Safe',value:'Value',bold:'Bold',banker:'Banker'};
  return[el('section',{class:'pulse'+(w.length?' warn':'')},el('i',{'aria-hidden':'true'}),el('div',{},el('strong',{},w.length?w.length+(w.length===1?' thing to look at':' things to look at'):'Everything is running'),el('ul',{},w.map(x=>el('li',{},x))))),
   el('div',{class:'nums'},[[num(h.users.all),'users'],[num(h.users.new7),'new in 7 days'],[num(h.users.seen7),'signed in, 7 days'],[num(h.pro),'on Pro'],[num(h.renewing),'renewing'],[num(h.ending),'ending in 2 days'],[money(h.month_kobo),h.mode==='test'?'this month, test':'this month'],[num(h.devices),'phones with alerts']].map(([a,b])=>el('div',{},el('b',{},a),el('span',{},b)))),
   box('Cards',h.cards.length?h.cards.map(c=>row(name[c.tier]||c.tier,(c.day===h.today?'Today':'Tomorrow')+' · '+c.legs+(c.legs===1?' match':' matches'),el('span',{},Number(c.odds).toFixed(2)))):el('p',{},'None yet.'),el('p',{},h.matches+' matches today. Tips published '+ago(h.published)+'.'),
    el('div',{class:'acts'},btn('Run the robot now',()=>act('robot',{},'The robot is starting. Give it about 10 minutes.',['Run the robot?','It checks today and tomorrow and makes any missing card. Cards already out stay as they are.','Run it'])))),
   box('Message on the app',h.notice?el('p',{},'“'+h.notice.text+'” until '+when(h.notice.until)):el('p',{},'A line at the top of every tab, for signed-in users. Nothing is showing now.'),(()=>{const[a,t]=field('Text',{maxlength:160,value:h.notice?h.notice.text:''}),[b,n]=pick('Show it for',[['6','6 hours'],['24','1 day'],['72','3 days'],['168','1 week']],'24');
     return[a,b,el('div',{class:'acts'},btn('Show it',()=>t.value.trim()?act('notice',{text:t.value,hours:+n.value},'It is showing now.'):say('Write the text first.'),'g'),h.notice?btn('Take it down',()=>act('notice',{text:''},'Taken down.')):null)];})())];}],
users:['Users',async()=>{
  const list=el('div'),[lab,inp]=field('Name or email',{type:'search',autocomplete:'off'});let n=0,q='',t,seq=0;
  const more=btn('Show more',()=>load(false));
  const one=u=>el('section',{},el('b',{},u.name||'No name'),el('p',{},u.email||'',el('br'),'Joined '+day(u.joined)+' · last sign-in '+(u.seen?day(u.seen):'never')+' · paid '+money(u.paid_kobo)),
    u.free_for_life?tag('Never locked','gold'):u.until?tag('Pro until '+day(u.until),'ok'):tag('Free'),u.renew?tag('Renews','ok'):null,u.tester?tag('Test account'):null,u.notif?tag('Alerts on'):null,u.blocked?tag('Blocked','bad'):null,
    u.free_for_life?null:el('div',{class:'acts'},[7,31].map(d=>btn('Give '+d+' days',()=>act('give_days',{user:u.id,days:d},d+' days added.',['Give '+d+' days of Pro?',(u.name||u.email)+' gets Pro free for '+d+' more days.','Give '+d+' days']))),
     u.until?btn('End Pro',()=>act('give_days',{user:u.id,days:-365},'Pro ended.',['End Pro now?',(u.name||u.email)+' loses the days that are left. No money is returned by this'+(u.renew?', and automatic renewal stays on at Paystack.':'.'),'End Pro']),'r'):null,
     btn(u.blocked?'Unblock':'Block',()=>act('block',{user:u.id,on:!u.blocked},u.blocked?'Unblocked.':'Blocked.',u.blocked?null:['Block this account?',(u.name||u.email)+' cannot sign in again. A phone already signed in closes within an hour.'+(u.renew?' Automatic renewal stays on at Paystack.':''),'Block']),u.blocked?'':'r')));
  const load=async fresh=>{const my=++seq;if(fresh)n=0;const r=await get('users',{q,skip:n}).catch(e=>{say(e.message);return null;});if(!r||my!==seq)return;if(fresh)list.replaceChildren();r.rows.forEach(u=>list.append(one(u)));n+=r.rows.length;more.hidden=r.rows.length<50;if(!n)list.append(el('p',{},'Nobody found.'));};
  inp.addEventListener('input',()=>{clearTimeout(t);t=setTimeout(()=>{q=inp.value.trim();load(true);},350);});await load(true);return[box('',lab),list,more];}],
money:['Money',async()=>{
  const[h,m]=await Promise.all([get('home'),get('money')]),st={paid:['Paid','ok'],pending:['Not finished',''],failed:['Failed','bad'],rejected:['Refused','bad'],refunded:['Refunded','bad']};
  return[el('div',{class:'nums'},[[money(h.month_kobo),'this month'],[money(h.all_kobo),'all time'],[num(h.renewing),'renewing']].map(([a,b])=>el('div',{},el('b',{},a),el('span',{},b+(m.mode==='test'?', test':''))))),
   box('The lock',row(h.lock?'On: Pro must be paid for':'Off: everybody has Pro free',m.mode==='test'?'Real payments are not set up yet, so it cannot go on.'+(h.testers?' On only for the test account.':''):'Scores, past results and today’s Safe card stay free either way.',sw(h.lock,'Lock',()=>act('lock',{on:!h.lock},h.lock?'The lock is off.':'The lock is on.',h.lock?['Open everything to everybody?','All users get every card and tip free until you turn it back on. Automatic renewals keep charging.','Turn the lock off']:['Turn the lock on?','Everybody without a plan sees only scores, results and the Safe card.','Turn it on'])))),
   box('Prices',m.plans.map(p=>{const[l,i]=field(p.name+', '+p.days+' days (₦)',{inputmode:'numeric',value:String(p.price_kobo/100)});return el('div',{},l,el('div',{class:'acts'},btn('Save '+p.name.toLowerCase()+' price',()=>{const v=Number(i.value.replace(/[,\s₦]/g,''));if(!Number.isInteger(v))return say('Write a whole number.');act('price',{plan:p.code,naira:v,on:true},'Price saved.',['Change the '+p.name.toLowerCase()+' price?','From '+money(p.price_kobo)+' to '+money(v*100)+' for new payments. People who already renew keep their old price.','Change it']);})),el('br'));})),
   box('Payments',m.rows.length?m.rows.map(y=>row(y.email||'Deleted account',when(y.at)+' · '+y.plan+(y.renew?' · renews':'')+(y.promo?' · '+y.promo:'')+(y.mode==='test'?' · test':''),el('span',{},money(y.amount_kobo),el('br'),tag(...(st[y.status]||[y.status,'']))))):el('p',{},'No payments yet.'),el('p',{},'Refunds are made in your Paystack dashboard.'))];}],
codes:['Promo codes',async()=>{
  const r=await get('promos'),[a,code]=field('Code',{maxlength:20,autocapitalize:'characters',autocomplete:'off',placeholder:'WELCOME7'}),[b,kind]=pick('What it gives',[['percent','Percent off'],['days','Free days']]),[c,val]=field('Percent or days',{inputmode:'numeric',placeholder:'20'}),[d,plan]=pick('Works on',[['','Both plans'],['weekly','Weekly only'],['monthly','Monthly only']]),[e,max]=field('Most uses (empty: no limit)',{inputmode:'numeric'}),[f,end]=field('Last day (empty: no end)',{type:'date'});
  kind.addEventListener('change',()=>{d.hidden=kind.value==='days';});
  return[box('New code',el('p',{},'Each account can use a code once. Discounts work on one payment, without automatic renewal.'),el('div',{class:'two'},a,b,c,d,e,f),el('div',{class:'acts'},btn('Make the code',()=>{const k=code.value.trim().toUpperCase(),v=Number(val.value);if(!/^[A-Z0-9]{4,20}$/.test(k))return say('The code needs 4 to 20 letters or numbers.');if(!Number.isInteger(v)||v<1)return say('Write the percent or the days.');
     act('promo_add',{code:k,kind:kind.value,value:v,plan:kind.value==='days'?'':plan.value,max_uses:max.value.trim(),ends_at:end.value?end.value+'T23:59:59+01:00':''},k+' is ready.',['Make '+k+'?',(kind.value==='days'?v+' free days of Pro':v+'% off one payment')+(max.value.trim()?', for the first '+max.value.trim()+' people':', for anybody who has the code')+(end.value?', until '+day(end.value):'')+'.','Make it']);},'g'))),
   box('Your codes',r.rows.length?r.rows.map(x=>row(x.code,(x.kind==='days'?x.value+' free days':x.value+'% off'+(x.plan?' '+x.plan:''))+' · used '+x.uses+(x.max_uses?' of '+x.max_uses:'')+(x.ends_at?' · ends '+day(x.ends_at):''),sw(x.active,x.code,()=>act('promo_on',{code:x.code,on:!x.active},x.active?'Code stopped.':'Code works again.')))):el('p',{},'None yet.'))];}],
send:['Notify',async()=>{
  const[h,r]=await Promise.all([get('home'),get('messages')]),[a,t]=field('Title',{maxlength:60}),[b,m]=field('Message',{maxlength:180},'textarea');
  return[box('Send a notification',el('p',{},'Goes to '+num(h.devices)+(h.devices===1?' phone':' phones')+' with notifications on, within 10 minutes. At most 3 a day.'),a,b,el('div',{class:'acts'},btn('Send',()=>t.value.trim()&&m.value.trim()?act('message',{title:t.value,body:m.value},'On its way.',['Send to everybody?','“'+t.value.trim()+'” goes to '+num(h.devices)+(h.devices===1?' phone':' phones')+'. It cannot be taken back.','Send']):say('Write a title and a message.'),'g'))),
   box('Sent',r.rows.length?r.rows.map(x=>row(x.title,x.body+' · '+when(x.made_at),el('span',{},x.sent_at?num(x.devices):'Waiting'))):el('p',{},'None yet.')),
   box('Plan reminders',el('p',{},'These go out by themselves, between 8 in the morning and 9 at night: weekly plans 2 days and 1 day before the end; monthly plans 7, 2 and 1 day before. Plans that renew are left alone.'))];}],
engine:['Engine',async()=>{
  const[h,j]=await Promise.all([get('home'),get('jobs')]),[l,b]=pick('Brain for the slip generator',[['1','Brain 1: Engine'],['2','Brain 2: Gemini, blind'],['3','Brain 3: average of both'],['4','Brain 4: three must agree']],String(h.brain));
  b.addEventListener('change',()=>act('brain',{n:+b.value},'Brain '+b.value+' is on.'));
  return[box('Predictors',h.predictors.map(p=>row(p.name,'Last answer '+ago(p.last),sw(p.on,p.name,()=>act('predictor',{k:p.k,on:!p.on},p.name+(p.on?' is off.':' is on.'),p.on?['Turn off '+p.name+'?','It stops answering new matches. Old answers stay.','Turn it off']:null)))),el('p',{},'The engine itself is always on.')),box('Brain',l),
   box('Background jobs',j.rows.map(x=>row(x.name,'Last run '+ago(x.last)+(x.state==='failed'?' · failed':''),sw(x.on,x.name,()=>act('job',{name:x.name,on:!x.on},x.name+(x.on?' is off.':' is on.'),x.on?['Turn off '+x.name+'?','Scores, odds, tips or notifications can go stale while a job is off.','Turn it off']:null)))))];}],
log:['Log',async()=>{const r=await get('log'),n={give_days:'Days changed',promo_add:'Code made',promo_on:'Code on or off',price:'Price',lock:'Lock',predictor:'Predictor',brain:'Brain',notice:'App message',message:'Notification',block:'Block',job:'Background job',robot:'Robot started'};
  return[box('Everything changed from here',r.rows.length?r.rows.map(x=>row(n[x.what]||x.what,when(x.at)+Object.entries(x.detail).filter(([k,v])=>k!=='user'&&v!==''&&v!=null).map(([k,v])=>' · '+k.replace('_',' ')+' '+(v===true?'yes':v===false?'no':v)).join(''))):el('p',{},'Nothing yet.'))];}]
};
const tabs=$('tabs');let turn=0;
async function show(k){const my=++turn;cur=k;for(const b of tabs.children){if(b.dataset.k===k)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');}
  try{const v=await P[k][1]();if(my===turn)page.replaceChildren(...v.flat());tabs.hidden=false;}
  catch(e){if(my!==turn)return;if(e.message==='owner'){tabs.hidden=true;stop('Only for the owner','This account cannot open the control room.');}else page.replaceChildren(box('Not loaded',el('p',{},e.message),btn('Try again',()=>show(k))));}}
for(const[k,[n]]of Object.entries(P))tabs.append(el('button',{type:'button','data-k':k,on:()=>{window.scrollTo(0,0);show(k);}},n));
show('home');
})();
