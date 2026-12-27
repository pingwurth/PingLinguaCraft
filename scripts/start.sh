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
#      就绪才报成功，避免「起了但没起来」的假象；服务进程启动后即退出时立刻报失败
#      并带出日志尾（lib.sh 的 wait_service），不再把 90 秒等满
#   4) 端口探测/PID 校验等共享逻辑收敛在 scripts/lib.sh（与 stop.sh 单一事实源）；web 端口
#      只在 lib.sh 的 WEB_PORT 定义（stop.sh / dev-https.sh 的上游端口共用）
#   5) 「已在运行」带 PID 复用防护（lib.sh 的 service_pid）：机器重启后残留的 PID 文件
#      指向被系统复用的无关进程时，不再误报跳过——告警、丢弃 PID 文件、照常启动
#   6) dev 与 prod 共用 apps/web/.next 且互斥：Turbopack dev 不清生产构建、而是就地改写其中的产物，
#      所以 prod 启动前按「构建成功完成、之后没跑过 dev、且比源码新」（lib.sh 的 web_build_stale）决定要不要重建
#
# 用法：
#   ./scripts/start.sh            # 启动全部（engine + web dev）
#   ./scripts/start.sh engine     # 仅启动 AI 引擎
#   ./scripts/start.sh web        # 仅启动 Web（dev；不碰引擎）
#   ./scripts/start.sh web prod   # 仅以生产模式启动 Web（不碰引擎）
#   ./scripts/start.sh prod       # engine + Web 生产模式（页面跳转瞬时完成）
#   SKIP_WAIT=1 ./scripts/start.sh   # 后台拉起即返回，不等待健康检查（dev 也不预热）
#   SKIP_WARMUP=1 ./scripts/start.sh   # dev 模式等就绪但不预热（给不想付预热时间的脚本 / CI 用）
# 手机联调（HTTPS / PWA / 录音）请改用 ./scripts/dev-https.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
RUN_DIR="$HOME/.pinglc/run"          # 运行时 PID 与日志目录
                                     # 端口（WEB_PORT / ENGINE_PORT）取 lib.sh
mkdir -p "$RUN_DIR"

# ---- 状态输出（带色，便于在长日志里一眼定位）----
info() { printf '\033[1;34m[启动]\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m[就绪]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[跳过]\033[0m %s\n' "$*"; }
# 非致命异常（步骤跑了但结果不完整）：标签用 [警告]——与「这一步被跳过」的 [跳过] 区分开
alert() { printf '\033[1;33m[警告]\033[0m %s\n' "$*"; }
# 处置建议（启动失败后的后续动作提示）：与 fail 同流打 stderr——stdout/stderr
# 分开重定向时原因与建议不错序；标签用 [提示] 而非 [跳过]，语义不同
hint() { printf '\033[1;36m[提示]\033[0m %s\n' "$*" >&2; }
fail() { printf '\033[1;31m[失败]\033[0m %s\n' "$*" >&2; }

# ---- 以独立进程组后台启动：lib.sh 的 spawn_group（与 dev-https.sh 共用同一实现）----

# ---- 启动失败回收：按进程组终止刚拉起的进程，确认整组都不在后才清理 PID 文件与模式记录 ----
# $2 是拉起时留下的组长 PID：服务进程一退出，alive_pid 就会顺手删掉 PID 文件，之后就不知道该回收、
# 该核对哪一组了。spawn_group 以 setsid 拉起服务，组长 PID 就是进程组号；它是本次启动刚拿到的，
# 也没有「PID 文件是上次留下的、PID 已被复用」的问题
cleanup_failed_spawn() { # $1=服务名  $2=组长 PID  $3=进程特征正则
  local pidfile="$RUN_DIR/$1.pid" pid="$2" why
  if [[ ! "$pid" =~ ^[1-9][0-9]*$ ]] || ! group_alive "$pid"; then
    # 整组都已经不在（如启动即退出）：PID 文件与模式记录随服务一起清，留着的话它们描述的是一个并不在跑的服务
    rm -f "$pidfile"
    forget_mode "$RUN_DIR/$1.mode"
    return 0
  fi
  info "$1 健康检查失败，回收已拉起的进程组（PID $pid）..."
  # 组长还活着时走 lib.sh 的 kill_group（TERM → 最长 10 秒 → KILL）；组长已经先退、组里只剩子 / 孙进程时，
  # 它查不到进程组号、什么都不做就返回失败——这时按进程组号直接补一轮 KILL，动手前先确认组里确实
  # 还有命令行像本服务的进程（一个都没有就不动：宁可不杀，也不按组号误伤）
  kill_group "$pid" || { group_has_match "$pid" "$3" && kill -KILL -- "-$pid" 2>/dev/null || true; }
  # KILL 是异步的，成员退出后回收也可能慢：最多等 3 秒，再以「整组已经没有成员」为准（group_alive，僵尸不算）
  for _ in 1 2 3; do group_alive "$pid" || break; sleep 1; done
  if ! group_alive "$pid"; then
    rm -f "$pidfile"
    forget_mode "$RUN_DIR/$1.mode"
  else
    # 没确认已停，运行模式记录不清（start.sh / stop.sh 还要靠它认出它）。剩下的成员按「像不像本服务」分开说：
    # 像的是强杀后仍存活；一个都不像，说明补杀那一轮根本没发出（防按组号误伤），不是「杀了没杀死」
    why="的进程组强杀后仍存活"
    group_has_match "$pid" "$3" || why="的进程组里只剩无法确认为本服务的进程，没按组号强杀"
    alert "$1 $why，请手动检查：ps -eo pid,pgid,stat,cmd | awk '\$2==$pid'（未确认已停，运行模式记录不清）"
  fi
}

