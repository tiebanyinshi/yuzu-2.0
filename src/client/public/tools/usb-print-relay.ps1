<#
.SYNOPSIS
  柚子 yuzu · USB 打印中继（Windows）。把 USB 线接在这台电脑上的小票机、标签机（爱普生 TM-T83III、得力 GE231 等）
  变成局域网里的「网口打印机」：柚子的「打印方式」选「服务器直连」时，服务器按「这台电脑的 IP + 端口」发 ESC/POS / TSPL，
  这里原样（RAW）交给这台电脑的打印队列。不用装程序，Windows 10 / 11 自带的 PowerShell 就能跑。说明见 docs/HARDWARE.md 第 11 节。

.DESCRIPTION
  · 一个端口对一台打印机，几台用 -Map「端口=打印机名」、分号隔开；打印机名用 -List 看（就是「设置 → 打印机」里的名字）。
  · 柚子后台「设备」登记这台打印机：接法选「经打印服务器」，IP 填这台电脑的局域网 IP（固定下来），端口填这里的端口。
  · 心跳（只查状态的连接）不打印，按 Windows 看到的打印机状态回：缺纸、开盖、脱机能在柚子的设备页上看到；-NoStatus 一律回正常。
  · 「完成」的意思是交给了这台电脑的打印队列：USB 线松了、打印机没开，单子留在 Windows 的队列里，接好后接着打。
  · 交不出去（打印机名不对、驱动拒绝 RAW）会复位连接，柚子记「发送中断」、不自动重发。
  · 与 src/server/devices/usb-relay.ts（macOS / Linux 版）同一套约定，改一边要改另一边。

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File usb-print-relay.ps1 -List
  看这台电脑上的打印机名。

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File usb-print-relay.ps1 -Map "9101=EPSON TM-T83III Receipt;9102=Deli GE231"
  两台：9101 给小票机，9102 给标签机。

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File usb-print-relay.ps1 -Map "9101=EPSON TM-T83III Receipt" -AllowFrom "192.168.1.20" -InstallStartup
  只接受 192.168.1.20（柚子服务器或做子网路由的 Mac mini）发来的；放进「启动」文件夹，开机登录后自动运行。

.EXAMPLE
  以管理员身份运行 PowerShell：powershell -NoProfile -ExecutionPolicy Bypass -File usb-print-relay.ps1 -Map "9101=EPSON TM-T83III Receipt" -OpenFirewall
  在 Windows 防火墙里放行这些端口（只要做一次）。
#>
[CmdletBinding()]
param(
  # 单台的写法：打印机名 + 端口
  [string]$Printer = '',
  [int]$Port = 9100,
  # 几台的写法：端口=打印机名，分号隔开
  [string]$Map = '',
  # 只接受这些来源 IP（逗号或分号隔开）；不填都接受
  [string]$AllowFrom = '',
  # 监听的地址（默认所有网卡）
  [string]$Listen = '0.0.0.0',
  [switch]$List,
  [switch]$NoStatus,
  [switch]$InstallStartup,
  [switch]$OpenFirewall,
  # 不打印，把收到的内容存成文件（试通不通用）
  [string]$DryRunDir = ''
)

