/**
 * dev 服务路由预热：把 src/app 下全部路由各请求一次，让 Next dev 的按需编译在用户点击之前做完
 *
 * 为什么存在：Next dev 对每个路由（页面与 API）都是首次被请求时才编译，本项目单条 1~4 秒——
 * 首次点击页面要先等目标页编译（「点了不动」），页面挂载后调用的 API 又各自编译一次
 * （「装载中」数秒）。Turbopack dev 的编译产物在服务进程内持久保留，启动时预热一次即可。
 * webpack dev 不适用：其产物 60 秒无访问即被丢弃（on-demand-entry-handler 的
 * disposeInactiveEntries），预热守不住。
 *
 * 做法：只发 GET；动态段用占位 0——编译按路由模式而非具体 id，处理器随即以 400/404 拒绝，
 * 无副作用；只导出写方法的路由返回 405，同样会触发编译。任何响应都算「已编译」，失败只统计不中断。
 *
 * 用法：node apps/web/scripts/dev-warmup.mjs [--base <url>] [--list]
 *   --base  被预热的服务地址（默认 http://localhost:3000）
 *   --list  只打印路由清单，不发请求
 * 退出码：0 = 全部路由有响应；1 = 超时或有路由未响应（服务本身仍可用，未预热到的路由首访慢一次）
 */

import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** 页面 / 路由处理器文件：捕获组 1 为所在目录（根页面时不参与匹配） */
const ROUTE_FILE = /^(?:(.*)\/)?(?:page\.tsx|route\.ts)$/;
/** 路由组目录 (group)：只用于组织文件，不进入 URL */
const ROUTE_GROUP = /^\(.*\)$/;
/** 动态段 [id] / [...slug] / [[...slug]]（最外层 ] 可选；replaceAll 要求全局标志） */
const DYNAMIC_SEGMENT = /\[[^\]]*\]\]?/g;
/** 占位值：只为触发编译，处理器会以参数非法拒绝 */
const PLACEHOLDER = '0';

/** 脚本所在目录 → apps/web/src/app（不依赖调用方 cwd：start.sh 在任意目录调用） */
const APP_DIR = fileURLToPath(new URL('../src/app', import.meta.url));
/** 总时限：Turbopack 全量预热实测约 40 秒，留足余量且保证 start.sh 不会无限等待 */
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
 * 把 app 目录下的文件相对路径映射为路由 URL
 * @param {string[]} files 相对 app 目录的 POSIX 路径（如 'library/page.tsx'、'api/cues/[id]/route.ts'）
 * @returns {string[]} 路由列表（与入参同序）；非页面 / 路由文件不产生条目
 */
export function toRoutes(files) {
  return files.flatMap((file) => {
    const match = ROUTE_FILE.exec(file);
    if (!match) return [];
    const segments = (match[1] ?? '')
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
  return readdirSync(appDir, { recursive: true })
    .map(String)
    .filter((f) => ROUTE_FILE.test(f));
}

/**
 * 逐条请求路由直到全部完成或超出总时限
 * @param {string}   baseUrl     被预热的服务地址（不带尾斜杠）
 * @param {string[]} routes      路由列表（按传入顺序入队）
 * @param {number}   deadlineMs  总时限（毫秒，从调用时刻起算）
 * @param {number}   concurrency 并发数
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
      } catch (err) {
        results[i] = { route, status: null, error: err instanceof Error ? err.message : String(err) };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, routes.length) }, worker));
  return results;
}

/**
 * 命令行入口：解析参数 → 列路由 → 预热 → 打印摘要
 * @returns {Promise<number>} 退出码（0 全部有响应 / 1 未完成 / 2 参数误用）
 */
async function main() {
  const args = process.argv.slice(2);
  let baseUrl = 'http://localhost:3000';
  let listOnly = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--base' && args[i + 1] !== undefined) baseUrl = args[++i];
    else if (args[i] === '--list') listOnly = true;
    else {
      console.error(`未知参数：${args[i]}（用法见文件头注释）`);
      return 2;
    }
  }

  // 页面在前、路由处理器在后：页面的客户端 chunk 是「点击后才跳转」的主因，优先编完。
  // 处理器不一定在 /api/ 下（如 /artifacts/[id]），按文件名区分而不是按 URL 前缀
  const files = listRouteFiles(APP_DIR);
  const pages = toRoutes(files.filter((f) => /page\.tsx$/.test(f)));
  const apis = toRoutes(files.filter((f) => /route\.ts$/.test(f)));
  if (listOnly) {
    console.log([...pages, ...apis].join('\n'));
    return 0;
  }

  const started = Date.now();
  const results = await warm(baseUrl.replace(/\/$/, ''), [...pages, ...apis], DEADLINE_MS, CONCURRENCY);
  const missed = results.filter((r) => r.status === null);
  const non2xx = results.filter((r) => r.status !== null && r.status >= 300).length;
  for (const r of missed) console.error(`  ✗ ${r.route} — ${r.error}`);
  console.log(
    `预热 ${results.length} 条路由（页面 ${pages.length} / 路由处理器 ${apis.length}）：` +
      `${results.length - missed.length}/${results.length} 已响应，耗时 ${((Date.now() - started) / 1000).toFixed(1)}s` +
      (non2xx > 0 ? `；非 2xx ${non2xx} 条（占位参数 / 仅写方法路由的预期结果）` : '')
  );
  return missed.length === 0 ? 0 : 1;
}

// 直接以脚本方式运行才执行 main；被测试 import 时不产生副作用
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().then((code) => process.exit(code));
}
