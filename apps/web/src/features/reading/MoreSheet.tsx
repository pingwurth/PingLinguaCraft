'use client';

/**
 * 精读页移动端「更多」底部抽屉（卷内工坊形态）
 *
 * 入口：壳层顶栏 ⋮（仅 <md 且位于精读播放页，AppShell 派发 pinglc:material-more），
 * MaterialPage 条件挂载本组件——关闭即卸载，手风琴/确认条/导入错误等本地状态
 * 随之复位，下次打开从「导出字幕」段重新开始。
 * 三段手风琴（导出字幕 / 导入字幕 / 重制）同时只展开一段，操作全部在抽屉内完成：
 * - 导出：格式（SRT/VTT）与语言（双语/仅英文/仅中文）分段选择 → 下载（字幕接口
 *   本就支持三模式，桌面工具条此前固定导双语）；抽屉不关，按钮短暂示「已导出」
 * - 导入：说明文字代替确认弹窗，选中文件即提交（纯英文自动挂重译管线），失败就地提示
 * - 重制：整卷重译（仅字幕就绪时显示）/ 重新 STT → 行内确认条（警示文案单源
 *   useMaterialActions），确认后建任务并收起，进度见双语精读进度条与粘滞块进度线
 * 可用性：busy（有活跃任务或字幕处理中）时导入与重制置灰——接口无并发闸，防重复
 * 建任务；处理中/失败态隐藏跟播与导出（无可跟随/可导出的句段），失败态保留导入
 * 与重新 STT 作为恢复路径（此时页签区只有「刷新状态」，这是唯一入口）。
 * 焦点陷阱/Escape/滚动锁与 MobileSearch、工坊编辑弹窗同一写法（选择器单源
 * FOCUSABLE_SELECTOR；滚动锁 html+body）。进场动画 sheet-up / scrim-in；退场
 * 无动画——animationend 在「减弱动态效果」下不触发，等它卸载会卡死。
 */

import { useEffect, useRef, useState } from 'react';
import { FOCUSABLE_SELECTOR } from '@/lib/focus';
import type { MaterialDetail } from '@/lib/api';
import {
  IMPORT_SUBTITLES_WARNING,
  RESTT_WARNING,
  RETRANSLATE_WARNING,
  subtitleExportUrl,
  type MaterialActions,
} from './useMaterialActions';

/** 手风琴段标识 */
type AccKey = 'export' | 'import' | 'redo';

/** 导出格式选项（值与字幕接口 format 白名单一致） */
const EXPORT_FORMATS: ReadonlyArray<readonly ['srt' | 'vtt', string]> = [
  ['srt', 'SRT'],
  ['vtt', 'VTT'],
];

/** 导出语言选项（值与字幕接口 mode 白名单一致） */
const EXPORT_MODES: ReadonlyArray<readonly ['bilingual' | 'en' | 'zh', string]> = [
  ['bilingual', '双语'],
  ['en', '仅英文'],
  ['zh', '仅中文'],
];

/**
 * 分段控件（与页签条同款压印形态：槽底 + 活动态白底染深朱）
 * @param props.options 选项（值 + 显示名）
 * @param props.value 当前值
 * @param props.onChange 选择回调
 * @param props.label 无障碍名（radiogroup 语义）
 */
function SegGroup<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: ReadonlyArray<readonly [T, string]>;
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex flex-1 gap-0.5 rounded-sm bg-surface-container-low p-0.5"
    >
      {options.map(([v, name]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={v === value}
          onClick={() => onChange(v)}
          className={`flex-1 whitespace-nowrap rounded-xs px-1 py-1.5 text-label-md transition-colors ${
            v === value
              ? 'bg-surface-container-lowest font-semibold text-shell-seal shadow-sm'
              : 'text-on-surface-variant'
          }`}
        >
          {name}
        </button>
      ))}
    </div>
  );
}

