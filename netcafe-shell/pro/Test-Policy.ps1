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
        $pins = $profile.StartPins.InnerText | ConvertFrom-Json
        if ($pins.pinnedList.Count -ne 2 -or $profile.StartLayout) { throw 'Windows 11 开始菜单' }
    } else {
        [xml]$tiles = $profile.StartLayout.InnerText
        if ($tiles.GetElementsByTagName('start:DesktopApplicationTile').Count -ne 2 -or $profile.StartPins) { throw 'Windows 10 开始菜单' }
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
