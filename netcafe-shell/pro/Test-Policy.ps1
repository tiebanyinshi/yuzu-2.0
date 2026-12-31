#Requires -Version 7.0
param([string]$Output, [string]$SchemaDirectory)
$ErrorActionPreference = 'Stop'
Add-Type -Path (Join-Path $PSScriptRoot 'Policy.cs')
foreach ($item in @('Game/Game.exe','汤崎 游戏/游戏.exe','A&B/Game.exe')) {
    if (![Tangqi.Pro.Policy]::GameName($item)) { throw "游戏误拦 $item" }
}
foreach ($item in @('','a/.exe','c:/A.exe','../x.exe','A/../x.exe','A/*.exe','A/:x.exe','A/%a%.exe','A/cmd.exe','A/Powershell.EXE','A/CON.exe','A/a.dll','A\B.exe','A//b.exe')) {
    if ([Tangqi.Pro.Policy]::GameName($item)) { throw "游戏误放 $item" }
}
foreach ($item in @('../files','C:/files','/etc','a/./b','a//b','a\..\b','x. /file','a:b','NUL.exe')) {
    if ([Tangqi.Pro.Policy]::SafeEntry($item)) { throw "压缩路径误放 $item" }
}
if (![Tangqi.Pro.Policy]::SafeEntry('resources/app.asar') -or [Tangqi.Pro.Policy]::Supported('Core',26100,1) -or
    [Tangqi.Pro.Policy]::Supported('Professional',22000,3000) -or [Tangqi.Pro.Policy]::Supported('Professional',22621,1) -or
    ![Tangqi.Pro.Policy]::Supported('Professional',19045,0) -or ![Tangqi.Pro.Policy]::Supported('Professional',26100,0)) { throw '专业版版本识别异常' }
foreach ($win11 in @($false,$true)) {
    $value = [Tangqi.Pro.Policy]::Create($win11, [string[]]@('D:\Games\A&B\Game.exe','D:\Games\A&B\Game.exe','C:\Program Files\Google\Chrome\Application\chrome.exe'))
    [xml]$doc = $value
    $profile = $doc.AssignedAccessConfiguration.Profiles.Profile
    if ($profile.Id -ne $doc.AssignedAccessConfiguration.Configs.Config.DefaultProfile.Id -or
        $doc.AssignedAccessConfiguration.Configs.Config.AutoLogonAccount.DisplayName -ne '汤崎电竞机位' -or
        $profile.AllAppsList.AllowedApps.App.Count -ne 5 -or
        $profile.AllAppsList.AllowedApps.App[0].AutoLaunchArguments -ne '--shell' -or
        $profile.AllAppsList.AllowedApps.App[0].AutoLaunch -ne 'true' -or
        ![Tangqi.Pro.Policy]::Same($value,[Net.WebUtility]::HtmlDecode([Net.WebUtility]::HtmlEncode($value))) -or
        [Tangqi.Pro.Policy]::Same($value,$value.Replace('--shell','--other'))) { throw '终端策略不匹配' }
    if ($win11) {
        [xml]$bar = $profile.TaskbarLayout.InnerText
        $links = $bar.GetElementsByTagName('taskbar:DesktopApp')
        $pins = $profile.StartPins.InnerText | ConvertFrom-Json
        $programs = '%ALLUSERSPROFILE%\Microsoft\Windows\Start Menu\Programs\'
        $expected = @(($programs+'汤崎游戏库.lnk'),($programs+'汤崎浏览器.lnk'))
        if ($profile.Taskbar.ShowTaskbar -ne 'true' -or $links.Count -ne 2) { throw 'Windows 11 任务栏' }
        for ($i = 0; $i -lt $expected.Count; $i++) {
            if ($links[$i].DesktopApplicationLinkPath -ne $expected[$i] -or $pins.pinnedList[$i].desktopAppLink -ne $expected[$i]) {
                throw 'Windows 11 入口应当指向相同的公共快捷方式'
            }
        }
        if ($pins.pinnedList.Count -ne 2 -or $profile.StartLayout) { throw 'Windows 11 开始菜单' }
    } else {
        [xml]$tiles = $profile.StartLayout.InnerText
        if ($tiles.GetElementsByTagName('start:DesktopApplicationTile').Count -ne 2 -or $profile.StartPins -or $profile.TaskbarLayout) { throw 'Windows 10 开始菜单' }
    }
    if ($SchemaDirectory) {
        foreach ($file in (Get-ChildItem -LiteralPath $SchemaDirectory -Filter 'xsd*.xml' | Sort-Object Name -Descending)) {
            [xml]$xsd = Get-Content -LiteralPath $file.FullName -Raw
            $doc.Schemas.Add([string]$xsd.schema.targetNamespace, $file.FullName) | Out-Null
        }
        $doc.Validate($null)
    }
    if ($Output) { [IO.File]::WriteAllText((Join-Path $Output "assigned-$win11.xml"),$value) }
}
Write-Host 'Windows 10/11 专业版策略、应用、路径、版本和撤销边界通过'
