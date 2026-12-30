#Requires -Version 5.1
#Requires -RunAsAdministrator
# 仅供专用演示机。默认由 Windows Shell Launcher 托管本机标准账号。
param([switch]$ExistingProfile)
$ErrorActionPreference = 'Stop'
$root = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'TangqiSeat'
if (![Environment]::Is64BitProcess -or $PSScriptRoot -ne $root) { throw '请在 Program Files\TangqiSeat 使用 64 位管理员 PowerShell。' }
$svc = 'TangqiSeatGuard'
$guard = Join-Path $root 'TangqiSeatGuard.exe'
$app = Join-Path $root 'TangqiSeat.exe'
$public = Join-Path $root 'desktop.json'
$userFile = Join-Path $root 'guard.user'
$account = if ($ExistingProfile) { 'TangqiPlayer' } else { 'Kiosk' }
$shortcut = Join-Path ([Environment]::GetFolderPath('CommonDesktopDirectory')) '汤崎游戏库.lnk'
$dir = Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'TangqiSeat'
$station = Join-Path $dir 'station.local.json'
if ((Test-Path -LiteralPath $userFile) -or (Get-Service $svc -ErrorAction SilentlyContinue) -or (Test-Path -LiteralPath $public) -or (Test-Path -LiteralPath $shortcut)) {
    throw '已有机位服务、游戏库快捷方式或配置，请先核对原安装。'
}
if (Get-Process -Name TangqiSeat -ErrorAction SilentlyContinue) { throw '请先退出预览、游戏库和配置工具。' }
$admins = Get-LocalGroupMember -SID 'S-1-5-32-544'
if ($ExistingProfile) {
    $player = Get-LocalUser -Name $account
    if (!$player.Enabled -or $player.SID.Value -in $admins.SID.Value) { throw '厂商托管的 TangqiPlayer 必须是独立的本地标准账号。' }
} else {
    $os = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
    if ([int]$os.CurrentBuildNumber -lt 17763 -or $os.EditionID -notmatch '^(EnterpriseS?N?|EducationN?|IoTEnterpriseS?)$') {
        throw '此 Windows 版本不适用 Shell Launcher。请使用预览，或由设备管理员先配置专用外壳和标准账号。'
    }
    if (Get-LocalUser -Name Kiosk -ErrorAction SilentlyContinue) { throw '已有 Kiosk 账号，请先核对原有配置。' }
    $automatic = Get-ItemPropertyValue 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon' -Name AutoAdminLogon -ErrorAction SilentlyContinue
    if ($automatic -eq '1') { throw '有其他自动登录配置，请先交设备管理员核对。' }
}
if (Get-Process -IncludeUserName | Where-Object { $_.UserName -eq "$env:COMPUTERNAME\$account" }) { throw '请先注销专用客机账号。' }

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
foreach ($path in @($root, $guard, $app, (Join-Path $root 'Configure-Kiosk.ps1'), (Join-Path $root 'Tangqi-Kiosk.xml'))) { Assert-ProtectedFile $path $true }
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
    New-Service -Name $svc -BinaryPathName ('"' + $guard + '"') -DisplayName '汤崎机位服务（演示）' -StartupType Automatic -Description '核对本机前台使用单和专用桌面状态。' | Out-Null
    $created = $true
    [IO.File]::WriteAllText($userFile, $account, [Text.Encoding]::ASCII)
    [IO.File]::WriteAllText($public, $profileJson, [Text.UTF8Encoding]::new($false))
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
    $link.TargetPath = $app
    $link.Arguments = '--library'
    $link.WorkingDirectory = $root
    $link.Save()
    if ($ExistingProfile) {
        Start-Service $svc
    } else {
        & (Join-Path $root 'Configure-Kiosk.ps1') -Operation Install
    }
    Write-Host '安装已提交。保存工作并重启一次，确认进入汤崎锁屏、台号正确且看板在线后，再在前台开台。'
} catch {
    if ($created) {
        Stop-Service $svc -ErrorAction SilentlyContinue
        & "$env:SystemRoot\System32\sc.exe" delete $svc
        foreach ($file in @($public,$userFile,$shortcut)) {
            if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
        }
    }
    throw
}
