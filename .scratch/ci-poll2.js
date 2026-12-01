const https=require('https');
function get(p){return new Promise(res=>{const q=https.get('https://api.github.com'+p,{headers:{Authorization:'Bearer '+process.env.TOKEN,'User-Agent':'fupan','Accept':'application/vnd.github+json'},timeout:20000},r=>{let b='';r.on('data',d=>b+=d);r.on('end',()=>res({s:r.statusCode,b:b}))});q.on('timeout',()=>{q.destroy();res({s:-1,b:'timeout'})});q.on('error',e=>res({s:0,b:String(e.message)}))})}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
for(let i=0;i<18;i++){
  const r=await get('/repos/wwwwwww-777/fupan-data/actions/runs?branch=plugin&per_page=5');
  const runs=(JSON.parse(r.b).workflow_runs||[]);
  const run=runs.find(x=>String(x.head_sha).startsWith('87394fb'));
  if(!run){ await sleep(15000); continue; }
  if(run.status==='completed'){
    const jobs=await get('/repos/wwwwwww-777/fupan-data/actions/runs/'+run.id+'/jobs');
    (JSON.parse(jobs.b).jobs||[]).forEach(x=>console.log('JOB',x.name,'|',x.conclusion));
    console.log('URL https://github.com/wwwwwww-777/fupan-data/actions/runs/'+run.id);
    return;
  }
  console.log('run',run.id,run.status); await sleep(15000);
}
console.log('still running');
})();
