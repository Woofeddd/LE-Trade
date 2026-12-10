# Builds the LE.trade release: le-trade-bridge-<version>.zip, the mod folder (Mods\Binaries\le-trade-bridge\) with the
# LE.trade server inside, without the server bundle's source map. That is all a release holds: LocalExile is not part of
# it, players get LocalExile themselves. The same zip is the Waypoint asset of the release tagged le-trade-bridge-v<version>.
#   -LocalExileRoot <folder>   a LocalExile folder to compile the mod against (its app\GameServer.*.dll and game.dll),
#                              the development build LE.trade supports
#   -Out <folder>              where the zip goes (default: <repo>\release)
param(
    [Parameter(Mandatory = $true)][string]$LocalExileRoot,
    [string]$Out = (Join-Path $PSScriptRoot '..\..\release')
)
$ErrorActionPreference = 'Stop'
function Step([string]$m) { Write-Host "[$(Get-Date -Format 'HH:mm:ss')] $m" }
function Check([string]$what) { if ($LASTEXITCODE -ne 0) { throw "$what failed (exit $LASTEXITCODE)" } }

$leTrade = Resolve-Path (Join-Path $PSScriptRoot '..')
$release = Get-Content (Join-Path $LocalExileRoot 'release.json') -Raw | ConvertFrom-Json
$mod = Get-Content (Join-Path $leTrade 'mod\le-trade-bridge\mod.json') -Raw | ConvertFrom-Json
$Out = [IO.Path]::GetFullPath($Out)
$modOut = Join-Path $Out "stage\le-trade-bridge-$($mod.version)\"
if (Test-Path $modOut) { Remove-Item $modOut -Recurse -Force }
New-Item -ItemType Directory -Force $modOut | Out-Null

Push-Location $leTrade
try {
    Step "mod with the server bundle, against LocalExile $($release.version) ($($release.commit)) ..."
    dotnet build mod\le-trade-bridge -c Release -nologo -v q "-p:LocalExileRoot=$LocalExileRoot" -p:BundleServer=true "-p:ModOutput=$modOut" -p:BuildOverlay=true | Out-Host
    Check 'mod build'
    Remove-Item (Join-Path $modOut '*.pdb') -ErrorAction SilentlyContinue
}
finally { Pop-Location }

# The LECE client half as Waypoint installs it (mod.json nativeClient): le-trade-bridge.Client.dll at the zip's root goes
# to Client\Mods\le-trade-bridge\ (a client\ folder would be the default payloadDir, where a DLL fails validation);
# client-settings.json stays beside the bridge, which copies it to the client. No game tables in the zip: the client
# half builds Autoprice's from the player's own client at game start (Autoprice.cs); a shipped table crashed 0.4.2.
if (Test-Path (Join-Path $modOut 'client\le-trade-bridge.Client.dll')) {
    Copy-Item (Join-Path $modOut 'client\le-trade-bridge.Client.dll') $modOut
    Copy-Item (Join-Path $modOut 'client\settings.json') (Join-Path $modOut 'client-settings.json')
}

$modZip = Join-Path $Out "le-trade-bridge-$($mod.version).zip"
if (Test-Path $modZip) { Remove-Item $modZip -Force }
Step 'compressing ...'
# Windows' own tar (bsdtar) writes standard zip paths (/); PowerShell 5.1's Compress-Archive writes "\", which only
# Explorer unpacks as folders.
# The LECE client half only when it was built (the LECE SDK was there).
$client = @(if (Test-Path (Join-Path $modOut 'le-trade-bridge.Client.dll')) { 'le-trade-bridge.Client.dll', 'client-settings.json' })
& "$env:SystemRoot\System32\tar.exe" -a -c -f $modZip -C $modOut --exclude '*.map' le-trade-bridge.dll mod.json settings.json server overlay @client
Check 'mod zip'
$modSha = (Get-FileHash $modZip -Algorithm SHA256).Hash.ToLowerInvariant()
"$modSha  le-trade-bridge-$($mod.version).zip" | Set-Content -Encoding ascii "$modZip.sha256"
Step "built $modZip ($([math]::Round((Get-Item $modZip).Length / 1MB, 1)) MB), sha256 $modSha"
