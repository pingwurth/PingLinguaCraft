#!/usr/bin/env bash
# stop.sh —— 停止 start.sh 启动的后台服务（web / ai-engine）
#
# 停止策略：
#   1) 优先按 ~/.pinglc/run/ 下的 PID 文件找到进程组，先 SIGTERM 优雅终止，
#      10s 未退出再 SIGKILL 强杀——按进程组（负 PGID）整体终止，
#      连带清理 pnpm/uv/next dev 派生的全部子进程
#   2) PID 文件内容做安全校验（纯数字 >1 且 /proc 命令行命中本服务进程特征；lib.sh 的
#      service_pid，与 start.sh / status 同一判据），防 PID 复用后负 PID 组杀误伤无关
#      进程组；校验不过则告警：进程已经不在的丢弃 PID 文件；还活着、只是不像本服务的
#      （疑似 PID 复用或特征漂移）PID 文件保留——见第 4 条
#   3) PID 文件丢失但端口仍被占用时，回退按端口探测 PID：监听者所在进程组的组长命中
#      本服务特征才整组终止，否则只杀监听者单进程（防波及终端会话）
#   4) 确认 web 已经不在（停掉了、或本来就不在运行）后，连运行模式记录（web.mode）一并清除：
#      它只描述「正在跑的服务是什么模式」。停不掉（强杀后仍存活）时保留；PID 文件指向的进程
#      还活着、只是不像本服务时也保留——那时说不准本服务在不在，PID 文件与模式记录都不动，只告警。
#      随后按端口确认本服务已经停掉的话，两样一起清：说不准的只是那个不像本服务的进程，本服务已经不在了
#   5) 停全部（不带参数）时两个服务逐个尝试：一个停不掉不耽误停另一个，最后统一以非零退出
#      并打一行 [失败] 汇总；只停单个服务时，停不掉就直接以非零退出
#
# 用法：
#   ./scripts/stop.sh            # 停止全部（web + engine）
#   ./scripts/stop.sh engine     # 仅停止 AI 引擎
#   ./scripts/stop.sh web        # 仅停止 Web
#   ./scripts/stop.sh status     # 只查看运行状态，不做任何操作
set -euo pipefail

RUN_DIR="$HOME/.pinglc/run"
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

# ---- 状态输出 ----
info() { printf '\033[1;34m[停止]\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m[已停止]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[未运行]\033[0m %s\n' "$*"; }
# 没停掉（强杀后仍存活 / 等不到退出）与停全部时的收尾汇总都用它：与 start.sh 的 fail 同名同义——
# 红字 [失败]、走 stderr，和「这一步没在跑」的 [未运行] 一眼分得开
fail() { printf '\033[1;31m[失败]\033[0m %s\n' "$*" >&2; }
# 说不准的异常（PID 文件指向的进程还活着，但不像本服务）：黄字 [警告]、走 stderr。它不是「这一步没在跑」，
# 不能用 [未运行]——同一件事只给一个结论，两行标签相反的话读的人不知道信哪句
alert() { printf '\033[1;33m[警告]\033[0m %s\n' "$*" >&2; }

# ---- 进程是否已经不在：kill -0 失败，或只剩僵尸（已退出、等父进程回收）----
is_gone() { # $1=PID
  ! kill -0 "$1" 2>/dev/null || [[ "$(ps -o stat= -p "$1" 2>/dev/null | tr -d '[:space:]' || true)" == Z* ]]
}

