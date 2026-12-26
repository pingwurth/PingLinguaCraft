// Next.js 配置：monorepo 内 TS 源码包需要显式转译；服务器组件包外部化数据库驱动
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';
import withSerwistInit from '@serwist/next';

const nextConfig = {
  // @pinglc/core 以 TS 源码发布（无构建产物），需让 Next 转译
  transpilePackages: ['@pinglc/core'],
  // better-sqlite3 为原生模块，服务端引用时不应被打包器处理
  serverExternalPackages: ['better-sqlite3'],
};

/**
 * 按运行阶段产出配置。serwist（PWA Service Worker：sw.ts 源文件 → 构建期注入资源清单）
 * 只在生产构建用得上（它挂的是 webpack 钩子），所以开发服务阶段连构造都不构造：dev 走 Turbopack，
 * 构造它会换来「不支持 Turbopack」的告警。其余阶段照旧构造——生产服务阶段多构造一次无害
 * @param phase Next 传入的运行阶段（开发服务 / 生产构建 / 生产服务）
 * @returns 该阶段对应的 next 配置
 */
const configForPhase = (phase: string) =>
  phase === PHASE_DEVELOPMENT_SERVER
    ? nextConfig
    : withSerwistInit({ swSrc: 'src/app/sw.ts', swDest: 'public/sw.js' })(nextConfig);

export default configForPhase;
