
$ErrorActionPreference='Stop'
$out='D:\dsh\fupan-plugin\submission\build\png'
$src='D:\dsh\fupan-plugin\submission\build\tmp.pptx'
$f = Get-ChildItem 'D:\dsh\fupan-plugin\submission\*.pptx' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (Test-Path $out) { Remove-Item $out -Recurse -Force }
New-Item -ItemType Directory -Path $out | Out-Null
Copy-Item $f.FullName $src -Force
$app = New-Object -ComObject PowerPoint.Application
$pres = $app.Presentations.Open($src, $true, $false, $false)
$pres.Export($out, 'PNG', 1800, 1013)
$pdf='D:\dsh\fupan-plugin\submission\build\tmp.pdf'
$pres.SaveAs($pdf, 32)
$pres.Close()
$app.Quit()
Write-Output ('pdf: ' + (Test-Path $pdf))
