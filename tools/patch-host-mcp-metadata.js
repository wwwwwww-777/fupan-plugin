#!/usr/bin/env node
/**
 * 宿主侧补丁：给 dsh 的 mcp-client 在每次 tools/call 上带 _meta.sessionId，
 * 让 fupan 这类「一个 stdio server 服务所有会话」的插件能判断调用来自哪个会话。
 *
 * 为什么单独做成工具：这是装在 dsh 安装目录里的补丁，dsh 升级会冲掉；
 * 旧版本把路径写死成某台机器的 D:/node_global/...，换机器就失效。
 * 现在按下面的顺序解析 dsh 安装目录，全自动：
 *   1) --file <dsh-mcp-client/lib/index.js 的绝对路径>
 *   2) 环境变量 DSH_MCP_CLIENT_FILE
 *   3) 环境变量 DSH_INSTALL_DIR（dsh 包所在目录，如 D:\node_global）
 *   4) PATH 上的 dsh 启动器（which dsh / where dsh）所在目录
 *   5) npm root -g
 * 解析到多个候选时取第一个真实存在的文件；找不到就退出码 1 并列出试过的路径。
 *
 * 用法：
 *   node tools/patch-host-mcp-metadata.js --check   # 只检查是否已打补丁
 *   node tools/patch-host-mcp-metadata.js           # 打补丁（幂等）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const REL = path.join('node_modules', '@deepseek-ai', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-mcp-client', 'lib', 'index.js');
const REL_FLAT = path.join('node_modules', '@deepseek-ai', 'dsh-mcp-client', 'lib', 'index.js');

const OLD = "call: (args, execution) => client.callTool({\n\t\t\t\tname: tool.name,\n\t\t\t\targuments: args\n\t\t\t}, {";
const NEW = "call: (args, execution) => client.callTool({\n\t\t\t\tname: tool.name,\n\t\t\t\targuments: args,\n\t\t\t\t// MCP spec _meta on tools/call: carry the calling agent session id so\n\t\t\t\t// stdio servers shared across conversations can attribute tool calls.\n\t\t\t\t// Undefined (dropped on the wire) when no agent scope is active.\n\t\t\t\t_meta: execution.agent === void 0 ? void 0 : { sessionId: execution.agent.id }\n\t\t\t}, {";

function fromInstallDir(dir) {
  return [path.join(dir, REL), path.join(dir, REL_FLAT)];
}

function launcherDir() {
  const cmd = process.platform === 'win32' ? 'where dsh' : 'which dsh';
  try {
    const out = execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split(/\r?\n/)[0].trim();
    return out.length > 0 ? path.dirname(out) : null;
  } catch {
    return null;
  }
}

function candidates() {
  const out = [];
  const i = process.argv.indexOf('--file');
  if (i >= 0 && process.argv[i + 1]) out.push(path.resolve(process.argv[i + 1]));
  if (process.env.DSH_MCP_CLIENT_FILE) out.push(path.resolve(process.env.DSH_MCP_CLIENT_FILE));
  if (process.env.DSH_INSTALL_DIR) out.push(...fromInstallDir(path.resolve(process.env.DSH_INSTALL_DIR)));
  const launcher = launcherDir();
  if (launcher !== null) out.push(...fromInstallDir(launcher));
  try {
    const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (root.length > 0) out.push(...fromInstallDir(root));
  } catch { /* 没有 npm 也还能靠上面的候选 */ }
  return [...new Set(out)];
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const tried = candidates();
  const target = tried.find((p) => fs.existsSync(p));
  if (target === undefined) {
    console.error('找不到 dsh 安装里的 @deepseek-ai/dsh-mcp-client。已尝试：');
    for (const p of tried) console.error('  ' + p);
    console.error('请用 --file <.../dsh-mcp-client/lib/index.js> 或 DSH_INSTALL_DIR 指定。');
    process.exitCode = 1;
    return;
  }
  const src = fs.readFileSync(target, 'utf8');
  if (src.includes('_meta: execution.agent')) {
    console.log('ALREADY PATCHED: ' + target);
    return;
  }
  if (!src.includes(OLD)) {
    console.error('补丁锚点未找到（dsh 版本可能已改结构）：' + target);
    console.error('请先检查 lib/index.js 里 client.callTool 的调用形态，再更新本脚本的 OLD/NEW。');
    process.exitCode = 1;
    return;
  }
  if (checkOnly) {
    console.log('NOT PATCHED: ' + target);
    process.exitCode = 1;
    return;
  }
  fs.writeFileSync(target, src.replace(OLD, NEW));
  console.log('PATCHED: ' + target);
}

main();
