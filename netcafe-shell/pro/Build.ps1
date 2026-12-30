#Requires -Version 7.0
# 用 PowerShell 7 内置的 Roslyn 和官方 .NET Framework 4.8 引用程序集交叉编译。
param([Parameter(Mandatory)][string]$ReferencePath)
$ErrorActionPreference = 'Stop'
$dir = Split-Path $PSScriptRoot
$release = Join-Path $dir 'release'
$client = Join-Path $release 'win-unpacked'
$work = Join-Path $dir 'dist/pro'
$null = New-Item -ItemType Directory -Path $work -Force
$version = (Get-Content (Join-Path $dir 'package.json') -Raw | ConvertFrom-Json).version
foreach ($name in @('TangqiSeat.exe','TangqiSeatGuard.exe','resources/app.asar','README.md','LICENSE-Go.txt','LICENSE-go-winio.txt','LICENSE-sys.txt')) {
    if (!(Test-Path -LiteralPath (Join-Path $client $name))) { throw "请先构建 Windows 客户端 $name" }
}
& node (Join-Path $dir 'desktop.mjs')
if ($LASTEXITCODE -ne 0) { throw '顾客桌面资源生成失败' }
$assemblies = @('mscorlib','System','System.Core','Microsoft.CSharp','System.Drawing','System.Management','System.ServiceProcess',
    'System.IO.Compression','System.Windows.Forms','System.Web.Extensions','System.Xml','System.Xml.Linq')
[Microsoft.CodeAnalysis.MetadataReference[]]$references = foreach ($assembly in $assemblies) {
    [Microsoft.CodeAnalysis.MetadataReference]::CreateFromFile((Resolve-Path (Join-Path $ReferencePath "$assembly.dll")).Path)
}
[Microsoft.CodeAnalysis.SyntaxTree[]]$sources = foreach ($item in (Get-ChildItem $PSScriptRoot -Filter '*.cs' | Sort-Object Name)) {
    [Microsoft.CodeAnalysis.CSharp.CSharpSyntaxTree]::ParseText([IO.File]::ReadAllText($item.FullName))
}
$sources += [Microsoft.CodeAnalysis.CSharp.CSharpSyntaxTree]::ParseText("[assembly:System.Reflection.AssemblyVersion(""$version.0"")][assembly:System.Reflection.AssemblyProduct(""汤崎电竞机位"")]")
$options = [Microsoft.CodeAnalysis.CSharp.CSharpCompilationOptions]::new([Microsoft.CodeAnalysis.OutputKind]::WindowsApplication).
    WithPlatform([Microsoft.CodeAnalysis.Platform]::X64).WithOptimizationLevel([Microsoft.CodeAnalysis.OptimizationLevel]::Release).WithDeterministic($true)
$payload = Join-Path $work 'payload.zip'
function Build-Program([string]$Name, [string]$Output, [bool]$Embed) {
    $compilation = [Microsoft.CodeAnalysis.CSharp.CSharpCompilation]::Create($Name,$sources,$references,$options)
    $manifest = [IO.File]::OpenRead((Join-Path $PSScriptRoot 'app.manifest'))
    $resources = $compilation.CreateDefaultWin32Resources($true,$false,$manifest,$null)
    $stream = [IO.File]::Create($Output)
    try {
        [Microsoft.CodeAnalysis.ResourceDescription[]]$data = @()
        if ($Embed) {
            $data += [Microsoft.CodeAnalysis.ResourceDescription]::new('payload.zip',[Func[IO.Stream]]{ [IO.File]::OpenRead($payload) },$true)
        }
        $result = $compilation.Emit($stream,$null,$null,$resources,$data)
        if (!$result.Success) { $result.Diagnostics | ForEach-Object { Write-Host $_.ToString() }; throw '编译失败' }
    } finally { $stream.Dispose(); $resources.Dispose(); $manifest.Dispose() }
}
$helper = Join-Path $work 'TangqiMaintenance.exe'
Build-Program 'TangqiMaintenance' $helper $false
if (Test-Path -LiteralPath $payload) { Remove-Item -LiteralPath $payload }
$zip = [IO.Compression.ZipFile]::Open($payload,[IO.Compression.ZipArchiveMode]::Create)
try {
    $root = (Resolve-Path $client).Path
    foreach ($item in (Get-ChildItem -LiteralPath $root -Recurse -File -Force | Sort-Object FullName)) {
        $path = [IO.Path]::GetRelativePath($root,$item.FullName).Replace('\','/')
        if ($path -match '(^|/)(\._.*|\.DS_Store)$|\.ps1$|\.cmd$|^Tangqi-Kiosk\.xml$|^resources/default_app\.asar$') { continue }
        if ($item.LinkType -or $path -match '(?i)\.(pem|key|local\.json|env|private\.json)$|guard\.user|desktop\.json|(^|/)\.') { throw "禁止打包 $path" }
        $null = [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$item.FullName,$path,[IO.Compression.CompressionLevel]::Fastest)
    }
    foreach ($asset in @('TangqiMoon.bmp','TangqiLibrary.ico','TangqiBrowser.ico')) {
        $null = [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,(Join-Path $dir "dist/desktop/$asset"),$asset)
    }
    $null = [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$helper,'TangqiMaintenance.exe')
} finally { $zip.Dispose() }
$exe = Join-Path $release "TangqiSeat-$version-Pro-Setup.exe"
Build-Program 'TangqiProSetup' $exe $true
Get-FileHash -Algorithm SHA256 $exe | Format-List
