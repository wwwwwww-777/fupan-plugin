const https=require('https');
function grab(u,opts){return new Promise(res=>{const q=https.get(u,opts||{},r=>{let b='';r.on('data',d=>b+=d);r.on('end',()=>res({s:r.statusCode,h:r.headers,b:b}))});q.on('timeout',()=>{q.destroy();res({s:-1,b:'timeout'})});q.on('error',e=>res({s:0,b:String(e.message)}))})}
(async()=>{
const run=process.argv[2];
const jobs=await grab('https://api.github.com/repos/wwwwwww-777/fupan-data/actions/runs/'+run+'/jobs',{headers:{Authorization:'Bearer '+process.env.TOKEN,'User-Agent':'fupan','Accept':'application/vnd.github+json'},timeout:20000});
const jj=JSON.parse(jobs.b);
const job=(jj.jobs||[]).find(x=>/ubuntu-latest/.test(x.name)&&/18/.test(x.name))||(jj.jobs||[])[0];
console.log('JOB',job.id,job.name);
for(const st of job.steps||[]){ if(st.conclusion==='failure') console.log('FAILED STEP',st.number,st.name); }
const first=await grab('https://api.github.com/repos/wwwwwww-777/fupan-data/actions/jobs/'+job.id+'/logs',{headers:{Authorization:'Bearer '+process.env.TOKEN,'User-Agent':'fupan','Accept':'application/vnd.github+json'},timeout:20000});
if(first.s===302){
  const second=await grab(first.h.location,{timeout:45000});
  const lines=String(second.b).split(/\r?\n/);
  const bad=lines.filter(l=>/FAIL|Error|not ok|AssertionError|SEAM .* FAIL/.test(l)).slice(-25);
  console.log(bad.join('\n'));
  console.log('--- tail ---');
  console.log(lines.slice(-30).join('\n'));
} else { console.log('LOG STATUS',first.s,String(first.b).slice(0,200)); }
})();
