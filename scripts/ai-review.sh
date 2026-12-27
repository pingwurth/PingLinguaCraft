#!/usr/bin/env bash
# ai-review.sh —— AI 代码审查封装（基于 alibaba/open-code-review，命令 ocr）
#
# 作用：对代码变更做语义级 AI 审查——简洁性、架构设计、复用性、维护性、
#       可读性，以及项目自定义规范（.opencodereview/rule.json 按路径分层
#       定义了四工作区的纪律，AGENTS.md 作为审查背景喂入）。
#
# 拦截策略：severity 命中 BLOCK_SEVERITIES（默认 critical/high）→ 退出码 1
#           阻止提交；中低级别仅打印提醒。逃生口：SKIP_AI=1（留痕于
#           ~/.pinglc/reviews/skip.log，规则飞轮的回看触发点）或 git 层的
#           --no-verify（绕过整个 pre-commit 钩子，本脚本无从感知、不会留痕）。
#
# 自动归档：每次审查成功后，将完整 HTML 报告归档到 ~/.pinglc/reviews/
#           （命名：时间戳[-staged|-commit短哈希|-from分支].html），仅保留最近 ARCHIVE_KEEP 份；
#           归档失败不影响审查结论（非致命）。
#           --staged 的会话挂在一次性快照仓库名下，ocr session list 看不到它、ocr 也不清理它，
#           所以报告归档成功且会话完整时顺手删掉该会话；归档失败或会话不完整时保留
#
# 降级原则：AI 层是「增强」而非「硬依赖」——ocr 未安装、provider 未配置、
#           网络/模型故障、超时、结果解析失败，一律黄字提示后放行（退出码 0），
#           绝不因基础设施问题卡死提交流程；只有「确认的阻断级发现」才挡提交。
#
# 用法：
#   ./scripts/ai-review.sh                   # 审查工作区全部变更（staged+unstaged+untracked）
#   ./scripts/ai-review.sh --staged          # 只审查暂存区快照（pre-commit 场景：
#                                            #   未暂存的 WIP 不入审、审查内容与提交严格一致；
#                                            #   实现：HEAD 基线 + checkout-index 导出暂存内容
#                                            #   构造一次性快照仓库，ocr --repo 指向它）
#   ./scripts/ai-review.sh --commit abc123   # 审查某个 commit
#   ./scripts/ai-review.sh --from main [--to <ref>]
#                                            # 里程碑复审：整分支累计 diff（merge-base 模式）。
#                                            #   pre-commit/单 commit 只看得到单次增量，跨 commit
#                                            #   的涟漪（第 1 个 commit 改契约、第 8 个忘了跟）
#                                            #   只有这一层能覆盖；收尾时建议配 OCR_EFFORT=high
#   SKIP_AI=1 ./scripts/ai-review.sh         # 跳过
#
# 退出码（pre-commit 据此区分「代码有问题」与「工具出问题」）：
#   0 = 通过（含降级放行：ocr 缺失/超时/未配置 provider 等）
#   1 = 存在阻断级发现（critical/high）—— 应阻止提交
#   2 = 工具侧前提不满足（参数误用、仓库无 HEAD 基线等）—— 调用方应降级放行
#
# 环境变量（均可选）：
#   OCR_EFFORT=high         审查深度 low|medium|high（默认 medium）
#   OCR_TIMEOUT_MIN=20      任务预算分钟（默认 10；--from 模式未显式指定时自动放宽到 20，
#                           防整分支 diff 在预算内跑不完 → 降级放行形同虚设）
#   OCR_BACKGROUND="..."    本次变更意图（一句话需求）。ocr 的 --background-file 优先于
#                           --background，故设此变量时与 AGENTS.md 合成「意图在前 + 项目
#                           约定在后」的临时背景一次喂入——大变更给一句，agent 知道在加
#                           功能就不会把临时简化当缺陷，误报更少
#   OCR_ARCHIVE_DIR / OCR_ARCHIVE_KEEP    归档目录 / 保留份数
#   OCR_SESSIONS_DIR=…      ocr 的会话存储目录（默认 ~/.opencodereview/sessions）。--staged 审查归档后会删掉
#                           该次会话并收掉它留下的空目录，靠这个目录去找；ocr 换了数据目录时用它指路
#
# 前置（一次性）：
#   npm install -g @alibaba-group/open-code-review   # 安装 ocr（本机已装）
#   ocr config provider && ocr config model          # 交互配置云端 provider（key 存本机，不入仓库）
#   依赖 python3（结果解析/归档）；timeout 为 GNU 专属，macOS 需 brew coreutils（gtimeout），缺失时自动降级为不设墙钟
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# ---- 可配置项 ----
BLOCK_SEVERITIES="critical high"   # 命中即阻断的严重级别（ocr 枚举：critical/high/medium/low）
EFFORT="${OCR_EFFORT:-medium}"     # 审查深度：low | medium | high（可用环境变量覆盖）
TIMEOUT_MIN="${OCR_TIMEOUT_MIN:-10}"  # ocr 并发任务预算（分钟，可用 OCR_TIMEOUT_MIN 覆盖）
# WALL_CLOCK 延后到参数解析之后再算：--from 里程碑模式会按模式放宽 TIMEOUT_MIN（见参数解析处）
ARCHIVE_DIR="${OCR_ARCHIVE_DIR:-$HOME/.pinglc/reviews}"  # HTML 报告归档目录（遵循「一切用户数据在 ~/.pinglc/」约定）
ARCHIVE_KEEP="${OCR_ARCHIVE_KEEP:-50}"  # 归档保留份数，超出删最旧
# 「会话已完整结束」的状态值：渲染段据它判断结果可不可信，--staged 的会话清理据它判断能不能删——
# 两处共用这一份，免得各写一份后口径漂移（状态为空视为可信，与渲染段一直以来的口径一致）
OK_STATUSES="complete completed"
# ocr 的会话存储目录（ocr 帮助文档写明的固定位置，可按上面的环境变量覆盖）：
# --staged 清理会话时，用它找该会话留下的空目录。目录里找不到只会提示、不会误删别的东西
SESSIONS_DIR="${OCR_SESSIONS_DIR:-$HOME/.opencodereview/sessions}"
# 去掉结尾的斜杠：下面的护栏靠「SESSIONS_DIR != /」拦住填成根目录的配置，写成 // 的话不去斜杠就拦不住，
# find 会扫全盘。存储根目录不会被 rmdir 是另一回事：会话文件限定在它下面一层找（见下）
while [[ "$SESSIONS_DIR" != / && "$SESSIONS_DIR" == */ ]]; do SESSIONS_DIR="${SESSIONS_DIR%/}"; done
# 钩子环境变量剥离清单（单一来源）：pre-commit 会导出 GIT_DIR / GIT_INDEX_FILE / GIT_WORK_TREE，
# 它们优先级高于 git -C，ocr 又会校验「能否复现当前 Git 视图」——凡调快照仓库的 git 与
# ocr 本体一律套这层包装；对用户仓库的调用（archive / checkout-index / diff）不套
clean_git_env=(env -u GIT_DIR -u GIT_INDEX_FILE -u GIT_WORK_TREE -u GIT_COMMON_DIR -u GIT_PREFIX)