/**
 * 「更多」底部抽屉
 * @param props.material 材料详情（题名、id、字幕状态）
 * @param props.actions 卷级动作单源（runningJob/busy/importSubtitles/startRetranslate/startRestt）
 * @param props.follow 跟播开关（状态在页面层，切页签/开关抽屉不丢）
 * @param props.onFollowChange 跟播开关回调
 * @param props.onClose 关闭回调（遮罩 / 收起钮 / Escape 共用路径）
 */
export function MoreSheet({
  material,
  actions,
  follow,
  onFollowChange,
  onClose,
}: {
  material: MaterialDetail;
  actions: MaterialActions;
  follow: boolean;
  onFollowChange: (v: boolean) => void;
  onClose: () => void;
}) {
  const ready = material.subtitleStatus === 'ready';
  const { runningJob, busy } = actions;

  /* 面板引用：焦点陷阱容器与初始落点 */
  const panelRef = useRef<HTMLDivElement>(null);
  /* 打开前的焦点元素：关闭时还原（⋮ 按钮在壳层，还原后键盘用户不丢位置） */
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  /* 最新 onClose 经 ref 入 document 监听闭包（防扩大 effect 依赖；挂载期
     一次性 effect 与 MobileSearch 同款） */
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  /* 打开即挂载（父组件条件渲染）：锁背景滚动、焦点入面板、Tab 环绕 + Escape；
     卸载恢复滚动并把焦点还给触发钮 */
  useEffect(() => {
    restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.focus({ preventScroll: true });
    const html = document.documentElement;
    const body = document.body;
    const prevHtmlOverflow = html.style.overflow;
    const prevBodyOverflow = body.style.overflow;
    html.style.overflow = 'hidden';
    body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab' || !panelRef.current) return;
      /* Tab 焦点陷阱：在面板内可聚焦元素间环绕（监听挂 document——焦点落到
         面板内非交互区时事件不会冒泡到面板自身） */
      const panel = panelRef.current;
      const focusables = panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
      if (focusables.length === 0) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = document.activeElement;
      if (active === panel || !panel.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      html.style.overflow = prevHtmlOverflow;
      body.style.overflow = prevBodyOverflow;
      /* 还原前判存续：抽屉关闭可能伴随路由离开 */
      const target = restoreFocusRef.current;
      if (target?.isConnected) target.focus();
    };
  }, []);

  /* 手风琴：同时只展开一段，默认展开导出字幕（失败/处理中无导出段，展开态为空） */
  const [acc, setAcc] = useState<AccKey | null>(ready ? 'export' : null);
  /* 导出选择（SRT · 双语与改前工具条口径一致） */
  const [exportFmt, setExportFmt] = useState<'srt' | 'vtt'>('srt');
  const [exportMode, setExportMode] = useState<'bilingual' | 'en' | 'zh'>('bilingual');
  /* 导出点击反馈：短暂换「已导出」，计时由 effect 统一清理 */
  const [exported, setExported] = useState(false);
  useEffect(() => {
    if (!exported) return;
    const t = setTimeout(() => setExported(false), 1400);
    return () => clearTimeout(t);
  }, [exported]);
  /* 导入在途（按钮示忙防重复提交）与失败就地提示 */
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  /* 重制行内确认条（null = 收起） */
  const [confirmAsk, setConfirmAsk] = useState<'retranslate' | 'restt' | null>(null);
  /* 隐藏文件输入引用：按钮点击代触发系统文件选择器 */
  const fileRef = useRef<HTMLInputElement>(null);

  /** 当前导出语言的显示名（段头尾注用） */
  const exportModeLabel = EXPORT_MODES.find(([v]) => v === exportMode)?.[1] ?? exportMode;

  /**
   * 选中文件即提交导入：成功收起抽屉（进度由进度条/进度线接管），失败就地提示不关抽屉
   * @param e 文件输入 change 事件
   */
  const onFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f || importing) return;
    setImporting(true);
    setImportError(null);
    try {
      await actions.importSubtitles(f);
      onClose();
    } catch (err) {
      setImportError(err instanceof Error ? err.message : '导入失败');
    } finally {
      setImporting(false);
    }
  };

  /** 确认重制：建任务并收起抽屉（进度由双语精读进度条与粘滞块进度线接管） */
  const onConfirmRedo = () => {
    if (confirmAsk === 'retranslate') actions.startRetranslate();
    else actions.startRestt();
    onClose();
  };

  return (
    /* 遮罩：浓墨半透（bg-scrim 单源 token），盖顶栏/底部导航/粘滞块；仅点空白处关闭 */
    <div
      className="fixed inset-0 z-50 animate-scrim-in bg-scrim motion-reduce:animate-none"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* 面板：贴底白卡 + 顶缘 8px 圆角，进场 sheet-up（减弱动态效果时动画关闭） */}
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="更多操作"
        tabIndex={-1}
        className="absolute inset-x-0 bottom-0 flex max-h-[85dvh] flex-col overflow-hidden rounded-t-[8px] bg-surface-container-lowest shadow-panel outline-none animate-sheet-up motion-reduce:animate-none"
      >
        {/* 把手：视觉指示（拖拽关闭未做，见计划「不做」） */}
        <div aria-hidden className="flex shrink-0 justify-center pb-1 pt-2">
          <span className="h-1 w-9 rounded-full bg-surface-container-highest" />
        </div>
        {/* 头行：衬线标题 + 材料题名（点明操作对象）+ 收起钮 */}
        <div className="flex shrink-0 items-start justify-between gap-3 px-[18px] pb-2.5 pt-1">
          <div className="min-w-0">
            <h3 className="font-serif text-title-sm font-semibold text-on-surface">卷内工坊</h3>
            <p className="mt-0.5 truncate text-label-md text-on-surface-variant">{material.title}</p>
          </div>
          <button
            type="button"
            aria-label="收起"
            onClick={onClose}
            className="flex size-9 shrink-0 items-center justify-center rounded-full text-on-surface-variant transition-colors hover:bg-surface-container hover:text-on-surface"
          >
            <span aria-hidden className="material-symbols-outlined text-lg">close</span>
          </button>
        </div>
        {/* 任务进度条：整卷重译 / 重 STT 进行中（busy 时导入与重制同时置灰） */}
        {runningJob && (
          <div className="mx-[18px] mb-2.5 shrink-0 rounded-sm bg-surface-container-low px-2.5 py-2">
            <div className="flex items-center justify-between text-label-md text-ochre">
              <span className="truncate">{runningJob.message ?? runningJob.type}</span>
              <span className="font-semibold tabular-nums">{Math.round(runningJob.progress * 100)}%</span>
            </div>
            <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-surface-container-highest">
              <div
                className="h-full rounded-full bg-primary transition-all duration-500"
                style={{ width: `${Math.max(3, runningJob.progress * 100)}%` }}
              />
            </div>
          </div>
        )}
        {/* 手风琴内容区：超高时面板内滚动；底部留安全区（刘海/手势条） */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-[18px] pb-safe">
          {/* 跟播开关（状态上提页面层：切页签/开关抽屉不丢；处理中/失败态无可跟随句段，整卡隐藏） */}
          {ready && (
            <div className="mb-2 flex items-center gap-3 rounded-[8px] border border-surface-container-high bg-surface-container-lowest px-3 py-2.5">
              <span aria-hidden className="material-symbols-outlined text-xl text-outline">
                {follow ? 'lock' : 'lock_open'}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-body-sm font-medium text-on-surface">跟播</span>
                <span className="block text-label-md text-outline">激活句自动居中</span>
              </span>
              {/* 自绘开关：开 = 深朱轨道（不引依赖，与应用「无投影小部件」口径一致） */}
              <button
                type="button"
                role="switch"
                aria-checked={follow}
                aria-label="跟播"
                onClick={() => onFollowChange(!follow)}
                className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
                  follow ? 'bg-shell-seal' : 'bg-surface-container-highest'
                }`}
              >
                <span
                  aria-hidden
                  className={`absolute left-0.5 top-0.5 size-4 rounded-full bg-surface-container-lowest shadow transition-transform ${
                    follow ? 'translate-x-4' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
          )}

          {/* 导出字幕段：字幕就绪才有可导出的句段 */}
          {ready && (
            <div className="mb-2 overflow-hidden rounded-[8px] border border-surface-container-high bg-surface-container-lowest">
              {/* 段头：图标 + 名称 + 当前选择尾注 + 展开箭头 */}
              <button
                type="button"
                onClick={() => setAcc(acc === 'export' ? null : 'export')}
                aria-expanded={acc === 'export'}
                className="flex min-h-12 w-full items-center gap-2.5 px-3 py-2 text-left"
              >
                <span aria-hidden className="material-symbols-outlined text-xl text-outline">download</span>
                <span className="shrink-0 text-body-sm font-medium text-on-surface">导出字幕</span>
                <span className="min-w-0 flex-1 truncate text-right text-label-md text-outline">
                  {exportFmt.toUpperCase()} · {exportModeLabel}
                </span>
                <span aria-hidden className="material-symbols-outlined shrink-0 text-lg text-outline">
                  {acc === 'export' ? 'expand_less' : 'expand_more'}
                </span>
              </button>
              {/* 段身：格式 / 语言分段 + 导出主按钮 */}
              {acc === 'export' && (
                <div className="border-t border-surface-container-high px-3 pb-3 pt-1">
                  <div className="mt-2 flex items-center gap-2.5">
                    <span className="w-8 shrink-0 text-label-md text-on-surface-variant">格式</span>
                    <SegGroup options={EXPORT_FORMATS} value={exportFmt} onChange={setExportFmt} label="导出格式" />
                  </div>
                  <div className="mt-2 flex items-center gap-2.5">
                    <span className="w-8 shrink-0 text-label-md text-on-surface-variant">语言</span>
                    <SegGroup options={EXPORT_MODES} value={exportMode} onChange={setExportMode} label="导出语言" />
                  </div>
                  {/* 导出主按钮：<a> 直接触发下载（Content-Disposition 附件），抽屉不关 */}
                  <a
                    href={subtitleExportUrl(material.id, exportFmt, exportMode)}
                    onClick={() => setExported(true)}
                    className={`mt-3 block rounded-sm bg-shell-seal py-2.5 text-center text-body-sm font-semibold tracking-[0.2em] text-on-shell-seal shadow-sm transition-colors hover:bg-primary ${
                      exported ? 'pointer-events-none opacity-80' : ''
                    }`}
                  >
                    {exported ? '已导出' : '导　出'}
                  </a>
                </div>
              )}
            </div>
          )}

          {/* 导入字幕段：任何字幕状态都在（处理中置灰；失败/未生成是恢复路径） */}
          <div className="mb-2 overflow-hidden rounded-[8px] border border-surface-container-high bg-surface-container-lowest">
            <button
              type="button"
              onClick={() => setAcc(acc === 'import' ? null : 'import')}
              aria-expanded={acc === 'import'}
              className="flex min-h-12 w-full items-center gap-2.5 px-3 py-2 text-left"
            >
              <span aria-hidden className="material-symbols-outlined text-xl text-outline">upload</span>
              <span className="shrink-0 text-body-sm font-medium text-on-surface">导入字幕</span>
              <span className="min-w-0 flex-1 truncate text-right text-label-md text-outline">整体替换</span>
              <span aria-hidden className="material-symbols-outlined shrink-0 text-lg text-outline">
                {acc === 'import' ? 'expand_less' : 'expand_more'}
              </span>
            </button>
            {acc === 'import' && (
              <div className="border-t border-surface-container-high px-3 pb-3 pt-1">
                {/* 说明文字代替确认弹窗（警示前句单源 useMaterialActions） */}
                <p className="mt-2 text-label-md leading-relaxed text-outline">
                  {IMPORT_SUBTITLES_WARNING}；纯英文字幕导入后自动挂重译管线。
                </p>
                {/* 隐藏文件输入：tabIndex=-1——display:none 仍会命中焦点陷阱选择器，
                    focus() 落空会让 Tab 环绕卡死 */}
                <input
                  ref={fileRef}
                  type="file"
                  accept=".srt,.vtt,text/plain"
                  tabIndex={-1}
                  className="hidden"
                  onChange={(e) => {
                    void onFileChange(e);
                  }}
                />
                {/* 提交失败就地提示（抽屉不关，可换文件重试） */}
                {importError && (
                  <p role="alert" className="mt-2 text-body-sm text-destructive">
                    {importError}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  disabled={busy || importing}
                  className="mt-2.5 rounded-sm bg-surface-container px-3 py-2 text-label-md font-medium text-on-surface transition-colors hover:bg-surface-container-high disabled:opacity-40"
                >
                  {importing ? '提交中…' : '选择 SRT / VTT 文件'}
                </button>
              </div>
            )}
          </div>

          {/* 重制段：整卷重译仅就绪态（要有译文可清）；重新 STT 恒在（失败态的恢复路径） */}
          <div className="overflow-hidden rounded-[8px] border border-surface-container-high bg-surface-container-lowest">
            <button
              type="button"
              onClick={() => setAcc(acc === 'redo' ? null : 'redo')}
              aria-expanded={acc === 'redo'}
              className="flex min-h-12 w-full items-center gap-2.5 px-3 py-2 text-left"
            >
              <span aria-hidden className="material-symbols-outlined text-xl text-destructive">error</span>
              <span className="shrink-0 text-body-sm font-medium text-destructive">重制</span>
              <span className="min-w-0 flex-1 truncate text-right text-label-md text-outline">耗时数分钟</span>
              <span aria-hidden className="material-symbols-outlined shrink-0 text-lg text-outline">
                {acc === 'redo' ? 'expand_less' : 'expand_more'}
              </span>
            </button>
            {acc === 'redo' && (
              <div className="border-t border-surface-container-high px-3 pb-3 pt-1">
                {/* 整卷重译行 */}
                {ready && (
                  <div className="flex items-center gap-2.5 border-b border-surface-container-high py-2.5">
                    <span className="min-w-0 flex-1">
                      <span className="block text-label-md font-medium text-on-surface">整卷重译</span>
                      <span className="block text-label-md text-outline">清空全部译文重新翻译</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setConfirmAsk('retranslate')}
                      disabled={busy}
                      className="shrink-0 rounded-sm border border-destructive/40 bg-surface-container-lowest px-3 py-1.5 text-label-md text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-40"
                    >
                      重新翻译
                    </button>
                  </div>
                )}
                {/* 重新 STT 行 */}
                <div className="flex items-center gap-2.5 py-2.5">
                  <span className="min-w-0 flex-1">
                    <span className="block text-label-md font-medium text-on-surface">重新 STT</span>
                    <span className="block text-label-md text-outline">译文与词级时间戳丢弃</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setConfirmAsk('restt')}
                    disabled={busy}
                    className="shrink-0 rounded-sm border border-destructive/40 bg-surface-container-lowest px-3 py-1.5 text-label-md text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-40"
                  >
                    重新转写
                  </button>
                </div>
                {/* 行内确认条：警示文案单源（与桌面 confirm 同一句）；换目标自动换文案 */}
                {confirmAsk && (
                  <div className="mt-1 flex items-center gap-2 rounded-sm border border-destructive/40 bg-destructive/5 px-2.5 py-2">
                    <span className="min-w-0 flex-1 text-label-md leading-snug text-on-surface">
                      {confirmAsk === 'retranslate' ? `${RETRANSLATE_WARNING}，确定？` : `${RESTT_WARNING}，确定？`}
                    </span>
                    <button
                      type="button"
                      onClick={() => setConfirmAsk(null)}
                      className="shrink-0 rounded-sm bg-surface-container px-2.5 py-1.5 text-label-md text-on-surface transition-colors hover:bg-surface-container-high"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={onConfirmRedo}
                      className="shrink-0 rounded-sm bg-destructive px-2.5 py-1.5 text-label-md font-medium text-destructive-foreground shadow-sm transition-colors hover:bg-primary-hover"
                    >
                      确认
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
