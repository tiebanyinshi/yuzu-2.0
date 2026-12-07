#!/usr/bin/env bash
set -euo pipefail

ref="${1:-}"
run_sha="${2:-}"
expected_sha="${3:-}"

fail() {
  echo "::error::$1"
  exit 1
}

[[ "$ref" =~ ^refs/tags/v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail '同提交全量 CI 只接受正式版本标签 vX.Y.Z。'
[[ "$expected_sha" =~ ^[0-9a-f]{40}$ && "$run_sha" == "$expected_sha" ]] || fail 'CI 运行 SHA 与请求的完整 SHA 不一致。'
# checkout 可能把本地标签改写成提交。按远端标签名取注解对象，只写 FETCH_HEAD。
git fetch --quiet --no-tags --refmap= origin "$ref" || fail '无法从 origin 读取正式标签。'
[[ "$(git cat-file -t FETCH_HEAD)" == tag ]] || fail '正式版本需要注解标签。'
[[ "$(git rev-parse --verify 'FETCH_HEAD^{commit}')" == "$run_sha" && "$(git rev-parse HEAD)" == "$run_sha" ]] ||
  fail '标签解引用、CI 运行 SHA 与实际检出的提交必须一致。'
# 检出标签时显式更新 main。用第一父历史排除只在 PR 侧分支里的提交。
git fetch --quiet --no-tags origin refs/heads/main:refs/remotes/origin/main
if ! git log --first-parent --format=%H origin/main | grep -Fx "$run_sha" >/dev/null; then
  fail '正式版本提交必须位于 main 第一父历史。'
fi
version="$(node -p 'require("./package.json").version')"
[[ "$ref" == "refs/tags/v$version" ]] || fail '标签版本与 package.json 不一致。'
