'use strict';
/* 缝 H：数据同步 — 保存后把复盘推到私有仓库（云端日报看得见本机数据）。 */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const sync = require(path.join(ROOT, 'server', 'sync.js'));

function tmp(p) { return fs.mkdtempSync(path.join(os.tmpdir(), p)); }
function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd].concat(args), { encoding: 'utf8' });
  return { code: r.status, out: String(r.stdout || '').trim(), err: String(r.stderr || '').trim() };
}
function maybeSkip() {
  const r = spawnSync('git', ['--version'], { encoding: 'utf8' });
  if (r.error) return '无法启动 git（' + (r.error.code || r.error.message) + '）：环境阻止了子进程，不是本机缺 git';
  return r.status !== 0 ? '本机没有 git' : null;
}

/* 造一对仓库：origin（bare）+ data（工作区），data 的 origin 指向 bare */
function makePair() {
  const origin = tmp('fupan-origin-');
  git(origin, ['init', '--bare', '-q']);
  const data = tmp('fupan-data-');
  git(data, ['init', '-q', '-b', 'main']);
  git(data, ['remote', 'add', 'origin', origin]);
  fs.mkdirSync(path.join(data, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(data, '.gitignore'), sync.GITIGNORE);
  fs.writeFileSync(path.join(data, 'feishu.env'), 'FEISHU_APP_SECRET=do-not-commit\n');
  fs.writeFileSync(path.join(data, 'reports', '2026-01-20_a.json'), JSON.stringify({ id: '2026-01-20_a', title: '同步用' }));
  return { origin: origin, data: data };
}

async function main() {
  let passed = 0;
  const ok = (cond, label) => { assert.ok(cond, label); passed++; };

  const skipReason = maybeSkip();
  if (skipReason) { console.log('SEAM H: SKIP（' + skipReason + '）'); process.exit(0); }

  // 1. 没配仓库：零开销跳过，不报错
  const plain = tmp('fupan-plain-');
  ok(sync.isRepo(plain) === false, '普通目录不算仓库');
  const r0 = sync.syncNow(plain);
  ok(r0.ok === true && r0.skipped === 'no-repo', '没配仓库 → 跳过（保存不会因此失败）');

  // 2. 首次同步：提交 + 推送，凭据不外泄
  const pair = makePair();
  const r1 = sync.syncNow(pair.data, { message: 'sync test 1' });
  ok(r1.ok === true && r1.pushed === true && r1.committed === true, '首次同步：提交并推送成功');
  ok(git(pair.origin, ['rev-list', '--count', 'main']).out === '1', 'origin 真的收到了提交');
  const tree = git(pair.origin, ['ls-tree', '-r', '--name-only', 'main']).out;
  ok(tree.indexOf('reports/2026-01-20_a.json') >= 0, '复盘数据进了仓库');
  ok(tree.indexOf('feishu.env') < 0, '凭据文件被 .gitignore 挡住（永不外泄）');
  ok(fs.readFileSync(path.join(pair.data, '.gitignore'), 'utf8').indexOf('feishu.env') >= 0, '.gitignore 由同步层维护');

  // 3. 无改动：不造空提交
  const r2 = sync.syncNow(pair.data);
  ok(r2.ok === true && r2.committed === false, '没有改动就不提交（不造空提交）');
  const logCount = git(pair.origin, ['rev-list', '--count', 'main']).out;
  ok(logCount === '1', 'origin 上仍然只有一个提交');

  // 4. 新交付：再次同步把新文件推上去
  fs.writeFileSync(path.join(pair.data, 'reports', '2026-01-21_b.json'), JSON.stringify({ id: '2026-01-21_b' }));
  const r3 = sync.syncNow(pair.data, { message: 'sync test 2' });
  ok(r3.ok === true && r3.pushed === true, '新增交付后再次同步成功');
  ok(git(pair.origin, ['rev-list', '--count', 'main']).out === '2', 'origin 上有两个提交');

  // 4b. 数据目录处于 detached HEAD（线上真实状态）：仍按 refs/heads/main 推上去
  const det = makePair();
  sync.syncNow(det.data, { message: 'detach base' });
  git(det.data, ['checkout', '-q', '--detach']);
  fs.writeFileSync(path.join(det.data, 'reports', '2026-01-24_d.json'), JSON.stringify({ id: '2026-01-24_d' }));
  const rDet = sync.syncNow(det.data, { message: 'detached push' });
  ok(rDet.ok === true && rDet.pushed === true, 'detached HEAD 下同步仍推到 main（' + (rDet.error || '') + '）');
  ok(git(det.origin, ['ls-tree', '-r', '--name-only', 'main']).out.indexOf('reports/2026-01-24_d.json') >= 0, 'detached HEAD 的提交真的到了 origin/main');

  // 5. 状态文件：面板据此显示同步健康度
  const st = sync.readStatus(pair.data);
  ok(st && st.ok === true && typeof st.at === 'string', '.sync-status.json 记录最近一次同步结果');
  ok(fs.existsSync(path.join(pair.data, '.sync-status.json')), '状态文件落在数据目录（不进仓库）');
  ok(git(pair.origin, ['ls-tree', '-r', '--name-only', 'main']).out.indexOf('.sync-status.json') < 0, '状态文件本身不同步');

  // 6. 推送失败：不抛，返回结构化错误（保存照样成功）
  const broken = makePair();
  git(broken.data, ['remote', 'set-url', 'origin', path.join(tmp('fupan-nope-'), 'missing.git')]);
  const r4 = sync.syncNow(broken.data);
  ok(r4.ok === false && r4.pushed === false && typeof r4.error === 'string', '推送失败返回结构化错误（不抛、不阻塞保存）');
  ok(sync.readStatus(broken.data).ok === false, '失败也记进状态文件（面板能看见）');

  // 6b. 失败自动退避重试（v0.16）：runSync 失败排重试，远端修好后成功复位
  ok(sync.computeRetryDelay(0, [10, 20, 30]) === 10, '退避序列第 1 档');
  ok(sync.computeRetryDelay(2, [10, 20, 30]) === 30, '退避序列末档');
  ok(sync.computeRetryDelay(9, [10, 20, 30]) === 30, '超过序列长度后封顶（不无限增长）');
  const retryPair = makePair();
  git(retryPair.data, ['remote', 'set-url', 'origin', path.join(tmp('fupan-nope2-'), 'missing.git')]);
  const rRetry1 = sync.runSync(retryPair.data, [5, 5]);
  ok(rRetry1.ok === false, 'runSync 失败同样返回结构化错误');
  const stRetry = sync.readStatus(retryPair.data);
  ok(stRetry.retry && stRetry.retry.attempt === 1 && stRetry.retry.nextAt, '失败后状态文件记录第 1 次重试与下次时间');
  await new Promise((r) => setTimeout(r, 40));
  const stRetry2 = sync.readStatus(retryPair.data);
  ok(stRetry2.retry && stRetry2.retry.attempt >= 2, '退避到点后自动再试，attempt 递增（自愈进行中）');
  git(retryPair.data, ['remote', 'set-url', 'origin', retryPair.origin]);
  fs.writeFileSync(path.join(retryPair.data, 'reports', '2026-01-23_r.json'), JSON.stringify({ id: '2026-01-23_r' }));
  const rRetry2 = sync.runSync(retryPair.data, [5, 5]);
  ok(rRetry2.ok === true, '远端修好后重试链路成功推上');
  const stRetry3 = sync.readStatus(retryPair.data);
  ok(!stRetry3.retry, '成功后重试状态清除（不再显示自愈中）');

  // 7. 端到端：save_report 之后自动同步（不用等用户手动跑）
  const e2e = makePair();
  const serverPath = path.join(ROOT, 'server', 'mcp-server.js');
  const child = spawn(process.execPath, [serverPath], { env: Object.assign({}, process.env, { FUPAN_DATA_DIR: e2e.data }), stdio: ['pipe', 'pipe', 'pipe'] });
  const call = (obj) => new Promise((resolve) => {
    let buf = '';
    const onData = (d) => { buf += d; if (buf.indexOf('\n') >= 0) { child.stdout.removeListener('data', onData); resolve(JSON.parse(buf.split('\n')[0])); } };
    child.stdout.on('data', onData);
    child.stdin.write(JSON.stringify(obj) + '\n');
  });
  await call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
  const saveRes = await call({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'save_report', arguments: {
    title: '同步链路验证', summary: '保存后自动推到私有仓库', provenance: 'seam-h',
    stages: { what: '验证保存会触发同步' }
  } } });
  const saveBody = JSON.parse(saveRes.result.content[0].text);
  ok(saveBody.ok === true && saveBody.data_sync === 'scheduled', '保存返回体说明已安排同步');
  child.stdin.end();
  await new Promise((r) => child.on('close', r));
  await new Promise((r) => setTimeout(r, 200));
  const e2eTree = git(e2e.origin, ['ls-tree', '-r', '--name-only', 'main']).out;
  ok(e2eTree.indexOf(saveBody.id + '.json') >= 0 || e2eTree.indexOf('2026') >= 0, 'save_report 之后数据自动出现在 origin 上（进程退出时 flush）');
  ok(e2eTree.indexOf('feishu.env') < 0, '端到端同步同样不泄露凭据');

  /* v0.10.1：凭据从 github.env 读，逐次注入，不落 .git/config */
  const credDir = tmp('fupan-cred-');
  fs.writeFileSync(path.join(credDir, 'github.env'), 'GH_TOKEN=ghp_test_token_123\n', 'utf8');
  const savedEnv = process.env.FUPAN_GH_TOKEN;
  delete process.env.FUPAN_GH_TOKEN;
  delete process.env.GH_TOKEN;
  ok(sync.readToken(credDir) === 'ghp_test_token_123', 'readToken 能从 github.env 读出 token');
  process.env.FUPAN_GH_TOKEN = 'ghp_from_env';
  ok(sync.readToken(credDir) === 'ghp_from_env', '环境变量优先于 github.env');
  delete process.env.FUPAN_GH_TOKEN;
  if (savedEnv !== undefined) process.env.FUPAN_GH_TOKEN = savedEnv;
  ok(sync.readToken(tmp('fupan-nocred-')) === null, '没有 github.env 也没有环境变量时返回 null（不抛）');
  ok(sync.GITIGNORE.indexOf('github.env') >= 0, 'github.env 在 GITIGNORE 里');
  ok(sync.GITIGNORE.indexOf('feishu.env') >= 0, 'feishu.env 仍在 GITIGNORE 里');

  // 8. 云端先推（pushed 账本）：本机 push 被 non-fast-forward 拒绝后自动 pull --rebase 再重试
  const ahead = makePair();
  sync.syncNow(ahead.data, { message: 'sync test base' });
  const other = tmp('fupan-cloud-');
  fs.mkdirSync(other, { recursive: true });
  const clone = spawnSync('git', ['clone', '-q', ahead.origin, other], { encoding: 'utf8' });
  ok(clone.status === 0, '准备好「云端」克隆');
  git(other, ['checkout', '-q', '-B', 'main', 'origin/main']);
  fs.mkdirSync(path.join(other, 'pushed'), { recursive: true });
  fs.writeFileSync(path.join(other, 'pushed', 'ledger.json'), '{"x":1}');
  git(other, ['add', 'pushed/ledger.json']);
  git(other, ['-c', 'user.name=cloud', '-c', 'user.email=cloud@localhost', 'commit', '-q', '-m', 'cloud ledger']);
  const cloudPush = git(other, ['push', '-q', 'origin', 'HEAD:main']);
  ok(cloudPush.code === 0, '云端先把账本推上 origin（code=' + cloudPush.code + ' err=' + (cloudPush.err || '').slice(-300) + ' out=' + (cloudPush.out || '').slice(-100) + '）');
  fs.writeFileSync(path.join(ahead.data, 'reports', '2026-01-22_c.json'), JSON.stringify({ id: '2026-01-22_c' }));
  const r8 = sync.syncNow(ahead.data, { message: 'after cloud push' });
  ok(r8.ok === true && r8.pushed === true, '云端先推后本机同步成功（non-fast-forward 时自动 pull --rebase）');
  ok(git(ahead.origin, ['rev-list', '--count', 'main']).out === '3', 'origin 上：云端 1 + 本机 2 个提交');
  const tree8 = git(ahead.origin, ['ls-tree', '-r', '--name-only', 'main']).out;
  ok(tree8.indexOf('pushed/ledger.json') >= 0 && tree8.indexOf('reports/2026-01-22_c.json') >= 0, '云端账本与本机复盘都在 origin 上');

  console.log('SEAM H: ' + passed + ' PASS');
  process.exit(0);
}

main().catch((e) => { console.error('SEAM H FAIL:', e.message); process.exit(1); });