# ---- 就绪等待失败的报错：区分「进程已退出」与「超时」，并带出日志尾（超时文案沿用改造前的写法，用例按它断言）----
# $3 是 lib.sh 的 wait_service 的返回码（1=超时 2=进程已退出）
report_wait_failure() { # $1=服务名  $2=最长等待秒数  $3=wait_service 的返回码
  if [[ "$3" == "2" ]]; then
    fail "$1 进程启动后即退出，最近日志："
  else
    fail "$1 $2s 内未就绪，最近日志："
  fi
  tail -n 20 "$RUN_DIR/$1.log" >&2 || true
}

# ---- 启动 AI 引擎 ----
start_engine() {
  local pid rc spawned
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
  # 留底组长 PID（= 进程组号）：启动失败回收要靠它核对整组，进程退出后 PID 文件就没了
  spawned="$(tr -d '[:space:]' < "$RUN_DIR/engine.pid")"
  if [[ "${SKIP_WAIT:-0}" == "1" ]]; then
    info "engine 后台拉起（跳过等待）"
    return 0
  fi
  rc=0
  wait_service "http://127.0.0.1:$ENGINE_PORT/health" "$RUN_DIR/engine.pid" 90 || rc=$?
  if (( rc != 0 )); then
    report_wait_failure engine 90 "$rc"
    cleanup_failed_spawn engine "$spawned" "$ENGINE_PATTERN"
    return 1
  fi
  ok "engine 已就绪: http://127.0.0.1:$ENGINE_PORT/health"
  return 0
}

# ---- web 端口占用拦截：返回 0 = 空闲；1 = 已占用（原因与提示已输出）----
web_port_free() {
  local holder
  holder="$(port_pid "$WEB_PORT")"
  if [[ -z "$holder" ]]; then return 0; fi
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
}

