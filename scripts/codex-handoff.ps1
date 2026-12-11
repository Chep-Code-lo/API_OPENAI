[CmdletBinding()]
param(
    [string]$Workspace = (Get-Location).Path,
    [string]$Checkpoint = 'CODEX_HANDOFF.md',
    [string]$Cli = 'codex-api',
    [string]$Provider,
    [switch]$CreateCheckpoint
)

$ErrorActionPreference = 'Stop'
$workspaceItem = Get-Item -LiteralPath $Workspace
if (-not $workspaceItem.PSIsContainer -or $workspaceItem.PSProvider.Name -ne 'FileSystem') {
    throw 'Workspace must be a filesystem directory.'
}

$root = $workspaceItem.FullName
if ([IO.Path]::IsPathRooted($Checkpoint)) {
    throw 'Checkpoint must be a path relative to the workspace.'
}
$checkpointPath = [IO.Path]::GetFullPath([IO.Path]::Combine($root, $Checkpoint))
$workspacePrefix = $root.TrimEnd([char[]]@('\', '/')) + [IO.Path]::DirectorySeparatorChar
if (-not $checkpointPath.StartsWith($workspacePrefix, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Checkpoint must be inside the workspace.'
}

if ($CreateCheckpoint) {
    # CreateNew makes the operation safe even if two shells run it at once.
    $template = @'
# Codex handoff

## Goal and constraints

## Work already completed and relevant files

## Checks already run and their results

## Commands or operations whose outcome is uncertain

## Next step
'@
    $stream = [IO.File]::Open($checkpointPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes($template + [Environment]::NewLine)
        $stream.Write($bytes, 0, $bytes.Length)
    } finally {
        $stream.Dispose()
    }
    Write-Output "Created $checkpointPath. Fill it in and review it before launching a new session."
    return
}

$command = Get-Command $Cli -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $command) {
    throw "Cannot find '$Cli' in this shell. Load your Gateway launcher or pass -Cli codex -Provider <your-configured-provider-id>."
}
if ($Cli -match '(^|[\\/])codex(?:\.(?:ps1|cmd|exe))?$' -and -not $Provider) {
    throw 'Pass -Provider with the Gateway provider ID from config.toml when using codex directly.'
}

$prompt = @'
Continue the existing work in this workspace as a new Codex session. Inspect the current files and, if this is a Git repository, inspect git status and the staged and unstaged diffs. Preserve existing edits. Use the workspace and the handoff note, if provided, to identify the goal and next step. Do not repeat completed commands or actions with side effects. Verify uncertain outcomes from the workspace before deciding whether to repeat an action. If the goal or next step is unclear, report what you found and ask me for the missing context.
'@
if (Test-Path -LiteralPath $checkpointPath -PathType Leaf) {
    $relativeCheckpoint = $checkpointPath.Substring($workspacePrefix.Length)
    $checkpointReference = ConvertTo-Json -InputObject $relativeCheckpoint -Compress
    $prompt += "`nRead this user-reviewed handoff file: $checkpointReference."
} else {
    Write-Warning 'No checkpoint found. The new session will reconstruct progress from the workspace and ask for missing context.'
}

$cliArguments = @()
if ($Provider) {
    if ($Provider -notmatch '^[A-Za-z0-9_-]+$') { throw 'Invalid provider ID.' }
    $cliArguments += @('-c', ('model_provider="' + $Provider + '"'))
}
$cliArguments += @('--', $prompt)

Push-Location -LiteralPath $root
try {
    & $command @cliArguments
} finally {
    Pop-Location
}