$ErrorActionPreference = 'Stop'
$RelayVersion = '1'
$IsWin = [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT
$HasGetPrinter = [bool](Get-Command Get-Printer -ErrorAction SilentlyContinue)

function Say([string]$Text, [string]$Color = 'Gray') {
  Write-Host ('{0} {1}' -f (Get-Date -Format 'HH:mm:ss'), $Text) -ForegroundColor $Color
}

function Get-PrinterNames {
  if ($HasGetPrinter) { return @(Get-Printer | ForEach-Object { $_.Name }) }
  return @(Get-WmiObject Win32_Printer | ForEach-Object { $_.Name })
}

if ($List) {
  if (-not $IsWin) { throw '只能在 Windows 上列打印机；macOS、Linux 用 lpstat -p，中继用 node dist/server/cli.js device-usb-relay' }
  if ($HasGetPrinter) { Get-Printer | Select-Object Name, DriverName, PortName, PrinterStatus | Format-Table -AutoSize }
  else { Get-WmiObject Win32_Printer | Select-Object Name, DriverName, PortName | Format-Table -AutoSize }
  return
}

# ── 端口 = 打印机 ──
$Routes = @()
if ($Map) {
  foreach ($pair in ($Map -split ';')) {
    $pair = $pair.Trim()
    if (-not $pair) { continue }
    $i = $pair.IndexOf('=')
    if ($i -lt 1) { throw "-Map 的写法是「端口=打印机名」，几台用分号隔开；这一段不对：$pair" }
    $Routes += [pscustomobject]@{ Port = [int]$pair.Substring(0, $i).Trim(); Printer = $pair.Substring($i + 1).Trim() }
  }
} elseif ($Printer -or $DryRunDir) {
  $Routes += [pscustomobject]@{ Port = $Port; Printer = $Printer }
}
if ($Routes.Count -eq 0) {
  Write-Host '用法：powershell -NoProfile -ExecutionPolicy Bypass -File usb-print-relay.ps1 -Map "9101=打印机名;9102=另一台"'
  Write-Host '      先用 -List 看这台电脑上的打印机名；详细说明：Get-Help .\usb-print-relay.ps1 -Full'
  exit 2
}
foreach ($r in $Routes) {
  if ($r.Port -lt 1 -or $r.Port -gt 65535) { throw "端口 $($r.Port) 不对：填 1–65535" }
}
$dup = $Routes | Group-Object Port | Where-Object { $_.Count -gt 1 }
if ($dup) { throw "同一个端口给了两台打印机：$($dup.Name -join '、')" }
$Allow = @($AllowFrom -split '[;,\s]+' | Where-Object { $_ })

if (-not $DryRunDir) {
  if (-not $IsWin) { throw '这个脚本只在 Windows 上打印；macOS、Linux 用 node dist/server/cli.js device-usb-relay（或加 -DryRunDir 只存文件试一试）' }
  $names = Get-PrinterNames
  foreach ($r in $Routes) {
    if (-not $r.Printer) { throw '没给打印机名：用 -Printer 或 -Map 指定（-List 看这台电脑上的打印机名）' }
    if ($names -notcontains $r.Printer) { throw "这台电脑上没有叫「$($r.Printer)」的打印机。用 -List 看打印机名（要一字不差）" }
  }
  # 原样（RAW）交给 Windows 打印队列：winspool 的 OpenPrinter / StartDocPrinter / WritePrinter
  Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class YuzuRawPrinter {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFO {
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
  }
  [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool OpenPrinter(string name, out IntPtr handle, IntPtr defaults);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool ClosePrinter(IntPtr handle);
  [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern int StartDocPrinter(IntPtr handle, int level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFO info);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool EndDocPrinter(IntPtr handle);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool StartPagePrinter(IntPtr handle);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool EndPagePrinter(IntPtr handle);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool WritePrinter(IntPtr handle, byte[] bytes, int count, out int written);
  public static void Send(string printer, string docName, byte[] data) {
    IntPtr h;
    if (!OpenPrinter(printer, out h, IntPtr.Zero)) throw new Win32Exception(Marshal.GetLastWin32Error());
    try {
      DOCINFO info = new DOCINFO();
      info.pDocName = docName;
      info.pDataType = "RAW";
      if (StartDocPrinter(h, 1, info) == 0) throw new Win32Exception(Marshal.GetLastWin32Error());
      try {
        if (!StartPagePrinter(h)) throw new Win32Exception(Marshal.GetLastWin32Error());
        int written;
        bool ok = WritePrinter(h, data, data.Length, out written);
        int err = Marshal.GetLastWin32Error();
        EndPagePrinter(h);
        if (!ok) throw new Win32Exception(err);
        if (written != data.Length) throw new Exception("only " + written + " of " + data.Length + " bytes were written");
      } finally {
        EndDocPrinter(h);
      }
    } finally {
      ClosePrinter(h);
    }
  }
}
'@
}

# ── 开机自动运行、防火墙 ──
function Get-RelayArguments {
  $mapText = ($Routes | ForEach-Object { '{0}={1}' -f $_.Port, $_.Printer }) -join ';'
  $a = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Minimized', '-File', ('"{0}"' -f $PSCommandPath), '-Map', ('"{0}"' -f $mapText))
  if ($Allow.Count -gt 0) { $a += @('-AllowFrom', ('"{0}"' -f ($Allow -join ','))) }
  if ($Listen -ne '0.0.0.0') { $a += @('-Listen', $Listen) }
  if ($NoStatus) { $a += '-NoStatus' }
  if ($DryRunDir) { $a += @('-DryRunDir', ('"{0}"' -f $DryRunDir)) }
  return ($a -join ' ')
}

if ($InstallStartup) {
  if (-not $IsWin) { throw '开机自动运行只在 Windows 上设' }
  $startup = [Environment]::GetFolderPath('Startup')
  $shell = New-Object -ComObject WScript.Shell
  $lnk = $shell.CreateShortcut((Join-Path $startup '柚子 USB 打印中继.lnk'))
  $lnk.TargetPath = (Get-Process -Id $PID).Path
  $lnk.Arguments = Get-RelayArguments
  $lnk.WorkingDirectory = $PSScriptRoot
  $lnk.WindowStyle = 7
  $lnk.Save()
  Say "已放进「启动」文件夹：$startup（开机登录后自动运行；不要了删掉那个快捷方式）" Green
}

if ($OpenFirewall) {
  $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if (-not $admin) {
    Say '放行防火墙要「以管理员身份运行」PowerShell，再带 -OpenFirewall 执行一次' Yellow
  } else {
    foreach ($r in $Routes) {
      $name = "yuzu USB print relay $($r.Port)"
      Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue | Remove-NetFirewallRule
      if ($Allow.Count -gt 0) { New-NetFirewallRule -DisplayName $name -Direction Inbound -Protocol TCP -LocalPort $r.Port -RemoteAddress $Allow -Action Allow -Profile Any | Out-Null }
      else { New-NetFirewallRule -DisplayName $name -Direction Inbound -Protocol TCP -LocalPort $r.Port -Action Allow -Profile Any | Out-Null }
      Say "防火墙已放行 TCP $($r.Port)" Green
    }
  }
}

# ── 状态查询（心跳）──

# 整段内容是不是只有状态查询：DLE EOT 1–4（ESC/POS）或 ESC ! ?（TSPL）。是的话返回查询列表（末尾没收全的一条不算），不是返回 $null
function Get-StatusQueries([byte[]]$Data) {
  $q = New-Object 'System.Collections.Generic.List[string]'
  $i = 0
  while ($i -lt $Data.Length) {
    $b = $Data[$i]
    if ($b -ne 0x10 -and $b -ne 0x1B) { return $null }
    if ($i + 2 -ge $Data.Length) {
      if ($i + 1 -lt $Data.Length) {
        $c = $Data[$i + 1]
        if (($b -eq 0x10 -and $c -ne 0x04) -or ($b -eq 0x1B -and $c -ne 0x21)) { return $null }
      }
      return , $q
    }
    $c = $Data[$i + 1]
    $n = $Data[$i + 2]
    if ($b -eq 0x10 -and $c -eq 0x04 -and $n -ge 1 -and $n -le 4) { $q.Add([string]$n) }
    elseif ($b -eq 0x1B -and $c -eq 0x21 -and $n -eq 0x3F) { $q.Add('t') }
    else { return $null }
    $i += 3
  }
  return , $q
}

# 回复字节：与柚子 escpos.ts 的 parseEscPosStatus / parseTsplStatus 对得上
function Get-StatusByte([string]$Query, [string]$State) {
  if ($Query -eq 't') {
    if ($State -eq 'cover_open') { return 0x01 }
    if ($State -eq 'paper_out') { return 0x04 }
    if ($State -eq 'offline') { return 0x02 }
    return 0x00
  }
  if ($Query -eq '1') { if ($State -eq 'ready') { return 0x16 } else { return 0x1E } }
  if ($Query -eq '2') {
    if ($State -eq 'cover_open') { return 0x16 }
    if ($State -eq 'paper_out') { return 0x32 }
    if ($State -eq 'offline') { return 0x52 }
    return 0x12
  }
  if ($Query -eq '4') { if ($State -eq 'paper_out') { return 0x72 } else { return 0x12 } }
  return 0x12
}

$StateCache = @{}
# Windows 看到的打印机状态：缺纸、开盖、脱机；看不出来按正常（-NoStatus 一律正常）
function Get-PrinterState([string]$Name) {
  if ($NoStatus -or $DryRunDir -or -not $HasGetPrinter) { return 'ready' }
  $c = $StateCache[$Name]
  if ($c -and ((Get-Date) - $c.At).TotalMilliseconds -lt 1000) { return $c.State }
  $state = 'ready'
  try {
    $p = Get-Printer -Name $Name -ErrorAction Stop
    $s = [string]$p.PrinterStatus
    if ($p.WorkOffline) { $state = 'offline' }
    elseif ($s -match 'PaperOut|PaperProblem|PaperJam') { $state = 'paper_out' }
    elseif ($s -match 'DoorOpen') { $state = 'cover_open' }
    elseif ($s -match 'Offline|NotAvailable|Error|UserIntervention') { $state = 'offline' }
  } catch {
    $state = 'offline'
  }
  $StateCache[$Name] = @{ At = Get-Date; State = $state }
  return $state
}

# ── 一个连接 ──

function Close-Client($Client) {
  try { $Client.Client.Shutdown([System.Net.Sockets.SocketShutdown]::Send) } catch {}
  $Client.Close()
}
# 复位连接（RST）：柚子那边记「发送中断」
function Reset-Client($Client) {
  try { $Client.Client.LingerState = New-Object System.Net.Sockets.LingerOption($true, 0) } catch {}
  $Client.Close()
}

function Send-ToPrinter($Route, [byte[]]$Data) {
  if ($DryRunDir) {
    New-Item -ItemType Directory -Force -Path $DryRunDir | Out-Null
    $file = Join-Path $DryRunDir ('job-{0}-{1}.bin' -f $Route.Port, (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
    [System.IO.File]::WriteAllBytes($file, $Data)
    return
  }
  [YuzuRawPrinter]::Send($Route.Printer, 'yuzu', $Data)
}

function Invoke-Client($Client, $Route) {
  $addr = $Client.Client.RemoteEndPoint.Address
  if ($addr.IsIPv4MappedToIPv6) { $addr = $addr.MapToIPv4() }
  $ip = $addr.ToString()
  if ($Allow.Count -gt 0 -and $Allow -notcontains $ip) {
    Say "拒绝 $ip（不在 -AllowFrom 里）" Yellow
    Reset-Client $Client
    return
  }
  $sock = $Client.Client
  $stream = $Client.GetStream()
  $ms = New-Object System.IO.MemoryStream
  $buf = New-Object byte[] 65536
  $answered = 0
  $eof = $false
  $deadline = (Get-Date).AddSeconds(30)
  while ((Get-Date) -lt $deadline) {
    if (-not $sock.Poll(50000, [System.Net.Sockets.SelectMode]::SelectRead)) { continue }
    try { $n = $stream.Read($buf, 0, $buf.Length) } catch { break }
    if ($n -le 0) { $eof = $true; break }
    $ms.Write($buf, 0, $n)
    $queries = Get-StatusQueries $ms.ToArray()
    if ($null -ne $queries -and $queries.Count -gt $answered) {
      $state = Get-PrinterState $Route.Printer
      $reply = New-Object byte[] ($queries.Count - $answered)
      for ($k = $answered; $k -lt $queries.Count; $k++) { $reply[$k - $answered] = [byte](Get-StatusByte $queries[$k] $state) }
      $answered = $queries.Count
      try { $stream.Write($reply, 0, $reply.Length) } catch { break }
    }
  }
  $data = $ms.ToArray()
  if ($data.Length -eq 0 -or $null -ne (Get-StatusQueries $data)) {
    # 心跳或空连接：不是打印内容
    Close-Client $Client
    return
  }
  if (-not $eof) {
    Say "$ip 的连接没收完就断了（$($data.Length) 字节），丢掉不打" Yellow
    Reset-Client $Client
    return
  }
  try {
    Send-ToPrinter $Route $data
    Say "$ip → $($Route.Printer)：$($data.Length) 字节" Green
    Close-Client $Client
  } catch {
    Say "$ip → $($Route.Printer)：没交出去（$($_.Exception.Message)），柚子会记「发送中断」" Red
    Reset-Client $Client
  }
}

# ── 主循环：几个端口轮着看，一次处理一个连接 ──

$Listeners = @()
foreach ($r in $Routes) {
  $l = New-Object System.Net.Sockets.TcpListener ([System.Net.IPAddress]::Parse($Listen)), $r.Port
  try { $l.Start() } catch { throw "端口 $($r.Port) 开不了（可能已经有一个中继在跑，或被别的程序占着）：$($_.Exception.Message)" }
  $Listeners += [pscustomobject]@{ Listener = $l; Route = $r }
}
Say "柚子 USB 打印中继 v$RelayVersion 已启动（关掉这个窗口就停）" Green
foreach ($x in $Listeners) {
  $target = if ($DryRunDir) { "目录 $DryRunDir（不打印）" } else { "打印机「$($x.Route.Printer)」" }
  Say "  端口 $($x.Route.Port) → $target"
}
if ($Allow.Count -gt 0) { Say "  只接受：$($Allow -join '、')" }
$ips = @([System.Net.Dns]::GetHostAddresses([System.Net.Dns]::GetHostName()) | Where-Object { $_.AddressFamily -eq 'InterNetwork' } | ForEach-Object { $_.ToString() })
Say "  这台电脑的 IP：$($ips -join '、')（柚子后台「设备」里接法选「经打印服务器」，IP 填其中局域网的那个，端口填上面的）"

try {
  while ($true) {
    $idle = $true
    foreach ($x in $Listeners) {
      if (-not $x.Listener.Pending()) { continue }
      $idle = $false
      $client = $x.Listener.AcceptTcpClient()
      try { Invoke-Client $client $x.Route }
      catch {
        Say "处理连接出错：$($_.Exception.Message)" Red
        try { $client.Close() } catch {}
      }
    }
    if ($idle) { Start-Sleep -Milliseconds 30 }
  }
} finally {
  foreach ($x in $Listeners) { $x.Listener.Stop() }
}
