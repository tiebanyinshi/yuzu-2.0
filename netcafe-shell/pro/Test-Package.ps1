#Requires -Version 7.0
# 只读取安装包资源和文件头，不运行其中任何程序。
param([string]$Package)
$ErrorActionPreference = 'Stop'
$dir = Split-Path $PSScriptRoot
$version = (Get-Content (Join-Path $dir 'package.json') -Raw | ConvertFrom-Json).version
if (!$Package) { $Package = Join-Path $dir "release/TangqiSeat-$version-Pro-Setup.exe" }
Add-Type -Path (Join-Path $PSScriptRoot 'Policy.cs')
# 核对真实 BMP 和 ICO 头，防止将改名的预览图或缺少高分屏尺寸的图标打进安装包。
function Test-DesktopAsset([string]$File) {
    $bytes = [IO.File]::ReadAllBytes($File)
    if ($File.EndsWith('.bmp')) {
        if ($bytes.Length -ne (54+2560*1440*3) -or [BitConverter]::ToUInt16($bytes,0) -ne 0x4D42 -or
            [BitConverter]::ToInt32($bytes,10) -ne 54 -or [BitConverter]::ToInt32($bytes,18) -ne 2560 -or
            [BitConverter]::ToInt32($bytes,22) -ne 1440 -or [BitConverter]::ToUInt16($bytes,28) -ne 24 -or
            [BitConverter]::ToInt32($bytes,30) -ne 0) { throw '壁纸格式不符' }
        return
    }
    $sizes = @(16,24,32,48,64,128,256)
    if ([BitConverter]::ToUInt32($bytes,0) -ne 65536 -or [BitConverter]::ToUInt16($bytes,4) -ne $sizes.Count) { throw '图标目录不符' }
    $next = 6 + 16 * $sizes.Count
    for ($i = 0; $i -lt $sizes.Count; $i++) {
        $size = $sizes[$i]
        $header = 6 + $i * 16
        $start = [BitConverter]::ToUInt32($bytes,$header+12)
        if ($start -ne $next -or $bytes[$header] -ne ($size % 256) -or $bytes[$header+1] -ne ($size % 256) -or
            [BitConverter]::ToString($bytes,$start,8) -ne '89-50-4E-47-0D-0A-1A-0A' -or
            [Net.IPAddress]::NetworkToHostOrder([BitConverter]::ToInt32($bytes,$start+16)) -ne $size -or
            [Net.IPAddress]::NetworkToHostOrder([BitConverter]::ToInt32($bytes,$start+20)) -ne $size) { throw "图标尺寸不符 $size" }
        $next += [BitConverter]::ToUInt32($bytes,$header+8)
    }
    if ($next -ne $bytes.Length) { throw '图标长度不符' }
}
$exe = [IO.File]::OpenRead((Resolve-Path $Package).Path)
try {
    $pe = [Reflection.PortableExecutable.PEReader]::new($exe)
    $metadata = [Reflection.Metadata.PEReaderExtensions]::GetMetadataReader($pe)
    if ($metadata.GetAssemblyDefinition().Version.ToString() -ne "$version.0") { throw '安装包版本不符' }
    if ($metadata.ManifestResources.Count -ne 1) { throw '附带了额外资源' }
    foreach ($handle in $metadata.ManifestResources) {
        $resource = $metadata.GetManifestResource($handle)
        if ($metadata.GetString($resource.Name) -ne 'payload.zip' -or !$resource.Implementation.IsNil) { throw '嵌入资源无效' }
        $rva = $pe.PEHeaders.CorHeader.ResourcesDirectory.RelativeVirtualAddress
        $section = $pe.PEHeaders.SectionHeaders[$pe.PEHeaders.GetContainingSectionIndex($rva)]
        $exe.Position = $section.PointerToRawData + $rva - $section.VirtualAddress + $resource.Offset
        $reader = [IO.BinaryReader]::new($exe)
        $length = $reader.ReadInt32()
        if ($length -lt 1 -or $length -gt $exe.Length) { throw '资源长度无效' }
        $stream = [IO.MemoryStream]::new($reader.ReadBytes($length))
    }
} finally { $exe.Dispose() }
$zip = [IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Read)
try {
    $desktop = @('TangqiMoon.bmp','TangqiLibrary.ico','TangqiBrowser.ico')
    $required = $desktop + @('TangqiSeatGuard.exe','TangqiSeat.exe','TangqiMaintenance.exe','resources/app.asar','README.md','LICENSE-Go.txt','LICENSE-go-winio.txt','LICENSE-sys.txt')
    foreach ($file in $required) {
        if (!$zip.GetEntry($file)) { throw "缺少 $file" }
    }
    $seen = @{}
    foreach ($entry in $zip.Entries) {
        $file = $entry.FullName
        if ($seen.ContainsKey($file) -or ![Tangqi.Pro.Policy]::SafeEntry($file) -or $file -match '(\.local\.json|\.xml|\.env|\.pem|\.key|\.private\.json|guard\.user|\.cmd|\.ps1|desktop\.json)$') { throw "多余、危险或重复的文件 $file" }
        $seen[$file] = $true
        $path = if ($file -in $desktop) { Join-Path $dir "dist/desktop/$file" }
            elseif ($file -eq 'TangqiMaintenance.exe') { Join-Path $dir "dist/pro/$file" } else { Join-Path $dir "release/win-unpacked/$file" }
        if ($file -in $desktop) { Test-DesktopAsset $path }
        $content = $entry.Open()
        try {
            if ((Get-FileHash -InputStream $content -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash) { throw "文件内容不符 $file" }
        } finally { $content.Dispose() }
    }
    Write-Host "已核对安装包内 $($seen.Count) 个文件，未执行安装包。"
} finally { $zip.Dispose(); $stream.Dispose() }
foreach ($file in @($Package, (Join-Path $dir 'dist/pro/TangqiMaintenance.exe'), (Join-Path $dir 'release/win-unpacked/TangqiSeatGuard.exe'))) {
    $bytes = [IO.File]::OpenRead((Resolve-Path $file).Path)
    try {
        $pe = [Reflection.PortableExecutable.PEReader]::new($bytes)
        if ($pe.PEHeaders.CoffHeader.Machine.ToString() -ne 'Amd64' -or $pe.PEHeaders.PEHeader.Subsystem.ToString() -ne 'WindowsGui') { throw '需要 x64 Windows GUI 程序' }
        if (!$file.EndsWith('Guard.exe')) {
            $data = $pe.GetSectionData($pe.PEHeaders.PEHeader.ResourceTableDirectory.RelativeVirtualAddress).GetContent()
            if (![Text.Encoding]::UTF8.GetString([byte[]]$data).Contains('level="requireAdministrator"')) { throw '缺少 UAC 清单' }
        }
    } finally { $bytes.Dispose() }
}
Write-Host 'Windows x64 目标平台、管理员清单和完整性通过'
