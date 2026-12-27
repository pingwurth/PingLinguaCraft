#!/usr/bin/env bash
# lib.sh —— 服务脚本共享函数库（start.sh / stop.sh / dev-https.sh source 复用）
#
# 为什么存在：端口探测与 PID 校验逻辑此前在 start.sh / stop.sh 各有一份且已开始
# 漂移（可移植性修复只落在其中一份）。收敛为单一事实源，改一处全体生效。
#
# 可移植性：主径面向 Linux（ss/procfs）；macOS 等环境自动回退 lsof / 跳过
# procfs 校验，探测不到时返回空/真值由调用方决定后续动作。
#
# 用法：source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
# start.sh / stop.sh 的「是否在运行」判定一律走 service_pid（带 PID 复用防护），不要直接用 alive_pid
# 等服务就绪一律走 wait_service（端口应答 / 超时 / 进程先退出），不要直接用只看端口的 wait_http
# 清运行模式记录一律走 forget_mode，且只在确认该服务已经不在之后
# 「这一组停了没有」一律问 group_alive（kill_group 内部也是它），不要直接 kill -0 -- -PGID：那样会把僵尸算成还在
# 「这个进程还在不在」一律问 pid_running（alive_pid 内部也是它），不要直接 kill -0：同样会把僵尸算成还在
# 生产构建一律走这一对：要不要建看 web_build_stale（以构建完成戳为准，不要内联判 BUILD_ID），建就用 web_build（成功才落戳）

# ---- 探测占用某端口的进程 PID（无占用输出空串）----
# 主径 ss（Linux iproute2，仅能看到本用户监听的 pid=）；缺失或无结果时回退 lsof
port_pid() { # $1=端口号
  local pid=""
  if command -v ss >/dev/null 2>&1; then
    pid="$(ss -ltnp "sport = :$1" 2>/dev/null | grep -oP 'pid=\K[0-9]+' | head -1 || true)"
  fi
  if [[ -z "$pid" ]] && command -v lsof >/dev/null 2>&1; then
    pid="$(lsof -tniTCP:"$1" -sTCP:LISTEN 2>/dev/null | head -1 || true)"
  fi
  echo "$pid"
}

# ---- 进程是否还在运行：发得出 0 号信号，且不是僵尸（已退出、只等父进程回收）----
# 僵尸算不在：端口、文件这些资源在退出那一刻就都放掉了，它只占着一个进程号。只看 kill -0 的话僵尸也算「还在」，
# 于是服务早就退了，外面还当它是活的：wait_service 把时限等满、PID 文件被当成线索留着、还被报一条「命令行不匹配」。
# ps 取不到状态时（没有 ps，或进程恰好在这两步之间没了）退回只看 kill -0——与改造前一样，不多不少。
# 入参先过纯数字校验（与 alive_pid / group_alive 同一口径）：防「0」之类异常值——kill -0 0 查的是调用方自己的
# 进程组，恒真；负数会被当成进程组号。现在每个调用方恰好都校验过，直接调用它的新代码不一定记得
pid_running() { # $1=PID；还在运行返回 0
  [[ "$1" =~ ^[1-9][0-9]*$ ]] || return 1
  kill -0 "$1" 2>/dev/null || return 1
  local state
  state="$(ps -o stat= -p "$1" 2>/dev/null | tr -d '[:space:]' || true)"
  if [[ -z "$state" ]]; then kill -0 "$1" 2>/dev/null; else [[ "$state" != Z* ]]; fi
}

# ---- 校验 PID 文件：内容为正整数、且进程还在运行（僵尸算不在）则输出 PID，否则清理失效文件 ----
# 内容必须为纯数字且 > 1（防「0」之类异常值：kill -0 0 恒真、负 PID 组杀会指向自身）
alive_pid() { # $1=PID 文件路径  [$2=keep] keep=1 只判定、不删文件（status 只读路径用）
  local pf="$1" keep="${2:-0}" p
  [[ -f "$pf" ]] || return 0
  p="$(cat "$pf" 2>/dev/null | tr -d '[:space:]')"
  if [[ "$p" =~ ^[1-9][0-9]*$ ]] && pid_running "$p"; then
    echo "$p"
  else
    [[ "$keep" == "1" ]] || rm -f "$pf"
  fi
}

# ---- 进程命令行是否匹配模式（组杀前的安全校验，防 PID 复用误杀无辜进程组）----
# 读 /proc/<pid>/cmdline（Linux）；非 Linux 无 procfs 时跳过校验（返回真）
pid_matches() { # $1=PID  $2=扩展正则（如 'uvicorn|next|pnpm'）
  [[ -d /proc ]] || return 0
  local cmd
  cmd="$(tr '\0' ' ' < "/proc/$1/cmdline" 2>/dev/null || true)"
  [[ -n "$cmd" && "$cmd" =~ $2 ]]
}