# ---- 状态输出 ----
info() { printf '\033[1;34m[AI审]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[AI审]\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m[AI审]\033[0m %s\n' "$*" >&2; }

# ---- 逃生口 ----
if [[ "${SKIP_AI:-0}" == "1" || "${SKIP_GATES:-0}" == "1" ]]; then
  warn "SKIP_AI/SKIP_GATES=1，跳过 AI 代码审查"
  # 规则飞轮触发点：强过不留痕则事后无从回看——追加一行到归档目录旁的 skip.log，
  # 里程碑收尾翻此文件与归档报告，评估是否有该沉淀进 rule.json 的教训（见 CLAUDE.md 规则飞轮）；
  # 与 HTML 归档同纪律做长度封顶（仅留最近 200 条），避免常年积累把回看文件养成垃圾山
  if mkdir -p "$ARCHIVE_DIR" 2>/dev/null; then
    printf '%s HEAD=%s 跳过 AI 审查（若为强过阻断级发现，事后回看并评估沉淀规则）\n' \
      "$(date '+%Y-%m-%d %H:%M:%S')" "$(git rev-parse --short HEAD 2>/dev/null || echo '?')" \
      >>"$ARCHIVE_DIR/skip.log" 2>/dev/null || true
    tail -n 200 "$ARCHIVE_DIR/skip.log" >"$ARCHIVE_DIR/skip.log.tmp" 2>/dev/null \
      && mv -f "$ARCHIVE_DIR/skip.log.tmp" "$ARCHIVE_DIR/skip.log" || rm -f "$ARCHIVE_DIR/skip.log.tmp"
  fi
  exit 0
fi

# 参数校验放在逃生口之后（此前在前：环境里残留非法 OCR_TIMEOUT_MIN 时，SKIP_AI=1
# 也会 exit 2 而不是跳过，违背逃生口语义）：非正整数会让后续算术展开
# $((TIMEOUT_MIN * 60 + 120)) 直接报错，在 set -e 下整个审查（进而整个提交）
# 被莫名中止；这是工具侧配置错误，退出码用 2（调用方降级放行而非误报阻断级发现）
if [[ ! "$TIMEOUT_MIN" =~ ^[1-9][0-9]*$ ]]; then
  fail "OCR_TIMEOUT_MIN 须为正整数分钟数（当前值：$TIMEOUT_MIN）"
  exit 2
