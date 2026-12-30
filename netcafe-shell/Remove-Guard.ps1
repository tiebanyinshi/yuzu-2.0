#Requires -Version 5.1
#Requires -RunAsAdministrator
# 管理员确认前台已下机并注销客机账号后执行。保留站点配置、访问权限及本地账号。
$ErrorActionPreference = 'Stop'
$root = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'TangqiSeat'
if (![Environment]::Is64BitProcess -or $PSScriptRoot -ne $root) { throw '请在原安装目录使用 64 位管理员 PowerShell。' }
$userFile = Join-Path $root 'guard.user'
$account = (Get-Content -LiteralPath $userFile -Raw).Trim()
if ($account -notin @('Kiosk','TangqiPlayer')) { throw '未找到专用账号配置。' }
if (Get-Process -IncludeUserName | Where-Object { $_.UserName -eq "$env:COMPUTERNAME\$account" }) { throw '请先结束计时并注销客机账号。' }
$svc = Get-CimInstance Win32_Service -Filter "Name='TangqiSeatGuard'"
if (!$svc -or $svc.PathName -ne ('"' + (Join-Path $root 'TangqiSeatGuard.exe') + '"')) { throw '未找到匹配的服务，未更改。' }
if ($account -eq 'Kiosk') { & (Join-Path $root 'Configure-Kiosk.ps1') -Operation Remove }
Stop-Service -Name TangqiSeatGuard
& "$env:SystemRoot\System32\sc.exe" delete TangqiSeatGuard
if ($LASTEXITCODE -ne 0) { throw '服务尚未移除，请检查服务管理器。' }
$shortcut = Join-Path ([Environment]::GetFolderPath('CommonDesktopDirectory')) '汤崎游戏库.lnk'
if (Test-Path -LiteralPath $shortcut) {
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
    if ($link.TargetPath -eq (Join-Path $root 'TangqiSeat.exe') -and $link.Arguments -eq '--library') { Remove-Item -LiteralPath $shortcut }
}
$public = Join-Path $root 'desktop.json'
if (Test-Path -LiteralPath $public) { Remove-Item -LiteralPath $public }
Remove-Item -LiteralPath $userFile
Write-Host '服务已移除。机位配对及管理员专用配置已保留。请重启核对 Windows 登录和外壳设置。'
