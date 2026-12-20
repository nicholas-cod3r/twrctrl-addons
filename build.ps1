# Builds the userscript from the separate scripts in src/.
#
#   .\build.ps1                 dev build  -> dist/bundle.dev.user.js
#   .\build.ps1 -Version 3      release    -> dist/bundle.user.js   (the release workflow does this)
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
$url = 'https://nicholas-cod3r.github.io/twrctrl-addons/bundle.user.js'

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

# only a release updates itself, a dev build must not be overwritten by the released one
$name = if ($release) { 'TWRCTRL addons' } else { 'TWRCTRL addons (dev)' }
$update = if ($release) { "// @updateURL    $url`n// @downloadURL  $url`n" } else { '' }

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
// @run-at       document-idle
// @grant        none
$($update)// ==/UserScript==
"@

$parts = foreach ($script in $scripts) {
    $code = [IO.File]::ReadAllText((Join-Path $src $script)).Trim([char]0xFEFF).Trim()
    # the Options window shows the version of the bundle (common.js has the token)
    $code = $code.Replace('__VERSION__', $Version).Replace('__BUILD__', $(if ($release) { 'release' } else { 'dev' }))
    # one failing script must not stop the others; when common.js gives way to another running copy of the
    # add-ons (a dev build), the rest of the bundle does not run either
    $guard = if ($script -eq 'common.js') { '' } else { 'if (!window.__twrAddonsYield) ' }
    "// ===== $script =====`n${guard}try {`n$code`n} catch (e) { console.error('$($script -replace '\.js$'):', e); }"
}

# strict mode for the whole bundle (the directive has to come first, after the header comment)
$out = (((@($header, "'use strict';") + $parts) -join "`n`n") -replace "`r`n", "`n") + "`n"

$dist = Join-Path $PSScriptRoot 'dist'
[void](New-Item -ItemType Directory -Force $dist)
$file = if ($release) { 'bundle.user.js' } else { 'bundle.dev.user.js' }
[IO.File]::WriteAllText((Join-Path $dist $file), $out)
Write-Host "dist/$file $Version"
