param(
    [string]$DependencyRoot = '',
    [string]$WorkRoot = '',
    [string]$OutputRoot = ''
)

$ErrorActionPreference = 'Stop'
$taskSourceRoot = [IO.Path]::GetFullPath($PSScriptRoot)
$taskParent = Split-Path -Parent $taskSourceRoot
if (-not $DependencyRoot) { $DependencyRoot = Join-Path $taskParent 'XueBuTong_构建依赖_2.6.3' }
if (-not $WorkRoot -or -not $OutputRoot) {
    $taskCache = Join-Path $taskParent 'XueBuTong_构建缓存'
    $taskStamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
    $taskId = [Guid]::NewGuid().ToString('N').Substring(0, 8)
    $taskLeaf = (Split-Path -Leaf $taskSourceRoot) + '-' + $taskStamp + '-' + $taskId
    if (-not $WorkRoot) { $WorkRoot = Join-Path $taskCache ($taskLeaf + '-work') }
    if (-not $OutputRoot) { $OutputRoot = Join-Path $taskCache ($taskLeaf + '-output') }
}
function Resolve-BuildPath([string]$Value) {
    if (-not [IO.Path]::IsPathRooted($Value)) { $Value = Join-Path (Get-Location).ProviderPath $Value }
    return [IO.Path]::GetFullPath($Value)
}
$DependencyRoot = Resolve-BuildPath $DependencyRoot
$WorkRoot = Resolve-BuildPath $WorkRoot
$OutputRoot = Resolve-BuildPath $OutputRoot
$taskPython = Join-Path $DependencyRoot 'runtime\python3144\python.exe'
if (-not (Test-Path -LiteralPath $taskPython -PathType Leaf)) {
    throw '缺少离线构建依赖：runtime\python3144\python.exe。请将完整的 XueBuTong_构建依赖_2.6.3 文件夹放在源码文件夹旁，或指定 -DependencyRoot。'
}

& $taskPython -I -S -B -X utf8 (Join-Path $taskSourceRoot 'build\build.py') `
    --source-root $taskSourceRoot --dependency-root $DependencyRoot `
    --work-root $WorkRoot --output-root $OutputRoot
if ($LASTEXITCODE -ne 0) { throw ('构建失败，退出码：' + $LASTEXITCODE + '。若已创建工作目录，请检查其中 build-result.json 和 build-log.jsonl。') }
