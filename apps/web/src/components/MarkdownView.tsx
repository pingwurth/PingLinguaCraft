'use client';

/**
 * Markdown 安全渲染组件（笔记/ AI 解析展示共用）
 *
 * marked 解析 + DOMPurify 消毒（AI 产出的 HTML 一律不可信）；
 * 排版走 globals.css 的 `.md-view`（冷灰压印引用块、衬线标题、列表圆点、代码块），
 * 文字为浓墨 body-sm 字阶（与首页体系一致）。
 */

import { useEffect, useMemo, useState } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';

/** 单例解析器（同步模式足够，笔记体量小） */
const parser = marked.setOptions({ gfm: true, breaks: true });

/**
 * Markdown 渲染
 * @param props.source Markdown 源文本（空则渲染占位）
 * @param props.className 附加类名
 */
export function MarkdownView({ source, className }: { source: string | null; className?: string }) {
  // 挂载门：'use client' 组件同样会被 SSR 预渲染，而无 window 时 dompurify
  // 不具备消毒能力（sanitize 不可用）——服务端与首次客户端渲染统一走占位，
  // 挂载后再出真内容（也避免服务端/客户端 HTML 不一致的水合警告）
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const html = useMemo(() => {
    if (!mounted || !source?.trim()) return '';
    if (typeof DOMPurify.sanitize !== 'function') return '';
    const raw = parser.parse(source) as string;
    // 允许常见富文本标签；禁脚本/事件/iframe
    return DOMPurify.sanitize(raw, { FORBID_TAGS: ['script', 'iframe', 'style', 'form'] });
  }, [mounted, source]);

  if (!html) {
    /* 空内容占位（次级文本） */
    return <p className="text-body-sm text-on-surface-variant">（暂无内容）</p>;
  }
  return (
    /* 渲染容器：消毒后的 HTML 直插，排版由 .md-view 承担 */
    <div
      className={`md-view text-body-sm leading-relaxed text-on-surface ${className ?? ''}`}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
