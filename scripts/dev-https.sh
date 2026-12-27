#!/usr/bin/env bash
# dev-https.sh —— 为局域网访问签发本地 HTTPS 证书，并以「next start + TLS 反代」启动
#
# 为什么需要 HTTPS：手机浏览器的媒体录音（MediaRecorder）、Service Worker（PWA）
# 都要求安全上下文；局域网 http://IP 无法满足。用 mkcert 给局域网 IP/主机名签发
# 本地信任证书后，手机安装 mkcert 根证书一次即可长期使用。
#
# 为什么走反向代理：next start 不支持 --experimental-https-key/--experimental-https-cert
# （那是 next dev 的专属参数，传了会直接报 unknown option 退出）。因此 next start
# 跑 127.0.0.1:3000（HTTP，仅回环），由 scripts/https-proxy.mjs 在 0.0.0.0:<PORT>
# 终止 TLS 后字节级透传——Range/206 流式语义与裸 next start 完全一致。
#
# 用法：
#   ./scripts/dev-https.sh [代理端口]      # 默认 3443；不能与上游端口（127.0.0.1:3000，见 UPSTREAM_PORT）或引擎端口（8765）相同
# 环境变量：
#   LAN_IP=192.168.x.x   ./scripts/dev-https.sh   # 多网卡机器显式指定局域网 IP
# 前置：
#   1) 安装 mkcert（deepin/Debian: sudo apt install mkcert 或 brew install mkcert）
#   2) 运行 mkcert -install（装进系统信任库与 NSS 库；脚本每次运行也会再执行一次）。
#      手机信任不受影响；本机桌面 Chrome 可能仍不认，见下面「桌面 Chrome 不认证书」
#   3) 手机端：访问 http://mkcert 下载根证书并安装（或在电脑上 mkcert -CAROOT
#      找到 rootCA.pem 传给手机安装），iOS 需在 设置→通用→关于本机→证书信任设置
#      里手动开启完全信任
#
# 桌面 Chrome 不认证书（打开 https 地址报 ERR_CERT_AUTHORITY_INVALID；2026-12-27 本机实测）：
#   原因是 NSS 版本错位，不是证书没装成功。mkcert -install 写 NSS 库用的是 PATH 里的 certutil
#   （本机是 anaconda 的，NSS 3.117），而 Chrome 加载的是系统 libnss3（本机 3.105），旧版读不出
#   新版写进库的信任；与 NSS 库在 ~/.pki/nssdb 还是 ~/.local/share/pki/nssdb 无关，挪库没用。
#   处置：sudo apt install libnss3 把系统 NSS 升到不低于 certutil 的版本（软件源里是 3.126；
#   实测 Chrome 加载 3.126 即认），重启 Chrome 即可，不用重跑 mkcert -install。不想动系统，
#   在电脑上调试就走上游 http://localhost:3000（localhost 本身算安全上下文）。
set -euo pipefail

