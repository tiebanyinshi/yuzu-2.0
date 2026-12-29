#Requires -Version 5.1
#Requires -RunAsAdministrator
# 仅供演示机。由管理员手工运行，不创建账号、不接收 Windows 密码、不替换外壳。
$ErrorActionPreference = 'Stop'
$root = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'TangqiSeat'
if (![Environment]::Is64BitProcess -or $PSScriptRoot -ne $root) { throw '请在 Program Files\TangqiSeat 使用 64 位管理员 PowerShell。' }
$svc = 'TangqiSeatGuard'
$guard = Join-Path $root 'TangqiSeatGuard.exe'
$app = Join-Path $root 'TangqiSeat.exe'
$public = Join-Path $root 'desktop.json'
$shortcut = Join-Path ([Environment]::GetFolderPath('CommonDesktopDirectory')) '汤崎游戏库.lnk'
$dir = Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'TangqiSeat'
$station = Join-Path $dir 'station.local.json'
if ((Get-Service $svc -ErrorAction SilentlyContinue) -or (Test-Path -LiteralPath $public) -or (Test-Path -LiteralPath $shortcut)) {
    throw '已有机位服务、游戏库快捷方式或配置，请先核对原安装。'
}
if (Get-Process -Name TangqiSeat -ErrorAction SilentlyContinue) { throw '请先退出预览、游戏库和配置工具。' }
$player = Get-LocalUser -Name 'TangqiPlayer'
$admins = Get-LocalGroupMember -SID 'S-1-5-32-544'
if (!$player.Enabled -or !$player.PasswordRequired -or !$player.PasswordLastSet -or $player.SID.Value -in $admins.SID.Value) {
    throw 'TangqiPlayer 必须是已设置密码且要求密码的独立本地标准账号。'
}
if (Get-Process -IncludeUserName | Where-Object { $_.UserName -eq "$env:COMPUTERNAME\TangqiPlayer" }) {
    throw '请先注销 TangqiPlayer。'
}
$logon = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
if ($logon.AutoAdminLogon -eq '1') { throw '请先关闭 Windows 自动登录。' }

$installerSid = [Security.Principal.NTAccount]::new('NT SERVICE', 'TrustedInstaller').Translate([Security.Principal.SecurityIdentifier]).Value
$trusted = @($installerSid, 'S-1-5-18', 'S-1-5-32-544', [Security.Principal.WindowsIdentity]::GetCurrent().User.Value)
function Assert-ProtectedFile([string]$Path, [bool]$CheckWrites) {
    $item = Get-Item -LiteralPath $Path -Force
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType -eq 'HardLink') { throw "禁止链接文件或目录 $Path" }
    $acl = Get-Acl -LiteralPath $Path
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted) { throw "请核实文件所有者 $Path" }
    if ($CheckWrites) {
        $writes = [Security.AccessControl.FileSystemRights]'Write, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership'
        foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
            if ($rule.AccessControlType -eq 'Allow' -and ($rule.FileSystemRights -band $writes) -and
                !($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -and $rule.IdentityReference.Value -notin $trusted) {
                throw "请先限制普通用户对程序的写入权限 $Path"
            }
        }
    }
}
foreach ($path in @($root, $guard, $app)) { Assert-ProtectedFile $path $true }
# 保留同一台机位的原设备身份。仅限制专用配置目录和文件，不复制、不打印原文。
foreach ($path in @($dir, $station)) {
    Assert-ProtectedFile $path $false
    $acl = Get-Acl -LiteralPath $path
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($rule in @($acl.Access)) { $acl.RemoveAccessRuleSpecific($rule) }
    $inherit = if ($path -eq $dir) { 'ContainerInherit,ObjectInherit' } else { 'None' }
    foreach ($id in @('S-1-5-18','S-1-5-32-544')) {
        $sid = [Security.Principal.SecurityIdentifier]::new($id)
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', $inherit, 'None', 'Allow'))
    }
    Set-Acl -LiteralPath $path -AclObject $acl
    Assert-ProtectedFile $path $true
}
$config = Get-Content -LiteralPath $station -Raw -Encoding UTF8 | ConvertFrom-Json
if ($config.instance -ne 'demo' -or $config.mode -ne 'simulate' -or $config.origin -notmatch '^https://[a-z0-9.-]+(:[0-9]+)?$' -or
    $config.mac -notmatch '^[0-9a-f]{2}(:[0-9a-f]{2}){5}$' -or $config.gamesRoot -notmatch '^[a-z]:\\[^:]+$') {
    throw '只支持已用 Setup.cmd 配置并确认绑定的演示机。'
}
$profileJson = @{ instance='demo'; origin=[string]$config.origin; mac=[string]$config.mac; gamesRoot=[string]$config.gamesRoot } | ConvertTo-Json
$created = $false
try {
    New-Service -Name $svc -BinaryPathName ('"' + $guard + '"') -DisplayName '汤崎机位服务（演示）' -StartupType Automatic -Description '为本机 TangqiPlayer 核对机位使用单及 Windows 锁屏状态。' | Out-Null
    $created = $true
    Start-Service $svc
    [IO.File]::WriteAllText($public, $profileJson, [Text.UTF8Encoding]::new($false))
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
    $link.TargetPath = $app
    $link.Arguments = '--library'
    $link.WorkingDirectory = $root
    $link.Save()
    Write-Host '已安装。先确认看板上本机在线、绑定正确，再开台。请勿向顾客提供 Windows 密码。'
} catch {
    if ($created) {
        Stop-Service $svc -ErrorAction SilentlyContinue
        & "$env:SystemRoot\System32\sc.exe" delete $svc
        if (Test-Path -LiteralPath $public) { Remove-Item -LiteralPath $public }
    }
    throw
}
