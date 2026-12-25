<#
.SYNOPSIS
    Applies a Claude-delivered release bundle (idm-multitalent-X.Y.Z.bundle) to this
    repo clone: fetch, fast-forward merge, push main, tag, push tag - in one command instead of
    six typed by hand.

.DESCRIPTION
    Claude works in a sandbox with no push access to GitHub, so every release arrives here as a
    full-history git bundle that used to need:
        git fetch <bundle> main:main-import
        git merge --ff-only main-import
        git branch -d main-import
        git push origin main
        git tag vX.Y.Z
        git push origin vX.Y.Z
    This script does exactly that sequence, reading the new version straight out of package.json
    after the merge so the tag name is never typed by hand (and never drifts from what actually
    shipped). It refuses to run anywhere that isn't a clean checkout of the "main" branch, and
    it skips creating/pushing a tag that already exists instead of failing on it - so re-running
    it after a partial failure (e.g. the push to origin/main worked but the network dropped before
    the tag push) is safe.

.PARAMETER BundlePath
    Path to the .bundle file to apply. If omitted, the script picks the newest "idm-multitalent*.bundle"
    file in the repo root (by LastWriteTime) - this matches both the current naming convention
    (idm-multitalent-X.Y.Z.bundle, used since 2.4.21) and the older one (idm-multitalent_002-X.Y.Z[-suffix]
    .bundle, used through 2.4.20 and various one-off feature bundles), so a leftover bundle from before
    the naming convention changed never gets picked over a newer, correctly-named one just because its
    name happens to sort differently - 2026-12-25: found stuck on the OLD pattern alone, which meant
    running this with no argument silently ignored every bundle from 2.4.21 through (at least) 2.4.34.

.PARAMETER DeleteBundleAfter
    If set, deletes the bundle file once it has been fully applied (merged, pushed, tagged).
    Off by default - the bundle is harmless to keep around and this way nothing is ever deleted
    without being asked for.

.EXAMPLE
    .\scripts\apply-release.ps1
    Applies the newest bundle file sitting in the repo root.

.EXAMPLE
    .\scripts\apply-release.ps1 .\idm-multitalent-2.4.34.bundle -DeleteBundleAfter
    Applies that specific bundle and removes it afterwards.
#>

param(
    [Parameter(Position = 0)]
    [string]$BundlePath,

    [switch]$DeleteBundleAfter
)

$ErrorActionPreference = 'Stop'

function Write-Step([string]$Message) {
    Write-Host ''
    Write-Host "==> $Message" -ForegroundColor Cyan
}

function Invoke-Git {
    # Runs git and fails the script (with git's own stderr shown) if it exits non-zero - plain
    # `git ...` in PowerShell does NOT throw on a non-zero exit code by itself, so every call that
    # must succeed for the release to be safe goes through this instead of being called bare.
    #
    # 2026-12-13: deliberately NOT a declared [Parameter(ValueFromRemainingArguments=$true)] param
    # anymore - that silently dropped single-dash flags like "-d" (confirmed on a real run: the
    # branch-cleanup call executed as plain "git branch main-import" instead of
    # "git branch -d main-import", because PowerShell's parameter binder intercepts dash-prefixed
    # tokens before they reach a declared remaining-arguments parameter, even when nothing else
    # matches). Since the same binder ambiguity could just as easily have swallowed "--ff-only" on
    # the fast-forward-only merge call below - the one flag this whole script's safety depends on -
    # this is fixed by removing the param() block entirely and using the automatic $args variable
    # instead. A function with no declared parameters has nothing for the binder to try matching a
    # dash-prefixed token against, so $args always receives every argument verbatim, flags included.
    & git @args
    if ($LASTEXITCODE -ne 0) {
        throw "git $($args -join ' ') failed with exit code $LASTEXITCODE"
    }
}

# --- sanity checks -----------------------------------------------------------------------------

if (-not (Test-Path '.git')) {
    throw "This doesn't look like the repo root (no .git folder here). Run this from inside C:\work\ioBroker.idm-multitalent_002."
}

Write-Step 'Checking repo state'

$branch = (& git rev-parse --abbrev-ref HEAD).Trim()
if ($branch -ne 'main') {
    throw "You're on branch '$branch', not 'main'. Switch to main first (git checkout main) - this script only ever applies releases on top of main."
}

