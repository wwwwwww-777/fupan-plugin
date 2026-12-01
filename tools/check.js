'use strict';
/* 静态门禁（v0.13）：没有 lint 工具链，也不能让语法错误活到运行时。
   - 每个 .js / .mjs 源文件跑一遍 node --check；
   - 宿主那半是 ESM，用 dynamic import 真加载一次（语法 + 模块图一起验）。
   退出码非 0 = 门禁不过；与 npm test 一起构成提交前的最小检查。 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..');
const SKIP = new Set(['node_modules', '.git', '.scratch', 'docs']);
let files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(js|mjs)$/.test(e.name)) files.push(p);
  }
})(ROOT);

let bad = 0;
let cannotSpawn = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
  /* spawn 失败（沙箱/EDR 拦子进程、node 不在 PATH）不是语法错误：
     以前 r.status === null 也被当成「语法错误」，29 个文件全红，误导排查方向。 */
  if (r.error) {
    cannotSpawn++;
    console.error('无法启动 node --check 校验 ' + path.relative(ROOT, f) + '：' + (r.error.code || r.error.message));
    continue;
  }
  if (r.status !== 0) {
    bad++;
    console.error('语法错误 ' + path.relative(ROOT, f) + '\n' + (r.stderr || '').split('\n').slice(0, 4).join('\n'));
  }
}

(async () => {
  try {
    await import(pathToFileURL(path.join(ROOT, 'lib', 'host.mjs')).href);
  } catch (e) {
    bad++;
    console.error('lib/host.mjs 加载失败：' + (e && e.message));
  }
  if (bad) { console.error('CHECK FAIL：' + bad + ' 个文件'); process.exitCode = 1; return; }
  if (cannotSpawn) {
    console.error('CHECK ERROR：' + cannotSpawn + '/' + files.length + ' 个文件无法启动 node --check（环境阻止了子进程，不是语法错误）');
    process.exitCode = 2;
    return;
  }
  console.log('CHECK OK：' + files.length + ' 个源文件');
})();
