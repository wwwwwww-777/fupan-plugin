/* 一次性推送脚本：凭据走 GIT_CONFIG_* 环境变量（同 server/sync.js 的手法，token 不进 argv） */
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');
const token = fs.readFileSync(os.homedir() + '/.dsh-fupan/github.env', 'utf8').match(/GH_TOKEN=(\S+)/)[1];
const env = Object.assign({}, process.env, {
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'http.extraheader',
  GIT_CONFIG_VALUE_0: 'Authorization: Basic ' + Buffer.from('x-access-token:' + token).toString('base64'),
});
const force = process.argv.includes('--force');
const args = ['-C', 'D:/dsh/fupan-plugin', 'push', '-u', 'origin'].concat(force ? ['--force'] : [], ['main']);
const r = spawnSync('git', args, { encoding: 'utf8', timeout: 180000, env });
console.log('exit=' + r.status);
console.log((r.stdout || '') + (r.stderr || ''));
