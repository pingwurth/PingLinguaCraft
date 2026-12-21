'use client';

/**
 * 「双语精读」标签页（需求 7/9 + 设计稿 _2/_4 字幕工坊）
 *
 * - 字幕跟随播放进度滚动（激活句居中 + 左缘深朱色条）：句列表为独立滚动容器，
 *   跟播只滚容器不动页面；用户滚轮/触摸浏览期间自动让位，停手片刻恢复跟随
 * - 逐条工坊操作：弹窗编辑原文/译文/时间（±100ms 步进）、试听入点~出点后
 *   回位暂停、单句重译（中英互译）、单句重 STT、下方插入、删除
 * - 卷级操作（导入字幕/导出/整卷重译/重 STT）收在桌面工具条（<md 隐藏——移动端
 *   入口是精读页顶栏 ⋮ 的「更多」抽屉），动作与口径单源 useMaterialActions，
 *   跟播开关状态在页面层（props 下发，切页签不丢）
 * - 确认与失败提示：导入字幕 / 重新 STT / 整卷重译走共享确认弹窗（ConfirmDialog，
 *   警示文案与移动端抽屉单源）；字幕导入失败在句列表上方提示条就地展示；句段操作
 *   （重译 / 重 STT / 插入 / 删除）失败按句段透传进编辑弹窗就地展示——弹窗是盖住整页
 *   的遮罩，页面流里的提示会被压在下面看不见；弹窗内的删除用行内确认条（InlineConfirm）
 *   ——确认弹窗不叠在模态上
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMutation } from '@tanstack/react-query';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { InlineConfirm } from '@/components/InlineConfirm';
import { usePlayer } from '@/features/player/store';
import { api, type CueDTO, type MaterialDetail } from '@/lib/api';
import { FOCUSABLE_SELECTOR } from '@/lib/focus';
import { INPUT_CLS, SECONDARY_BTN_SM } from '@/lib/ui-classes';
import {
  IMPORT_SUBTITLES_WARNING,
  RESTT_WARNING,
  RETRANSLATE_WARNING,
  subtitleExportUrl,
  type MaterialActions,
} from './useMaterialActions';
import { JobProgressBar } from './JobProgressBar';

/**
 * 用户浏览让位窗口（毫秒）：字幕区内滚轮/触摸浏览期间跟播滚动暂停，
 * 停手该时长后自动恢复跟随。截止时间戳存模块级单例而非 state——
 * wheel 高频写入不该逐帧触发渲染，React 状态只保留一个样式开关。
 */
const FOLLOW_HOLD_MS = 2500;
const followHoldUntil = { at: 0 };

/** 桌面工具条待确认的卷级操作键 */
type AskKey = 'import' | 'restt' | 'retranslate';

/** 待确认操作的弹窗文案（标题 / 图标 / 警示正文 / 确认钮文案 / 是否破坏性；警示单源 useMaterialActions） */
const ASK_META: Record<AskKey, { title: string; icon: string; body: string; confirmLabel: string; destructive: boolean }> = {
  import: {
    title: '导入字幕',
    icon: 'upload',
    body: `${IMPORT_SUBTITLES_WARNING}；纯英文字幕导入后自动挂重译管线。`,
    confirmLabel: '确认导入',
    destructive: false,
  },
  restt: {
    title: '重新 STT',
    icon: 'graphic_eq',
    body: `${RESTT_WARNING}，确定？`,
    confirmLabel: '确认重新 STT',
    destructive: true,
  },
  retranslate: {
    title: '整卷重译',
    icon: 'translate',
    body: `${RETRANSLATE_WARNING}，确定？`,
    confirmLabel: '确认整卷重译',
    destructive: true,
  },
};

/**
 * 双语精读标签页
 * @param props.cues    句段列表
 * @param props.material 材料详情
 * @param props.follow 跟播开关（状态在页面层，抽屉与工具条同一份）
 * @param props.onFollowChange 跟播开关回调
 * @param props.actions 卷级动作单源（useMaterialActions，页面层调用后下发）
 */
