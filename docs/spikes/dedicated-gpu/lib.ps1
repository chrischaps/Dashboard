# Shared by the #234 spike's runs. Dot-source it. See ..\dedicated-gpu.md for the patched shell they need.
$Job = $env:SPIKE_DIR   # scratch folder holding target\ (the patched shell) and signal-home\
$Repo = (Resolve-Path "$PSScriptRoot\..\..\..").Path
$Exe = "$Job\target\debug\signal-desktop.exe"
$Udf = "$env:LOCALAPPDATA\dev.chaps.signal.spike234"
$Port = 4421
$Cdp = 9434
$SigHome = "$Job\signal-home"
$Probe = "$PSScriptRoot\probe.mjs"
$Intel = '10a05'   # this boot's adapter LUIDs: HKLM\SOFTWARE\Microsoft\DirectX\{guid}\AdapterLuid
$Nvidia = '13397'
$Defaults = '--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection'
$NvId = (Get-PnpDevice | Where-Object { $_.InstanceId -like 'PCI\VEN_10DE&DEV_2D58*' }).InstanceId

Add-Type -ErrorAction SilentlyContinue -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class Win {
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@

function Get-DState { # 1 = D0 (awake), 4 = D3 (asleep). Reading it through PnP does not wake the card.
  $d = (Get-PnpDeviceProperty -InstanceId $NvId -KeyName DEVPKEY_Device_PowerData).Data
  return [int]$d[4]
}

function Wait-D3([int]$Seconds = 60) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($sw.Elapsed.TotalSeconds -lt $Seconds) {
    if ((Get-DState) -eq 4) { return [math]::Round($sw.Elapsed.TotalSeconds, 1) }
    Start-Sleep -Milliseconds 500
  }
  return -1
}

function Get-Tree([int]$Root) {
  $all = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name
  $seen = @{ $Root = $true }
  do {
    $grew = $false
    foreach ($p in $all) {
      if ($seen[[int]$p.ParentProcessId] -and -not $seen[[int]$p.ProcessId]) { $seen[[int]$p.ProcessId] = $true; $grew = $true }
    }
  } while ($grew)
  return @($seen.Keys | ForEach-Object { [int]$_ })
}

function Invoke-Probe([string]$Cmd) {
  $o = node $Probe $Cdp $Cmd 2>$null
  if ($o) { return $o | ConvertFrom-Json }
}

function Start-Spike([string]$BrowserArgs) {
  if (Test-Path "$Udf\EBWebView") { Remove-Item -Recurse -Force "$Udf\EBWebView" -ErrorAction SilentlyContinue }
  $psi = New-Object Diagnostics.ProcessStartInfo $Exe
  $psi.UseShellExecute = $false
  $psi.EnvironmentVariables['SPIKE_BROWSER_ARGS'] = "$BrowserArgs --remote-debugging-port=$Cdp"
  $psi.EnvironmentVariables['SIGNAL_PORT'] = "$Port"
  $psi.EnvironmentVariables['SIGNAL_HOME'] = $SigHome
  $psi.EnvironmentVariables['SIGNAL_REPO'] = $Repo
  $p = [Diagnostics.Process]::Start($psi)
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($sw.Elapsed.TotalSeconds -lt 40) {
    Start-Sleep -Seconds 1
    $page = Invoke-Probe 'page'
    if ($page -and $page.panes -ge 8) { break }
  }
  $p.Refresh()
  return $p
}

function Stop-Spike($p) {
  if (-not $p) { return }
  foreach ($id in (Get-Tree $p.Id)) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }
  try { $p.WaitForExit(5000) | Out-Null } catch {}
  Start-Sleep -Seconds 1
}

function Set-OnTop($p, [bool]$On) {
  $p.Refresh()
  $after = if ($On) { [IntPtr](-1) } else { [IntPtr](-2) }
  # SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE: stays above other windows without taking the keyboard.
  [Win]::SetWindowPos($p.MainWindowHandle, $after, 0, 0, 0, 0, 0x0013) | Out-Null
}

