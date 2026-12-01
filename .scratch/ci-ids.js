const https=require('https');
function get(p){return new Promise(res=>{const q=https.get('https://api.github.com'+p,{headers:{Authorization:'Bearer '+process.env.TOKEN,'User-Agent':'fupan','Accept':'application/vnd.github+json'},timeout:20000},r=>{let b='';r.on('data',d=>b+=d);r.on('end',()=>res({s:r.statusCode,b:b}))});q.on('timeout',()=>{q.destroy();res({s:-1,b:'timeout'})});q.on('error',e=>res({s:0,b:String(e.message)}))})}
(async()=>{
const j=await get('/repos/wwwwwww-777/fupan-data/actions/runs/46639733389/jobs'); const jj=JSON.parse(j.b);
(jj.jobs||[]).forEach(x=>console.log(x.id,x.name));
})();
