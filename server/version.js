'use strict';
/* 版本单一来源（v0.13）：包版本 + 数据契约版本。
   - VERSION：代码版本。MCP 进程会把版本塞进每次 tool 响应，
     客户端据此发现「代码升级了但进程还是旧的」——这是本插件踩过两次的坑。
   - SCHEMA：记录契约版本。字段增删（如 v0.12 的 pivot/insight）才 +1，
     由 storage 写入时盖上；tools/doctor 用它找落后记录。 */
let VERSION = '0.0.0';
try { VERSION = String(require('../package.json').version || VERSION); } catch { /* 打包环境无 package.json */ }

const SCHEMA = 2;

module.exports = { VERSION, SCHEMA };