# Samples Task Manager's counters, the power meters and the card's D-state once a second or so.
# nvidia-smi wakes a sleeping card, so it runs only in the second half, and only if the card stayed
# awake through the whole first half without it.
function Measure-Segment([string]$Label, [int]$Seconds, [int[]]$Tree) {
  $rows = New-Object System.Collections.ArrayList
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $smiAllowed = $false; $firstHalfAwake = $true; $half = $Seconds / 2
  $paths = '\GPU Engine(*)\Utilization Percentage', '\Energy Meter(*)\Power', '\Power Meter(_Total)\Power'
  while ($sw.Elapsed.TotalSeconds -lt $Seconds) {
    $s = (Get-Counter $paths -ErrorAction SilentlyContinue).CounterSamples
    $r = [ordered]@{ tree3dIntel = 0.0; tree3dNv = 0.0; treeCopyNv = 0.0; treeCopyIntel = 0.0; sys3dIntel = 0.0; sys3dNv = 0.0; dwmIntel = 0.0; pkg = 0.0; pp0 = 0.0; pp1 = 0.0; sysW = 0.0 }
    foreach ($c in $s) {
      $path = $c.Path; $v = $c.CookedValue
      if ($path -match 'energy meter\(rapl_package0_pkg\)') { $r.pkg = $v / 1000; continue }
      if ($path -match 'energy meter\(rapl_package0_pp0\)') { $r.pp0 = $v / 1000; continue }
      if ($path -match 'energy meter\(rapl_package0_pp1\)') { $r.pp1 = $v / 1000; continue }
      if ($path -match 'power meter') { $r.sysW = $v / 1000; continue }
      if ($c.InstanceName -match '^pid_(\d+)_luid_0x[0-9a-f]+_0x0*([0-9a-f]+)_phys_\d+_eng_\d+_engtype_(\w+)$') {
        $id = [int]$Matches[1]; $luid = $Matches[2]; $eng = $Matches[3]
        if ($eng -eq '3d') {
          if ($luid -eq $Intel) { $r.sys3dIntel += $v } elseif ($luid -eq $Nvidia) { $r.sys3dNv += $v }
          if ($Tree -contains $id) { if ($luid -eq $Intel) { $r.tree3dIntel += $v } elseif ($luid -eq $Nvidia) { $r.tree3dNv += $v } }
        } elseif ($eng -eq 'copy' -and ($Tree -contains $id)) {
          if ($luid -eq $Intel) { $r.treeCopyIntel += $v } elseif ($luid -eq $Nvidia) { $r.treeCopyNv += $v }
        }
      }
    }
    $d = Get-DState
    $r.d0 = if ($d -eq 1) { 1 } else { 0 }
    $b = Get-CimInstance -Namespace root\wmi BatteryStatus | Select-Object -First 1
    $r.batW = $b.DischargeRate / 1000
    $r.ac = [int][bool]$b.PowerOnline
    $r.cardW = $null; $r.cardUtil = $null; $r.pstate = $null
    if ($sw.Elapsed.TotalSeconds -lt $half) { if ($d -ne 1) { $firstHalfAwake = $false } }
    elseif ($firstHalfAwake -and $d -eq 1) {
      $line = nvidia-smi --query-gpu=power.draw,utilization.gpu,pstate --format=csv,noheader,nounits 2>$null
      if ($line) { $f = $line -split ',\s*'; $r.cardW = [double]$f[0]; $r.cardUtil = [double]$f[1]; $r.pstate = $f[2] }
    }
    [void]$rows.Add([pscustomobject]$r)
  }
  $avg = { param($n) $x = $rows | Where-Object { $null -ne $_.$n } | ForEach-Object { $_.$n }; if ($x) { [math]::Round((($x | Measure-Object -Average).Average), 2) } else { $null } }
  return [pscustomobject]@{
    label = $Label; n = $rows.Count
    tree3dIntel = & $avg 'tree3dIntel'; tree3dNv = & $avg 'tree3dNv'; treeCopyIntel = & $avg 'treeCopyIntel'; treeCopyNv = & $avg 'treeCopyNv'
    sys3dIntel = & $avg 'sys3dIntel'; sys3dNv = & $avg 'sys3dNv'
    pkg = & $avg 'pkg'; pp0 = & $avg 'pp0'; pp1 = & $avg 'pp1'; sysW = & $avg 'sysW'; batW = & $avg 'batW'
    d0 = & $avg 'd0'; ac = & $avg 'ac'; cardW = & $avg 'cardW'; cardUtil = & $avg 'cardUtil'
    pstate = (($rows | Where-Object pstate | ForEach-Object pstate | Select-Object -Unique) -join ',')
  }
}
