const https=require('https');
function get(p){return new Promise(res=>{https.get('https://api.github.com'+p,{headers:{Authorization:'Bearer '+process.env.TOKEN,'User-Agent':'fupan','Accept':'application/vnd.github+json'}},r=>{let b='';r.on('data',d=>b+=d);r.on('end',()=>res({s:r.statusCode,b:b}))}).on('error',e=>res({s:0,b:String(e.message)}))})}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
for(let i=0;i<15;i++){
  const r=await get('/repos/wwwwwww-777/fupan-data/actions/runs?branch=plugin&per_page=3');
  const j=JSON.parse(r.b); const runs=j.workflow_runs||[];
  if(!runs.length){ console.log('no runs yet, wait'); await sleep(20000); continue; }
  const run=runs[0];
  console.log('RUN',run.id,run.name,'status='+run.status,'conclusion='+run.conclusion,'sha='+String(run.head_sha).slice(0,8),run.html_url);
  if(run.status==='completed'){
    const jobs=await get('/repos/wwwwwww-777/fupan-data/actions/runs/'+run.id+'/jobs');
    const jj=JSON.parse(jobs.b);
    (jj.jobs||[]).forEach(x=>console.log('JOB',x.name,'|',x.status,x.conclusion));
    return;
  }
  await sleep(20000);
}
console.log('still running after ~5min');
})();