# ---- 启动 Web 应用 ----
# $1=运行模式：dev（默认）| prod；两种模式互斥占用同一端口与 .next
start_web() {
  local mode="${1:-dev}" pid running rc spawned
  if [[ "$mode" != "dev" && "$mode" != "prod" ]]; then
    echo "用法: $0 [all|engine|web|prod]（web 后可跟 dev|prod）" >&2
    return 2
  fi
  pid="$(service_pid "$RUN_DIR/web.pid" "$WEB_PATTERN" web)"
  if [[ -n "$pid" ]]; then
    running="$(cat "$RUN_DIR/web.mode" 2>/dev/null || true)"
    # 没有模式记录 = 旧版脚本起的实例（旧版只会起 dev）。此时请求 prod 不能放行：在跑的多半是 dev，
    # 报「已在运行」并以 0 退出，会让调用方以为已经跑在生产模式——升级仓库后第一次 start.sh prod 正是这种情形
    if [[ -z "$running" && "$mode" == "prod" ]]; then
      fail "web 已在运行但记录不到运行模式（PID $pid，多半是旧版脚本起的 dev 服务）——要以 prod 模式运行请先 ./scripts/stop.sh web"
      return 1
    fi
    # 已记录的模式与请求的不同 = 换模式，不是幂等操作：退出码必须是失败，否则按退出码判断的
    # 调用方（脚本 / 验收）会以为已经以请求的模式启动
    if [[ -n "$running" && "$running" != "$mode" ]]; then
      fail "web 正以 $running 模式运行（PID $pid），无法再以 $mode 模式启动——请先 ./scripts/stop.sh web"
      return 1
    fi
    warn "web 已在运行（PID $pid，${running:-未知} 模式），日志 $RUN_DIR/web.log"
    # prod 没有热更新：在跑的进程持有的是启动那一刻的构建，之后磁盘上的产物再怎么变它也不会重载——
    # 判据已失效（多半是源码更新）时只提醒、不擅自重启正在使用的服务。
    # 按「实际在跑的」模式判断而不是请求的模式：旧版脚本起的服务没有 web.mode（未知），它多半是 dev
    if [[ "$running" == "prod" ]] && web_build_stale "$ROOT"; then
      hint "生产构建已失效（多半是源码更新），当前跑的仍是旧构建——重建请 ./scripts/stop.sh web 后重新 ./scripts/start.sh prod（或 web prod，只起 web）"
    fi
    return 0
  fi
  web_port_free || return 1
  if [[ "$mode" == "prod" ]]; then
    # 判据与构建都在 lib.sh（与 dev-https.sh 同源）：跑过 dev / 没构建完 / 比源码旧都要重建，见 web_build_stale 头注释
    if web_build_stale "$ROOT"; then
      info "生产构建缺失、比源码旧，或跑过 dev / 上次没构建完，重新构建（next build，约 20~60 秒）..."
      web_build "$ROOT" || return 1
      # 构建耗时 20~60 秒，期间端口可能被占：spawn 前再探一次，省得拉起一个注定 EADDRINUSE 退出的进程
      web_port_free || return 1
    fi
    info "启动 Web 应用（next start :$WEB_PORT）..."
    spawn_group "$RUN_DIR/web.pid" "$RUN_DIR/web.log" \
      pnpm --dir "$ROOT" --filter @pinglc/web exec next start -p "$WEB_PORT" || return 1
  else
    info "启动 Web 应用（next dev :$WEB_PORT）..."
    # 端口经 PORT 环境变量传给 next dev（它的默认端口取自该变量）：否则 dev 实际监听的是
    # Next 的默认端口，WEB_PORT 一旦不是 3000 就会「探 A 端口、起 B 端口」
    spawn_group "$RUN_DIR/web.pid" "$RUN_DIR/web.log" \
      env "PORT=$WEB_PORT" pnpm --dir "$ROOT" --filter @pinglc/web dev || return 1
  fi
  # 留底组长 PID（= 进程组号）：启动失败回收要靠它核对整组，进程退出后 PID 文件就没了
  spawned="$(tr -d '[:space:]' < "$RUN_DIR/web.pid")"
  echo "$mode" > "$RUN_DIR/web.mode"
  if [[ "${SKIP_WAIT:-0}" == "1" ]]; then
    info "web 后台拉起（跳过等待）"
    return 0
  fi
  rc=0
  wait_service "http://localhost:$WEB_PORT" "$RUN_DIR/web.pid" 90 || rc=$?
  if (( rc != 0 )); then
    report_wait_failure web 90 "$rc"
    # 进程已退出时多半是端口被占（next 启动即 EADDRINUSE）：把占用者指出来，省得翻日志
    if [[ "$rc" == "2" ]]; then
      local holder
      holder="$(port_pid "$WEB_PORT")"
      [[ -n "$holder" ]] && hint "端口 $WEB_PORT 当前由 $(pid_desc "$holder") 占用"
    fi
    cleanup_failed_spawn web "$spawned" "$WEB_PATTERN"
    return 1
  fi
  # 端口应答只证明「有人应答」：spawn 之后端口若被抢占，应答的可能是占用者——以自身进程存活为准。
  # 判定走 service_pid（带命令行校验）：PID 被系统复用给无关进程时，只做 kill -0 会把它当成 web 还活着。
  # keep=1：判不上时不让 service_pid 顺手删 PID 文件——进程还活着却因特征不匹配被放过时，这个文件是事后
  # 找到它的唯一线索（与 dev-https.sh 的同类检查同一写法）；进程已死的情况在分支里单独清
  pid="$(service_pid "$RUN_DIR/web.pid" "$WEB_PATTERN" web 1)"
  if [[ -z "$pid" ]]; then
    fail "web 进程已退出，就绪探测应答的可能是占用端口的其他进程，最近日志："
    tail -n 20 "$RUN_DIR/web.log" >&2 || true
    # 进程确实已经不在了：PID 文件与模式记录一并清掉。还活着只是命令行不像本服务（疑似 PID 复用，或特征
    # 漂移）时两个都留着——PID 文件是事后排查的线索，模式记录此时也可能仍然准确
    if [[ -z "$(alive_pid "$RUN_DIR/web.pid" 1)" ]]; then
      rm -f "$RUN_DIR/web.pid"
      forget_mode "$RUN_DIR/web.mode"
    fi
    return 1
  fi
  ok "web 已就绪（$mode）: http://localhost:$WEB_PORT"
  # dev 路由预热：Next dev 的每个路由（页面与 API）都是首访才编译（单条 1~4 秒，表现为
  # 「点了不动」「装载中数秒」）。就绪后把全部路由请求一遍，编译在用户点击前做完；
  # 预热失败不影响服务可用性，只是没预热到的路由首访慢一次。
  # SKIP_WARMUP=1 只免预热、仍等就绪——不想付预热时间的脚本 / CI 不必连带放弃健康检查
  if [[ "$mode" == "dev" ]]; then
    if [[ "${SKIP_WARMUP:-0}" == "1" ]]; then
      info "已按 SKIP_WARMUP=1 跳过路由预热（未预热的路由首次访问会慢一次）"
    else
      info "预热路由（编译全部页面与路由处理器）..."
      if node "$ROOT/apps/web/scripts/dev-warmup.mjs" --base "http://localhost:$WEB_PORT"; then
        ok "路由预热完成"
      else
        alert "部分路由未预热成功——这些路由首次访问仍会慢一次（不影响功能）"
      fi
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
  web)    start_web "${2:-dev}" ;;
  prod)   start_engine || exit 1
          start_web prod ;;
  *) echo "用法: $0 [all|engine|web|prod]" >&2; exit 2 ;;
esac

echo ""
echo "日志目录: $RUN_DIR   停止服务: ./scripts/stop.sh"
