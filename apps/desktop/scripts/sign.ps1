# Signs one file for `tauri build` (#32); tauri.conf.json's signCommand calls it for the exe and
# the installer.
#
# - With $env:SIGNAL_SIGN_THUMBPRINT set, it signs with that certificate from CurrentUser\My: a
#   real code-signing certificate, which Windows and SmartScreen trust.
# - Without it, it signs with a self-signed "Signal (self-signed)" certificate, made in
#   CurrentUser\My on first use. The file is signed and tamper-evident, but no one vouches for
#   the publisher, so SmartScreen still warns. Good for this machine, not for handing out.
param([Parameter(Mandatory)][string]$File)
$ErrorActionPreference = 'Stop'

$signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" |
  Sort-Object FullName -Descending | Select-Object -First 1
if (-not $signtool) { throw 'signtool.exe not found: install the Windows SDK' }

$thumb = $env:SIGNAL_SIGN_THUMBPRINT
if (-not $thumb) {
  $subject = 'CN=Signal (self-signed)'
  $cert = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert |
    Where-Object { $_.Subject -eq $subject -and $_.NotAfter -gt (Get-Date) } |
    Select-Object -First 1
  if (-not $cert) {
    $cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject $subject `
      -CertStoreLocation Cert:\CurrentUser\My -NotAfter (Get-Date).AddYears(3)
  }
  $thumb = $cert.Thumbprint
}

& $signtool.FullName sign /sha1 $thumb /s My /fd sha256 /tr http://timestamp.digicert.com /td sha256 /d Signal $File
if ($LASTEXITCODE -ne 0) { throw "signtool failed on $File" }
