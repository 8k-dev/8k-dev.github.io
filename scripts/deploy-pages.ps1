# Push the app source to GitHub. GitHub Actions then builds the web export and
# deploys it to https://8k-dev.github.io/ (see .github/workflows/deploy.yml).
#
#   powershell -ExecutionPolicy Bypass -File scripts/deploy-pages.ps1
#
# Nothing is built here and no build credits are used: this only fast-forwards
# main and waits for the workflow to finish.

$ErrorActionPreference = 'Stop'

$repo = '8k-dev/8k-dev.github.io'
$root = Split-Path -Parent $PSScriptRoot

Push-Location $root

# Refuse to publish anything that is not committed: the workflow builds what
# is on GitHub, so uncommitted edits would silently not be deployed.
$dirty = & git status --porcelain
if ($dirty) {
  Pop-Location
  throw "Working tree is not clean. Commit or stash your changes first:`n$dirty"
}

$token = (& gh auth token).Trim()
$branch = (& git rev-parse --abbrev-ref HEAD).Trim()

& git push "https://x-access-token:$token@github.com/$repo.git" "${branch}:main"
if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'git push failed' }

Pop-Location

Write-Host 'Pushed. Watching the deploy workflow (Ctrl+C stops watching, not the deploy)...' -ForegroundColor Cyan
& gh run watch -R $repo --interval 10
if ($LASTEXITCODE -ne 0) { throw 'Deploy workflow failed - see the log above' }

Write-Host ''
Write-Host 'Live: https://8k-dev.github.io/' -ForegroundColor Green
Write-Host 'Test in a browser tab: https://8k-dev.github.io/?browser=1' -ForegroundColor Yellow
