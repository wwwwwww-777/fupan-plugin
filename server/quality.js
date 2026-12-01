'use strict';
/* v0.14：判分逻辑已并入 server/rules.js（规则表 + evaluate）。
   这个文件只做转发，保持既有 require 点（mcp-server / tools/score-reports）不变。
   新代码请直接 require('./rules.js')。 */
module.exports = require('./rules.js');