# ---- web 端口（start.sh / stop.sh / dev-https.sh 共用的单一来源）----
# 只在这里定义：start.sh / stop.sh 用它探活与拦截端口占用，dev-https.sh 的上游 next start
# 必须独占同一个端口——三处各写一份的话，改了一处其余两处会静默错配（探的是 A、起的是 B）
readonly WEB_PORT=3000
# engine 端口同理（start.sh / stop.sh 共用）；readonly：source 之后再被赋值会立即报错，而不是悄悄跑偏。
# 只管脚本这一侧：web 应用拨号引擎的地址另有来源（apps/web 的 PINGLC_ENGINE_URL，默认 8765），
# 改端口要两边一起改
readonly ENGINE_PORT=8765

# ---- 服务进程特征（start.sh / stop.sh / dev-https.sh 共用的单一来源；扩展正则，锚定防子串误命中）----
# pnpm 分支两端锚定：命令词 (^|/| )pnpm（可带 .cjs/.js 后缀，覆盖 node 包装形态——
# 终端直起 pnpm dev 时组长 cmdline 不含 @pinglc/web，靠的就是这一支）+ dev 须独立词
# ( dev( |$))——bash -c 'pnpm dev'、'pnpm --filter @pinglc/web dev' 命中，误命中样本排除。
# next start 是生产形态：start.sh prod 的组长与 dev-https.sh 的上游都是 pnpm exec 拉起的 next start，
# 后者命令行里没有 @pinglc/web——各脚本自留一份特征的话，端口占用提示与回收判定会认不出它
ENGINE_PATTERN='uvicorn|(^|/)uv( |$)'
WEB_PATTERN='next-server|next dev|next start|@pinglc/web|(^|/| )pnpm(\.cjs|\.js)?( |$)(.* )?dev( |$)'

# ---- 取服务的有效 PID：PID 文件在、进程还在运行、且命令行命中本服务特征才输出 PID ----
# alive_pid 只看进程在不在、不看命令行：机器重启后 PID 文件残留、PID 又被系统分给别的进程时，
# 会把无关进程当成「已在运行」（start.sh 误报跳过、status 跟着被骗）。这里补上命令行
# 校验：不匹配则告警并丢弃 PID 文件（不终止该进程），输出空串——调用方按「未运行」继续。
# 告警走 stderr，不污染 $(...) 捕获；无 procfs 的平台 pid_matches 恒真，等价于 alive_pid
# 第 4 参 keep=1：只判定、不删文件——只读的 status；刚拉起服务的 start.sh / dev-https.sh（进程还活着却认不上时，
# PID 文件是事后找到它的唯一线索）；stop.sh 遇上「说不准本服务在不在」的进程（那时 PID 文件与模式记录都不动）
service_pid() { # $1=PID 文件路径  $2=进程特征正则  $3=服务名（告警用）  [$4=keep]
  local pf="$1" pattern="$2" name="$3" keep="${4:-0}" p
  # 读文件 + 纯数字校验 + 探活（pid_running）全在 alive_pid 单一路径（keep 控制是否删失效文件）
  p="$(alive_pid "$pf" "$keep")"
  if [[ -z "$p" ]] || pid_matches "$p" "$pattern"; then
    echo "$p"
    return 0
  fi
  if [[ "$keep" == "1" ]]; then
    printf '[失效] %s PID 文件指向的进程（%s）命令行不匹配本服务（疑似 PID 复用），PID 文件保留\n' "$name" "$p" >&2
  else
    printf '[失效] %s PID 文件指向的进程（%s）命令行不匹配本服务（疑似 PID 复用），丢弃 PID 文件\n' "$name" "$p" >&2
    rm -f "$pf"
  fi
  echo ""
}

# ---- 进程的可读描述：PID + 命令行截断（用于端口占用告警，帮用户认出占用者）----
# 读 /proc/<pid>/cmdline 取前 80 字符；非 Linux 无 procfs 时退化为仅 PID。
# 与 pid_matches 同族，均依赖 procfs，可移植性口径一致
pid_desc() { # $1=PID
  local cmd=""
  if [[ -d /proc ]]; then
    # 尾部 sed 裁剪：改写过进程标题的进程（如 next-server）cmdline 以 null 填充，
    # tr 转空格后会拖一长串尾随空白；|| true 兜底与同族 pid_matches/pgid_of 一致
    # （拿 PID 后进程恰好退出时重定向失败，pipefail 下会让整条赋值中断调用方）
    cmd="$(tr '\0' ' ' < "/proc/$1/cmdline" 2>/dev/null | cut -c1-80 | sed 's/[[:space:]]*$//' || true)"
  fi
  if [[ -n "$cmd" ]]; then
    echo "PID $1（$cmd）"
  else
    echo "PID $1"
  fi
}

