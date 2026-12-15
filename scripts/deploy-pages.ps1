# Deploy the Expo web/PWA export to GitHub Pages.
#
#   powershell -ExecutionPolicy Bypass -File scripts/deploy-pages.ps1
#
# The build runs here, not on GitHub, so a deploy costs one fast push.
# Pages serves the repository root at https://8k-dev.github.io/ (the repo is
# named <user>.github.io on purpose: that is the only way GitHub Pages gives a
# site the domain root, and the Expo bundle references /_expo/... absolutely).
#
# Requires: `gh auth login` done once on this machine.

$ErrorActionPreference = 'Stop'

$repo = '8k-dev/8k-dev.github.io'
$url = 'https://8k-dev.github.io/'
$root = Split-Path -Parent $PSScriptRoot
$stage = Join-Path $env:TEMP 'opencode\ghp-site'

Push-Location $root

# 1. Build the static export into dist/.
$env:EXPO_NO_TELEMETRY = '1'
Write-Host 'Building web export...' -ForegroundColor Cyan
& npx expo export -p web
if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'expo export failed' }

if (-not (Test-Path (Join-Path $root 'dist\index.html'))) {
  Pop-Location
  throw 'dist/index.html is missing - the export did not run'
}

# 2. Stage the build in a throwaway repo so nothing in this working tree is
#    touched. .nojekyll stops GitHub from running Jekyll over the output.
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage -Force | Out-Null
Copy-Item (Join-Path $root 'dist\*') $stage -Recurse -Force
New-Item -ItemType File -Path (Join-Path $stage '.nojekyll') -Force | Out-Null

$git = {
  param([string[]]$arguments)
  & git -C $stage @arguments
  if ($LASTEXITCODE -ne 0) { throw "git $($arguments -join ' ') failed" }
}

$env:GIT_AUTHOR_NAME = '8k-dev'
$env:GIT_AUTHOR_EMAIL = '8k-dev@users.noreply.github.com'
$env:GIT_COMMITTER_NAME = '8k-dev'
$env:GIT_COMMITTER_EMAIL = '8k-dev@users.noreply.github.com'

& $git @('init', '-b', 'main', '-q')
& $git @('add', '-A')
& $git @('commit', '-q', '-m', "Deploy ScanPluse web app $(Get-Date -Format 'yyyy-MM-dd HH:mm')")

# 3. Push over HTTPS with the gh token, then clean up so the token is not left
#    in a config file on disk.
$token = (& gh auth token).Trim()
& $git @('remote', 'add', 'origin', "https://x-access-token:$token@github.com/$repo.git")
try {
  & $git @('push', '-f', 'origin', 'main')
}
finally {
  & git -C $stage remote remove origin 2>$null
}

Pop-Location

Write-Host ''
Write-Host "Pushed. Pages rebuilds in 1-3 minutes: $url" -ForegroundColor Green
Write-Host 'Skip the PWA gate while testing with: ' -NoNewline
Write-Host "$url`?browser=1" -ForegroundColor Yellow
