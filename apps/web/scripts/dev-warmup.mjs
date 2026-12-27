/**
 * dev 服务路由预热：把 src/app 下的页面与路由处理器各请求一次，让 Next dev 的按需编译在用户点击之前做完
 *
 * 为什么存在：Next dev 对每个路由（页面与 API）都是首次被请求时才编译，本项目单条 1~4 秒——
 * 首次点击页面要先等目标页编译（「点了不动」），页面挂载后调用的 API 又各自编译一次
 * （「装载中」数秒）。Turbopack dev 的编译产物在服务进程内持久保留，启动时预热一次即可。
 * webpack dev 不适用：其产物 60 秒无访问即被丢弃（on-demand-entry-handler 的
 * disposeInactiveEntries），预热守不住。
 *
 * 硬约束——预热只触发编译，不执行任何处理函数：路由模块在方法分发之前就已加载（编译随之发生），
 * 所以请求本身不必命中业务方法。
 * - 页面：GET（要的就是服务端渲染出的页面入口）
 * - 处理器：一律 OPTIONS。Next 只在路由自己导出了 OPTIONS 时才把它派发给用户代码，否则自动应答
 *   204 + Allow 头；本仓库的处理器都不导出 OPTIONS（单测扫源码守门）。业务方法一个都不碰，
 *   带「惰性自愈 / 续跑任务」副作用的 GET（/api/jobs、/api/favorites、/api/word-books/[id] 等）
 *   因此照样能预热，且不会在无人操作时触发写库
 * 动态段用占位 0：编译按路由模式而非具体 id。
 *
 * 结果口径：页面 2xx / 3xx、处理器 204 算预热成功；其余状态码或没拿到响应算失败
 * （逐条打印，退出码 1）——真 500 不能被「预期结果」掩盖。
 *
 * 用法：node apps/web/scripts/dev-warmup.mjs [--base <url>] [--list]
 *   --base  被预热的服务地址（默认 http://localhost:3000）
 *   --list  只打印预热清单，不发请求
 * 退出码：0 = 清单内路由全部预热成功
 *         1 = 有路由失败、超出总时限，或一条路由都没发现（空跑不能算成功）
 *         2 = 参数误用
 */

import { readdirSync, realpathSync } from 'node:fs';
import { sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * App Router 约定的页面 / 路由处理器文件名。
 * 仓库全用 TypeScript，只认这两种扩展名：有人加了 page.js / route.jsx 时那条路由不会被预热（首访慢一次，摘要仍是全部成功）
 */
const PAGE_FILE = 'page.tsx';
const HANDLER_FILE = 'route.ts';
/** 路由组目录 (group)：只用于组织文件，不进入 URL */
const ROUTE_GROUP = /^\(.*\)$/;
/**
 * 不产生可寻址路由的目录：私有目录 _folder（只用于组织文件）与并行路由目录 @slot（由布局渲染进插槽）。
 * 它们下面的 page.tsx / route.ts 请求不到，当成路由去预热只会拿到 404、被记成失败
 */
const NON_ADDRESSABLE = /^[_@]/;
/** 动态段 [id] / [...slug] / [[...slug]]（最外层 ] 可选；replaceAll 要求全局标志） */
const DYNAMIC_SEGMENT = /\[[^\]]*\]\]?/g;
/** 占位值：只为匹配到路由模式，处理器不会被调用 */
const PLACEHOLDER = '0';

/** 视为预热成功：页面 2xx / 3xx（已渲染或应答了重定向，入口都已求值），处理器 204（Next 自动应答的 OPTIONS） */
export const isWarmOk = (method, status) =>
  status !== null && (method === 'GET' ? status >= 200 && status < 400 : status === 204);

/** 脚本所在目录 → apps/web/src/app（不依赖调用方 cwd：start.sh 在任意目录调用） */
const APP_DIR = fileURLToPath(new URL('../src/app', import.meta.url));
/** 总时限：Turbopack 全量预热实测 15~40 秒，留足余量且保证 start.sh 不会无限等待 */
const DEADLINE_MS = 240_000;
/** 并发数：Turbopack 的编译可并行，串行会把预热时长线性放大 */
const CONCURRENCY = 6;

/**
 * 一条预热请求的目标
 * @typedef {object} WarmTarget
 * @property {string} route  路由 URL
 * @property {'GET'|'OPTIONS'} method
 */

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
 * 把 app 目录下的文件相对路径映射为预热目标（路由 URL + 请求方法）
 * @param {string[]} files 相对 app 目录的 POSIX 路径（如 'library/page.tsx'、'api/cues/[id]/route.ts'）
 * @returns {WarmTarget[]} 预热目标（与入参同序）；非页面 / 路由处理器文件、以及私有目录与并行路由目录下的文件不产生条目
 */
