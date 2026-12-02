const fs = require('fs');
const p = 'D:/node_global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-mcp-client/lib/index.js';
let src = fs.readFileSync(p, 'utf8');
if (src.includes('_meta: execution.agent')) { console.log('ALREADY PATCHED'); process.exit(0); }
const oldStr = "call: (args, execution) => client.callTool({\n\t\t\t\tname: tool.name,\n\t\t\t\targuments: args\n\t\t\t}, {";
const newStr = "call: (args, execution) => client.callTool({\n\t\t\t\tname: tool.name,\n\t\t\t\targuments: args,\n\t\t\t\t// MCP spec _meta on tools/call: carry the calling agent session id so\n\t\t\t\t// stdio servers shared across conversations can attribute tool calls.\n\t\t\t\t// Undefined (dropped on the wire) when no agent scope is active.\n\t\t\t\t_meta: execution.agent === void 0 ? void 0 : { sessionId: execution.agent.id }\n\t\t\t}, {";
if (!src.includes(oldStr)) { console.log('OLD NOT FOUND'); process.exit(1); }
fs.writeFileSync(p, src.replace(oldStr, newStr));
console.log('PATCHED');