# ---- 清掉服务的运行模式记录（start.sh 写的 <运行目录>/web.mode，只有 web 有）----
# 只在确认该服务已经不在之后调用（停掉了、或本来就不在）：它只描述「正在跑的服务是什么模式」。
# 服务其实还在（比如强杀后仍存活）时不能清——那会让随后的 start.sh 把它当成「模式未知」的实例。
# 「停掉了没有」以按进程组回收的结果为准（kill_group），不要只看组长：组长没了子进程还占着端口的情况是有的。
# start.sh 的启动失败回收与 stop.sh 共用这一处
forget_mode() { # $1=模式记录文件路径
  rm -f "$1"
}

# ---- 取进程所在进程组 ID（PGID）；进程不在时输出空串 ----
pgid_of() { # $1=PID
  ps -o pgid= -p "$1" 2>/dev/null | tr -d '[:space:]' || true
}

# ---- 按进程组终止：TERM 优雅 → 最长 10s → KILL 强杀；确认退出返回 0 ----
# 按组（负 PGID）整体终止，连带清理 pnpm/uv 派生的子进程，不留孤儿。
# 「整组退了没有」一律问 group_alive（僵尸不算成员）：只用 kill -0 -- -PGID 的话，一组只剩等父进程回收的
# 僵尸时会白等 10 秒，强杀之后还报「没停掉」
kill_group() { # $1=PID（以该进程所在 PGID 为目标）
  local pid="$1" pgid waited=0
  pgid="$(pgid_of "$pid")"
  [[ -n "$pgid" ]] || return 1
  kill -TERM -- "-$pgid" 2>/dev/null || true
  while (( waited < 10 )); do
    group_alive "$pgid" || return 0
    sleep 1
    waited=$((waited + 1))
  done
  kill -KILL -- "-$pgid" 2>/dev/null || true
  sleep 1
  group_alive "$pgid" && return 1 || return 0
}

# ---- 进程组里还没被回收的成员：$1=进程组号，逐行输出成员 PID ----
# 僵尸（已退出、只等父进程回收）不算成员，与 pid_running 判断单个进程是同一个口径：端口、文件这些资源
# 在退出那一刻就都放掉了，僵尸只占着一个进程号。没有 procfs 的平台列不出来（什么都不输出），调用方自己兜底
group_pids() { # $1=进程组号
  [[ "$1" =~ ^[1-9][0-9]*$ && -d /proc ]] || return 0
  local f line rest p
  for f in /proc/[0-9]*/stat; do
    read -r line 2>/dev/null < "$f" || continue
    # comm 字段可能含空格和括号（如 "next-server (v15.5.29)"）：截到最后一个 ") " 之后，
    # 再去掉 state、ppid 两列，开头就是进程组号
    rest="${line##*) }"
    [[ "${rest#* * }" == "$1 "* && "${rest%% *}" != Z ]] || continue
    p="${f#/proc/}"
    echo "${p%/stat}"
  done
}

# ---- 进程组是否还有成员：$1=进程组号 ----
# 「这一组停了没有」要看整组，不能只看组长：组长先退了、子 / 孙进程还占着端口的情况是有的。
# 入参先过纯数字校验（与 alive_pid 同一口径）：防「0」之类异常值——kill -0 -- -0 查的是调用方自己的进程组，恒真。
# 负进程组号 + 0 号信号只做存在性检查，不改动任何进程；它把僵尸也算在内，所以查得到组时再逐个看成员。
# 没有 procfs 就只能信 kill -0：分不出僵尸，按「还在」处理——宁可多等几秒、多报一次没停掉。
# （kill -0 对别的用户的进程组会因无权限而失败，也就判成「不在」：那不是本脚本管的服务，本来也不去动它）
group_alive() { # $1=进程组号；还有没被回收的成员返回 0
  [[ "$1" =~ ^[1-9][0-9]*$ ]] || return 1
  kill -0 -- "-$1" 2>/dev/null || return 1
  [[ -d /proc ]] || return 0
  [[ -n "$(group_pids "$1")" ]]
}

