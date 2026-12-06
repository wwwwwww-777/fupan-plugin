'use strict';
/* 只开"高信号"规则：抓未定义变量、未使用变量、不可达代码、重复 key。
   不开格式类规则（缩进/引号/分号）——那会产生几百行纯格式 diff，把真实改动埋掉。 */
const js = require('@eslint/js');

const nodeGlobals = {
  require: 'readonly',
  module: 'writable',
  exports: 'writable',
  process: 'readonly',
  console: 'readonly',
  __dirname: 'readonly',
  __filename: 'readonly',
  Buffer: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly',
  setImmediate: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  fetch: 'readonly',
  AbortController: 'readonly',
  AbortSignal: 'readonly',
  TextEncoder: 'readonly',
  TextDecoder: 'readonly',
};

const baseRules = {
  'no-unused-vars': ['error', { args: 'after-used', argsIgnorePattern: '^_', caughtErrors: 'none' }],
  'no-undef': 'error',
  'no-unreachable': 'error',
  'no-dupe-keys': 'error',
  'no-dupe-args': 'error',
  'no-self-assign': 'error',
  'no-constant-condition': ['error', { checkLoops: false }],
  // 格式类与风格类一律关掉：不同步「全员重排版」，只挡真错
  'no-empty': 'off',
  'no-useless-escape': 'off',
  'no-control-regex': 'off',
  'no-prototype-builtins': 'off',
  'no-case-declarations': 'off',
  'no-fallthrough': 'off',
};

module.exports = [
  { ignores: ['node_modules/**', 'data/**', '.scratch/**', 'test/fixtures/**'] },
  js.configs.recommended,
  {
    // CommonJS（绝大多数文件）
    files: ['**/*.{js,cjs}'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'commonjs', globals: nodeGlobals },
    rules: baseRules,
  },
  {
    // 面板前端：浏览器环境（window/document/navigator/location）
    files: ['lib/client.js'],
    languageOptions: {
      globals: {
        window: 'readonly', document: 'readonly', navigator: 'readonly', location: 'readonly',
        requestAnimationFrame: 'readonly', cancelAnimationFrame: 'readonly',
        localStorage: 'readonly', HTMLElement: 'readonly', Event: 'readonly', CustomEvent: 'readonly',
      },
    },
  },
  {
    // ESM（.mjs）：import/export 语法。必须放最后：后面的配置覆盖前面的 languageOptions
    files: ['**/*.mjs'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: nodeGlobals },
    rules: baseRules,
  },
];
