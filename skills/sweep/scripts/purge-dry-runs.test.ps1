<#
.SYNOPSIS
  Proves the purge dry runs go in parallel and each path keeps its own answer (#304).

.DESCRIPTION
  Puts a stand-in `claude.cmd` first on PATH. It takes about a second, like the real one,
  prints a purge plan naming the path it was given, and writes a line to stderr. Then it
  runs Invoke-PurgeDryRuns from lib.ps1 on 24 paths, one with a space in it, 8 at a time,
  and checks that it took a fraction of 24 serial seconds, that every path got its own
  output, stderr included, and that progress was reported once per path.

  Exits 0 when every check passes, 1 otherwise. Removes its temp root either way.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File skills/sweep/scripts/purge-dry-runs.test.ps1
#>
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib.ps1')
$failures = New-Object System.Collections.ArrayList
$passes = 0
function Check([bool]$Ok, [string]$What) {
    if ($Ok) { $script:passes++; Write-Host "  ok    $What" -ForegroundColor Green }
    else { [void]$script:failures.Add($What); Write-Host "  FAIL  $What" -ForegroundColor Red }
}

$root = Join-Path ([IO.Path]::GetTempPath()) ('sweep-purge-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $root | Out-Null
Write-Host "SWEEP purge dry-runs test in $root" -ForegroundColor Cyan
$path = $env:PATH
try {
    # A second, the way the real `claude purge --dry-run` takes two or three.
    # -w: where a firewall drops loopback pings, each one would wait out ping's 4 s timeout.
    $fake = @(
        '@echo off'
        'ping -n 2 -w 500 127.0.0.1 >nul'
        'echo Purge plan for %~2:'
        'echo   config: projects["%~2"]'
        'echo shell-snapshots/ are not project-scoped 1>&2'
    ) -join "`r`n"
    [IO.File]::WriteAllText((Join-Path $root 'claude.cmd'), $fake, (New-Object System.Text.UTF8Encoding $false))
    $env:PATH = "$root;$path"

    $paths = @(1..23 | ForEach-Object { "C:\gone\wt-$_" }) + @('C:\gone\with space')
    $progress = New-Object System.Collections.ArrayList
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $out = Invoke-PurgeDryRuns -Paths $paths -Throttle 8 -OnDone { param($d, $t) [void]$progress.Add("$d/$t") }
    $s = $clock.Elapsed.TotalSeconds

    Check ($s -lt 12) ("24 one-second dry runs, 8 at a time, took {0:N1} s, not 24" -f $s)
    Check ($out.Count -eq 24) "every path has an answer ($($out.Count))"
    $own = @($paths | Where-Object { @($out[$_]) -contains "  config: projects[`"$_`"]" })
    Check ($own.Count -eq 24) "each answer names its own path, a space included ($($own.Count) of 24)"
    $err = @($paths | Where-Object { @($out[$_]) -match 'shell-snapshots' })
    Check ($err.Count -eq 24) "stderr is kept, as the serial 2>&1 kept it ($($err.Count) of 24)"
    Check ($progress.Count -eq 24 -and $progress[-1] -eq '24/24') "progress once per path, ending 24/24 ($($progress.Count))"
    Check ((Invoke-PurgeDryRuns -Paths @() -Throttle 8).Count -eq 0) 'no paths, no runs'
}
finally {
    $env:PATH = $path
    Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host ''
if ($failures.Count) {
    Write-Host "$($failures.Count) failed, $passes passed" -ForegroundColor Red
    exit 1
}
Write-Host "all $passes passed" -ForegroundColor Green
exit 0
