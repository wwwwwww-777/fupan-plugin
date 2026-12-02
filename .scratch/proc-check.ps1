Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'fupan' } | ForEach-Object {
  $p = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
  $start = if ($p) { $p.StartTime.ToString('yyyy-MM-dd HH:mm:ss') } else { '?' }
  "PID=" + $_.ProcessId + " START=" + $start + " CMD=" + $_.CommandLine
}
