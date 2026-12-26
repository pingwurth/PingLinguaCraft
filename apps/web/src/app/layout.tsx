/**
 * 根布局：注入字体、全局元数据、视口配置与应用外壳
 *
 * - 字体：Newsreader（文学衬线，标题/引文）+ Inter（界面功能文本），next/font 本地化加载；
 *   Material Symbols Outlined（图标 ligature 字体）自托管于 public/fonts，
 *   由 globals.css 的 @font-face 引入（next/font/google 不收录该字体，且外链 Google Fonts 不可靠）
 * - 视口：viewport-fit=cover 适配刘海屏；主题色与 PWA manifest 呼应
 * - 外壳：AppShell 组件按断点切换移动底部导航 / 桌面侧边栏（见 components/shell）
 */
import type { Metadata, Viewport } from 'next';
import { SITE_ICON_PNG_192, SITE_ICON_SVG } from '@/lib/site-icons';
import { Inter, Newsreader } from 'next/font/google';
import { preload } from 'react-dom';
import './globals.css';
import { AppShell } from '@/components/shell/AppShell';
import { AssistantProvider } from '@/features/assistant/AssistantContext';
import { Assistant } from '@/features/assistant/Assistant';
import { SelectionAsk } from '@/features/assistant/SelectionAsk';
import { Providers } from './providers';
import { SwRegister } from '@/components/SwRegister';

/** Inter：界面功能字体（导航、控件、输入、数据标签） */
const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
});

/** Newsreader：文学衬线字体（标题、双语文学摘录、成语注释、引文） */
const newsreader = Newsreader({
  subsets: ['latin'],
  variable: '--font-newsreader',
  display: 'swap',
});

/** 站点元数据（PWA 安装时显示的应用名） */
export const metadata: Metadata = {
  title: {
    default: 'PingLinguaCraft · 纸墨研习斋',
    template: '%s · PingLinguaCraft',
  },
  description: '书山万仞吾独取，不向旁人问径蹊 —— 媒体驱动的英文精听学习工具',
  applicationName: 'PingLinguaCraft',
  manifest: '/manifest.webmanifest',
  // 站点图标（与 manifest 同源）：不声明的话浏览器会自行请求 /favicon.ico 得 404；
  // apple：iOS「添加到主屏幕」不取 manifest 里的 SVG，单给一张 PNG
  icons: { icon: SITE_ICON_SVG, apple: SITE_ICON_PNG_192 },
};

/** 视口配置：cover 铺满刘海屏；不禁用缩放（WCAG 1.4.4——放大字幕是刚需，
 *  播放页防误触由播放器控件层自行处理，不做全局禁缩放）。
 *  主题色 = 案头冷灰页底（与 PWA manifest、页面容器同一色，状态栏不露异色） */
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#f9f9fc',
};

/**
 * 根布局组件
 * @param props.children 页面内容
 */
export default function RootLayout({ children }: { children: React.ReactNode }) {
  // 预加载图标字体：@font-face 用 font-display:block（阻塞期图标不可见，最长约 3s），
  // preload 让 woff2 与首屏资源并行下载，把空窗压到最短（渲染期调用，SSR/CSR 均生效）。
  // 注意：路径与 globals.css @font-face 的 src 保持一致——改字体文件位置时两处同步改
  preload('/fonts/material-symbols-outlined.woff2', {
    as: 'font',
    type: 'font/woff2',
    crossOrigin: 'anonymous', // 字体获取总是 CORS 模式，preload 须与实际请求一致才能命中
  });
  return (
    /* html 元素：挂载字体 CSS 变量（图标字体见 globals.css 的 @font-face） */
    <html lang="zh-CN" className={`${inter.variable} ${newsreader.variable}`}>
      {/* body 元素：承载应用外壳与页面内容（Providers 数据层 + AssistantProvider 侍读层） */}
      <body className="antialiased">
        <Providers>
          {/* SW 注册（生产构建生效；离线壳与 PWA 安装的前提） */}
          <SwRegister />
          <AssistantProvider>
            <AppShell>{children}</AppShell>
            {/* AI 侍读：悬浮球 + 抽屉 + 划词入口（全页面存在，需求 15） */}
            <Assistant />
            <SelectionAsk />
          </AssistantProvider>
        </Providers>
      </body>
    </html>
  );
}