# ---- 停止单个服务：$1=服务名 $2=端口 $3=进程特征正则（组杀前校验用）----
stop_one() {
  local name="$1" port="$2" pattern="$3" pid file_pid was_alive="" kept="PID 文件"
  # 只有 web 有运行模式记录（engine 没有这个文件）：提示里「什么没动」按服务名说
  [[ "$name" != web ]] || kept="PID 文件和运行模式记录"
  # 先看 PID 文件指向的进程是否还在（僵尸算已经退出，与 is_gone 同一口径）。还在、只是命令行不像本服务时
  # （疑似 PID 复用，或特征漂移）说不准本服务在不在——那就什么都不删：service_pid 默认会丢弃这种 PID 文件，
  # 所以把 keep 一并传给它（进程已经不在的照旧丢弃）
  file_pid="$(alive_pid "$RUN_DIR/$name.pid" 1)"
  if [[ -n "$file_pid" ]] && is_gone "$file_pid"; then
    # 已经退出、只差父进程回收：PID 文件描述的是一个并不在跑的服务，先丢掉再往下走。留给 service_pid 判的话
    # 它只看 kill -0，会把僵尸当成还活着——有 procfs 时报一条对不上事实的「命令行不匹配」，
    # 没有 procfs 时命令行校验形同虚设，还会把它当成本服务去停、白等到强杀
    rm -f "$RUN_DIR/$name.pid"
    file_pid=""
  fi
  [[ -z "$file_pid" ]] || was_alive=1
  # service_pid 已含 PID 复用防护：命令行不匹配本服务则告警、输出空串、按未运行处理（PID 文件丢不丢弃见上）
  pid="$(service_pid "$RUN_DIR/$name.pid" "$pattern" "$name" "$was_alive")"
  if [[ -n "$pid" ]]; then
    info "$name（进程组 $(pgid_of "$pid")）发送 SIGTERM ..."
    if kill_group "$pid"; then
      ok "$name"
    else
      fail "$name 强杀后仍存活，请手动检查：ps -o pgid= -p $pid"
      return 1
    fi
    rm -f "$RUN_DIR/$name.pid"
    forget_mode "$RUN_DIR/$name.mode"
    return 0
  fi

  # 回退：PID 文件不在，但端口仍被占用——校验进程特征后终止
  # 安全约束：监听端口的往往是组长派生的子 / 孙进程（start.sh 拉起的服务：
  # pnpm → next dev → next-server、uv run → uvicorn，组长才是本服务进程链的根），
  # 所以判「监听者所在进程组的组长命令行命中本服务特征」——命中才整组终止（终端里手动
  # `pnpm dev` 起的作业，组长就是 pnpm 本身，整组终止只波及该作业，碰不到终端 shell）；
  # 组长不命中（例如手动起的别的 node 服务：其命令行不含本服务特征）
  # 才退回只杀监听者单进程——那时负 PID 组杀才可能波及终端会话
  local holder leader
  holder="$(port_pid "$port")"
  if [[ -n "$holder" ]]; then
    if ! pid_matches "$holder" "$pattern"; then
      warn "端口 $port 被 PID $holder 占用但特征不匹配（非本脚本管理的服务），不动它——请自行确认后处理"
      # 占用者不是本服务。本服务在不在还得看 PID 文件指向的进程（见上）：还活着就说不准，模式记录不动（PID 文件上面留下了）
      [[ -n "$was_alive" ]] || forget_mode "$RUN_DIR/$name.mode"
      return 0
    fi
    leader="$(pgid_of "$holder")"
    # 组杀判据必须可证伪：pid_matches 在无 procfs 的平台恒真（fail-open），那里一律退回单进程——
    # 否则任何端口占用者（包括与终端共享进程组的手动服务）都会被整组终止
    if [[ -d /proc && -n "$leader" ]] && pid_matches "$leader" "$pattern"; then
      info "$name 无 PID 文件，端口 $port 被 PID $holder 占用（组长命令行命中本服务特征），按组终止 ..."
      if kill_group "$holder"; then
        ok "$name（按端口清理 PID $holder）"
      else
        fail "PID $holder 强杀后仍存活，请手动检查：ps -o pgid= -p $holder"
        return 1
      fi
    else
      info "$name 无 PID 文件，端口 $port 被 PID $holder 占用（与终端共享进程组，只能杀单进程）..."
      kill -TERM "$holder" 2>/dev/null || true
      sleep 2
      kill -0 "$holder" 2>/dev/null && kill -KILL "$holder" 2>/dev/null || true
      # kill 是异步的：刚发完 KILL 就 kill -0，多半还查得到一个正在退出的进程——等它确实消失再报「已停止」
      local waited=0
      while ! is_gone "$holder" && (( waited < 3 )); do
        sleep 1
        waited=$((waited + 1))
      done
      if ! is_gone "$holder"; then
        # 没停掉（不可中断 / 无权限）：不能报「已停止」，模式记录也得留着——服务其实还在
        fail "PID $holder 未退出，模式记录已保留——请手动检查：ps -o pid,stat,cmd -p $holder"
        return 1
      fi
      ok "$name（单进程清理 PID $holder；其子进程请用 ps --ppid $holder 确认）"
    fi
    # 按端口确认本服务已经停掉：模式记录连同残留的 PID 文件一并清（头部第 4 条）。PID 文件在这里还在，
    # 只可能是上面「说不准」留下的那一种——它指向的进程还活着、不像本服务，在监听的不是它（是它的话上面就按
    # PID 文件停了）。本服务已经不在，两样描述的都是本服务，一起清；都不动的只有「说不准、又没确认停掉」那条路
    rm -f "$RUN_DIR/$name.pid"
    forget_mode "$RUN_DIR/$name.mode"
    return 0
  fi

  if [[ -z "$was_alive" ]]; then
    warn "$name（本机无运行实例）"
    forget_mode "$RUN_DIR/$name.mode"
  else
    # 结论只有这一行：按未运行处理（端口没人占用），但说不准在不在
    alert "$name PID 文件指向的进程还活着但不像本服务；端口 $port 没人占用，按未运行处理，但说不准 $name 在不在——$kept都没动"
  fi
}

