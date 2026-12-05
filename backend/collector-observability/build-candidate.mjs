import{readFile,writeFile,mkdir,copyFile}from'node:fs/promises';
import{createHash}from'node:crypto';import{resolve,dirname}from'node:path';import{fileURLToPath,pathToFileURL}from'node:url';
export const AF47_SHA256='9d786e830b52fbbd52c71289524f5adacac38a683379a6ca3d8b7471f9237195';
export function candidateSource(bytes){
 if(createHash('sha256').update(bytes).digest('hex')!==AF47_SHA256)throw Error('Exact deployed af-47 Git blob required');
 let code=bytes.toString('utf8');
 const edits=[['https://esm.sh/@supabase/supabase-js@2"','https://esm.sh/@supabase/supabase-js@2.119.2"'],['const Ue="af-47"','const Ue="af-48"'],['await fetch($t+a,','await collectorFetch($t+a,'],['const S=qt(P,H);','const S=qt(P,H,{global:{fetch:collectorFetch}});']];
 for(const[from,to]of edits){if(code.split(from).length!==2)throw Error('Collector integration token drift');code=code.replace(from,to);}
 return 'import {collectorFetch} from "./backend/collector-observability/request-deadline.mjs";\n'+code;
}
export async function buildCandidate(input,output){
 input=input instanceof URL?fileURLToPath(input):input;output=output instanceof URL?fileURLToPath(output):output;
 if(resolve(input)===resolve(output))throw Error('Do not overwrite the baseline');
 const code=candidateSource(await readFile(input));await mkdir(dirname(output),{recursive:true});await writeFile(output,code);
 const target=resolve(dirname(output),'backend/collector-observability/request-deadline.mjs');await mkdir(dirname(target),{recursive:true});await copyFile(new URL('request-deadline.mjs',import.meta.url),target);
 return{baseline_sha256:AF47_SHA256,candidate_sha256:createHash('sha256').update(code).digest('hex')};
}
// Storage packages layer the qualified odds policy onto the same af-48 transport build.
export async function buildStoragePackage(input, directory) {
  // Git's Windows CRLF checkout represents the same pinned UTF-8 release blob.
  const baseline = Buffer.from((await readFile(input,'utf8')).replaceAll('\r\n','\n'));
  let code = candidateSource(baseline);
  const edits = [
    ['const ie=[],Ct=Date.now();','let oddsDedupSkipped=0;const ie=[],Ct=Date.now();'],
    ['et=h.length;const d={},l=[];',
     'et=h.length;const stored=await previousSnapshots(S,h,He,de,Math.min(Ct+Wt,_+ye));const d={},l=[];'],
    ['ie.push(L),y.odds_last_h=',
     'const keep=(r.r.odds_open_h==null&&g.cons.h!=null)||r.hrs*60<=Yt||shouldStoreCapture(stored.get(Number(r.r.fxid)),L);if(keep){ie.push(L);stored.set(Number(r.r.fxid),toPrev(L));}else{oddsDedupSkipped++;}y.odds_last_h='],
    ['y.odds_snaps=(r.r.odds_snaps??0)+1','keep&&(y.odds_snaps=(r.r.odds_snaps??0)+1)'],
    ['oddsSnapshotsWritten:ie.length','oddsSnapshotsWritten:ie.length,oddsDedupSkipped'],
  ];
  for (const [before,after] of edits) {
    if (code.split(before).length !== 2) throw Error('Collector storage integration token drift');
    code=code.replace(before,after);
  }
  code='import {shouldStoreCapture,toPrev} from "./backend/collector-observability/odds-dedup.mjs";\n'
    +'import {previousSnapshots} from "./backend/collector-observability/previous-snapshots.mjs";\n'+code;
  await mkdir(directory);
  const modules=resolve(directory,'backend/collector-observability');
  await mkdir(modules,{recursive:true});
  for (const name of ['request-deadline.mjs','odds-dedup.mjs','previous-snapshots.mjs']) {
    await copyFile(new URL(name,import.meta.url),resolve(modules,name));
  }
  await writeFile(resolve(directory,'index.ts'),code,{flag:'wx'});
  return {baseline_sha256:AF47_SHA256,candidate_sha256:createHash('sha256').update(code).digest('hex')};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const args=process.argv.slice(2);
 console.log(JSON.stringify(args[0]==='--storage'
   ?await buildStoragePackage(args[1],args[2])
   :await buildCandidate(args[0],args[1])));
}
