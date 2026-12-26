/**
 * dev 服务路由预热：把 src/app 下的页面与路由处理器各请求一次，让 Next dev 的按需编译在用户点击之前做完
 *
 * 为什么存在：Next dev 对每个路由（页面与 API）都是首次被请求时才编译，本项目单条 1~4 秒——
 * 首次点击页面要先等目标页编译（「点了不动」），页面挂载后调用的 API 又各自编译一次
 * （「装载中」数秒）。Turbopack dev 的编译产物在服务进程内持久保留，启动时预热一次即可。
 * webpack dev 不适用：其产物 60 秒无访问即被丢弃（on-demand-entry-handler 的
 * disposeInactiveEntries），预热守不住。
 *
 * 硬约束——预热只触发编译，不产生业务副作用：
 * - 只发 GET；动态段用占位 0——编译按路由模式而非具体 id，处理器随即以 400/404 拒绝；
 *   只导出写方法的路由返回 405，同样会触发编译
 * - GET 自带业务副作用的处理器不预热（SIDE_EFFECT_ROUTES）：留给用户真正用到时再编译
 *
 * 结果口径：2xx / 400 / 404 / 405 算预热成功；引擎等上游不可达的 502 也算（处理器已经执行，
 * 即已编译，只是依赖的服务没起——单独计数提示，不算失败）；其余状态码或没拿到响应算失败
 * （逐条打印，退出码 1）——真 500 不能被「预期结果」掩盖。整轮全是 502 同样算失败：
 * 那说明在端口上答话的根本不是 dev 服务。
 *
 * 用法：node apps/web/scripts/dev-warmup.mjs [--base <url>] [--list]
 *   --base  被预热的服务地址（默认 http://localhost:3000）
 *   --list  只打印预热清单，不发请求
 * 退出码：0 = 清单内路由全部预热成功
 *         1 = 有路由失败、超出总时限、整轮全是 502，或没有可预热的路由（空跑不能算成功）
 *         2 = 参数误用
 */

import { readdirSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** App Router 约定的页面 / 路由处理器文件名 */
const PAGE_FILE = 'page.tsx';
const HANDLER_FILE = 'route.ts';
/** 路由组目录 (group)：只用于组织文件，不进入 URL */
const ROUTE_GROUP = /^\(.*\)$/;
/** 动态段 [id] / [...slug] / [[...slug]]（最外层 ] 可选；replaceAll 要求全局标志） */
const DYNAMIC_SEGMENT = /\[[^\]]*\]\]?/g;
/** 占位值：只为触发编译，处理器会以参数非法拒绝 */
const PLACEHOLDER = '0';
/**
 * 不预热的处理器：它们的 GET 是「惰性自愈」的触发点，会写库并可能重新拉起引擎任务——
 * /api/jobs* 调 recoverStaleJobs（把中断的 STT/TTS 等管线续跑），/api/favorites 与
 * /api/word-books/[id] 调 healStale*（悬空 pending 落 failed，同样可能触发续跑）。
 * 原设计是「有人轮询任务时才恢复」；预热若打这里，等于每次启动 dev 都在无人操作时恢复重任务。
 * 动态段随 PLACEHOLDER 派生：占位值一改这里跟着变，否则清单静默失配，预热又会打回这些处理器
 */
const SIDE_EFFECT_ROUTES = new Set([
  '/api/jobs',
  `/api/jobs/${PLACEHOLDER}`,
  '/api/favorites',
  `/api/word-books/${PLACEHOLDER}`,
]);

/** 预热时预期会被拒绝的状态码：占位参数（400/404）与仅写方法路由（405）——编译照常发生，无副作用 */
const isExpectedReject = (status) => status === 400 || status === 404 || status === 405;
/**
 * 引擎不可达（处理器已经执行，说明编译完成，只是引擎没起）：只起 web 不起引擎时
 * /api/engine/tts-voices 回 502（引擎代理的统一错误出口 engineErrorResponse 固定用 502）。
 * 不算预热失败，单独计数提示。只认 502——仓库里没有路由回 503，放宽的话，端口上答话的
 * 若不是本项目服务（残留进程 / 别的反代对一切回 503），预热会把真失败报成「全部成功」
 */
const isUpstreamDown = (status) => status === 502;
/** 视为预热成功：2xx、预期拒绝或上游不可达（决定退出码，进而决定 start.sh 是否打印预热失败告警） */
export const isWarmOk = (status) =>
  status !== null && ((status >= 200 && status < 300) || isExpectedReject(status) || isUpstreamDown(status));

/** 脚本所在目录 → apps/web/src/app（不依赖调用方 cwd：start.sh 在任意目录调用） */
const APP_DIR = fileURLToPath(new URL('../src/app', import.meta.url));
/** 总时限：Turbopack 全量预热实测 15~40 秒，留足余量且保证 start.sh 不会无限等待 */
const DEADLINE_MS = 240_000;
/** 并发数：Turbopack 的编译可并行，串行会把预热时长线性放大 */
const CONCURRENCY = 6;