# --untracked-files=no on purpose: an untracked bundle file (or any other loose file sitting in the
# repo root, e.g. a scratch script) can never be clobbered or silently merged by a `git merge
# --ff-only` - it isn't tracked, so git won't touch it either way. What this check must actually
# catch is an uncommitted EDIT to a file git already tracks, which a merge landing on top of could
# make hard to untangle. Checking untracked files too (git status's default) would make this script
# refuse to run every single time there's a leftover bundle file from a previous release sitting
# around - exactly the kind of friction it exists to remove. Klaus hit this on the first real run.
$dirty = & git status --porcelain --untracked-files=no
if ($dirty) {
    throw "You have uncommitted changes to tracked files:`n$dirty`nCommit, stash, or discard these first - a bundle merge should never land on top of uncommitted work. (Untracked files, like leftover bundles, are fine and don't need to be cleaned up first.)"
}

if (git branch --list main-import) {
    Write-Host "Found a leftover 'main-import' branch from an earlier run - removing it first." -ForegroundColor Yellow
    Invoke-Git branch -D main-import
}

# --- find the bundle -----------------------------------------------------------------------------

if (-not $BundlePath) {
    # 'idm-multitalent*.bundle' (not anchored on the "_002-" or "-" that comes right after) matches
    # BOTH the current naming convention (idm-multitalent-X.Y.Z.bundle, since 2.4.21) and the older
    # one (idm-multitalent_002-X.Y.Z[-suffix].bundle, through 2.4.20) - selection is by LastWriteTime
    # regardless, so whichever bundle actually landed most recently wins no matter which era it's
    # named after. Anchoring on one specific pattern here is exactly what silently broke this for
    # every release from 2.4.21 onward (see this param's own doc comment above).
    $newest = Get-ChildItem -Path . -Filter 'idm-multitalent*.bundle' -File |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 1
    if (-not $newest) {
        throw 'No bundle path given and no idm-multitalent*.bundle file found in the current directory.'
    }
    $BundlePath = $newest.FullName
    Write-Host "No bundle given - using the newest one found: $($newest.Name)" -ForegroundColor Yellow
}

if (-not (Test-Path $BundlePath)) {
    throw "Bundle file not found: $BundlePath"
}

Write-Step "Fetching $BundlePath"
Invoke-Git fetch $BundlePath 'main:main-import'

Write-Step 'Fast-forward merging main-import into main'
Invoke-Git merge --ff-only main-import

# No belt-and-braces check after this on purpose (there used to be one here, removed 2026-12-25):
# it scanned "git rev-list --merges beforeHead..HEAD" for any merge commit in the newly-landed
# range and aborted if it found one. "--ff-only" already guarantees everything that check was
# trying to re-confirm - git refuses to even perform the merge (Invoke-Git then throws on the
# non-zero exit code, before this point is ever reached) unless it is a true fast-forward, which by
# definition never creates a new commit of any kind. The check wasn't catching a bad merge *this
# script* performed - it can't perform one - it was matching a real, pre-existing merge commit that
# simply happened to sit inside the range being fast-forwarded through (e.g. a Dependabot PR Klaus
# had already merged via GitHub's own "Merge pull request" button, which creates a merge commit on
# origin/main the normal way). Confirmed on the 2.4.24 run: "Merge pull request #389 ... axios"
# landed between v2.4.23 and 2.4.24, the check fired on that pre-existing commit, and the script
# aborted after a perfectly good fast-forward with no actual problem to report.

Write-Step 'Cleaning up the temporary import branch'
Invoke-Git branch -d main-import

# --- figure out the version we just merged in -----------------------------------------------------

Write-Step 'Reading the new version from package.json'
$pkg = Get-Content package.json -Raw | ConvertFrom-Json
$version = $pkg.version
if (-not $version) {
    throw "Couldn't read a version out of package.json after the merge - something is wrong, please check manually before pushing."
}
$tag = "v$version"
Write-Host "New version: $version (tag $tag)" -ForegroundColor Green

Write-Step 'Pushing main to origin'
Invoke-Git push origin main

$localTagExists = (git tag --list $tag)
$remoteTagExists = (git ls-remote --tags origin $tag)

if ($localTagExists -and $remoteTagExists) {
    Write-Host "Tag $tag already exists locally and on origin - nothing to do there (safe to re-run this script after a partial failure)." -ForegroundColor Yellow
} else {
    if (-not $localTagExists) {
        Write-Step "Tagging $tag"
        Invoke-Git tag $tag
    } else {
        Write-Host "Tag $tag already exists locally, just pushing it." -ForegroundColor Yellow
    }
    Write-Step "Pushing tag $tag to origin"
    Invoke-Git push origin $tag
}

if ($DeleteBundleAfter) {
    Write-Step "Deleting $BundlePath"
    Remove-Item $BundlePath -Force
}

Write-Host ''
Write-Host "Done - $tag is live on origin/main." -ForegroundColor Green
