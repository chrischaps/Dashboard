<#
.SYNOPSIS
  Proves Sweep tells a person's files in a target/ from cargo's (#348).

.DESCRIPTION
  Runs the probe, Get-ForeignFiles, on folders laid out as the 53 real ones under ~/dev were on
  2026-12-24. It asks both ways: every kind of thing cargo, trunk and Flint's builds write is let
  go, and a film is found wherever it is, also where a name could pass for cargo's: a release/ or
  a build/ in somebody's own folder, a file beside a profile's programs, a doc/ in a target/ cargo
  never built in. A folder that can't be read is a failure, never empty, and a link isn't followed.

  Exits 0 when every check passes, 1 otherwise. Removes its temp root either way.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File skills/sweep/scripts/foreign-files.test.ps1
#>
param([switch]$Keep)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib.ps1')
$failures = New-Object System.Collections.ArrayList
$passes = 0
function Check([bool]$Ok, [string]$What) {
    if ($Ok) { $script:passes++; Write-Host "  ok    $What" -ForegroundColor Green }
    else { [void]$script:failures.Add($What); Write-Host "  FAIL  $What" -ForegroundColor Red }
}
$root = Join-Path ([IO.Path]::GetTempPath()) ('sweep-foreign-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
[void][IO.Directory]::CreateDirectory($root)
Write-Host "SWEEP foreign files test in $root" -ForegroundColor Cyan
$n = 0
# A target/ holding these files, each one byte long unless it says `name=length`.
function New-Target([string[]]$Files) {
    $script:n++
    $dir = Join-Path $root "$n\target"
    [void][IO.Directory]::CreateDirectory($dir)
    foreach ($f in $Files) {
        $name, $length = $f -split '='
        $path = '\\?\' + (Join-Path $dir $name)
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
        [IO.File]::WriteAllText($path, ('x' * $(if ($length) { [int]$length } else { 1 })))
    }
    return $dir
}
$tag = '.rustc_info.json'
$built = @($tag, 'debug\.fingerprint\a\dep', 'debug\deps\a.rlib')
$denied = $null
try {
    # ------------------------------------------------------------ cargo's, and what builds leave

    foreach ($c in @(
            @{ what = 'nothing at all'; files = @() },
            @{ what = 'a debug build'; files = $built + 'debug\build\a\out\film.mkv', 'debug\incremental\a\x.bin', 'debug\examples\demo.exe', 'debug\app.exe', 'debug\app.pdb', 'debug\app.d', 'debug\libapp.rlib', 'debug\app.dll', 'debug\app.dll.lib', 'debug\.cargo-lock', 'debug\.cargo-build-lock', 'debug\.cargo-artifact-lock' },
            @{ what = 'a build with no marker yet'; files = @('debug\deps\a.rlib', 'release\app.exe') },
            @{ what = 'doc/, tmp/ and package/'; files = $built + 'doc\app\index.html', 'tmp\shot.png', 'package\app-0.1.0.crate', '.rustdoc_fingerprint.json', 'CACHEDIR.TAG' },
            @{ what = 'a wasm and an Android triple'; files = $built + 'wasm32-unknown-unknown\release\.fingerprint\a\dep', 'wasm32-unknown-unknown\release\app.wasm', 'wasm32-unknown-unknown\doc\index.html', 'aarch64-linux-android\debug\.fingerprint\a\dep', 'aarch64-linux-android\debug\libapp.so' },
            @{ what = 'a custom profile'; files = $built + 'web-release\.fingerprint\a\dep', 'web-release\app.exe' },
            @{ what = 'a target folder inside it'; files = $built + "menu-fix\$tag", 'menu-fix\debug\app.exe', 'menu-fix\tmp\shot.png' },
            @{ what = 'a program with no extension, and its .d'; files = $built + "linux\$tag", 'linux\release\seoul', 'linux\release\seoul.d' },
            @{ what = "what trunk and Flint's builds and tests write"; files = $built + 'wasm-bindgen\release\app.js', 'wasm-opt\release\app.wasm', 'flint-launch\ski\Cargo.toml', 'test-output\noise\perlin.png', 'wasm-clippy\clippy.toml', 'web-player-fb09dded\index.html', 'debug\flint-games\ski\flint.exe', 'debug\.flint-launch-linked', 'flint-build.lock=0' },
            @{ what = 'empty files and empty folders'; files = $built + 'showcase\takes\placeholder.txt=0' },
            @{ what = 'what a delete that could not finish left'; files = @($tag, 'debug\app.exe') }
        )) {
        $f = Get-ForeignFiles (New-Target $c.files)
        Check ($f.Count -eq 0 -and -not $f.Failure) "cargo's: $($c.what) [$($f.Sample -join ', ')$($f.Failure)]"
    }

    # ------------------------------------------------------------ a person's

    foreach ($c in @(
            @{ what = 'films in a folder of their own'; files = $built + 'showcase\orrery.mkv', 'showcase\takes\one.wav'; found = 'showcase/orrery.mkv', 'showcase/takes/one.wav' },
            @{ what = 'a mix at the top'; files = $built + 'afterglow.wav'; found = @('afterglow.wav') },
            @{ what = 'a film beside the programs of a profile'; files = $built + 'release\.fingerprint\a\dep', 'release\take.mp4'; found = @('release/take.mp4') },
            @{ what = 'one in a folder of that profile'; files = $built + 'debug\renders\a.png'; found = @('debug/renders/a.png') },
            @{ what = 'notes with no extension, and no .d'; files = $built + 'debug\notes'; found = @('debug/notes') },
            @{ what = "a song's own release/, build/ and tmp/"; files = $built + 'song\release\master.wav', 'song\release\deps\stem.wav', 'song\build\rough.wav', 'song\tmp\take.wav', 'song\debug\x.exe'; found = 'song/build/rough.wav', 'song/debug/x.exe', 'song/release/deps/stem.wav', 'song/release/master.wav', 'song/tmp/take.wav' },
            @{ what = 'a film beside a triple'; files = $built + 'wasm32-unknown-unknown\release\.fingerprint\a\dep', 'wasm32-unknown-unknown\demo.mov'; found = @('wasm32-unknown-unknown/demo.mov') },
            @{ what = 'one in a target folder inside it'; files = $built + "menu-fix\$tag", 'menu-fix\shots\menu.png'; found = @('menu-fix/shots/menu.png') },
            @{ what = 'doc/ and tmp/ where cargo never built'; files = @('doc\plan.md', 'tmp\draft.md'); found = 'doc/plan.md', 'tmp/draft.md' },
            @{ what = 'a program somebody copied out'; files = $built + 'town\backend.exe'; found = @('town/backend.exe') },
            @{ what = "a folder that only looks like flint's web player"; files = $built + 'web-player-notes\todo.md'; found = @('web-player-notes/todo.md') },
            @{ what = 'one past 260 characters'; files = $built + ('showcase\' + (@('a-folder-name-forty-characters-long-xxxx') * 8 -join '\') + '\deep.mkv'); found = @('showcase/' + (@('a-folder-name-forty-characters-long-xxxx') * 8 -join '/') + '/deep.mkv') }
        )) {
        $f = Get-ForeignFiles (New-Target $c.files)
        Check ($f.Count -eq $c.found.Count -and ((@($f.Sample | Sort-Object) -join '|') -ceq (@($c.found | Sort-Object) -join '|'))) "a person's: $($c.what) [$($f.Count): $($f.Sample[0])]"
    }

    # ------------------------------------------------------------ what it says

    $f = Get-ForeignFiles (New-Target ($built + 'a\small.txt=10', 'a\film.mkv=3000', 'a\stem.wav=2000', 'a\mix.wav=1000'))
    $said = Get-ForeignHold $f 'Its target/'
    Check ($f.Bytes -eq 6010 -and $said -ceq "Its target/ holds 4 file(s) cargo didn't make (6 KB): a/film.mkv, a/stem.wav, a/mix.wav and 1 more.") "the largest come first, with the count and size: $said"
    Check ($null -eq (Get-ForeignHold (Get-ForeignFiles (New-Target $built)) 'It')) 'nothing is said of a folder that is all cargo'

    # ------------------------------------------------------------ links, and what can't be read

    $away = Join-Path $root 'away'
    [void][IO.Directory]::CreateDirectory($away)
    [IO.File]::WriteAllText((Join-Path $away 'film.mkv'), 'x')
    $t = New-Target $built
    [void](New-Item -ItemType Junction -Path (Join-Path $t 'showcase') -Target $away)
    Check ((Get-ForeignFiles $t).Count -eq 0) "a link isn't followed: what it points at stays when it goes"

    $f = Get-ForeignFiles (Join-Path $root 'no such folder')
    Check ($null -eq $f.Count -and $f.Failure -and (Get-ForeignHold $f 'It') -match "couldn't all be read") "a folder that isn't there is a failure, not an empty one: $(Get-ForeignHold $f 'It')"
    $denied = Join-Path (New-Target ($built + 'showcase\film.mkv')) 'showcase'
    & icacls.exe $denied /deny '*S-1-1-0:(RX)' | Out-Null
    $f = Get-ForeignFiles (Split-Path -Parent $denied)
    Check ($null -eq $f.Count -and (Get-ForeignHold $f 'It') -match "couldn't all be read") "nor is one that can't be opened: $(Get-ForeignHold $f 'It')"
    $v = Get-CacheVerdict ([pscustomobject]@{ foreign = $f; usedBy = @(); hoursSinceWrite = 999; owners = @() })
    Check ($v[0] -eq 'keep') "  ...and a cache like that is kept: $($v[0])"
}
finally {
    if ($denied) { & icacls.exe $denied /remove:d '*S-1-1-0' | Out-Null }
    # More than once: a junction makes a pass throw after it is unlinked.
    if (-not $Keep) { foreach ($i in 1..4) { try { [IO.Directory]::Delete('\\?\' + $root, $true); break } catch { } } }
}

Write-Host ''
if ($failures.Count) {
    Write-Host ("{0} passed, {1} FAILED" -f $passes, $failures.Count) -ForegroundColor Red
    exit 1
}
Write-Host ("{0} passed" -f $passes) -ForegroundColor Green
exit 0