# ---- 进程组里是否还有命令行像本服务的成员：$1=进程组号  $2=进程特征正则 ----
# 组长已经不在时，kill_group 查不到进程组号、动不了剩下的成员；要直接按进程组号终止，先过这一道——
# 同 stop.sh 的组杀一样，负 PID 组杀前必须有命令行校验，防组长 PID 被系统复用给无关进程组后误伤。
# 无 procfs 的平台无从校验，恒不命中（调用方按「无法确认」处理，不去动它）
group_has_match() { # $1=进程组号  $2=进程特征正则；有则返回 0
  local p
  while read -r p; do pid_matches "$p" "$2" && return 0; done < <(group_pids "$1")
  return 1
}

# ---- 等待 HTTP 服务就绪：成功返回 0；超时返回 1（调用方自行打印日志提示）----
# 有 curl 用 curl（任意状态码都算已监听）；无 curl 回退 bash /dev/tcp 连通性探测。
# 时限按墙钟算，不按轮数：每一轮「探测 + 歇 1 秒」的耗时取决于对方多快拒绝（curl 自己最多等 2 秒），
# 按轮数计时的话，连接被挂住时 2 秒的时限会等成 6 秒、90 秒的等成 270 秒
wait_http() { # $1=探测 URL  $2=最长等待秒数
  local url="$1" limit="$2" deadline host port
  deadline=$((SECONDS + limit))
  host="$(sed -E 's#^https?://##; s#[/:].*##' <<<"$url")"
  port="$(sed -E 's#^https?://[^:/]+:?##; s#/.*##' <<<"$url")"
  port="${port:-80}"
  while (( SECONDS < deadline )); do
    if command -v curl >/dev/null 2>&1; then
      curl -s -o /dev/null --max-time 2 "$url" && return 0
    else
      # TCP 能连通即视为服务已监听（够用：调用方探测的都是本机回环/局域网地址）
      (exec 3<>"/dev/tcp/$host/$port") 2>/dev/null && return 0
    fi
    sleep 1
  done
  return 1
}

# ---- 等服务就绪：端口应答、超时、服务进程先退出，三者先到者为准 ----
# wait_http 只看端口：服务进程启动后即退出时（产物损坏、端口被占、配置错误……），它不认识这件事，
# 会把剩下的时限等满才报「N 秒内未就绪」。这里把探测放到后台，前台每 0.2 秒看一眼 $2 指向的进程：
# 一退出就收掉探测、以 2 返回，调用方立刻报「进程已退出」并带出日志。
# $2 的 PID 文件由 spawn_group 写入（它返回前已确认文件落盘）；进程不在时（含只剩僵尸）alive_pid 会顺手删掉失效文件
wait_service() { # $1=探测 URL  $2=PID 文件  $3=最长等待秒数；0=就绪  1=超时  2=服务进程已退出
  local url="$1" pidfile="$2" limit="$3" probe
  wait_http "$url" "$limit" &
  probe=$!
  while kill -0 "$probe" 2>/dev/null; do
    if [[ -z "$(alive_pid "$pidfile")" ]]; then
      # 探测子进程还挂着一两次 curl（各自最多 2 秒）才会自己收尾：不等它，也不能等它
      kill "$probe" 2>/dev/null || true
      wait "$probe" 2>/dev/null || true
      return 2
    fi
    sleep 0.2
  done
  wait "$probe"
}

# ---- 以独立进程组后台启动一个服务（start.sh 与 dev-https.sh 共用）----
# 参数：$1=pid文件 $2=日志文件 $3...=完整命令；成功返回 0
# 说明：内层 bash 先把自身 PID（即新会话/进程组首进程）写入 pid 文件再 exec，
#       无论 setsid 是否 fork，写入的都是可靠的组长 PID；调用方用负 PID 杀整组。
#       启动后轮询 3s 确认 pid 文件已落盘——spawn 失败（如命令不存在）在此暴露，
#       否则 pid 文件永远不出现，调用方的回收逻辑找不到目标，进程成孤儿。
spawn_group() { # $1=pid文件 $2=日志文件 $3...=完整命令
  local pidfile="$1" logfile="$2"; shift 2
  # 无条件删除残留 pid 文件要放在 setsid 可用性检查之前：macOS 等无 setsid 的环境
  # 在清理前就 return 1，旧 pid 文件留存会让调用方 EXIT trap 的回收逻辑读到旧 PID
  # （PID 被复用时甚至误杀无关进程组）。调用方在 spawn 前已自行确认旧服务不在
  # （端口/pid 探活），rm -f 失败也不该中断脚本——新进程马上会重写该文件
  rm -f "$pidfile" || true
  if ! command -v setsid >/dev/null 2>&1; then
    echo "[lib] 未安装 setsid（util-linux），无法以独立进程组启动——请安装后重试" >&2
    return 1
  fi
  : >"$logfile" # 清空旧日志，每次启动一个新文件
  setsid bash -c 'echo $$ > "$1"; shift; exec "$@" >>"$0" 2>&1' \
    "$logfile" "$pidfile" "$@" &
  local waited=0
  while (( waited < 3 )); do
    [[ -s "$pidfile" ]] && return 0
    sleep 1
    waited=$((waited + 1))
  done
  echo "[lib] 启动后 3s 内未见 PID 文件生成（$pidfile），最近日志：" >&2
  tail -n 10 "$logfile" >&2 || true
  return 1
}