fi

# ---- 依赖检查：无 ocr 则降级放行 ----
if ! command -v ocr >/dev/null 2>&1; then
  warn "未安装 ocr（@alibaba-group/open-code-review），跳过 AI 审查"
  warn "安装：npm install -g @alibaba-group/open-code-review && ocr config provider"
  exit 0
fi
if ! command -v python3 >/dev/null 2>&1; then
  warn "未安装 python3（结果解析/归档依赖），跳过 AI 审查"
  exit 0
fi

# ---- 临时文件：ocr 的 JSON 输出 + 渲染结果（模板不带后缀——BSD mktemp 要求 X 结尾）----
# 先于参数解析注册清理：--staged 的快照仓库目录、合成的背景文件创建后任何一步退出都不留 /tmp 残骸。
# mktemp 失败（/tmp 满等）显式走 exit 2：裸 set -e 中止的退出码是 1，会被 pre-commit
# 误报成「存在阻断级发现」卡死提交，违背「AI 层故障绝不卡死提交」约定
json_file="$(mktemp /tmp/pinglc-ai-review.XXXXXX)" || { fail "临时文件创建失败（/tmp 可写？）"; exit 2; }
render_file="$(mktemp /tmp/pinglc-ai-render.XXXXXX)" || { fail "临时文件创建失败（/tmp 可写？）"; exit 2; }
snap_dir=""      # --staged 模式的临时快照仓库目录（构造后由 EXIT trap 一并清理）
bg_file=""       # OCR_BACKGROUND 注入时合成的临时背景文件（同上）
trap 'rm -f "$json_file" "$render_file" ${bg_file:+"$bg_file"}; if [[ -n "${snap_dir:-}" ]]; then rm -rf "$snap_dir"; fi' EXIT

# ---- 构造「暂存区快照」一次性 git 仓库（--staged 模式）----
# 为什么需要：ocr 的 workspace 模式只能审「staged+unstaged+untracked」整个工作区，
# 提交场景下未暂存的 WIP 也会入审——内容与本次提交不一致，WIP 问题会误阻断提交。
# 做法：HEAD 树展开为一次性仓库并提交为基线；再用 checkout-index 把暂存内容覆盖
# 上去、删掉暂存删除的文件，全部 add 进 index——该仓库相对基线的「workspace 变更」
# 恰为「暂存区 vs HEAD」，ocr 审它即审本次将提交的内容。全程只读用户仓库。
# 每步显式 || return 1：本函数在 if 条件上下文中被调用，函数体内 errexit 被抑制，
# 中途失败若不显式传播会继续执行后续步骤、以最后一步的成功掩盖半成品快照。
# add 用 -f：快照仓库继承了 HEAD 的 .gitignore，被 git add -f 强加进暂存的文件
# 若被忽略规则跳过，快照 diff 会丢失这部分内容、背离「审查内容与提交严格一致」。
build_staged_snapshot() { # $1=快照目录
  local snap="$1"
  # 钩子环境会导出 GIT_DIR / GIT_INDEX_FILE / GIT_WORK_TREE（git commit -a、
  # worktree 调用时），它们优先级高于 -C——不剥离的话快照仓库操作会落回用户
  # 仓库、污染正在进行的提交所用的临时 index。仅快照仓库侧的调用走该包装；
  # 下方对用户仓库的调用（archive / checkout-index / diff）必须保留原环境
  local -a snap_git=("${clean_git_env[@]}" git)
  # 1) HEAD 树展开为基线（内容取自 git 对象库，不经 shell 展开，路径安全）
  git archive HEAD | tar -x -C "$snap" || return 1
  # 2) 快照目录成为一次性仓库，基线先行提交（跳过钩子/签名，匿名作者）
  "${snap_git[@]}" -C "$snap" init -q -b main || return 1
  "${snap_git[@]}" -C "$snap" add -A -f || return 1
  "${snap_git[@]}" -C "$snap" -c user.name=ai-review -c user.email=ai-review@localhost \
    commit -q --no-gpg-sign --no-verify -m "baseline(HEAD)" || return 1
  # 3) 暂存内容覆盖快照（checkout-index 导出 index 内容，即暂存版本；-f 覆盖基线文件）
  git checkout-index --prefix="$snap/" -a -f || return 1
  # 4) 暂存为「删除」的文件从快照移除（--no-renames 让重命名表现为 D+A，旧路径得以清理）
  git diff --cached --name-only --diff-filter=D --no-renames -z |
    while IFS= read -r -d '' f; do rm -f -- "$snap/$f"; done || return 1
  # 5) 暂存内容全部入 index：该仓库 workspace 变更 == 暂存区 vs HEAD
  "${snap_git[@]}" -C "$snap" add -A -f || return 1
}

