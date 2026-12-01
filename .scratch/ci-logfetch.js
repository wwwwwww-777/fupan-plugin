const https=require('https');
function grab(url, opts){return new Promise(res=>{const q=https.get(url,opts||{},r=>{let b='';r.on('data',d=>b+=d);r.on('end',()=>res({s:r.statusCode,h:r.headers,b:b}))});q.on('timeout',()=>{q.destroy();res({s:-1,b:'timeout'})});q.on('error',e=>res({s:0,b:String(e.message)}));})}
(async()=>{
const first=await grab('https://api.github.com/repos/wwwwwww-777/fupan-data/actions/jobs/142615436571/logs',{headers:{Authorization:'Bearer '+process.env.TOKEN,'User-Agent':'fupan','Accept':'application/vnd.github+json'},timeout:20000});
console.log('FIRST',first.s,'loc',(first.h&&first.h.location||'').slice(0,80),'bodylen',String(first.b).length);
if(first.s===302&&first.h.location){
  const second=await grab(first.h.location,{timeout:45000});
  console.log('SECOND',second.s,'len',String(second.b).length);
  const txt=String(second.b);
  require('fs').writeFileSync('.scratch/ci.log',txt);
  const lines=txt.split(/\r?\n/);
  console.log(lines.slice(-60).join('\n'));
}
})();