export function BilingualTab({
  cues,
  material,
  follow,
  onFollowChange,
  actions,
}: {
  cues: CueDTO[];
  material: MaterialDetail;
  follow: boolean;
  onFollowChange: (v: boolean) => void;
  actions: MaterialActions;
}) {
  const activeCueIndex = usePlayer((s) => s.activeCueIndex);
  const listRef = useRef<HTMLDivElement>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  /* 桌面工具条待确认的卷级操作（null = 无待确认） */
  const [ask, setAsk] = useState<AskKey | null>(null);
  /* 隐藏文件输入引用：确认导入后在确认钮的用户手势内程序触发系统文件选择器 */
  const importRef = useRef<HTMLInputElement>(null);
  /* 字幕导入失败的就地提示（null = 无）：入口在桌面工具条（弹窗外），提示条落在句列表上方 */
  const [opError, setOpError] = useState<string | null>(null);
  /* 编辑弹窗内的句段操作失败提示（按句段 id 记）：弹窗是盖住整页的全屏遮罩，
     页面流里的提示条会被压在遮罩下面看不见，失败原因必须透传进弹窗就地展示 */
  const [cueError, setCueError] = useState<{ id: number; msg: string } | null>(null);

  /* follow/editingId 的 ref 镜像：滚动函数被切句 effect 与让位回弹计时器
     共用，后者闭包里的 React state 会过期，统一读 ref 取最新值 */
  const followRef = useRef(follow);
  followRef.current = follow;
  const editingRef = useRef<number | null>(editingId);
  editingRef.current = editingId;

  /** 跟播滚动：激活句在列表容器内居中（scrollIntoView 会连滚页面等全部
   *  可滚祖先、把整页顶飞，故改为容器内 scrollTo） */
  const scrollActiveIntoView = useCallback(() => {
    const idx = usePlayer.getState().activeCueIndex;
    if (!followRef.current || editingRef.current !== null || idx < 0) return;
    const c = listRef.current;
    const el = c?.querySelector<HTMLElement>(`[data-cue-idx="${idx}"]`);
    if (!c || !el) return;
    const cRect = c.getBoundingClientRect();
    const eRect = el.getBoundingClientRect();
    const delta = eRect.top - cRect.top - (c.clientHeight - el.clientHeight) / 2;
    c.scrollTo({ top: c.scrollTop + delta, behavior: 'smooth' });
  }, []);

  /* 切句跟播：激活句/开关/编辑态变化时滚动；用户浏览让位期内
     （滚轮/触摸操作后 FOLLOW_HOLD_MS 内）切句不强制滚动 */
  useEffect(() => {
    if (Date.now() < followHoldUntil.at) return; // 用户正在浏览：让位
    scrollActiveIntoView();
  }, [activeCueIndex, follow, editingId, scrollActiveIntoView]);

  /* 浏览让位：字幕区 wheel/触摸 → 暂停跟播并起恢复计时；state 仅用于按钮样式 */
  const [followHeld, setFollowHeld] = useState(false);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const c = listRef.current;
    if (!c) return;
    const hold = () => {
      followHoldUntil.at = Date.now() + FOLLOW_HOLD_MS;
      setFollowHeld(true);
      if (holdTimer.current) clearTimeout(holdTimer.current);
      holdTimer.current = setTimeout(() => {
        setFollowHeld(false);
        // 让位结束：主动回弹定位当前句——不能等下一次切句触发（单句循环/
        // 暂停时 activeCueIndex 恒定，effect 不再重跑，不回弹就永不恢复）
        scrollActiveIntoView();
      }, FOLLOW_HOLD_MS);
    };
    c.addEventListener('wheel', hold, { passive: true });
    c.addEventListener('touchmove', hold, { passive: true });
    return () => {
      c.removeEventListener('wheel', hold);
      c.removeEventListener('touchmove', hold);
      if (holdTimer.current) clearTimeout(holdTimer.current);
    };
  }, [scrollActiveIntoView]);

  /* 活跃任务/卷级动作/句段刷新全部来自 actions（useMaterialActions 单源），
     本组件只保留句级 mutation；refresh 别名沿用既有 onSuccess 写法 */
  const refresh = actions.refresh;

  /** 句段操作失败的统一提示（错误文案来自 api() 统一契约；原生 alert 阻塞线程且
   *  与应用样式不符）：按句段 id 记入 cueError，由该句的编辑弹窗就地展示。
   *  此前五个 mutation 只有 onSuccess——删除/插入/重译失败界面毫无反馈，用户误以为成功 */
  const cueOpError =
    (label: string, cueId: number) => (err: Error) =>
      setCueError({ id: cueId, msg: `${label}失败：${err.message}` });

  /** 单句重译 */
  const retranslate = useMutation({
    mutationFn: (v: { id: number; direction: 'en2zh' | 'zh2en' }) =>
      api(`/api/cues/${v.id}/retranslate`, {
        method: 'POST',
        body: JSON.stringify({ direction: v.direction }),
      }),
    onSuccess: refresh,
    onError: (err, v) => cueOpError('重新翻译', v.id)(err),
  });

  /** 单句重 STT（任务） */
  const resttCue = useMutation({
    mutationFn: (id: number) => api(`/api/cues/${id}/restt`, { method: 'POST', body: '{}' }),
    onSuccess: refresh,
    onError: (err, id) => cueOpError('重听转写', id)(err),
  });

  /** 删除句段 */
  const removeCue = useMutation({
    mutationFn: (id: number) => api(`/api/cues/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
    onError: (err, id) => cueOpError('删除句段', id)(err),
  });

  /** 下方插入 */
  const insertCue = useMutation({
    mutationFn: (v: { afterIndex: number; cueId: number }) =>
      api(`/api/materials/${material.id}/cues`, {
        method: 'POST',
        body: JSON.stringify({ afterIndex: v.afterIndex }),
      }),
    onSuccess: refresh,
    onError: (err, v) => cueOpError('插入句段', v.cueId)(err),
  });

  /** 清掉某句上一次操作的失败提示（再次点操作前排空旧提示） */
  const clearCueError = () => setCueError(null);

  return (
    /* 精读容器：卷级工具条 + 滚动句列表 */
    <div className="flex flex-col py-2">
      {/* 卷级工具条（仅桌面 ≥md：移动端入口是精读页顶栏 ⋮ 的「更多」抽屉；
          随文流不吸顶——页签条的吸顶由页面层粘滞块承担，此处原 sticky 偏移
          在桌面端也会被壳层顶栏盖住，本就无效） */}
      <div className="mb-3 hidden flex-wrap items-center gap-2 md:flex">
        {/* 跟播开关（状态在页面层；浏览让位期间半透明示意：跟播仍开，停手片刻自动追上） */}
        <button
          onClick={() => onFollowChange(!follow)}
          title={followHeld ? '浏览中，跟播暂让位；停手片刻自动恢复跟随' : '跟播：激活句自动居中'}
          className={`flex items-center gap-1 rounded-sm bg-surface-container px-2.5 py-1 text-label-md transition-opacity ${
            follow ? 'text-shell-seal' : 'text-on-surface-variant'
          } ${follow && followHeld ? 'opacity-50' : ''}`}
        >
          <span className="material-symbols-outlined text-sm">{follow ? 'lock' : 'lock_open'}</span>
          跟播
        </button>
        {/* 导入字幕：先弹共享确认弹窗，确认后再选文件（警示文案单源 useMaterialActions；
            有任务时置灰——接口无并发闸） */}
        <button
          type="button"
          disabled={actions.busy}
          onClick={() => setAsk('import')}
          className={SECONDARY_BTN_SM}
        >
          <span aria-hidden className="material-symbols-outlined text-sm">upload</span>
          导入字幕
        </button>
        {/* 导出字幕：srt / vtt 双语下载（地址单源 subtitleExportUrl） */}
        <a
          href={subtitleExportUrl(material.id, 'srt', 'bilingual')}
          className={SECONDARY_BTN_SM}
        >
          <span aria-hidden className="material-symbols-outlined text-sm">download</span>
          导出 SRT
        </a>
        <a
          href={subtitleExportUrl(material.id, 'vtt', 'bilingual')}
          className={SECONDARY_BTN_SM}
        >
          <span aria-hidden className="material-symbols-outlined text-sm">download</span>
          导出 VTT
        </a>
        {/* 卷级重译 / 重 STT：先弹共享确认弹窗（破坏性：清译文 / 丢时间戳），有任务时置灰 */}
        <button
          onClick={() => setAsk('retranslate')}
          disabled={actions.busy}
          className={SECONDARY_BTN_SM}
        >
          <span aria-hidden className="material-symbols-outlined text-sm">translate</span>
          整卷重译
        </button>
        <button
          onClick={() => setAsk('restt')}
          disabled={actions.busy}
          className={SECONDARY_BTN_SM}
        >
          <span aria-hidden className="material-symbols-outlined text-sm">graphic_eq</span>
          重新 STT
        </button>
        {/* 隐藏文件输入：确认弹窗「确认导入」时程序触发选择器，选中即提交（失败就地提示） */}
        <input
          ref={importRef}
          type="file"
          accept=".srt,.vtt,text/plain"
          className="hidden"
          tabIndex={-1}
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            setOpError(null);
            try {
              await actions.importSubtitles(f);
            } catch (err) {
              setOpError(err instanceof Error ? err.message : '导入失败');
            }
          }}
        />
      </div>

      {/* 字幕导入失败提示条（桌面工具条入口在弹窗外；就地可见、可关闭） */}
      {opError && (
        <div
          role="alert"
          className="mb-3 flex items-start gap-2 rounded-sm border border-destructive/40 bg-destructive/5 p-3 text-body-sm text-destructive"
        >
          {/* 失败原因 */}
          <span className="min-w-0 flex-1">{opError}</span>
          {/* 关闭钮：收起提示条 */}
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => setOpError(null)}
            className="shrink-0 transition-colors hover:text-on-surface"
          >
            <span aria-hidden className="material-symbols-outlined text-base">close</span>
          </button>
        </div>
      )}

      {/* 卷级操作确认弹窗（导入字幕 / 重新 STT / 整卷重译；文案见 ASK_META）：
          确认即关——导入在确认手势内触发文件选择器，另两项直接建任务 */}
      <ConfirmDialog
        open={ask !== null}
        title={ask ? ASK_META[ask].title : ''}
        icon={ask ? ASK_META[ask].icon : 'help'}
        destructive={ask ? ASK_META[ask].destructive : false}
        confirmLabel={ask ? ASK_META[ask].confirmLabel : '确认'}
        onConfirm={() => {
          const key = ask;
          setAsk(null);
          if (key === 'import') importRef.current?.click();
          else if (key === 'restt') actions.startRestt();
          else if (key === 'retranslate') actions.startRetranslate();
        }}
        onClose={() => setAsk(null)}
        body={ask ? ASK_META[ask].body : ''}
      />

      {/* 活跃任务进度条（仅桌面：移动端由页面层粘滞块底缘的进度线承担） */}
      {actions.runningJob && (
        <JobProgressBar
          job={actions.runningJob}
          className="mb-3 hidden rounded-[8px] bg-surface-container-lowest px-3 py-2 shadow-sm md:block"
        />
      )}

      {/* 句列表：独立滚动容器（跟播只滚此区不动页面；overscroll-contain 防滚到头
          链式带动整页；细滚动条贴合冷灰面板——Firefox thin / WebKit 窄轨圆角） */}
      <div
        ref={listRef}
        className="flex max-h-[65dvh] flex-col gap-1.5 overflow-y-auto overscroll-contain pb-2 [scrollbar-width:thin] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-outline/40"
      >
        {cues.map((cue) => (
          <CueRow
            key={cue.id}
            cue={cue}
            active={cue.index === activeCueIndex}
            editing={editingId === cue.id}
            onEdit={() => {
              clearCueError();
              setEditingId(editingId === cue.id ? null : cue.id);
            }}
            onDone={refresh}
            onRetranslate={(d) => {
              clearCueError();
              retranslate.mutate({ id: cue.id, direction: d });
            }}
            onRestt={() => {
              clearCueError();
              resttCue.mutate(cue.id);
            }}
            onDelete={() => {
              clearCueError();
              removeCue.mutate(cue.id);
            }}
            deleting={removeCue.isPending && removeCue.variables === cue.id}
            onInsert={() => {
              clearCueError();
              insertCue.mutate({ afterIndex: cue.index, cueId: cue.id });
            }}
            busy={retranslate.isPending || resttCue.isPending}
            opError={cueError?.id === cue.id ? cueError.msg : null}
          />
        ))}
      </div>
    </div>
  );
}

/**
 * 单条句段行：常规态（双语展示 + 跳播）与编辑弹窗（工坊表单）
 */
function CueRow({
  cue,
  active,
  editing,
  onEdit,
  onDone,
  onRetranslate,
  onRestt,
  onDelete,
  onInsert,
  busy,
  opError,
  deleting,
}: {
  cue: CueDTO;
  active: boolean;
  editing: boolean;
  onEdit: () => void;
  onDone: () => void;
  onRetranslate: (d: 'en2zh' | 'zh2en') => void;
  onRestt: () => void;
  onDelete: () => void;
  onInsert: () => void;
  busy: boolean;
  /** 弹窗内句段操作（重译 / 重 STT / 插入 / 删除）的失败原因（null = 无） */
  opError: string | null;
  /** 删除请求进行中（确认钮与删除钮禁用，防行内确认条上连点重复发 DELETE） */
  deleting: boolean;
}) {
  const [en, setEn] = useState(cue.textEn);
  const [zh, setZh] = useState(cue.textZh ?? '');
  const [start, setStart] = useState(cue.startMs);
  const [end, setEnd] = useState(cue.endMs);
  const [dirty, setDirty] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  /* 删除行内确认条开关（编辑弹窗内不叠确认弹窗） */
  const [askDelete, setAskDelete] = useState(false);
  /* 编辑弹窗卡引用：打开时聚焦、Tab 焦点圈定 */
  const cardRef = useRef<HTMLDivElement>(null);
  /* 关闭回调 ref：父组件每次渲染都会换新箭头函数，挂进 effect 依赖会在
     弹窗仍开着时反复重跑并抢回焦点 */
  const onEditRef = useRef(onEdit);
  useEffect(() => {
    onEditRef.current = onEdit;
  });

  useEffect(() => {
    if (editing) {
      setEn(cue.textEn);
      setZh(cue.textZh ?? '');
      setStart(cue.startMs);
      setEnd(cue.endMs);
      setDirty(false);
      setSaveError(null);
      setAskDelete(false);
    }
  }, [editing, cue]);

  /* 弹窗生命周期：焦点移入卡内、Escape 关闭、Tab 不外逃；关闭还焦触发钮。
     外层行保持挂载（弹窗走 portal），触发钮存续才能还原焦点 */
  useEffect(() => {
    if (!editing) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const card = cardRef.current;
    card?.focus();
    const html = document.documentElement;
    const body = document.body;
    const prevHtmlOverflow = html.style.overflow;
    const prevBodyOverflow = body.style.overflow;
    html.style.overflow = 'hidden';
    body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onEditRef.current();
        return;
      }
      if (e.key !== 'Tab' || !card) return;
      const focusables = card.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
      if (focusables.length === 0) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = document.activeElement;
      if (active === card || !card.contains(active)) {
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
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      html.style.overflow = prevHtmlOverflow;
      body.style.overflow = prevBodyOverflow;
      if (opener?.isConnected) opener.focus();
    };
  }, [editing]);

  /** 保存编辑（失败就地提示且不退出编辑态——用户输入不丢；此前 void 调用把
   *  rejection 变成未处理 Promise，行停在编辑态却无任何提示） */
  const save = async () => {
    try {
      await api(`/api/cues/${cue.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ textEn: en, textZh: zh, startMs: start, endMs: end }),
      });
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : '保存失败');
      return;
    }
    setSaveError(null);
    onEdit();
    onDone();
  };

  /** ms 显示 */
  const fmtMs = (ms: number) => {
    const s = ms / 1000;
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}.${String(Math.floor((s % 1) * 10))}`;
  };

  return (
    <>
      {/* 编辑弹窗：portal 到 body，避开句列表滚动容器的裁剪与滚动链 */}
      {editing &&
        createPortal(
          /* 遮罩：浓墨半透（bg-scrim 单源 token）；仅右上角关闭钮/ Escape 关闭 */
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4">
            {/* 弹窗卡：白纸卡 + 8px 圆角；超屏时卡内滚动（移动端友好） */}
            <div
              ref={cardRef}
              role="dialog"
              aria-modal="true"
              aria-label="编辑句段"
              tabIndex={-1}
              className="max-h-[85dvh] w-full max-w-lg overflow-y-auto rounded-[8px] bg-surface-container-lowest p-5 shadow-lg outline-none"
            >
              {/* 头行：标题 + 唯一关闭钮（右上角 X） */}
              <div className="mb-3 flex items-center justify-between">
                <h3 className="font-serif text-headline-sm text-on-surface">编辑句段</h3>
                <button
                  type="button"
                  onClick={onEdit}
                  aria-label="关闭编辑"
                  className="flex size-8 shrink-0 items-center justify-center rounded-sm text-on-surface-variant transition-colors hover:bg-surface-container-high hover:text-on-surface"
                >
                  <span className="material-symbols-outlined text-[18px]">close</span>
                </button>
              </div>
              {/* 原文 */}
              <textarea
                value={en}
                onChange={(e) => { setEn(e.target.value); setDirty(true); }}
                className={`${INPUT_CLS} mb-2 min-h-16 w-full p-2 font-serif text-base`}
                placeholder="英文原文"
              />
              {/* 译文 */}
              <textarea
                value={zh}
                onChange={(e) => { setZh(e.target.value); setDirty(true); }}
                className={`${INPUT_CLS} mb-2 min-h-14 w-full p-2 text-body-sm`}
                placeholder="中文译文（空=未翻译）"
              />
              {/* 时间控制：±100ms 步进 + 单次试听 */}
              <div className="mb-2 flex flex-wrap items-center gap-2 text-label-md">
                <TimeStepper label="入点" value={start} onChange={(v) => { setStart(v); setDirty(true); }} />
                <TimeStepper label="出点" value={end} onChange={(v) => { setEnd(v); setDirty(true); }} />
                <button
                  className="rounded-sm bg-surface-container px-2 py-1 text-on-surface transition-colors hover:bg-surface-container-high"
                  onClick={() => {
                    // 只播当前入点~出点一次；Player 记下点击前位置，播完回位暂停
                    window.dispatchEvent(
                      new CustomEvent('pinglc:play-range', {
                        detail: { startMs: start, endMs: end, restore: true },
                      })
                    );
                  }}
                >
                  试听
                </button>
              </div>
              {/* 失败就地提示（各自独立成行、互不遮蔽，都不退出编辑态）：句段操作失败 */}
              {opError && (
                <p role="alert" className="mb-2 text-body-sm text-destructive">{opError}</p>
              )}
              {/* 失败就地提示：保存失败 */}
              {saveError && (
                <p role="alert" className="mb-2 text-body-sm text-destructive">{saveError}</p>
              )}
              {/* 操作排 */}
              <div className="flex flex-wrap gap-2 text-label-md">
                <button
                  className="rounded-sm bg-shell-seal px-3 py-1.5 text-on-shell-seal shadow-sm transition-colors hover:bg-primary disabled:opacity-40"
                  onClick={() => void save()}
                  disabled={!dirty}
                >
                  保存{dirty ? '' : '（无改动）'}
                </button>
                <button className="rounded-sm bg-surface-container px-3 py-1.5 text-on-surface transition-colors hover:bg-surface-container-high disabled:opacity-40" onClick={() => onRetranslate('en2zh')} disabled={busy}>
                  重新翻译
                </button>
                <button className="rounded-sm bg-surface-container px-3 py-1.5 text-on-surface transition-colors hover:bg-surface-container-high disabled:opacity-40" onClick={() => onRetranslate('zh2en')} disabled={busy || !cue.textZh}>
                  译文→英文
                </button>
                <button className="rounded-sm bg-surface-container px-3 py-1.5 text-on-surface transition-colors hover:bg-surface-container-high disabled:opacity-40" onClick={onRestt} disabled={busy}>
                  重新 STT
                </button>
                <button className="rounded-sm bg-surface-container px-3 py-1.5 text-on-surface transition-colors hover:bg-surface-container-high disabled:opacity-40" onClick={onInsert}>
                  下方插入
                </button>
                {/* 删除：点按展开下方行内确认条（弹窗内不叠确认弹窗） */}
                <button
                  className="rounded-sm border border-destructive/40 px-3 py-1.5 text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-40"
                  onClick={() => setAskDelete(true)}
                  disabled={askDelete || deleting}
                >
                  删除
                </button>
              </div>
              {/* 删除确认条（行内）：取消收起；确认后执行删除（失败在上方操作排就地展示） */}
              {askDelete && (
                <InlineConfirm
                  message="删除该句段？不可恢复。"
                  confirmLabel="确认删除"
                  onConfirm={onDelete}
                  onCancel={() => setAskDelete(false)}
                  disabled={deleting}
                />
              )}
            </div>
          </div>,
          document.body
        )}
      {/* 常规态：双语行（激活句压印浅朱底 + 左缘深朱色条），点正文跳播，点右上编辑。
       content-visibility 让离屏行跳过布局/绘制——1385 句全量渲染不引入
       虚拟化库的兜底（scrollIntoView 定位不受影响，占位高度 88px 近似行高） */}
      <div
        data-cue-idx={cue.index}
        className={`group relative rounded-[8px] px-3 py-2.5 shadow-sm transition-shadow [content-visibility:auto] [contain-intrinsic-size:auto_88px] hover:shadow-md ${
          active ? 'bg-primary-fixed/40' : 'bg-surface-container-lowest'
        }`}
      >
        {/* 激活句左缘色条（自身圆角贴行卡圆角；行不可 overflow-hidden——
            flex 列表子项非 visible overflow 会丢 min-height:auto 保底，
            整列被 max-height 均匀压扁，正文被裁） */}
        {active && <span aria-hidden className="absolute inset-y-0 left-0 w-1 rounded-l-[8px] bg-shell-seal" />}
        {/* 点击正文 → 跳播该句 */}
        <button
          className="w-full text-left"
          onClick={() => {
            const ev = new CustomEvent('pinglc:seek', { detail: cue.startMs });
            window.dispatchEvent(ev);
          }}
        >
          <p className="font-serif text-[15px] leading-relaxed">
            <span className="mr-2 text-label-md text-outline tabular-nums">{fmtMs(cue.startMs)}</span>
            {cue.textEn}
          </p>
          {cue.textZh && <p className="mt-0.5 pl-10 text-body-sm leading-relaxed text-on-surface-variant">{cue.textZh}</p>}
        </button>
        {/* 行操作：编辑入口（hover 常显，移动端点行首） */}
        <div className="mt-1 flex items-center justify-end gap-2 text-label-md opacity-0 transition-opacity group-hover:opacity-100 max-md:opacity-60">
          {cue.isEdited && <span className="mr-auto text-outline">已纠错</span>}
          <button onClick={onEdit} className="text-on-surface-variant hover:text-shell-seal">
            编辑
          </button>
        </div>
      </div>
    </>
  );
}

/**
 * 时间步进器（±100ms，工坊用）
 */
function TimeStepper({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <span className="flex items-center gap-1">
      <span className="text-on-surface-variant">{label}</span>
      <button
        className="rounded-sm bg-surface-container px-1.5 py-0.5 text-on-surface transition-colors hover:bg-surface-container-high"
        onClick={() => onChange(Math.max(0, value - 100))}
      >
        −
      </button>
      <span className="tabular-nums">{(value / 1000).toFixed(2)}s</span>
      <button
        className="rounded-sm bg-surface-container px-1.5 py-0.5 text-on-surface transition-colors hover:bg-surface-container-high"
        onClick={() => onChange(value + 100)}
      >
        +
      </button>
    </span>
  );
}