# ---- 参数 → ocr review 目标（默认 workspace 模式：staged+unstaged+untracked）----
# 三种定向模式互斥：--commit 审单个提交 / --staged 审暂存快照 / --from [--to] 审整分支
usage() { echo "用法: $0 [--staged | --commit <hash> | --from <ref> [--to <ref>]]" >&2; }
# 定向模式互斥预检：--staged 分支会在解析中途执行并可能提前退出，必须先保证参数组合合法
mode_cnt=0
for a in "$@"; do
  case "$a" in --staged|--commit|--from) mode_cnt=$((mode_cnt + 1)) ;; esac
done
if (( mode_cnt > 1 )); then
  echo "--staged/--commit/--from 互斥，只能选一个" >&2
  usage
  exit 2
fi
target=()         # 追加到 ocr review 的目标参数（--commit / --repo / --from / --to）
archive_tag=""    # 归档文件名后缀（--staged / --commit / --from 模式）
export_repo=()    # 归档导出时定位会话的仓库参数：ocr 按仓库目录分目录存会话，--staged 的会话挂在快照仓库名下
scope_desc="工作区变更（staged+unstaged+untracked）"  # 启动日志里的审查范围描述
from_ref=""       # --from 的源 ref（--to 展示用）
to_ref=""         # --to 的目标 ref（重复出现即参数误用）
mode=workspace
while [[ $# -gt 0 ]]; do
  case "$1" in
    --commit)
      [[ "$mode" == "workspace" && -n "${2:-}" ]] || { usage; exit 2; }
      target+=(--commit "$2")
      archive_tag="-commit-${2:0:7}"
      scope_desc="commit ${2:0:7}"
      mode=commit
      shift 2
      ;;
    --from)
      [[ "$mode" == "workspace" && -n "${2:-}" ]] || { usage; exit 2; }
      target+=(--from "$2")
      archive_tag="-from-${2//\//-}"   # ref 可能含 /（如 origin/main），归档文件名转义
      from_ref="$2"
      scope_desc="分支 diff（${2}..HEAD）"
      mode=from
      shift 2
      ;;
    --to)
      [[ "$mode" == "from" && -n "${2:-}" && -z "${to_ref:-}" ]] || { usage; exit 2; }
      to_ref="$2"
      target+=(--to "$2")
      # 目标 ref 也进归档名（ref 含 / 转义），多次 --to 在上方守卫拦截——
      # 重复 --to 会把参数错误留给 ocr，落入「执行失败/超时」降级放行，审查形同虚设
      archive_tag="${archive_tag}-to-${2//\//-}"
      scope_desc="分支 diff（${from_ref}..${2}）"
      shift 2
      ;;
    --staged)
      [[ "$mode" == "workspace" ]] || { usage; exit 2; }
      # --quiet：仅以退出码表达「暂存区有无差异」
      if git diff --cached --quiet; then
        warn "暂存区无变更，跳过 AI 审查"
        exit 0
      fi
      if ! git rev-parse --verify -q HEAD >/dev/null; then
        fail "仓库尚无任何提交，--staged 模式不可用（无 HEAD 基线）"
        exit 2
      fi
      # mktemp/构造失败（/tmp 满、git 过老不认 init -b 等）属工具侧故障，退出码 2：
      # pre-commit 据此降级放行。不降级为整工作区审查——那会让未暂存 WIP 的发现
      # 阻断一次与它无关的提交，恰是 --staged 要解决的问题换个形态复活
      snap_dir="$(mktemp -d /tmp/pinglc-ai-staged.XXXXXX)" || { fail "快照目录创建失败（/tmp 可写？）"; exit 2; }
      if ! build_staged_snapshot "$snap_dir"; then
        rm -rf "$snap_dir"; snap_dir=""
        fail "暂存快照构造失败（git ≥2.28？/tmp 可写？），本次降级放行"
        exit 2
      fi
      info "--staged 模式：已构造暂存快照仓库 $snap_dir（未暂存的 WIP 不入审）"
      target=(--repo "$snap_dir")
      # 会话存在快照仓库名下：归档导出得指同一个仓库目录，按当前目录找会报 no such file——
      # 此前 --staged 的报告因此每次都「归档失败」，回看目录里从没有过暂存区审查的报告
      export_repo=(--repo "$snap_dir")
      archive_tag="-staged"
      scope_desc="暂存区快照（vs HEAD）"
      mode=staged
      shift 1
      ;;
    *)
      usage
      exit 2
      ;;
  esac
