#Requires -Version 5.1
#Requires -RunAsAdministrator
# 仅在本机管理员装卸时调用。设备级 WMI Bridge 要求 LocalSystem，上下文限定在此固定配置。
param([Parameter(Mandatory)][ValidateSet('Install','Remove')][string]$Operation)
$ErrorActionPreference = 'Stop'
$root = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'TangqiSeat'
if (![Environment]::Is64BitProcess -or $PSScriptRoot -ne $root) { throw '请在原安装目录使用 64 位管理员 PowerShell。' }
$profilePath = Join-Path $root 'Tangqi-Kiosk.xml'
$scriptPath = Join-Path $root 'Configure-Kiosk.ps1'
if (![Security.Principal.WindowsIdentity]::GetCurrent().IsSystem) {
    # 按需执行一次，没有触发器。不修改脚本执行策略。脚本和 XML 在受保护的安装目录。
    $name = 'Tangqi-Setup-' + [guid]::NewGuid().ToString('N')
    $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument ('-NoProfile -NonInteractive -File "' + $scriptPath + '" -Operation ' + $Operation)
    $principal = New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 3) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings | Out-Null
    try {
        $deadline = (Get-Date).AddSeconds(190)
        Start-ScheduledTask -TaskName $name
        do {
            Start-Sleep -Milliseconds 500
            $state = (Get-ScheduledTask -TaskName $name).State
            $info = Get-ScheduledTaskInfo -TaskName $name
            if ($state -eq 'Ready' -and $info.LastRunTime -gt $deadline.AddSeconds(-200)) {
                if ($info.LastTaskResult -ne 0) { throw '配置失败。请核对系统版本、已有自助终端策略、账号与 AssignedAccess 事件日志。' }
                return
            }
        } while ((Get-Date) -lt $deadline)
        throw '系统未确认操作完成，请核对 Shell Launcher 策略并保留安装目录。'
    } finally {
        Unregister-ScheduledTask -TaskName $name -Confirm:$false
    }
    return
}

$policy = Get-CimInstance -Namespace 'root\cimv2\mdm\dmmap' -ClassName 'MDM_AssignedAccess'
if (!$policy -or $policy.Configuration -or $policy.KioskModeApp) { throw '请先由设备管理员核对已有终端策略。' }
$xml = Get-Content -LiteralPath $profilePath -Encoding UTF8 -Raw
[xml]$expected = $xml
$profile = $expected.ShellLauncherConfiguration.Profiles.Profile
if ($profile.Id -ne '{7B6735A6-3171-46D2-88B6-CF69228CBE09}' -or $profile.Shell.Shell -ne '"%ProgramFiles%\TangqiSeat\TangqiSeatGuard.exe" --shell') { throw '机位配置不匹配。' }
if ($Operation -eq 'Install') {
    if ($policy.ShellLauncher -or (Get-LocalUser -Name Kiosk -ErrorAction SilentlyContinue)) { throw '已有外壳策略或 Kiosk 账号，停止安装。' }
    $policy.ShellLauncher = [Net.WebUtility]::HtmlEncode($xml)
} else {
    if (!$policy.ShellLauncher) { return }
    $previous = [string]$policy.ShellLauncher
    if (!$previous.TrimStart().StartsWith('<')) { $previous = [Net.WebUtility]::HtmlDecode($previous) }
    [xml]$current = $previous
    if ($current.DocumentElement.OuterXml -cne $expected.DocumentElement.OuterXml) { throw '外壳策略已改变，禁止删除。' }
    $policy.ShellLauncher = $null
}
Set-CimInstance -CimInstance $policy | Out-Null
