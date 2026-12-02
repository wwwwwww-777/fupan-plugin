const sync = require('D:/dsh/fupan-plugin/server/sync.js');
const dir = process.argv[2];
const delay = Number(process.argv[3] || 800);
sync.runSync(dir, [delay, delay, delay]);
/* 保活 20s：让退避定时器有机会在进程内触发（真实 MCP 进程就是长驻的） */
setTimeout(() => { const st = sync.readStatus(dir); console.log('FINAL:' + JSON.stringify({ ok: st && st.ok, retry: st && st.retry })); process.exit(0); }, 20000);