/**
 * 单条路由的请求结果
 * @typedef {object} WarmResult
 * @property {string}  route   路由 URL
 * @property {number|null} status HTTP 状态码；null 表示没拿到响应（超时 / 连接失败 / 超出总时限）
 * @property {string}  [error] 没拿到响应时的原因
 */

/**
 * 取路径的文件名部分
 * @param {string} file POSIX 路径
 * @returns {string}
 */
const basename = (file) => file.slice(file.lastIndexOf('/') + 1);

/**
 * 是否为页面 / 路由处理器文件
 * @param {string} file 相对 app 目录的 POSIX 路径
 * @returns {boolean}
 */
const isRouteFile = (file) => basename(file) === PAGE_FILE || basename(file) === HANDLER_FILE;

/**
 * 把 app 目录下的文件相对路径映射为路由 URL
 * @param {string[]} files 相对 app 目录的 POSIX 路径（如 'library/page.tsx'、'api/cues/[id]/route.ts'）
 * @returns {string[]} 路由列表（与入参同序）；非页面 / 路由处理器文件不产生条目
 */
export function toRoutes(files) {
  return files.flatMap((file) => {
    if (!isRouteFile(file)) return [];
    const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '';
    const segments = dir
      .split('/')
      .filter((s) => s !== '' && !ROUTE_GROUP.test(s))
      .map((s) => s.replaceAll(DYNAMIC_SEGMENT, PLACEHOLDER));
    return [`/${segments.join('/')}`];
  });
}

/**
 * 列出 app 目录下全部页面 / 路由处理器文件
 * @param {string} appDir src/app 的绝对路径
 * @returns {string[]} 相对 app 目录的路径
 */
export function listRouteFiles(appDir) {
  return readdirSync(appDir, { recursive: true }).map(String).filter(isRouteFile);
}

/**
 * 把路由清单拆成「要预热」与「因 GET 带业务副作用而不预热」两组，组内保持入参顺序
 * @param {string[]} routes 路由列表
 * @returns {{ targets: string[], skipped: string[] }}
 */
export function splitBySideEffect(routes) {
  const targets = [];
  const skipped = [];
  for (const route of routes) (SIDE_EFFECT_ROUTES.has(route) ? skipped : targets).push(route);
  return { targets, skipped };
}

/**
 * 逐条请求路由直到全部完成或超出总时限
 * @param {string}   baseUrl     被预热的服务地址（不带尾斜杠）
 * @param {string[]} routes      路由列表（按传入顺序入队）
 * @param {number}   deadlineMs  总时限（毫秒，从调用时刻起算）
 * @param {number}   concurrency 并发数（下界为 1：0 个 worker 会让结果全是空洞却「零失败」）
 * @returns {Promise<WarmResult[]>} 每条路由的结果（与 routes 顺序一致）
 */
export async function warm(baseUrl, routes, deadlineMs, concurrency) {
  const deadline = Date.now() + deadlineMs;
  /** @type {WarmResult[]} */
  const results = new Array(routes.length);
  let next = 0;
  const worker = async () => {
    while (next < routes.length) {
      const i = next++;
      const route = routes[i];
      const msLeft = deadline - Date.now();
      if (msLeft <= 0) {
        results[i] = { route, status: null, error: '超出总时限' };
        continue;
      }
      try {
        const res = await fetch(baseUrl + route, { signal: AbortSignal.timeout(msLeft) });
        results[i] = { route, status: res.status };
        // 取消响应体才释放连接：不读的 body 会占着 socket 直到 GC，推迟进程自然退出。
        // 状态码已到手，释放失败（如超时后 body 流已出错）不影响预热结论——单独兜住
        await res.body?.cancel().catch(() => {});
      } catch (err) {
        results[i] = { route, status: null, error: err instanceof Error ? err.message : String(err) };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, routes.length)) }, worker));
  return results;
}

/**
 * 汇总预热结果，决定哪些算失败（进而决定退出码）
 * @param {WarmResult[]} results warm() 的返回值
 * @returns {{ failed: WarmResult[], expected: number, upstreamDown: WarmResult[] }}
 *   failed 算失败的路由；expected 占位参数 / 仅写方法的预期响应条数；upstreamDown 上游不可达（502）的路由
 */
export function summarize(results) {
  // 「全部 502」不算上游不可达而算失败：只起 web 不起引擎时只有个别引擎代理路由回 502；
  // 条条都 502 说明在端口上答话的根本不是 dev 服务（如指向了上游已挂的反代）——报成成功就是把真失败掩盖掉
  const allUpstreamDown = results.length > 0 && results.every((r) => isUpstreamDown(r.status));
  return {
    failed: results.filter((r) => allUpstreamDown || !isWarmOk(r.status)),
    expected: results.filter((r) => isExpectedReject(r.status)).length,
    upstreamDown: allUpstreamDown ? [] : results.filter((r) => isUpstreamDown(r.status)),
  };
}