# 端口与路径
PORT="${1:-3443}"
# 代理端口必须是 1~65535 的整数，先校验再归一（去前导 0）：非数字（如 3443x）会让后面的端口探测
# 悄悄落空、按「空闲」放行，问题拖到构建与上游都跑完之后才由 https-proxy.mjs 报出来。
# 按 10 进制解析——bash 的 (( )) 把前导 0 当八进制
if ! [[ "$PORT" =~ ^[0-9]{1,5}$ ]] || (( 10#$PORT < 1 || 10#$PORT > 65535 )); then
  echo "代理端口不合法：'$PORT'（须为 1~65535 的整数）。用法：$0 [代理端口]，默认 3443" >&2
  exit 1
fi
PORT=$((10#$PORT))
# 特权端口（<1024）通常非 root 绑不了：放过去要到构建与上游都跑完之后才由 https-proxy.mjs 报 EACCES。
# 不按 EUID 一刀切——系统开了 ip_unprivileged_port_start=0 或给了 CAP_NET_BIND_SERVICE 时普通用户也能绑，
# 所以直接按反代的方式（0.0.0.0）试绑一次，绑不上才拦
if (( PORT < 1024 )) && (( EUID != 0 )); then
  # 失败原因原样带出来（EACCES 无权绑定 / EADDRINUSE 已被占用 / node 缺失……），不猜。
  # 重定向顺序是刻意的：先把 stderr 并进命令替换的输出，再把 stdout 丢掉（写成 >/dev/null 2>&1 就什么都捕不到）
  probe_err="$(node -e "const s=require('node:net').createServer();s.once('error',e=>{console.error(e.code||e.message);process.exit(1)});s.listen(process.argv[1],'0.0.0.0',()=>s.close(()=>process.exit(0)))" "$PORT" 2>&1 >/dev/null)" || {
    echo "代理端口 $PORT 试绑失败（${probe_err:-未知原因}）。请换一个端口：$0 <代理端口>（默认 3443）" >&2
    exit 1
  }
fi
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CERT_DIR="$ROOT/certs"
RUN_DIR="$HOME/.pinglc/run"
source "$ROOT/scripts/lib.sh"
mkdir -p "$RUN_DIR"
UPSTREAM_PORT="$WEB_PORT"             # 上游 next start 的端口：取 lib.sh 的 WEB_PORT（须与 start.sh / stop.sh 同源）
UPSTREAM="http://127.0.0.1:$UPSTREAM_PORT"

# 代理端口必须空闲：被占时 TLS 反代要到构建、拉起上游之后才因 EADDRINUSE 暴露，白等一轮构建。
# 与上游端口同样探两次：入口先拦（排在 mkcert 与构建之前），反代真正监听前再探一次。
# 边界：port_pid 只看得到本用户的监听者——别的用户（含 root）占着端口时这里放行，EADDRINUSE 仍会
# 推迟到反代监听时才由 https-proxy.mjs 报出
require_proxy_port_free() {
  local holder
  holder="$(port_pid "$PORT")"
  if [[ -n "$holder" ]]; then
    echo "代理端口 $PORT 已被 $(pid_desc "$holder") 占用，请换一个端口：$0 <代理端口>（默认 3443）" >&2
    exit 1
  fi
}

# 入口处的两道参数 / 端口检查——都排在 mkcert 与构建之前，尽早失败、不做无谓的副作用。
# 代理端口不能撞上游端口，也不能撞引擎端口：反代一旦占了 8765，web 应用拨号引擎的地址
# （PINGLC_ENGINE_URL，默认 127.0.0.1:8765）会打到反代上，引擎功能静默失效，start.sh engine 也起不来
if [[ "$PORT" == "$UPSTREAM_PORT" || "$PORT" == "$ENGINE_PORT" ]]; then
  echo "代理端口不能与上游端口（$UPSTREAM_PORT）或 AI 引擎端口（$ENGINE_PORT）相同，收到的是 $PORT。用法：$0 <代理端口>，默认 3443" >&2
  exit 1
fi
require_proxy_port_free

# 上游端口必须空闲。已被占用时 next start 会立刻 EADDRINUSE 退出，
# 而就绪探测只看端口，会把占用者误当上游「就绪」，手机流量被静默转发到别人的进程上。
# 探两次：入口先拦——不必先走 mkcert 的授权提示与证书改写，也不在活跃的 next 服务脚下跑
# next build（它会清写 .next：占用者是 dev 或另一份 next start 时等于改写其正在用的产物）；
# 构建耗时 20~60 秒，期间端口可能被占，spawn 之前再探一次
require_upstream_port_free() {
  local holder
  holder="$(port_pid "$UPSTREAM_PORT")"
  if [[ -n "$holder" ]]; then
    echo "端口 $UPSTREAM_PORT 已被 $(pid_desc "$holder") 占用（多半是 ./scripts/start.sh 起的 web 服务，dev 或 prod 模式）。dev-https 需要 next start 独占 $UPSTREAM_PORT，请先停掉占用者（./scripts/stop.sh）再试。" >&2
    exit 1
  fi
}
require_upstream_port_free

# 探测局域网 IPv4：优先常见局域网网段（192.168./10.），172 私有网段兜底时排除
# docker0 默认的 172.17（多网卡机器首个地址常是它，签给它手机必然连不上）；
# 探测不可信时用 LAN_IP 环境变量显式指定
# 正则注意：192.168 段须写 '192\.168\.[0-9]+\.'（点后跟数字）——写成
# '^(192\.168|10\.)[0-9]+\.' 会在 192.168 后要求紧跟数字，实际是 "."，永远匹配不上
LAN_IP="${LAN_IP:-}"
if [[ -z "$LAN_IP" ]]; then
  LAN_IP="$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^(192\.168\.[0-9]+|10\.[0-9]+)\.' | head -n 1 || true)"
fi
if [[ -z "$LAN_IP" ]]; then
  LAN_IP="$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^172\.(1[6-9]|2[0-9]|3[01])\.' | grep -v '^172\.17\.' | head -n 1 || true)"
fi
if [[ -z "$LAN_IP" ]]; then
  echo "未探测到可信的局域网 IPv4。请显式指定后重试：LAN_IP=192.168.x.x $0" >&2
  exit 1
fi

echo "局域网 IP: ${LAN_IP}"

# 检查 mkcert
if ! command -v mkcert >/dev/null 2>&1; then
  echo "未安装 mkcert。请先安装：sudo apt install mkcert && mkcert -install" >&2
  exit 1
fi

# 签发证书（覆盖旧证书；含 localhost 与局域网 IP 两个 SAN）
mkdir -p "$CERT_DIR"
mkcert -install
mkcert -cert-file "$CERT_DIR/dev.crt" -key-file "$CERT_DIR/dev.key" \
  "localhost" "$LAN_IP" "$(hostname)"

echo "证书已生成于 $CERT_DIR（已加入 .gitignore，不会入库）"

# 生产构建的判定与执行都与 start.sh prod 同源（lib.sh 的 web_build_stale / web_build）：跑过 dev、
# 没构建完、或比源码旧都重建——否则起服务用的是陈旧构建、半成品或被 dev 污染的产物。
# 构建本身走 web_build（不依赖当前目录）；下面的 cd 是给 pnpm exec next start 解析依赖用的
cd "$ROOT/apps/web"
if web_build_stale "$ROOT"; then
  echo "生产构建缺失、比源码旧，或跑过 dev / 上次没构建完，先重新构建（next build，约 20~60 秒）..."
  web_build "$ROOT"
fi

# 构建期间端口可能被占：spawn 前再探一次
require_upstream_port_free
# 后台启动上游 next start（HTTP 仅回环）：lib.sh 的 spawn_group（与 start.sh 共用），
# 退出/中断时按进程组整体回收——只 kill 包装进程会留下 next-server 孙进程占着上游端口
echo "启动上游 next start（127.0.0.1:$UPSTREAM_PORT）..."
# 回收逻辑先于 spawn 注册：spawn 之后任何一步失败/中断（set -e 退出、Ctrl+C）都会
# 触发 EXIT trap——若 trap 注册太晚（spawn_group 的 3s 检测误报失败后脚本已退），
# 已拉起的 next start 会成为孤儿进程占住上游端口
UPSTREAM_PID_FILE="$RUN_DIR/dev-https-upstream.pid"
# 上游进程（本脚本拉起的 next start）的 PID：PID 文件在、进程存活、且命令行命中 lib.sh 的 WEB_PATTERN
# （含 next start 形态）才输出。keep=1：判不上也不删 PID 文件——上游若还活着却因特征不匹配被放过，
# 这个文件是事后找到它的唯一线索
upstream_pid() { service_pid "$UPSTREAM_PID_FILE" "$WEB_PATTERN" upstream 1; }
cleanup() {
  local pid
  # 真正执行 kill 的是这里，所以必须带命令行校验：PID 被系统复用给无关进程时，不看命令行的
  # alive_pid 会把它当成上游，整组误杀
  pid="$(upstream_pid)"
  if [[ -n "$pid" ]]; then
    kill_group "$pid" || true
    rm -f "$UPSTREAM_PID_FILE"
  elif [[ -z "$(alive_pid "$UPSTREAM_PID_FILE" 1)" ]]; then
    # 上游已经自己退出了（启动即崩）：upstream_pid 判不上、也不删文件，这里把陈旧的 PID 文件清掉。
    # 文件指向的进程还活着（只是命令行不像上游，疑似 PID 复用）时仍然留着——它是事后排查的线索
    rm -f "$UPSTREAM_PID_FILE"
  fi
}
trap cleanup EXIT
spawn_group "$UPSTREAM_PID_FILE" "$RUN_DIR/dev-https-upstream.log" \
  pnpm exec next start -H 127.0.0.1 -p "$UPSTREAM_PORT"

# 等上游就绪再启动代理：next start 刚拉起尚未监听时，手机第一波请求会全部 502。
# 上游进程启动后即退出（产物损坏、端口被占……）时立刻报失败并带出日志，不把 60 秒等满（lib.sh 的 wait_service）
echo "等待上游就绪（最长 60s）..."
rc=0
wait_service "$UPSTREAM" "$UPSTREAM_PID_FILE" 60 || rc=$?
if (( rc != 0 )); then
  if [[ "$rc" == "2" ]]; then
    echo "上游进程启动后即退出，最近日志：" >&2
  else
    echo "上游 60s 内未就绪，最近日志：" >&2
  fi
  tail -n 20 "$RUN_DIR/dev-https-upstream.log" >&2 || true
  exit 1
fi
# 端口应答只证明「有人应答」：spawn 之后端口若被抢占，应答的可能是占用者而上游已退出——以自身进程
# 存活为准（upstream_pid，与 EXIT trap 的回收同一判据）：PID 被系统复用给无关进程时，
# 不看命令行的 alive_pid 会把它当成上游还活着
if [[ -z "$(upstream_pid)" ]]; then
  echo "上游进程不在了，就绪探测应答的可能是占用 $UPSTREAM_PORT 的其他进程，最近日志：" >&2
  tail -n 20 "$RUN_DIR/dev-https-upstream.log" >&2 || true
  exit 1
fi

# 构建与上游就绪等待期间（可达分钟级）代理端口可能被占：反代真正监听前再探一次
require_proxy_port_free
echo ""
echo "手机访问: https://${LAN_IP}:${PORT}  （首次需安装 mkcert 根证书，见脚本头部说明）"
echo "按 Ctrl+C 停止（next start 与代理一并退出）"
# 前台运行 TLS 代理；其退出后由上方 EXIT trap 按进程组回收上游
node "$ROOT/scripts/https-proxy.mjs" "$PORT" "$UPSTREAM" "$CERT_DIR/dev.key" "$CERT_DIR/dev.crt"
