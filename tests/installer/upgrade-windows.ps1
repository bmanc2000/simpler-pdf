# Installs the previous release, starts it, then runs the new installer over it, and
# checks the new version replaced the old one: one installation, in the same
# folder, at the new version, with the old app closed. Then uninstalls.
#
#   pwsh tests/installer/upgrade-windows.ps1 -Old old-setup.exe -New new-setup.exe -Version 1.1.0
#
# Runs in CI on a clean Windows runner; it installs and removes "Simpler PDF"
# for the current user, so don't run it on a machine where you use the app.
param(
  [Parameter(Mandatory)] [string] $Old,
  [Parameter(Mandatory)] [string] $New,
  [Parameter(Mandatory)] [string] $Version
)
$ErrorActionPreference = "Stop"
$uninstallKeys = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall", "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall"

function Get-Installs {
  @(Get-ChildItem $uninstallKeys -ErrorAction SilentlyContinue | Get-ItemProperty | Where-Object { $_.DisplayName -eq "Simpler PDF" })
}

function Install([string] $Installer) {
  Write-Host "Running $Installer /S"
  $process = Start-Process -FilePath $Installer -ArgumentList "/S" -Wait -PassThru
  if ($process.ExitCode -ne 0) { throw "$Installer exited with $($process.ExitCode)" }
}

function Assert([bool] $Condition, [string] $Message) {
  if (-not $Condition) { throw "FAILED: $Message" }
  Write-Host "ok: $Message"
}

if ((Get-Installs).Count) { throw "Simpler PDF is already installed here; this test needs a machine without it." }

Install $Old
$before = Get-Installs
Assert ($before.Count -eq 1) "the old version is installed"
$oldVersion = $before[0].DisplayVersion
$folder = $before[0].InstallLocation.Trim('"')
$exe = Join-Path $folder "simpler-pdf.exe"
Assert (Test-Path $exe) "the old version's program is at $exe"
Assert ($oldVersion -ne $Version) "the old version ($oldVersion) differs from the new one ($Version)"

# The installer must close a running copy before replacing its files.
$running = Start-Process -FilePath $exe -PassThru
Start-Sleep -Seconds 5
Assert (-not $running.HasExited) "the old version is running"

Install $New
Start-Sleep -Seconds 2
$after = Get-Installs
Assert ($after.Count -eq 1) "exactly one installation after the upgrade (found $($after.Count))"
Assert ($after[0].DisplayVersion -eq $Version) "the installation is now version $Version (found $($after[0].DisplayVersion))"
Assert ($after[0].InstallLocation.Trim('"') -eq $folder) "it is in the same folder"
Assert ($running.HasExited) "the running old version was closed"
$fileVersion = (Get-Item $exe).VersionInfo.ProductVersion
Assert ($fileVersion -like "$Version*") "the program file is version $Version (found $fileVersion)"
$shortcuts = @(Get-ChildItem "$env:APPDATA\Microsoft\Windows\Start Menu\Programs" -Recurse -Filter "Simpler PDF*.lnk")
Assert ($shortcuts.Count -eq 1) "one Start menu shortcut (found $($shortcuts.Count))"
$registered = Get-ItemProperty "HKCU:\Software\RegisteredApplications" -Name "Simpler PDF" -ErrorAction SilentlyContinue
Assert ($null -ne $registered) "still registered under Settings > Default apps"

# The new version starts.
$app = Start-Process -FilePath $exe -PassThru
Start-Sleep -Seconds 5
Assert (-not $app.HasExited) "the new version starts"
Stop-Process -Id $app.Id -Force

# And uninstalls cleanly.
$uninstaller = Join-Path $folder "uninstall.exe"
$removal = Start-Process -FilePath $uninstaller -ArgumentList "/S" -Wait -PassThru
Assert ($removal.ExitCode -eq 0) "the uninstaller succeeds (exit code $($removal.ExitCode))"
Start-Sleep -Seconds 3
Assert ((Get-Installs).Count -eq 0) "uninstalling removes it"
Write-Host "Upgrade from $oldVersion to ${Version}: all checks passed."