done

# 里程碑整分支 diff 远大于单提交/工作区：预算不放宽会「预算内跑不完 → 状态不 complete →
# 降级放行」，复审形同虚设；仅在用户未显式指定 OCR_TIMEOUT_MIN 时自动放宽
if [[ "$mode" == "from" && -z "${OCR_TIMEOUT_MIN:-}" ]]; then
  TIMEOUT_MIN=20
fi
# 整体墙钟上限（秒）：任务预算 + 2min 余量，保证 ocr 自身预算先到期并正常落盘结果，而非被外层截杀
WALL_CLOCK=$((TIMEOUT_MIN * 60 + 120))

# ---- 墙钟包装：timeout 是 GNU 专属，macOS 为 gtimeout（brew coreutils），都没有则不设限 ----
REVIEW_TO=()   # 审查命令的墙钟包装
EXPORT_TO=()   # 归档导出、删除暂存区会话的短墙钟包装
if command -v timeout >/dev/null 2>&1; then
  REVIEW_TO=(timeout "$WALL_CLOCK")
  EXPORT_TO=(timeout 60)
elif command -v gtimeout >/dev/null 2>&1; then
  REVIEW_TO=(gtimeout "$WALL_CLOCK")
  EXPORT_TO=(gtimeout 60)
else
  warn "无 timeout/gtimeout，本次不设墙钟上限（信任 ocr 自身 --timeout 预算）"
fi

# ---- 审查背景：默认 AGENTS.md 全项目约定；设 OCR_BACKGROUND 时注入「本次变更意图」----
# ocr 中 --background-file 优先于 --background（同给则后者被忽略），故意图存在时合成
# 「意图在前 + AGENTS.md 在后」的临时文件一次喂入：变更意图精准引导 + 项目约定不丢
bg_args=()
if [[ -n "${OCR_BACKGROUND:-}" ]]; then
  bg_file="$(mktemp /tmp/pinglc-ai-bg.XXXXXX)" || { fail "临时背景文件创建失败（/tmp 可写？）"; exit 2; }
  {
    printf '## 本次变更意图\n\n%s\n' "$OCR_BACKGROUND"
    if [[ -f AGENTS.md ]]; then
      printf '\n---\n\n'
      cat AGENTS.md
    fi
  } >"$bg_file"
  bg_args=(--background-file "$bg_file")
  info "审查背景：变更意图已注入（与 AGENTS.md 合成）"
elif [[ -f AGENTS.md ]]; then
  bg_args=(--background-file AGENTS.md)
fi

# ---- 执行审查：JSON 落盘，进度走 stderr ----
# 说明：规则与排除项由 .opencodereview/rule.json 自动加载（ocr 项目级约定），
#       审查背景见上方 bg_args（AGENTS.md，或与 OCR_BACKGROUND 合成），--audience agent 减少进度噪音。
info "启动 ocr 审查（范围：$scope_desc；effort=$EFFORT，预算 ${TIMEOUT_MIN}min）——审查维度：简洁性/架构/复用/维护/可读性 + 项目规范..."
# 调 ocr 本体必须剥掉钩子导出的 GIT_* 变量（clean_git_env，单一来源）：
# ocr 新版在 workspace 模式会校验「能否复现当前 Git 视图」，见到这些变量即拒绝
# （cannot reproduce the active Git view）——不剥的话 pre-commit 的 --staged 模式恒失败并降级放行
if ! ${REVIEW_TO[@]+"${REVIEW_TO[@]}"} "${clean_git_env[@]}" ocr review \
    --audience agent \
    --format json \
    ${bg_args[@]+"${bg_args[@]}"} \
    --effort "$EFFORT" \
    --timeout "$TIMEOUT_MIN" \
    --output "$json_file" \
    ${target[@]+"${target[@]}"} >&2; then
  warn "ocr 执行失败/超时（provider 未配置或网络问题？），本次放行"
  warn "排查：ocr llm test    配置：ocr config provider"
  warn "═══ 注意：本次变更未经 AI 审查（模式：${mode:-workspace}），请按对应模式手动补跑 ./scripts/ai-review.sh ═══"
  exit 0
fi

