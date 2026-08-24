#!/usr/bin/env bash
# ============================================================================
#  h3-web 发布会话脚本
#
#  作用：把「当前代码」作为【一条干净提交】推到远端仓库。
#        远端只看到你要发布的更新，不包含本地开发过程中的一堆提交；
#        本地 main 的完整开发历史不受影响、原样保留。
#
#  原理：从当前代码新建一个孤儿分支（无任何父提交）→ 生成单个根提交 →
#        推送到远端分支 → 删除孤儿分支、回到原分支。远端历史 = 只有这 1 条。
#
#  用法：
#    bash push-publish.sh                         # 用已配置的 origin 推送，推送前确认
#    bash push-publish.sh <仓库地址>                # 指定仓库地址（未配置时自动添加 remote）
#    bash push-publish.sh <仓库地址> <远端分支> <提交信息>   # 指定远端分支(默认 main)与发布提交信息
#    bash push-publish.sh -y ...                   # 跳过确认直接推送
# ============================================================================
set -euo pipefail

ASK_CONFIRM=1
case "${1:-}" in
  -y|-Y) ASK_CONFIRM=0; shift ;;
esac

REPO_URL="${1:-}"
REMOTE_NAME="origin"
REMOTE_BRANCH="${2:-main}"
COMMIT_MSG="${3:-发布: h3-web 当前版本 ($(date +%F))}"

cd "$(dirname "$0")" || exit 1

echo "==> 当前分支: $(git branch --show-current)"
echo "==> 远端目标: $REMOTE_NAME/$REMOTE_BRANCH"

# ---------- 0) 确认仓库地址（参数 > 已配置 remote > 报错提示） ----------
if [[ -z "$REPO_URL" ]]; then
  REPO_URL="$(git remote get-url "$REMOTE_NAME" 2>/dev/null || true)"
fi
if [[ -z "$REPO_URL" ]]; then
  echo ""
  echo "!! 没有配置远端，也未传入仓库地址。"
  echo "   用法: bash push-publish.sh <仓库地址> [远端分支，默认 main]"
  echo "   或先: git remote add origin <仓库地址>"
  exit 1
fi

# ---------- 1) 守卫：有「被跟踪文件」的改动就拒绝，避免把半成品发上去 ----------
#     未跟踪的新文件（新源码等）允许一并纳入发布；本脚本自身被排除在外。
dirty_tracked="$( { git diff --name-only; git diff --cached --name-only; } | sort -u )"
if [[ -n "$dirty_tracked" ]]; then
  echo "!! 还有被跟踪文件未提交（已暂存或未暂存）："
  echo "$dirty_tracked" | sed 's/^/   /'
  echo "   请先提交（或清理）后再发布。"
  exit 1
fi

# ---------- 2) 远端不存在则自动添加 ----------
if ! git remote get-url "$REMOTE_NAME" >/dev/null 2>&1; then
  git remote add "$REMOTE_NAME" "$REPO_URL"
  echo "==> 已添加远端: $REMOTE_NAME = $REPO_URL"
else
  echo "==> 远端已配置: $REMOTE_NAME = $(git remote get-url "$REMOTE_NAME")"
fi

# ---------- 3) 推送前确认（远端该分支会被这条发布提交覆盖） ----------
if [[ "$ASK_CONFIRM" == "1" ]]; then
  echo ""
  echo "以下操作会覆盖远端分支: $REMOTE_NAME/$REMOTE_BRANCH"
  echo "（远端将只剩这一条发布提交，本地完整开发历史不受影响）"
  echo "确认推送？ [y/N]"
  read -r ans
  if [[ "$ans" != "y" && "$ans" != "Y" ]]; then
    echo "已取消。"
    exit 0
  fi
fi

# ---------- 4) 建孤儿分支，生成一条干净发布提交 ----------
DEV_BRANCH="$(git branch --show-current)"
ORPHAN="_publish_$(date +%s)"
# 任何异常都回到原分支、并清掉孤儿分支
trap 'git checkout -f "$DEV_BRANCH" >/dev/null 2>&1 && git branch -D "$ORPHAN" >/dev/null 2>&1 || true' EXIT

git checkout --orphan "$ORPHAN" >/dev/null
git add -A
# 发布内容不含本发布脚本（只作为本地开发工具）
git rm --cached --ignore-unmatch "$(basename "$0")" >/dev/null 2>&1 || true
git commit -m "$COMMIT_MSG" >/dev/null

# ---------- 5) 推送：优先 --force-with-lease，按远端实际状态安全降级 ----------
echo "==> 推送到 $REMOTE_NAME $REMOTE_BRANCH ..."
if ! git push "$REMOTE_NAME" "HEAD:$REMOTE_BRANCH" --force-with-lease 2>/dev/null; then
  if git ls-remote --exit-code "$REMOTE_NAME" "refs/heads/$REMOTE_BRANCH" >/dev/null 2>&1; then
    echo "==> 远端已有 $REMOTE_BRANCH，改用 --force 覆盖（发布语义：只保留这条干净提交）..."
    git push "$REMOTE_NAME" "HEAD:$REMOTE_BRANCH" --force
  else
    echo "==> 远端暂无该分支（首次发布），普通推送..."
    git push "$REMOTE_NAME" "HEAD:$REMOTE_BRANCH"
  fi
fi

# ---------- 6) 回到开发分支并清理 ----------
git checkout -f "$DEV_BRANCH" >/dev/null
git branch -D "$ORPHAN" >/dev/null
trap - EXIT

echo ""
echo "✔ 发布完成！远端 $REMOTE_NAME/$REMOTE_BRANCH 现只有一条发布提交："
git log --oneline -1 "$REMOTE_NAME/$REMOTE_BRANCH" 2>/dev/null || true
echo "✔ 本地开发历史完好（未受影响）："
git log --oneline -1