export function toRoutes(files) {
  return files.flatMap((file) => {
    if (!isRouteFile(file)) return [];
    const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '';
    if (dir.split('/').some((s) => NON_ADDRESSABLE.test(s))) return [];
    const segments = dir
      .split('/')
      .filter((s) => s !== '' && !ROUTE_GROUP.test(s))
      .map((s) => s.replaceAll(DYNAMIC_SEGMENT, PLACEHOLDER));
    // 处理器不一定在 /api/ 下（如 /artifacts/[id]），按文件名区分而不是按 URL 前缀
    return [{ route: `/${segments.join('/')}`, method: basename(file) === PAGE_FILE ? 'GET' : 'OPTIONS' }];
  });
}

/**
 * 列出 app 目录下全部页面 / 路由处理器文件
 * @param {string} appDir src/app 的绝对路径
 * @returns {string[]} 相对 app 目录的路径
 */
export function listRouteFiles(appDir) {
  // readdir 拼出的路径带平台分隔符（Windows 是反斜杠）：后面的 basename / toRoutes 都按 / 切分，先归一
  return readdirSync(appDir, { recursive: true })
    .map((file) => String(file).split(sep).join('/'))
    .filter(isRouteFile);
}

/**
 * 预热目标的顺序：页面在前、路由处理器在后（sort 是稳定排序，组内保持文件顺序）
 * @param {WarmTarget} a
 * @param {WarmTarget} b
 * @returns {number}
 */
const pageFirst = (a, b) => {
  if (a.method === b.method) return 0;
  return a.method === 'GET' ? -1 : 1;
};

/**
 * 逐条请求路由直到全部完成或超出总时限
 * @param {string}       baseUrl     被预热的服务地址（不带尾斜杠）
 * @param {WarmTarget[]} targets     预热目标（按传入顺序入队）
 * @param {number}       deadlineMs  总时限（毫秒，从调用时刻起算）
 * @param {number}       concurrency 并发数（下界为 1：0 个 worker 会让结果全是空洞却「零失败」）
 * @returns {Promise<WarmResult[]>} 每条路由的结果（与 targets 顺序一致）
 */
export async function warm(baseUrl, targets, deadlineMs, concurrency) {
  const deadline = Date.now() + deadlineMs;
  /** @type {WarmResult[]} */
  const results = new Array(targets.length);
  let next = 0;
  const worker = async () => {
    while (next < targets.length) {
      const i = next++;
      const { route, method } = targets[i];
      const msLeft = deadline - Date.now();
      if (msLeft <= 0) {
        results[i] = { route, status: null, error: '超出总时限' };
        continue;
      }
      try {
        // 不跟随重定向：页面只要应答了（哪怕 3xx）入口就已求值，去追目标只会把别处的问题算到这条路由头上
        const res = await fetch(baseUrl + route, { method, redirect: 'manual', signal: AbortSignal.timeout(msLeft) });
        // 取消响应体才释放连接：不读的 body 会占着 socket 直到 GC，推迟进程自然退出。
        // 状态码已到手，释放失败（超时后 body 流已出错，甚至同步抛错）不影响预热结论——单独兜住，
        // 不能落进下面那个 catch 把已拿到的状态码覆盖成「没响应」
        try {
          await res.body?.cancel();
        } catch {
          // 释放失败无所谓：结论只看状态码
        }
        results[i] = { route, status: res.status };
      } catch (err) {
        results[i] = { route, status: null, error: err instanceof Error ? err.message : String(err) };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, targets.length)) }, worker));
  return results;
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

  // 页面在前、路由处理器在后：页面的客户端 chunk 是「点击后才跳转」的主因，优先编完
  const targets = toRoutes(listRouteFiles(APP_DIR)).sort(pageFirst);
  // 一条都没有多半是路由文件约定变了或 app 目录挪了位置：预热 0 条不能报成功（排障用的 --list 同样报错）
  if (targets.length === 0) {
    console.error(`未发现任何可预热的路由（app 目录：${APP_DIR}）——请核对 page.tsx / route.ts 约定`);
    return 1;
  }
  if (listOnly) {
    for (const { route } of targets) console.log(route);
    return 0;
  }

  const started = Date.now();
  const results = await warm(baseUrl.replace(/\/$/, ''), targets, DEADLINE_MS, CONCURRENCY);
  const failed = results.filter((r, i) => !isWarmOk(targets[i].method, r.status));
  const pages = targets.filter((t) => t.method === 'GET').length;
  for (const r of failed) console.error(`  ✗ ${r.route} — ${r.status === null ? r.error : `HTTP ${r.status}`}`);
  console.log(
    `预热 ${results.length} 条路由（页面 ${pages} / 路由处理器 ${results.length - pages}）：` +
      `${results.length - failed.length}/${results.length} 成功，耗时 ${((Date.now() - started) / 1000).toFixed(1)}s`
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