# ---- 查看运行状态 ----
show_status() {
  # 特征正则含空格，不能用空格分隔的字符串传（read 会把它截断）：三个数组按下标对齐
  local name port pattern pid i
  local -a names=(engine web) ports=("$ENGINE_PORT" "$WEB_PORT") patterns=("$ENGINE_PATTERN" "$WEB_PATTERN")
  for i in "${!names[@]}"; do
    name="${names[i]}"; port="${ports[i]}"; pattern="${patterns[i]}"
    # 与 start.sh 同一判据：PID 被复用的残留文件不再显示成「运行中」；status 只读，不删 PID 文件
    pid="$(service_pid "$RUN_DIR/$name.pid" "$pattern" "$name" 1)"
    if [[ -n "$pid" ]]; then
      printf '  %-8s 运行中  PID %s\n' "$name" "$pid"
    else
      local holder; holder="$(port_pid "$port")"
      if [[ -n "$holder" ]]; then
        printf '  %-8s 端口 %s 被外部进程 PID %s 占用（非本脚本管理）\n' "$name" "$port" "$holder"
      else
        printf '  %-8s 未运行\n' "$name"
      fi
    fi
  done
}

# ---- 参数分发 ----
# 特征正则锚定匹配（防子串误命中：裸 'uv' 会匹配 /opt/uva-tools/…，裸 'node' 会匹配任意 node 进程）
# 停全部：两个服务逐个尝试，最后统一以非零退出——它们彼此独立，不该因为 web 停不掉
# （set -e 下 stop_one 的非零返回会让脚本当场退出）就连 engine 也不停。只停单个服务时
# 保持原样：停不掉就以非零退出，调用方多是 `stop.sh web && start.sh …` 这样的串联
# 注意：作 `||` 左操作数的函数，体内的 set -e 整体失效（bash 的既定语义）。stop_one 里「没停掉」
# 都由显式 return 1 表达，不受影响；变的只有清理动作（删 PID 文件 / 模式记录）失败时不再中止脚本
case "${1:-all}" in
  all)    rc=0
          stop_one web "$WEB_PORT" "$WEB_PATTERN" || rc=1
          stop_one engine "$ENGINE_PORT" "$ENGINE_PATTERN" || rc=1
          (( rc == 0 )) || fail "有服务未能停止（见上方提示），请手动检查后再试"
          exit "$rc" ;;
  engine) stop_one engine "$ENGINE_PORT" "$ENGINE_PATTERN" ;;
  web)    stop_one web "$WEB_PORT" "$WEB_PATTERN" ;;
  status) show_status ;;
  *) echo "用法: $0 [all|engine|web|status]" >&2; exit 2 ;;
esac
