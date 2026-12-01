const https=require('https');
function get(p, redir){return new Promise(res=>{const req=https.get('https://api.github.com'+p,{headers:{Authorization:'Bearer '+process.env.TOKEN,'User-Agent':'fupan','Accept':'application/vnd.github+json'}},r=>{if((r.statusCode===301||r.statusCode===302)&&redir){const loc=r.headers.location;https.get(loc,r2=>{let b='';r2.on('data',d=>b+=d);r2.on('end',()=>res({s:r2.statusCode,b:b}))}).on('error',e=>res({s:0,b:String(e.message)}));return;}let b='';r.on('data',d=>b+=d);r.on('end',()=>res({s:r.statusCode,b:b}))}).on('error',e=>res({s:0,b:String(e.message)}))})}
(async()=>{
const jobs=await get('/repos/wwwwwww-777/fupan-data/actions/runs/46639733389/jobs');
const jj=JSON.parse(jobs.b);
const failed=(jj.jobs||[]).filter(x=>x.conclusion==='failure');
console.log('jobs:',(jj.jobs||[]).map(x=>x.name+':'+x.conclusion).join(' | '));
const target=failed.find(x=>/ubuntu-latest/.test(x.name)&&/18/.test(x.name))||failed[0];
console.log('target',target.id,target.name);
for(const st of target.steps) console.log('STEP',st.number,st.name,'|',st.status,st.conclusion);
const log=await get('/repos/wwwwwww-777/fupan-data/actions/jobs/'+target.id+'/logs',true);
console.log('LOGSTATUS',log.s,'len',log.b.length);
const lines=log.b.split(/\r?\n/);
console.log(lines.slice(-70).join('\n'));
})();
