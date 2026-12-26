#!/usr/bin/env bash
# start.sh —— 一键后台启动 PingLinguaCraft 服务（web + ai-engine）
#
# 启动内容：
#   engine : AI 引擎 uvicorn（仅监听 127.0.0.1:8765）
#   web    : Web 应用（http://localhost:3000），两种运行模式（记在 ~/.pinglc/run/web.mode）：
#            dev  （默认）next dev --turbopack：热更新，改代码即时可见；就绪后自动预热全部路由
#                  （Next dev 每个路由首访才编译，不预热则首次点击卡 1~4 秒）
#            prod  next build + next start：页面跳转瞬时完成；改代码后需重新构建
#                  （启动时自动判断源码是否比构建产物新）——日常使用与验收推荐
#
# 设计要点：
#   1) 运行文件（PID/日志）统一放 ~/.pinglc/run/，符合「一切用户数据在 ~/.pinglc/」约定
#   2) 服务以独立进程组（setsid）后台启动，stop.sh 按进程组整体终止，
#      可连带清理 pnpm/uv 派生的子进程，不留孤儿；健康检查失败同样回收已拉起的进程组
#   3) 启动后轮询健康检查（engine 探 /health，web 探 3000 端口响应），
#      就绪才报成功，避免「起了但没起来」的假象
#   4) 端口探测/PID 校验等共享逻辑收敛在 scripts/lib.sh（与 stop.sh 单一事实源）
#   5) 「已在运行」带 PID 复用防护（lib.sh 的 service_pid）：机器重启后残留的 PID 文件
#      指向被系统复用的无关进程时，不再误报跳过——告警、丢弃 PID 文件、照常启动
#   6) dev 与 prod 共用 apps/web/.next 且互斥：next dev 启动会清掉生产构建，
#      所以 prod 启动前按「构建是否比源码新」决定要不要重建
#
# 用法：
#   ./scripts/start.sh            # 启动全部（engine + web dev）
#   ./scripts/start.sh engine     # 仅启动 AI 引擎
#   ./scripts/start.sh web        # 仅启动 Web（dev）
#   ./scripts/start.sh prod       # engine + Web 生产模式（页面跳转瞬时完成）
#   SKIP_WAIT=1 ./scripts/start.sh   # 后台拉起即返回，不等待健康检查（dev 也不预热）
# 手机联调（HTTPS / PWA / 录音）请改用 ./scripts/dev-https.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
RUN_DIR="$HOME/.pinglc/run"          # 运行时 PID 与日志目录
ENGINE_PORT=8765
WEB_PORT=3000
mkdir -p "$RUN_DIR"

# ---- 状态输出（带色，便于在长日志里一眼定位）----
info() { printf '\033[1;34m[启动]\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m[就绪]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[跳过]\033[0m %s\n' "$*"; }
# 处置建议（启动失败后的后续动作提示）：与 fail 同流打 stderr——stdout/stderr
# 分开重定向时原因与建议不错序；标签用 [提示] 而非 [跳过]，语义不同
hint() { printf '\033[1;36m[提示]\033[0m %s\n' "$*" >&2; }
fail() { printf '\033[1;31m[失败]\033[0m %s\n' "$*" >&2; }

# ---- 以独立进程组后台启动：lib.sh 的 spawn_group（与 dev-https.sh 共用同一实现）----

# ---- 启动失败回收：按进程组终止刚拉起的进程并清理 PID 文件 ----
cleanup_failed_spawn() { # $1=服务名
  local pid
  pid="$(alive_pid "$RUN_DIR/$1.pid")"
  if [[ -n "$pid" ]]; then
    info "$1 健康检查失败，回收已拉起的进程组（PID $pid）..."
    kill_group "$pid" || true
    rm -f "$RUN_DIR/$1.pid"
  fi
}

# ---- 启动 AI 引擎 ----
start_engine() {
  local pid
  pid="$(service_pid "$RUN_DIR/engine.pid" "$ENGINE_PATTERN" engine)"
  if [[ -n "$pid" ]]; then
    warn "engine 已在运行（PID $pid），日志 $RUN_DIR/engine.log"
    return 0
  fi
  local holder
  holder="$(port_pid "$ENGINE_PORT")"
  if [[ -n "$holder" ]]; then
    fail "端口 $ENGINE_PORT 已被 $(pid_desc "$holder") 占用（非本脚本管理），请先处理后再启动"
    return 1
  fi
  command -v uv >/dev/null 2>&1 || {
    fail "未安装 uv，请先运行 ./scripts/engine-setup.sh"
    return 1
  }
  info "启动 AI 引擎（uvicorn 127.0.0.1:$ENGINE_PORT）..."
  spawn_group "$RUN_DIR/engine.pid" "$RUN_DIR/engine.log" \
    uv run --directory "$ROOT/services/ai-engine" \
    uvicorn app.main:app --host 127.0.0.1 --port "$ENGINE_PORT" || return 1
  if [[ "${SKIP_WAIT:-0}" == "1" ]]; then
    info "engine 后台拉起（跳过等待）"
    return 0
  fi
  if wait_http "http://127.0.0.1:$ENGINE_PORT/health" 90; then
    ok "engine 已就绪: http://127.0.0.1:$ENGINE_PORT/health"
    return 0
  fi
  fail "engine 90s 内未就绪，最近日志："
  tail -n 20 "$RUN_DIR/engine.log" >&2 || true
  cleanup_failed_spawn engine
  return 1
}