# ---- 归档文件是否以 </html> 收尾（尾部空白不算）：只看末尾 64 字节 ----
# 正文里出现过 </html> 不算数（被审内容本身就可能带着它）。不用 `tail | grep -q`（grep 命中即退出会让
# tail 吃到 SIGPIPE，pipefail 下整条管道被判失败），也不用 sed 去尾部空白（窗口可能切在多字节字符中间，
# BSD sed 遇到半截字符会直接报错，完整的报告就被误判成归档失败）——只用 bash 自己的字符串处理
ends_with_html_tag() { # $1=文件路径；以 </html> 收尾返回 0
  local tail64
  tail64="$(tail -c 64 "$1" 2>/dev/null)" || return 1
  while [[ "$tail64" == *[[:space:]] ]]; do tail64="${tail64%?}"; done
  [[ "$tail64" == *'</html>' ]]
}

# ---- 自动归档：从结果信封取 session_id 与会话状态，导出自包含 HTML 报告 ----
# 非致命环节：目录创建/导出任何失败只提示不改变审查结论（set -e 下须显式容错）
# 会话状态一并取出：--staged 的会话只有在「完整结束」时才会在归档后删除（见下）。
# 两项用「|」分隔再 read：按空白切的话，信封里没有 session_id 时会把状态值错当成 id
# （空白分隔符开头会被吃掉，制表符也一样，所以用非空白字符）。状态不是字符串时只该影响「删不删
# 会话」，不能连累取 session_id（str() 兜住）——否则报告都归不了档
archive_path=""
session_id="" session_status="" session_removed=""
if IFS='|' read -r session_id session_status _ <<<"$(python3 -c 'import json,sys; d = json.load(open(sys.argv[1], encoding="utf-8")); print(d.get("session_id") or "", str(d.get("status") or "").lower(), sep="|")' "$json_file" 2>/dev/null)" \
   && [[ -n "$session_id" ]]; then
  # 手动导出的命令（归档没成时打给用户，可直接复制执行）。ocr 的导出默认写到标准输出，所以指定 -o 落成文件，
  # 免得几百 KB 的 HTML 刷满终端；放 /tmp，不弄脏仓库。
  # --staged 的会话挂在快照仓库名下，而快照目录随脚本退出被删：ocr 只要求该路径存在，
  # 所以先把它建回来（空目录即可）再导出、导完收掉；不带 --repo 按当前目录找，永远找不到
  if [[ "$mode" == "staged" ]]; then
    manual_export="mkdir -p '$snap_dir' && ocr session export --repo '$snap_dir' '$session_id' -o '/tmp/$session_id.html'; rmdir '$snap_dir'"
    # 这个会话的存储位置（ocr 按仓库路径转写目录名，不去猜它）：删完会话后好把它留下的目录收掉。
    # 只有 --staged 要删会话，别的模式不找。会话文件就在「存储目录 / 仓库目录 / <id>.jsonl」这一层：限定深度，
    # 存储目录也得确实是个目录才找——OCR_SESSIONS_DIR 填成 / 这类配置失误不至于扫全盘。
    # 会话 id 是 UUID，正常只有一个匹配；同名的不止一个时不猜是哪个。
    # sessions_unusable：存储目录不可用所以没找——那是这边的配置问题，不是 ocr 的存储布局变了，提示时得分开说
    session_files="" sessions_unusable=""
    if [[ -d "$SESSIONS_DIR" && "$SESSIONS_DIR" != / ]]; then
      session_files="$(find "$SESSIONS_DIR" -mindepth 2 -maxdepth 2 -type f -name "$session_id.jsonl" 2>/dev/null || true)"
    else
      sessions_unusable=1
    fi
    session_file="$session_files"
    [[ "$session_file" != *$'\n'* ]] || session_file=""
    # 删除这个会话的命令（会话留在那儿的时候给用户）。只按 id：实测可用，ocr 跨仓库查找会话。
    # ocr 只删会话文件、不删目录：找到会话文件时把收目录也带上，照着敲完不留空壳。
    # rmdir 的失败不出声（目录已经不在、或者非空）：否则重复敲一遍会冒出一条 rmdir 的报错，像是清理本身坏了
    manual_rm="ocr session rm --yes '$session_id'${session_file:+; rmdir '$(dirname "$session_file")' 2>/dev/null || true}"
    # 归档没成时会话也就不会清理（见下）：除了导出命令，把删除命令也一并给出，别让它在后台悄悄堆积
    kept="；审查会话已保留——要报告可手动导出：$manual_export；不需要了就删：$manual_rm"
  else
    manual_export="ocr session export '$session_id' -o '/tmp/$session_id.html'"
    manual_rm="" session_files="" session_file="" sessions_unusable=""
    kept="，可手动导出：$manual_export"
  fi
  if ! mkdir -p "$ARCHIVE_DIR" 2>/dev/null; then
    warn "归档目录不可创建（$ARCHIVE_DIR），跳过归档（不影响审查结论）$kept"
  else
    # 文件名带 PID 防同秒碰撞（批量提交时两次审查落在同一秒会互相截断）
    archive_path="$ARCHIVE_DIR/$(date +%Y%m%d-%H%M%S)-$$${archive_tag}.html"
    # 导出必须在快照目录还在时做（它由 EXIT trap 清理）：ocr 只要该路径存在就能定位会话。
    # 「导出退出 0、文件非空、且以 </html> 收尾」才算归档成功——退出码只说明进程正常结束，
    # 不保证写出了完整内容（会话随后可能被删，留一份半截报告就什么都没有了）
    if ${EXPORT_TO[@]+"${EXPORT_TO[@]}"} "${clean_git_env[@]}" ocr session export ${export_repo[@]+"${export_repo[@]}"} "$session_id" >"$archive_path" 2>/dev/null \
       && [[ -s "$archive_path" ]] && ends_with_html_tag "$archive_path"; then
      # 按修改时间保留最近 ARCHIVE_KEEP 份，删除更旧归档（|| true 防空目录 glob 失败触发 set -e）
      ls -1t "$ARCHIVE_DIR"/*.html 2>/dev/null | tail -n +"$((ARCHIVE_KEEP + 1))" | while read -r f; do rm -f "$f"; done || true
      # --staged 的会话挂在一次性快照仓库名下：ocr session list 看不到它，ocr 自己也不清理，
      # 每提交一次就在会话存储目录下多留一个目录（曾积到 121 个、1 GB）。
      # 走到这里报告已经完整归档；会话也是完整结束的才没有保留价值，这时才删。删不掉只提示，不影响审查结论。
      # 归档有效在上面判过，这里再写一次：删除的前提条件写全在删除的地方，不靠外层分支隐式保证
      if [[ "$mode" == "staged" && -s "$archive_path" ]] \
         && [[ -z "$session_status" || " $OK_STATUSES " == *" $session_status "* ]]; then
        # 与上面的导出同一写法：带 --repo 指向快照仓库（此刻它还在）
        if ${EXPORT_TO[@]+"${EXPORT_TO[@]}"} "${clean_git_env[@]}" ocr session rm --yes ${export_repo[@]+"${export_repo[@]}"} "$session_id" >/dev/null 2>&1; then
          session_removed=1
          if [[ -z "$session_file" ]]; then
            if [[ -n "$session_files" ]]; then
              warn "同名会话文件不止一个，不猜是哪个、目录未收：$(printf '%s' "$session_files" | tr '\n' ' ')"
            elif [[ -n "$sessions_unusable" ]]; then
              warn "会话存储目录不可用（$SESSIONS_DIR 不是目录，或就是 /），没定位本次审查的会话文件、没收它留下的空目录——OCR_SESSIONS_DIR 配置有误？"
            else
              # 删会话本身不靠这份定位，收空目录才靠它：找不到就明说，别让目录重新悄悄堆积
              warn "没找到本次审查的会话文件，它所在的空目录可能留在 $SESSIONS_DIR 下（ocr 的会话存储布局变了？）"
            fi
          fi
          # ocr 只删会话文件、不删目录：把它留下的空目录一并收掉。rmdir 对非空目录无效。
          # 目标只会是存储目录下面一层的仓库目录，不会是存储根目录本身：会话文件是上面限定深度找到的。
          # 收不掉就明说——否则目录重新悄悄堆积时，文末那行「审查会话已删除」反而像一切正常
          if [[ -n "$session_file" ]]; then
            rmdir "$(dirname "$session_file")" 2>/dev/null || true
            if [[ -d "$(dirname "$session_file")" ]]; then
              warn "会话文件已删，但目录 $(dirname "$session_file") 没能收掉（里面还有别的文件？），可能需要手动清理"
            fi
          fi
        else
          # 那时快照目录已随脚本退出被删，手动命令带 --repo 反而要求它存在——所以只按 id
          warn "审查会话 $session_id 未能删除（不影响审查结论），可手动清理：$manual_rm"
        fi
      elif [[ "$mode" == "staged" ]]; then
        # 会话没有完整结束（中断 / 部分完成）：留着排查、续跑——但得说出来，否则又是一个悄悄留下的目录。
        # 看完记得删，不然每次中断都会多留一个
        warn "审查会话没有完整结束（status=${session_status:-未知}），已保留${session_file:+在 $(dirname "$session_file")}，报告照常归档；排查完可删：$manual_rm"
      fi
    else
      rm -f "$archive_path"
      archive_path=""
      warn "HTML 报告归档失败（不影响审查结论）$kept"
    fi
  fi
fi

# 超长发现的完整内容去哪里看，随归档结果而定（交给下面的渲染段打印）：
# 归档了指向归档文件；没归档但确实有会话，指向上面的手动导出提示——提示打在发现列表之前，是「上面」不是「文末」
if [[ -n "$archive_path" ]]; then
  full_hint="完整内容见归档报告：$archive_path"
elif [[ -n "$session_id" ]]; then
  full_hint="本次报告未归档，完整内容按上面「可手动导出」提示里的命令导出后查看"
else
  full_hint="本次报告未归档"
fi

# ---- 解析结果（python3；退出码约定：0=放行 1=有阻断级发现 2=解析异常）----
# 临时关闭 set -e 以显式捕获 python 退出码
set +e
python3 - "$json_file" "$BLOCK_SEVERITIES" "$OK_STATUSES" "$full_hint" >"$render_file" <<'PYEOF'
import json
import sys

try:
    # 读取 ocr 的 JSON 信封：{status, summary{files_reviewed,comments,...}, comments:[...]}
    with open(sys.argv[1], encoding="utf-8") as f:
        data = json.load(f)
except Exception as exc:  # JSON 缺失/损坏 → 交由外层降级放行
    print(f"结果文件解析失败: {exc}", file=sys.stderr)
    sys.exit(2)

block = {s.strip().lower() for s in sys.argv[2].split() if s.strip()}
ok_statuses = {s.strip().lower() for s in sys.argv[3].split() if s.strip()}
sev_rank = {"critical": 0, "high": 1, "medium": 2, "low": 3}
sev_icon = {"critical": "🔴", "high": "🟠", "medium": "🟡", "low": "⚪"}
cat_zh = {
    "bug": "缺陷", "security": "安全", "performance": "性能",
    "maintainability": "可维护性", "test": "测试", "style": "风格",
    "documentation": "文档", "other": "其他",
}

comments = data.get("comments") or []
summary = data.get("summary") or {}
blocked = [c for c in comments if (c.get("severity") or "").lower() in block]

# 会话状态不在 OK_STATUSES 里（中断/失败/部分完成）→ 结果不可信：退出码 2 交由外层降级放行，
# 绝不把「审查没跑完」报告成「无阻断级发现」的绿灯。状态为空按可信处理；不是字符串时只当它认不出，
# 别让这一步自己崩掉（崩了会被当成「存在阻断级发现」）
status = str(data.get("status") or "").lower()
if status and status not in ok_statuses:
    print(f"—— 会话状态异常（status={status}），结果不完整，本次按「无法判定」放行")
    sys.exit(2)

# 按严重级别从高到低渲染每条发现：图标 [级别|分类] 位置 + 内容摘要
for c in sorted(comments, key=lambda c: sev_rank.get((c.get("severity") or "").lower(), 9)):
    sev = (c.get("severity") or "unknown").lower()
    cat = cat_zh.get(c.get("category") or "", c.get("category") or "未分类")
    path = c.get("path") or "?"
    start = c.get("start_line") or 0
    end = c.get("end_line") or start
    loc = f"{path}:{start}" if start and start == end else (
        f"{path}:{start}-{end}" if start else path)
    print(f"{sev_icon.get(sev, '⚪')} [{sev.upper()}|{cat}] {loc}")
    content = (c.get("content") or "").strip().replace("\n", "\n   ")
    print(f"   {content[:600]}")
    if len(content) > 600:
        # 第 4 个参数：完整内容去哪里看的一句话（上面按归档结果拼好的）
        print(f"   ……（{sys.argv[4]}）")

print(f"—— 共审查 {summary.get('files_reviewed', '?')} 个文件，"
      f"发现 {len(comments)} 条（阻断级 {len(blocked)}），"
      f"tokens {summary.get('total_tokens', '?')}，status={data.get('status', '?')}")

sys.exit(1 if blocked else 0)
PYEOF
parse_rc=$?
set -e

# ---- 按解析退出码分派 ----
case "$parse_rc" in
  0)
    cat "$render_file"
    [[ -n "$archive_path" ]] && info "报告已归档: $archive_path${session_removed:+（审查会话已删除）}"
    info "AI 审查通过：无阻断级发现（中低级提醒见上，可自行斟酌处理）"
    exit 0
    ;;
  1)
    cat "$render_file"
    [[ -n "$archive_path" ]] && info "报告已归档: $archive_path${session_removed:+（审查会话已删除）}"
    fail "存在阻断级发现（${BLOCK_SEVERITIES}），提交被阻止"
    fail "→ 修复后重新提交；或 git commit --no-verify / SKIP_AI=1 强行通过（慎用）"
    exit 1
    ;;
  *)
    warn "审查结果解析异常（rc=$parse_rc），无法判定，本次放行"
    exit 0
    ;;
esac
