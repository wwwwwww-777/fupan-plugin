const https=require('https');
function get(p){return new Promise(res=>{https.get('https://api.github.com'+p,{headers:{Authorization:'Bearer '+process.env.TOKEN,'User-Agent':'fupan','Accept':'application/vnd.github+json'}},r=>{let b='';r.on('data',d=>b+=d);r.on('end',()=>res({s:r.statusCode,b:b}))}).on('error',e=>res({s:0,b:String(e.message)}))})}
(async()=>{
const jobs=await get('/repos/wwwwwww-777/fupan-data/actions/runs/46639733389/jobs');
const jj=JSON.parse(jobs.b);
for(const job of (jj.jobs||[])){
  console.log('==',job.name,job.conclusion);
  const bad=(job.steps||[]).filter(s=>s.conclusion==='failure');
  bad.forEach(s=>console.log('  FAILED STEP',s.number,s.name));
}
})();
