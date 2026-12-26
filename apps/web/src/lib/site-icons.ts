/**
 * 站点图标路径单源（PWA manifest 与 metadata icons 共用）
 *
 * 路径字面量此前在 manifest.ts 与 layout.tsx 各抄一份，「打磨阶段替换正式图标」时
 * 两处要同步改、极易漏一处导致 manifest 与标签页图标不一致——收拢到这里。
 */

/** 通用图标（SVG 任意尺寸；浏览器标签页与 manifest any 档共用） */
export const SITE_ICON_SVG = '/icon.svg';

/** iOS「添加到主屏幕」用 PNG（Apple 不取 manifest 里的 SVG） */
export const SITE_ICON_PNG_192 = '/icon-192.png';

/** Chrome 安装条件 PNG 档 */
export const SITE_ICON_PNG_512 = '/icon-512.png';

/** Android 自适应图标蒙版档 */
export const SITE_ICON_MASKABLE_PNG_512 = '/icon-maskable-512.png';