/**
 * 命令行入口：解析参数 → 列路由 → 预热 → 打印摘要
 * @returns {Promise<number>} 退出码（0 清单内全部成功 / 1 有失败、超时或未发现任何路由 / 2 参数误用）
 */
async function main() {
  const args = process.argv.slice(2);
  let baseUrl = 'http://localhost:3000';
  let listOnly = false;
  for (let i = 0; i < args.length; i++) {
    // --base 的值缺失或又是选项时报「缺参数」而不是「未知参数」，且不把下一个选项吞成 URL
    if (args[i] === '--base' && args[i + 1] !== undefined && !args[i + 1].startsWith('-')) {
      baseUrl = args[++i];
    } else if (args[i] === '--base') {
      console.error('--base 需要一个 URL 参数（如 --base http://localhost:3000）');
      return 2;
    } else if (args[i] === '--list') {
      listOnly = true;
    } else {
      console.error(`未知参数：${args[i]}（用法见文件头注释）`);
      return 2;
    }
  }

  // 页面在前、路由处理器在后：页面的客户端 chunk 是「点击后才跳转」的主因，优先编完。
  // 处理器不一定在 /api/ 下（如 /artifacts/[id]），按文件名区分而不是按 URL 前缀
  const files = listRouteFiles(APP_DIR);
  const warmPages = splitBySideEffect(toRoutes(files.filter((f) => basename(f) === PAGE_FILE)));
  const warmHandlers = splitBySideEffect(toRoutes(files.filter((f) => basename(f) === HANDLER_FILE)));
  const targets = [...warmPages.targets, ...warmHandlers.targets];
  const skipped = [...warmPages.skipped, ...warmHandlers.skipped];
  // 一条都没有不能报成功（排障用的 --list 同样报错）。成因有两种，分开报，免得排障方向被带偏
  if (targets.length === 0) {
    console.error(
      skipped.length > 0
        ? `路由全部在不预热清单里（${skipped.join(' ')}），没有可预热的路由——请核对 SIDE_EFFECT_ROUTES`
        : `未发现任何可预热的路由（app 目录：${APP_DIR}）——请核对 page.tsx / route.ts 约定`
    );
    return 1;
  }
  if (listOnly) {
    for (const route of targets) console.log(route);
    return 0;
  }

  const started = Date.now();
  const results = await warm(baseUrl.replace(/\/$/, ''), targets, DEADLINE_MS, CONCURRENCY);
  const { failed, expected, upstreamDown } = summarize(results);
  // 502 只在「整轮全是 502」时才会进失败名单（见 summarize）
  if (failed.some((r) => isUpstreamDown(r.status))) {
    console.error('全部路由都回 502：在端口上答话的可能不是 dev 服务（如上游已挂的反代），按失败处理');
  }
  for (const r of failed) console.error(`  ✗ ${r.route} — ${r.status === null ? r.error : `HTTP ${r.status}`}`);
  console.log(
    `预热 ${results.length} 条路由（页面 ${warmPages.targets.length} / 路由处理器 ${warmHandlers.targets.length}）：` +
      `${results.length - failed.length}/${results.length} 成功，耗时 ${((Date.now() - started) / 1000).toFixed(1)}s` +
      (expected > 0 ? `；其中占位参数 / 仅写方法路由的预期响应 ${expected} 条` : '') +
      (upstreamDown.length > 0
        ? `；引擎等上游不可达 ${upstreamDown.length} 条（${upstreamDown.map((r) => r.route).join(' ')}；已编译，依赖的服务没起）`
        : '') +
      (skipped.length > 0 ? `；不预热 ${skipped.length} 条（GET 带业务副作用：${skipped.join(' ')}）` : '')
  );
  return failed.length === 0 ? 0 : 1;
}

/**
 * 是否以脚本方式直接运行（被测试 import 时为 false）
 * @returns {boolean}
 */
const isDirectRun = () => {
  // 按真实路径比较：仓库经符号链接访问时，argv[1] 与 import.meta.url 的路径形式可能不同，
  // 直接比会永远不等——main() 被静默跳过，进程却以 0 退出
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    // 取不到真实路径时退回字面路径比较（多数调用形式下两者本就相等）：按「否」处理会让 main() 不跑
    // 而进程仍以 0 退出；确实是被 import（没有入口脚本）时才返回 false
    return process.argv[1] === fileURLToPath(import.meta.url);
  }
};

// 直接以脚本方式运行才执行 main；被测试 import 时不产生副作用。
// 用 exitCode 而非 exit()：后者会立即强退，stdout 接管道/文件时尚未刷出的摘要会整行丢失
if (isDirectRun()) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(err);
      process.exitCode = 1;
    }
  );
}