# ---- 生产构建是否需要重做：产物缺失，或比构建输入（web 源码/静态资源/配置、被 transpile 的 core 源码、锁文件）旧 ----
# next dev 启动会清掉 .next 里的生产构建（BUILD_ID 消失），所以 dev 用过之后回到 prod 会自动重建
web_build_stale() {
  local id="$ROOT/apps/web/.next/BUILD_ID"
  [[ -f "$id" ]] || return 0
  # 配置文件按通配匹配（next.config 的扩展名可能变）；某个输入路径不存在时 find 报错但照常输出其余命中
  [[ -n "$(find "$ROOT/apps/web/src" "$ROOT/apps/web/public" "$ROOT"/apps/web/next.config.* \
    "$ROOT/packages/core/src" "$ROOT/pnpm-lock.yaml" -newer "$id" -print -quit 2>/dev/null)" ]]
}

# ---- 启动 Web 应用 ----
# $1=运行模式：dev（默认）| prod；两种模式互斥占用同一端口与 .next
start_web() {
  local mode="${1:-dev}" pid
  pid="$(service_pid "$RUN_DIR/web.pid" "$WEB_PATTERN" web)"
  if [[ -n "$pid" ]]; then
    warn "web 已在运行（PID $pid，$(cat "$RUN_DIR/web.mode" 2>/dev/null || echo 未知) 模式），日志 $RUN_DIR/web.log；换模式请先 ./scripts/stop.sh web"
    return 0
  fi
  local holder
  holder="$(port_pid "$WEB_PORT")"
  if [[ -n "$holder" ]]; then
    fail "端口 $WEB_PORT 已被 $(pid_desc "$holder") 占用（非本脚本管理），请先处理后再启动"
    # 占用者疑似 next 进程时追加专属告警：next dev 与 next start 共用 apps/web/.next，
    # 并存会互相污染构建产物（症状：全站 client-side exception / 页面卡「装载中」）。
    # 识别约束：pid_matches 在无 procfs 平台 fail-open 恒真，须先显式判定 /proc
    # 存在才可信，否则任意占用者都会被误报为 next；特征取 lib.sh 的 WEB_PATTERN（与
    # stop.sh 同一判据，防「nextcloud」类子串误命中）。处置统一指向 stop.sh（其组杀有
    # 「组长命令行命中本服务特征」安全约束）：不直接建议 kill -- -PGID——手动起的 next
    # start 与终端共享进程组，裸组杀会连带用户的 shell/编辑器
    if [[ -d /proc ]] && pid_matches "$holder" "$WEB_PATTERN"; then
      hint "占用者疑似 next 进程：它与 next dev 共用 apps/web/.next，并存会互相污染构建产物"
      hint "可先运行 ./scripts/stop.sh web 安全清理（识别/组杀约束见其脚本注释），再重新启动"
    fi
    return 1
  fi
  if [[ "$mode" == "prod" ]]; then
    if web_build_stale; then
      info "生产构建缺失或比源码旧，重新构建（next build，约 20~60 秒）..."
      pnpm --dir "$ROOT" --filter @pinglc/web build || return 1
    fi
    info "启动 Web 应用（next start :$WEB_PORT）..."
    spawn_group "$RUN_DIR/web.pid" "$RUN_DIR/web.log" \
      pnpm --dir "$ROOT" --filter @pinglc/web exec next start -p "$WEB_PORT" || return 1
  else
    info "启动 Web 应用（next dev :$WEB_PORT）..."
    spawn_group "$RUN_DIR/web.pid" "$RUN_DIR/web.log" \
      pnpm --dir "$ROOT" --filter @pinglc/web dev || return 1
  fi
  echo "$mode" > "$RUN_DIR/web.mode"
  if [[ "${SKIP_WAIT:-0}" == "1" ]]; then
    info "web 后台拉起（跳过等待）"
    return 0
  fi
  if ! wait_http "http://localhost:$WEB_PORT" 90; then
    fail "web 90s 内未就绪，最近日志："
    tail -n 20 "$RUN_DIR/web.log" >&2 || true
    cleanup_failed_spawn web
    return 1
  fi
  ok "web 已就绪（$mode）: http://localhost:$WEB_PORT"
  # dev 路由预热：Next dev 的每个路由（页面与 API）都是首访才编译（单条 1~4 秒，表现为
  # 「点了不动」「装载中数秒」）。就绪后把全部路由请求一遍，编译在用户点击前做完；
  # 预热失败不影响服务可用性，只是没预热到的路由首访慢一次
  if [[ "$mode" == "dev" ]]; then
    info "预热路由（编译全部页面与 API）..."
    if node "$ROOT/apps/web/scripts/dev-warmup.mjs" --base "http://localhost:$WEB_PORT"; then
      ok "路由预热完成"
    else
      warn "部分路由未预热成功——这些路由首次访问仍会慢一次（不影响功能）"
    fi
  fi
}

# ---- 参数分发 ----
# 注意：all / prod 分支用「|| exit 1」显式传播失败——`A && B` 形式下 A 失败不触发 set -e，
# 脚本会带着误导性的成功提示以 0 退出
case "${1:-all}" in
  all)    start_engine || exit 1
          start_web ;;
  engine) start_engine ;;
  web)    start_web ;;
  prod)   start_engine || exit 1
          start_web prod ;;
  *) echo "用法: $0 [all|engine|web|prod]" >&2; exit 2 ;;
esac

echo ""
echo "日志目录: $RUN_DIR   停止服务: ./scripts/stop.sh"
