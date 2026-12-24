# Builds the userscript from the separate scripts in src/. The scripts in src/early/ run at once
# (document-start, before the game starts), those in src/ after the page is loaded. Every airport in
# airports/ gets a userscript of its own, made from tools/airport-script.js.
#
#   .\build.ps1                 dev build  -> dist/bundle.dev.user.js
#   .\build.ps1 -Version 3      release    -> dist/bundle.user.js   (the release workflow does this)
#   both also make               airports   -> dist/airport-<id>.user.js (release: and .meta.js)
#
# Nothing in dist/ is committed. A release is made by running the Release workflow from the
# Actions tab on GitHub: it builds the file with the next version, publishes the release and
# puts the file on GitHub Pages.
param(
    [ValidatePattern('^\d+(\.\d+)*$')]
    [string]$Version
)
$ErrorActionPreference = 'Stop'

$release = [bool]$Version

if (-not $release) {
    # Always above the last release and below the next one, so a newer release updates it:
    # 2.20261218153012 is greater than 2 and smaller than 3.
    $last = '0'
    try {
        $tag = git -C $PSScriptRoot describe --tags --abbrev=0 --match 'v*' 2>$null
        if ($LASTEXITCODE -eq 0 -and $tag -match '^v(\d+(\.\d+)*)$') { $last = $Matches[1] }
    } catch {
        # no git here, or no tag yet: the version then starts from 0
    }
    # a failed git describe (a shallow checkout has no tags) must not become the exit code of the
    # script: the pwsh step of GitHub Actions ends with `exit $LASTEXITCODE`
    $global:LASTEXITCODE = 0
    $Version = $last + '.' + (Get-Date -Format 'yyyyMMddHHmmss')
}

# Every script in src/ is included, a new add-on needs no change here. The order is alphabetical,
# except common.js (the shared helpers), which has to be the first.
$src = Join-Path $PSScriptRoot 'src'
$scripts = @('common.js') + @(Get-ChildItem $src -Filter '*.js' | Where-Object Name -ne 'common.js' | Sort-Object Name | ForEach-Object Name)

# a release updates itself from GitHub Pages; a dev build must not be overwritten by the released
# one, it updates from the local server of the developer (Violentmonkey: check for updates)
$name = if ($release) { 'TWRCTRL addons' } else { 'TWRCTRL addons (dev)' }
$file = if ($release) { 'bundle.user.js' } else { 'bundle.dev.user.js' }
$site = if ($release) { 'https://nicholas-cod3r.github.io/twrctrl-addons/' } else { 'http://127.0.0.1:8766/' }

$header = @"
// ==UserScript==
// @name         $name
// @namespace    https://github.com/nicholas-cod3r/twrctrl-addons
// @homepageURL  https://github.com/nicholas-cod3r/twrctrl-addons
// @version      $Version
// @description  Small add-ons for twrctrl.com
// @match        https://twrctrl.com/*
// @match        https://www.twrctrl.com/*
// @inject-into  page
// @run-at       document-start
// @grant        none
// @updateURL    $site$file
// @downloadURL  $site$file
// ==/UserScript==
"@

# the version of the bundle and its kind, for the scripts that ask for them
function Set-Tokens([string]$code) {
    $code.Replace('__VERSION__', $Version).Replace('__BUILD__', $(if ($release) { 'release' } else { 'dev' }))
}

# one failing script must not stop the others
$early = foreach ($script in Get-ChildItem (Join-Path $src 'early') -Filter '*.js' | Sort-Object Name) {
    $code = Set-Tokens ([IO.File]::ReadAllText($script.FullName).Trim([char]0xFEFF).Trim())
    "// ===== early/$($script.Name) =====`ntry {`n$code`n} catch (e) { console.error('$($script.BaseName):', e); }"
}

$parts = foreach ($script in $scripts) {
    $code = [IO.File]::ReadAllText((Join-Path $src $script)).Trim([char]0xFEFF).Trim()
    # the Options window shows the version of the bundle (common.js has the token)
    $code = Set-Tokens $code
    # when common.js gives way to another running copy of the add-ons (a dev build), the rest of the
    # bundle does not run either
    $guard = if ($script -eq 'common.js') { '' } else { 'if (!window.__twrAddonsYield) ' }
    "// ===== $script =====`n${guard}try {`n$code`n} catch (e) { console.error('$($script -replace '\.js$'):', e); }"
}

