# fupan 日报 · 本地兜底入口（Windows 计划任务 FupanDigest 调用）
#
# 为什么是"补发"而不是"发今天"：21:00 机器可能不在；只要机器后来开了，
# --catch-up 会把最近未推送的日子一条条补上（tech-intel 的四层链路里，本地是最后一层）。
# 日志：<DataDir>\digest-task.log
param(
  [string]$DataDir = "$env:USERPROFILE\.dsh-fupan",
  [int]$CatchUpDays = 2
)
$ErrorActionPreference = 'Continue'
# 子进程输出按 UTF-8 解码，否则日志里中文变乱码
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (-not (Test-Path $DataDir)) { New-Item -ItemType Directory -Force $DataDir | Out-Null }
$log = Join-Path $DataDir 'digest-task.log'
Add-Content $log "===== $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') 计划任务触发 ====="

# 机器专属覆盖（gitignored）：设 NODE_HOME 等。计划任务上下文可能拿不到用户 PATH
$localOverride = Join-Path $PSScriptRoot 'digest-task.local.ps1'
if (Test-Path $localOverride) { . $localOverride }
$node = $null
if ($env:NODE_HOME -and (Test-Path (Join-Path $env:NODE_HOME 'node.exe'))) { $node = Join-Path $env:NODE_HOME 'node.exe' }
elseif (Get-Command node -ErrorAction SilentlyContinue) { $node = (Get-Command node).Source }
elseif (Test-Path "$env:ProgramFiles\nodejs\node.exe") { $node = "$env:ProgramFiles\nodejs\node.exe" }
if (-not $node) {
  Add-Content $log "找不到 node：在 deploy\digest-task.local.ps1 里写 $env:NODE_HOME = 'C:\path\to\node' 后重试"
  exit 1
}

# 先把云端/别的机器回存的 pushed/ 账本拉下来：拉不到也照常发（宁重发不漏发）
$hasOrigin = $false
if (Test-Path (Join-Path $DataDir '.git')) {
  $hasOrigin = ((& git -C $DataDir remote 2>$null) -join ' ') -match 'origin'
}
# pull 也要凭据：github.env 里 GH_TOKEN（.gitignore），用 http.extraheader 逐次注入；
# GIT_TERMINAL_PROMPT=0 让「没凭据」立刻失败，而不是在计划任务里静默挂到超时
$ghToken = $null
$ghEnv = Join-Path $DataDir 'github.env'
if (Test-Path $ghEnv) {
  $line = Select-String -Path $ghEnv -Pattern '^\s*GH_TOKEN\s*=(.+)$' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($line) { $ghToken = $line.Matches[0].Groups[1].Value.Trim() }
}
$env:GIT_TERMINAL_PROMPT = '0'
if ($hasOrigin) {
  if ($ghToken) {
    $auth = 'http.extraheader=Authorization: Basic ' + [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes('x-access-token:' + $ghToken))
    & git -C $DataDir -c $auth pull --rebase -q origin main *>> $log
  } else {
    & git -C $DataDir pull --rebase -q origin main *>> $log
  }
}

& $node (Join-Path $repoRoot 'digest\digest.js') --catch-up --catch-up-days $CatchUpDays --data-dir $DataDir *>> $log
$code = $LASTEXITCODE
Add-Content $log "===== $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') 退出码 $code ====="
if ($null -eq $code) { exit 1 }
exit $code