# ---- 生产构建是否需要重做（start.sh prod 与 dev-https.sh 是否跑 next build 的唯一开关）----
# 需要重做的情形（任一命中即重建）：
#   跑过 dev：Turbopack dev 不清生产构建，而是就地改写 .next 里本属生产构建的产物（路由 manifest、
#     server 端点……），BUILD_ID 却原样留着——只看 BUILD_ID 与源码新旧会判「新鲜」，next start 随即跑在
#     被污染的 .next 上（实测直接崩：routesManifest.dataRoutes is not iterable）。判据取 static/development
#     目录：只有 dev 会建它，next build 开工时清空 .next（保留 cache/），所以它存在就等于构建成功之后跑过 dev
#   没有完成戳 .next/BUILD_OK：从没构建完，或是旧脚本 / 手工 pnpm build 的产物（没落过戳）
#   BUILD_ID 比完成戳新：之后又有一次构建动了产物却没走到落戳这一步——BUILD_ID 在静态生成与 trace 收集
#     之前就写入，这两段失败或被打断时它会留着且比全部源码新，拿它当「构建成功」会对着半成品起 next start
#     （类型检查阶段的失败不在此列：它在写 BUILD_ID 之前，而开工时的清理已经删掉了旧的 BUILD_ID 与完成戳）
#   任一构建输入（web 源码/配置/环境文件、core 源码与其包入口、依赖清单）比完成戳新
# public/ 不算构建输入：next start 原样直出该目录，且里面有 serwist 的构建产物 sw.js——
# 把产物当输入，一旦它比完成戳晚落盘就会永远判「陈旧」，每次启动都白跑一遍 next build
web_build_stale() { # $1=仓库根；需要重做返回 0
  local web="$1/apps/web" stamp="$1/apps/web/.next/BUILD_OK" p hits
  local -a inputs=("$web/.next/BUILD_ID")
  [[ -f "$stamp" ]] || return 0
  [[ -d "$web/.next/static/development" ]] && return 0
  # 固定输入缺失（被改名 / 删除）即判陈旧：少盯一个输入，比多构建一次危险。
  # core 的 package.json 也是输入——它以 TS 源码被 transpile，main / exports 变了解析结果就变
  for p in apps/web/src apps/web/package.json apps/web/tsconfig.json \
    packages/core/src packages/core/package.json package.json pnpm-lock.yaml; do
    [[ -e "$1/$p" ]] || return 0
    inputs+=("$1/$p")
  done
  # 通配项（扩展名 / 文件名可能变）不存在就跳过：无命中时字面量路径不存在，自然被筛掉
  for p in "$web"/next.config.* "$web"/postcss.config.* "$web"/.env*; do
    [[ -e "$p" ]] && inputs+=("$p")
  done
  # 不把 find 的失败当成「没命中」：find 自身出错时「没找到更新的文件」不能被当成「构建是新的」。
  # 不用 GNU find 专有的 -quit：BSD find 遇到它会报错，那等于每次启动都白跑一遍 next build
  hits="$(find "${inputs[@]}" -newer "$stamp" -print 2>/dev/null)" || return 0
  [[ -n "$hits" ]]
}

# ---- 执行生产构建，成功后落完成戳（要不要建由调用方先用 web_build_stale 判断）----
web_build() { # $1=仓库根；成功返回 0，构建失败返回非 0
  pnpm --dir "$1" --filter @pinglc/web build || return 1
  # 落不了戳就不能当成功返回（下次还会重建），但要把原因说出来：dev-https.sh 在 set -e 下会就此静默退出
  touch "$1/apps/web/.next/BUILD_OK" || {
    printf '[失败] 构建已成功，但写不了完成戳 %s（.next 被清掉或只读？）\n' "$1/apps/web/.next/BUILD_OK" >&2
    return 1
  }
}
