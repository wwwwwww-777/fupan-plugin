# 注册/修复 Windows 计划任务（照 tech-intel-agent：conhost --headless 无窗口 + 错过后开机补跑）
#
# 用法（PowerShell，当前用户身份，不需要管理员）：
#   powershell -ExecutionPolicy Bypass -File deploy\install-digest-task.ps1
#   ... -At '21:00' -DataDir "$env:USERPROFILE\.dsh-fupan" -TaskName FupanDigest
#
# 为什么用 conhost --headless 当宿主：只加 -WindowStyle Hidden，开机补跑时仍会闪一个黑框，
# 用户顺手关掉 = 0xC000013A 杀掉整轮；conhost --headless 从头到尾没有控制台窗口。
param(
  [string]$DataDir = "$env:USERPROFILE\.dsh-fupan",
  [string]$TaskName = 'FupanDigest',
  [string]$At = '21:00'
)
$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$script = Join-Path $repoRoot 'deploy\digest-task.ps1'
if (-not (Test-Path $script)) { throw "找不到 $script" }
$shell = Get-Command pwsh.exe -ErrorAction SilentlyContinue
if (-not $shell) { $shell = Get-Command powershell.exe }

$action = New-ScheduledTaskAction -Execute 'C:\Windows\System32\conhost.exe' `
  -Argument ('--headless "{0}" -NoProfile -ExecutionPolicy Bypass -File "{1}" -DataDir "{2}"' -f $shell.Source, $script, $DataDir)
$trigger = New-ScheduledTaskTrigger -Daily -At $At
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
  -Description 'fupan 日报 21:00（无窗口；错过开机补跑；--catch-up 按数据补发；群内去重防重复）' -Force | Out-Null
Get-ScheduledTaskInfo -TaskName $TaskName | Select-Object TaskName, NextRunTime, LastRunTime, LastTaskResult | Format-List
