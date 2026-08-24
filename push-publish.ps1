# ============================================================================
#  h3-web 一键发布脚本（Windows PowerShell 版）
#
#  作用：把「当前代码」作为【一条干净提交】推到远端仓库。
#        远端只看到你要发布的更新，不包含本地开发过程中的一堆提交；
#        本地 main 的完整开发历史不受影响、原样保留。
#
#  原理：从当前代码新建一个孤儿分支（无父提交）→ 生成单个根提交 →
#        推送到远端分支 → 删除孤儿分支、回到原分支。远端历史 = 只有这 1 条。
#
#  用法：
#    .\push-publish.bat                                     用已配置的 origin 推送（推送前确认）
#    .\push-publish.bat <仓库地址>                            指定仓库地址（未配置时自动添加 remote）
#    .\push-publish.bat <仓库地址> <远端分支> <提交信息>         指定远端分支(默认 main)与提交信息
#    例：.\push-publish.bat https://github.com/OliverMao/SuperV.git main 首次提交
#    （也可直接 powershell -ExecutionPolicy Bypass -File .\push-publish.ps1 ...）
# ============================================================================
param(
  [string]$RepoUrl     = '',
  [string]$RemoteBranch = 'main',
  [string]$CommitMsg    = '发布: h3-web 当前版本'
)

Set-Location (Split-Path -Parent $MyInvocation.MyCommand.Path)
$RemoteName = 'origin'

Write-Host "==> 远端目标: $RemoteName/$RemoteBranch"

# ---------- 0) 仓库地址：参数 > 已配置 remote > 提示 ----------
if (-not $RepoUrl) {
  $RepoUrl = (& git remote get-url $RemoteName 2>$null)
}
if (-not $RepoUrl) {
  Write-Host ''
  Write-Host '未配置远端，也未传入仓库地址。'
  Write-Host '用法: push-publish.bat <仓库地址> [远端分支，默认 main] [提交信息]'
  exit 1
}

# ---------- 1) 守卫：有「被跟踪文件」改动则拒绝，避免把半成品发上去 ----------
$dirty = @()
$dirty += @(& git diff --name-only 2>$null)
$dirty += @(& git diff --cached --name-only 2>$null)
$dirty = @($dirty | Where-Object { $_ })
if ($dirty.Count -gt 0) {
  Write-Host '还有被跟踪文件未提交（已暂存或未暂存）：'
  git status --short
  Write-Host '请先提交（或清理）后再发布。'
  exit 1
}

# ---------- 2) 远端不存在则自动添加 ----------
& git remote get-url $RemoteName 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) {
  & git remote add $RemoteName $RepoUrl
  Write-Host "==> 已添加远端: $RemoteName = $RepoUrl"
} else {
  Write-Host "==> 远端已配置: $RemoteName = $RepoUrl"
}

# ---------- 3) 推送前确认（远端该分支会被这条发布提交覆盖） ----------
$ans = Read-Host "远端分支 $RemoteName/$RemoteBranch 将被这条发布提交覆盖，确认推送? [y/N]"
if ($ans -notmatch '^[yY]') {
  Write-Host '已取消。'
  exit 0
}

# ---------- 4) 记录开发分支，建孤儿分支生成单提交 ----------
$Dev    = (git branch --show-current)
$Orphan = '_publish_' + [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()

try {
  & git checkout --orphan $Orphan | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'checkout --orphan 失败' }

  & git add -A
  # 发布内容不含本发布脚本（只作为本地开发工具）
  & git rm --cached --ignore-unmatch 'push-publish.bat' 'push-publish.ps1' 2>$null | Out-Null
  & git commit -m $CommitMsg | Out-Null
  if ($LASTEXITCODE -ne 0) { throw '生成发布提交失败' }

  # ---------- 5) 推送：优先 --force-with-lease，按远端实际状态安全降级 ----------
  Write-Host "==> 推送到 $RemoteName $RemoteBranch ..."
  & git push $RemoteName "HEAD:$RemoteBranch" --force-with-lease 2>$null
  if ($LASTEXITCODE -ne 0) {
    & git ls-remote --exit-code $RemoteName "refs/heads/$RemoteBranch" 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) {
      Write-Host '==> 远端暂无该分支（首次发布），普通推送...'
      & git push $RemoteName "HEAD:$RemoteBranch"
    } else {
      Write-Host "==> 远端已有 $RemoteBranch，用 --force 覆盖（只保留这条干净提交）..."
      & git push $RemoteName "HEAD:$RemoteBranch" --force
    }
    if ($LASTEXITCODE -ne 0) { throw '推送失败' }
  }

  Write-Host ''
  Write-Host "✔ 发布完成！远端 $RemoteName/$RemoteBranch 现只有一条发布提交："
  & git log --oneline -1 "$RemoteName/$RemoteBranch" 2>$null
  Write-Host '✔ 本地开发历史完好（未受影响）：'
  & git log --oneline -1
}
finally {
  # 无论成功失败，都回到开发分支并清掉孤儿分支
  & git checkout -f $Dev 2>$null | Out-Null
  & git branch -D $Orphan 2>$null | Out-Null
}