# the add-ons need the page and the game's own objects: they start after the page is loaded
$start = @'
// ===== start =====
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => setTimeout(startAddons), { once: true });
} else {
  startAddons();
}
'@
$main = @('function startAddons() {') + $parts + @('}', $start)

# strict mode for the whole bundle (the directive has to come first, after the header comment)
$out = (((@($header, "'use strict';") + $early + $main) -join "`n`n") -replace "`r`n", "`n") + "`n"

$dist = Join-Path $PSScriptRoot 'dist'
[void](New-Item -ItemType Directory -Force $dist)
[IO.File]::WriteAllText((Join-Path $dist $file), $out)
Write-Host "dist/$file $Version"

# ---- the airports ----
$template = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'tools/airport-script.js')).Trim([char]0xFEFF).Trim()

# the text of a data file, as it is: JSON is valid JavaScript. A broken one stops the build.
function Read-Data([string]$path) {
    $text = [IO.File]::ReadAllText($path).Trim([char]0xFEFF).Trim()
    try { [void]($text | ConvertFrom-Json) } catch { throw "$path is not valid JSON: $_" }
    $text
}

foreach ($dir in Get-ChildItem (Join-Path $PSScriptRoot 'airports') -Directory | Sort-Object Name) {
    $id = $dir.Name
    $listingPath = Join-Path $dir.FullName 'listing.json'
    if (-not (Test-Path $listingPath)) { continue }
    $listing = Read-Data $listingPath
    $icao = ($listing | ConvertFrom-Json).icao

    # a release of an airport is only new (and downloaded again) if its data or the template changed
    $airportVersion = $Version
    if ($release) {
        $airportVersion = git -C $PSScriptRoot log -1 --format=%cd --date=format:%Y%m%d%H%M%S -- "airports/$id" 'tools/airport-script.js'
        if (-not $airportVersion) { throw "no commit of airports/$id, its version is not known" }
    }

    $data = @(Get-ChildItem $dir.FullName -File |
        Where-Object Extension -in '.anav', '.aprt', '.atfc', '.awxr' |
        Sort-Object Name |
        ForEach-Object { "      '$($_.Name)': $(Read-Data $_.FullName)" }) -join ",`n"

    $airportName = if ($release) { "TWRCTRL airport $icao" } else { "TWRCTRL airport $icao (dev)" }
    $airportFile = "airport-$id"
    $update = if ($release) { "$airportFile.meta.js" } else { "$airportFile.user.js" }
    $airportHeader = @"
// ==UserScript==
// @name         $airportName
// @namespace    https://github.com/nicholas-cod3r/twrctrl-addons
// @homepageURL  https://github.com/nicholas-cod3r/twrctrl-addons
// @version      $airportVersion
// @description  $icao for twrctrl.com, needs TWRCTRL addons. Map data (c) OpenStreetMap contributors, ODbL
// @license      ODbL-1.0
// @match        https://twrctrl.com/*
// @match        https://www.twrctrl.com/*
// @inject-into  page
// @run-at       document-start
// @grant        none
// @updateURL    $site$update
// @downloadURL  $site$airportFile.user.js
// ==/UserScript==
"@
    # the data goes in last, so that no token is replaced in it
    $code = $template.Replace('__ID__', $id).Replace('__VERSION__', $airportVersion)
    $code = $code.Replace('__BUILD__', $(if ($release) { 'release' } else { 'dev' }))
    $code = $code.Replace('__LISTING__', $listing).Replace('__FILES__', $data)
    $text = ("$airportHeader`n$code" -replace "`r`n", "`n") + "`n"
    [IO.File]::WriteAllText((Join-Path $dist "$airportFile.user.js"), $text)
    if ($release) {
        $meta = ($airportHeader -replace "`r`n", "`n") + "`n"
        [IO.File]::WriteAllText((Join-Path $dist "$airportFile.meta.js"), $meta)
    }
    Write-Host "dist/$airportFile.user.js $airportVersion"
}
