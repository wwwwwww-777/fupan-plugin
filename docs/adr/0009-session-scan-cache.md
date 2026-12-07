# ADR 0009：会话扫描缓存与查询边界

- 状态：Accepted（2026-12-07 实现并验证）
- 范围：`server/session-source.js`（新）、`server/scan-cache.js`（新）、`tools/reconcile-coverage.js`、`server/pending.js`
- 日期：2026-12-07

## Context

`list_pending` 是同步 JSON-RPC handler。它需要把最近 14 天的会话活动桶与复盘、跳过决策对起来，但当前实现把“枚举会话、读签名、zstd 解码、维护缓存、写盘”全部塞在 `collectBuckets` 里：

- 首次冷启动要解码窗口内全部会话（实测 67s → 加窗口后 18s），期间同进程的 `save_report` 也被卡住；
- 缓存是模块级 Map + 一个“补丁式”磁盘文件，版本、损坏、并发写都没有显式契约；
- 每次查询都会重写缓存文件，即使内容没变；
- sessions 目录有三处解析（`pending`、`reconcile`、`scan-sessions`），漂移时对账和诊断会看到不同目录；
- 缓存逻辑和 CLI 输出逻辑耦合在一个文件里，测试只能通过真实 zstd 间接覆盖。

ADR 0008 D7 明确拒绝“报告索引文件”，因为报告文件是真相，索引会制造第二处真相。本 ADR 不推翻它：**会话日志才是真相，scan-cache 只是可丢弃的派生结果**，不存报告、不存决策、不作为任何写路径的依据。

## Decision

### 1. 会话定位单一出口

新增 `server/session-source.js`：

```js
defaultSessionsDir()                 // FUPAN_SESSIONS_DIR → DSH_SESSIONS_DIR → DSH_PROFILE_DIR → ~/.dsh/sessions
listSessionDirs(sessionsDir)         // [{ group, name, full }]；只返回非空目录
sessionSignature(full)               // { maxMtime, key: 'name:mtimeMs:size|...' }（排序）
```

`pending`、`reconcile-coverage`、`scan-sessions` 的默认目录解析全部委托给它；不允许再各自实现一份。

### 2. scan-cache 是派生、可重建、带版本

新增 `server/scan-cache.js`：

```js
class ScanCache {
  constructor(file)
  get(full)                  // entry | undefined
  set(full, entry)           // 标记 dirty
  flush()                    // dirty 才写；tmp + rename；失败返回 false
  get size()
}
```

磁盘格式：

```json
{
  "version": 2,
  "updatedAt": "2026-12-07T00:00:00.000Z",
  "entries": {
    "<session dir absolute path>": {
      "key": "file:123:456|...",
      "at": 1730000000000,
      "buckets": [],
      "session": "session-...",
      "error": ""
    }
  }
}
```

- `version` 不是 1/2 时整份丢弃重扫；v1 的 entry 形状兼容，读入后标 dirty，下次写成 v2。
- JSON 损坏、权限拒绝、目录不存在：当作空缓存，不抛异常（扫描是主路径）。
- `flush` 只有 `dirty` 才写；写失败只影响下次冷启动，不影响本次结果。
- 缓存条目只含 buckets/session/error 和签名，不含报告、决策、marker。

### 3. collectBuckets 只做编排

`collectBuckets(sessionsDir, opts)` 的契约：

- `opts.scanFn(full)`：可注入扫描器（默认 `scan-sessions.scanSessionDir`），测试不需要真实 zstd。
- `opts.cacheFile`：空字符串 = 仅本次调用内存缓存。
- 用 `session-source.listSessionDirs` 枚举，用 `sessionSignature` 判断是否复用。
- 签名相同直接复用；不同/缺失才调用 `scanFn`；异常也按签名缓存，避免坏会话每次重试。
- 窗口过滤仍按 `maxMtime < sinceMs` 跳过。
- 结束后 `cache.flush()`，但只在条目有变化时写盘。

### 4. 查询路径的边界

- `pending.listPending` 只负责：解析目录 → 调 `collectBuckets` → 读 storage/decisions → `buildCoverage`。
- 它不再知道缓存文件、签名、zstd 的任何细节。
- 缓存是加速器，不是结果来源：删掉缓存只会变慢，不会改变 pending/covered 的判定。

### 5. 与 ADR 0008 的关系

ADR 0008 D7 说的是“报告解析缓存”，本 ADR 说的是“会话扫描缓存”：

- 报告仍是 `server/storage.js` 按文件读，不走 scan-cache；
- 会话日志仍是唯一真相，scan-cache 可以随时删除重建；
- 不新增“报告索引”，不把 pending 结果写进缓存。

## Test matrix（先红后绿）

1. `defaultSessionsDir` 优先级：`FUPAN_SESSIONS_DIR` 覆盖 `DSH_SESSIONS_DIR`。
2. `sessionSignature` 对文件大小变化敏感，key 稳定排序。
3. 冷启动扫描 N 个会话；第二次 0 次扫描；修改一个文件后只扫 1 个。
4. 新进程从磁盘缓存恢复，不重复扫描。
5. 缓存 JSON 损坏 / 版本不兼容：不抛异常，重新扫描。
6. 扫描抛错的会话按签名缓存，第二次不重试但仍进 undecodable。
7. `sinceDay` 之外的旧会话不扫描。
8. 没有变化时 `flush` 不写盘（dirty=false）。

## Verification

- `node test/seam-s.js`：26 条断言全绿（增量、磁盘恢复、损坏/版本、异常缓存、窗口、dirty 写盘、v1→v2）。
- 真实机器 `D:/dsh_home/sessions`、14 天窗口、91 个桶：
  - 冷缓存：14.7s（仍是一次性 zstd 解码成本，本 ADR 非目标）；
  - 热缓存：65ms（同一进程第二次调用）。
- 真实 `listPending`（`D:/dsh-fupan-data`）：首次 1.65s、第二次 109ms，pending 13 条两次一致。
- `npm test` 全绿；`npm run lint` exit 0；`npm run check` 54 个源文件。

## Consequences

- 正面：查询与扫描解耦；缓存契约可测试；目录解析不再漂移；无变化查询不写盘。
- 代价：多两个小模块；缓存版本升级会触发一次冷启动。
- 非目标：本次不改 MCP 的同步 handler 模型，也不把扫描搬到 worker；先保证“有缓存时快、无变化不写、坏了能重建”。如果后续仍需要“首次查询不阻塞”，再单独引入后台预热（独立 ADR）。
