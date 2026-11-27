# Builds the shippable LE.trade zip: unzip it into a LocalExile folder (drag and drop its contents, overwrite) and LE.trade
# runs with the game. It holds the le-trade-bridge mod with the LE.trade server inside (Mods\Binaries\le-trade-bridge\),
# and LocalExile's GameServer.Core.dll / GameServer.Gateway.dll built from the same LocalExile commit with LE.trade's two
# patches (in-game Trade Market framing; "Leave Hideout" in someone else's hideout). Without those two files everything
# but those two in-game features works on the official release.
# It also builds the Waypoint release asset le-trade-bridge-<version>.zip: only the mod folder (Mods\Binaries\le-trade-bridge\),
# without the server bundle's source map, for the release tagged le-trade-bridge-v<version>.
#   -LocalExileRoot <folder>   a built LocalExile package (the patched build: artifacts\release\LocalExile of its checkout)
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
$name = "LE.trade-v$($mod.version)-LocalExile-v$($release.version)"
$Out = [IO.Path]::GetFullPath($Out)
$stage = Join-Path $Out "stage\$name"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force $stage | Out-Null

Push-Location $leTrade
try {
    Step 'web UI and server bundle ...'
    npm run build | Out-Host; Check 'web build'
    npm run bundle -w server | Out-Host; Check 'server bundle'
    Step "mod against $LocalExileRoot ..."
    $modOut = Join-Path $stage 'Mods\Binaries\le-trade-bridge\'
    dotnet build mod\le-trade-bridge -c Release -nologo -v q "-p:LocalExileRoot=$LocalExileRoot" -p:BundleServer=true "-p:ModOutput=$modOut" | Out-Host
    Check 'mod build'
    Remove-Item (Join-Path $modOut '*.pdb') -ErrorAction SilentlyContinue
}
finally { Pop-Location }

Step 'patched LocalExile assemblies ...'
New-Item -ItemType Directory -Force (Join-Path $stage 'app') | Out-Null
foreach ($dll in 'GameServer.Core.dll', 'GameServer.Gateway.dll') { Copy-Item (Join-Path $LocalExileRoot "app\$dll") (Join-Path $stage "app\$dll") }

@"
LE.trade $($mod.version) for LocalExile $($release.version) (LocalExile commit $($release.commit), client $($release.client))
==========================================================================================

Install
  1. Close the game and LocalExile.
  2. Drag everything in this zip (the folders Mods and app) into your LocalExile folder, the one with LocalExile.exe,
     and let Windows replace the files.
  3. Start LocalExile.exe as always. LE.trade starts with the game server: open http://localhost:3100/ or type /letrade in
     the game's chat.

What is in it
  Mods\Binaries\le-trade-bridge\   the LE.trade mod with the LE.trade server (market, search, simulated buyers)
  app\GameServer.Core.dll          LocalExile built from the same commit with two LE.trade patches:
  app\GameServer.Gateway.dll         - the in-game Trade Market ("The Market") can send its searches
                                     - someone else's hideout shows the game's own "Leave Hideout" button
  Without the two app files (an official LocalExile v0.6.1-beta) LE.trade works too, except those two features.

Settings
  In LocalExile's mod settings (le-trade-bridge): autostart, port, LAN, the Market console window, and for performance
  "Max market offers" (fewer offers: less RAM and CPU), the market tick and the living market round (advanced).

Uninstall
  Delete Mods\Binaries\le-trade-bridge. To undo the two app files, extract them again from the official LocalExile zip.
  LE.trade's data (market, listings, profiles) stays in data\le-trade and data\mods.
"@ | Set-Content -Encoding utf8 (Join-Path $stage 'LE.trade-INSTALL.txt')

$zip = Join-Path $Out "$name.zip"
if (Test-Path $zip) { Remove-Item $zip -Force }
Step 'compressing ...'
# Windows' own tar (bsdtar) writes standard zip paths (/); PowerShell 5.1's Compress-Archive writes "\", which only
# Explorer unpacks as folders.
& "$env:SystemRoot\System32\tar.exe" -a -c -f $zip -C $stage Mods app LE.trade-INSTALL.txt
Check 'zip'
$sha = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant()
"$sha  $name.zip" | Set-Content -Encoding ascii "$zip.sha256"
Step "built $zip ($([math]::Round((Get-Item $zip).Length / 1MB, 1)) MB), sha256 $sha"

# The Waypoint asset: what goes into Mods\Binaries\le-trade-bridge\, without the source map (the game does not need it).
$modZip = Join-Path $Out "le-trade-bridge-$($mod.version).zip"
if (Test-Path $modZip) { Remove-Item $modZip -Force }
& "$env:SystemRoot\System32\tar.exe" -a -c -f $modZip -C $modOut --exclude '*.map' le-trade-bridge.dll mod.json settings.json server
Check 'mod zip'
$modSha = (Get-FileHash $modZip -Algorithm SHA256).Hash.ToLowerInvariant()
"$modSha  le-trade-bridge-$($mod.version).zip" | Set-Content -Encoding ascii "$modZip.sha256"
Step "built $modZip ($([math]::Round((Get-Item $modZip).Length / 1MB, 1)) MB), sha256 $modSha"
