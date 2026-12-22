'use client';

/**
 * 「当前句」标签页（需求 8）
 *
 * - 一键复制原文/译文
 * - 点词：暂停播放 → 英音朗读 → 弹出「加生词」入口
 * - 句子笔记：Markdown 编辑 + 预览切换
 * - AI 解析并收藏（分类选择；重新生成走收藏页）
 */

import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { extractWords } from '@pinglc/core';
import { usePlayer } from '@/features/player/store';
import { MarkdownView } from '@/components/MarkdownView';
import { api, type CueDTO } from '@/lib/api';
import { INPUT_CLS, PRIMARY_BTN_SM } from '@/lib/ui-classes';

/**
 * 当前句标签页
 * @param props.cue 展示句段（页面层三级回退派生，正常路径不为 null；null 仅剩字幕未就绪的防御空态）
 * @param props.index 展示句下标（间隙期为粘滞句，页面层派生；用于「第 X 句」标签）
 * @param props.materialId 材料 id
 */
export function CurrentSentenceTab({
  cue,
  index,
  materialId,
}: {
  cue: CueDTO | null;
  index: number;
  materialId: number;
}) {
  const [noteEdit, setNoteEdit] = useState(false);
  const [note, setNote] = useState<string>('');
  const [noteLoadedFor, setNoteLoadedFor] = useState<number>(-1);
  const [toast, setToast] = useState('');
  const [wordPopover, setWordPopover] = useState<{ word: string; x: number; y: number } | null>(null);

  // 笔记状态跟随激活句切换（首次进入编辑态时装载）——effect 而非渲染期置态：
  // 渲染期 setState 在 React 严格模式/并发渲染下行为未定义，且激活句变化时
  // 会在渲染中途覆盖用户正在编辑的 note
  const notePreview = cue?.noteMd ?? '';
  useEffect(() => {
    if (cue && noteEdit && noteLoadedFor !== cue.id) {
      setNote(cue.noteMd ?? '');
      setNoteLoadedFor(cue.id);
    }
  }, [cue, noteEdit, noteLoadedFor]);

  /** 词块列表：按空白切原句，标点随词原样展示（extractWords 只出字母词，
   *  用它渲染会让当前句永远丢标点）；朗读/点词时再取块内字母词 */
  const tokens = useMemo(() => (cue ? cue.textEn.split(/\s+/).filter(Boolean) : []), [cue]);

  /** 复制到剪贴板 + toast */
  const copy = async (text: string | null, label: string) => {
    if (!text) return;
    await navigator.clipboard.writeText(text).catch(() => undefined);
    setToast(`已复制${label}`);
    setTimeout(() => setToast(''), 1500);
  };

  /** 保存笔记 */
  const qc = useQueryClient();
  const saveNote = useMutation({
    mutationFn: (md: string) =>
      api(`/api/cues/${cue!.id}`, { method: 'PATCH', body: JSON.stringify({ noteMd: md }) }),
    onSuccess: () => {
      // 失效缓存让 notePreview（读缓存里的 cue.noteMd）同步刷新——旧实现不
      // invalidate，保存后预览停在旧值直到下次全量重拉。key 用 materialId prop
      // 单源（cue!.materialId 是第二来源，mutation 结束时 cue 可能已为 null）
      void qc.invalidateQueries({ queryKey: ['cues', materialId] });
      setNoteEdit(false);
      setToast('笔记已保存');
      setTimeout(() => setToast(''), 1500);
    },
  });

  /* 切句清掉上一句的保存失败提示：组件实例跨句复用，mutation 的 error 不会自己消失——
     不清的话在 A 句保存失败后切到 B 句点「编辑」，会看到 A 句的失败 */
  const resetSaveNote = saveNote.reset;
  const cueId = cue?.id;
  useEffect(() => {
    resetSaveNote();
  }, [resetSaveNote, cueId]);

  /** AI 解析并收藏 */
  const analyze = useMutation({
    mutationFn: () =>
      api<{ favoriteId: number; jobId: string }>(`/api/cues/${cue!.id}/analyze`, {
        method: 'POST',
        body: JSON.stringify({}),
      }),
    onSuccess: () => {
      setToast('已收藏，AI 解析生成中…（完成后在「句藏」查看）');
      setTimeout(() => setToast(''), 2600);
    },
    onError: (e) => {
      setToast(e instanceof Error ? e.message : '解析失败');
      setTimeout(() => setToast(''), 2600);
    },
  });

  /* ---- AI 关卡页（需求 8：生成本句交互闯关网页）---- */
  const [levelReady, setLevelReady] = useState(false);
  const [levelOpen, setLevelOpen] = useState<number | null>(null); // artifactId（打开弹窗）
  const level = useMutation({
    mutationFn: async () => {
      // 先查缓存；无则生成任务并轮询
      const cur = await api<{ artifact: { id: number } | null }>(`/api/cues/${cue!.id}/level`);
      if (cur.artifact) return cur.artifact.id;
      const { jobId } = await api<{ jobId: string }>(`/api/cues/${cue!.id}/level`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        const { job } = await api<{ job: { status: string; error: string | null } }>(`/api/jobs/${jobId}`);
        if (job.status === 'succeeded') {
          const done = await api<{ artifact: { id: number } | null }>(`/api/cues/${cue!.id}/level`);
          if (done.artifact) return done.artifact.id;
          throw new Error('关卡生成完成但产物缺失');
        }
        if (job.status === 'failed') throw new Error(job.error ?? '生成失败');
      }
      throw new Error('生成超时');
    },
    onSuccess: (artifactId) => {
      setLevelReady(true);
      setLevelOpen(artifactId);
    },
    // 生成失败必须可见（此前 void 调用吞掉 rejection：按钮转圈 90s 后无声回到原点）
    onError: (err: Error) => {
      setToast(`关卡生成失败：${err.message}`);
      setTimeout(() => setToast(''), 2500);
    },
  });
  /** 查询已有关卡（跟随激活句切换重置） */
  useEffect(() => {
    setLevelReady(false);
    setLevelOpen(null);
    if (cue) {
      void api<{ artifact: { id: number } | null }>(`/api/cues/${cue.id}/level`).then((r) => {
        if (r.artifact) setLevelReady(true);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只依赖句 id（cue 对象每次渲染新建）
  }, [cue?.id]);
  const ensureLevel = async () => {
    if (levelReady) {
      // 已有：直接打开最新
      const r = await api<{ artifact: { id: number } | null }>(`/api/cues/${cue!.id}/level`);
      if (r.artifact) setLevelOpen(r.artifact.id);
      return;
    }
    level.mutate();
  };

  /** 点词 → 加生词本 */
  const addWord = useMutation({
    mutationFn: (word: string) =>
      api<{ id: number; duplicate?: boolean }>('/api/words', {
        method: 'POST',
        body: JSON.stringify({ word, cueId: cue?.id, materialId }),
      }),
    onSuccess: (r) => {
      setWordPopover(null);
      setToast(r.duplicate ? '已在生词本中' : '已加入生词本');
      setTimeout(() => setToast(''), 1500);
    },
  });

  if (!cue) {
    return (
      /* 防御空态：仅字幕数据未就绪时会到（展示句已由页面层三级回退保证） */
      <div className="flex flex-col items-center py-16 text-on-surface-variant">
        <span className="material-symbols-outlined mb-2 text-3xl text-outline">graphic_eq</span>
        <p className="text-body-sm">字幕尚未就绪…</p>
      </div>
    );
  }

  return (
    /* 当前句容器：英文词块 + 中文 + 操作排 + 笔记区 */
    <div className="flex flex-col gap-4 py-4">
      {/* 英文原文：词级 span，点击 = 暂停 + 朗读 + 气泡（需求 8） */}
      <p className="font-serif text-xl leading-loose md:text-2xl">
        {tokens.map((tok, i) => {
          /* 朗读/气泡取块内首字母词（"AI‚"→"AI"）；纯标点块无可读词：不可点，也不给手型光标
             与悬停底色（否则点了没反应，像是坏了） */
          const w = extractWords(tok)[0];
          return (
            <span
              key={i}
              className={`rounded-sm px-[1px] ${w ? 'cursor-pointer transition-colors hover:bg-primary-fixed/60' : ''}`}
              onClick={
                w
                  ? (e) => {
                      // 需求 8：点词先停止播放（真实媒体暂停），再朗读该词
                      window.dispatchEvent(new CustomEvent('pinglc:pause'));
                      usePlayer.getState().speakWord(w);
                      addWord.reset();
                      setWordPopover({ word: w, x: e.clientX, y: e.clientY });
                    }
                  : undefined
              }
            >
              {tok}
            </span>
          );
        }).reduce<React.ReactNode[]>((acc, el, i) => (i === 0 ? [el] : [...acc, ' ', el]), [])}
      </p>

      {/* 中文译文 */}
      {cue.textZh && <p className="text-body-md leading-relaxed text-on-surface-variant">{cue.textZh}</p>}

      {/* 操作排：复制原文/译文、AI 解析收藏 */}
      <div className="flex flex-wrap gap-2">
        <ActionChip icon="content_copy" label="复制原文" onClick={() => void copy(cue.textEn, '原文')} />
        <ActionChip icon="content_copy" label="复制译文" onClick={() => void copy(cue.textZh, '译文')} />
        <ActionChip
          icon="auto_awesome"
          label="AI 解析并收藏"
          busy={analyze.isPending}
          onClick={() => analyze.mutate()}
        />
        <ActionChip
          icon="stadia_controller"
          label={levelReady ? "打开关卡" : "生成关卡"}
          busy={level.isPending}
          onClick={() => void ensureLevel()}
        />
        <span className="ml-auto self-center text-label-md text-outline">
          第 {index + 1} 句
          {cue.sttConfidence != null && ` · 置信 ${Math.round(cue.sttConfidence * 100)}%`}
        </span>
      </div>

      {/* 句子笔记：预览/编辑切换 */}
      <section className="rounded-[8px] bg-surface-container-lowest p-4 shadow-sm">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-title-sm text-on-surface">句子笔记</h3>
          {noteEdit ? (
            <div className="flex gap-2">
              <button
                className="rounded-sm bg-shell-seal px-3 py-1 text-label-md text-on-shell-seal shadow-sm transition-colors hover:bg-primary disabled:opacity-40"
                onClick={() => saveNote.mutate(note)}
                disabled={saveNote.isPending}
              >
                保存
              </button>
              <button
                className="rounded-sm bg-surface-container px-3 py-1 text-label-md text-on-surface transition-colors hover:bg-surface-container-high"
                onClick={() => setNoteEdit(false)}
              >
                取消
              </button>
            </div>
          ) : (
            <button
              className="rounded-sm bg-surface-container px-3 py-1 text-label-md text-on-surface transition-colors hover:bg-surface-container-high"
              onClick={() => setNoteEdit(true)}
            >
              编辑
            </button>
          )}
        </div>
        {/* 笔记保存失败：就地提示（编辑态与输入保留，可直接重试） */}
        {noteEdit && saveNote.isError && (
          <p role="alert" className="mb-2 text-label-md text-destructive">
            笔记保存失败：{(saveNote.error as Error).message}
          </p>
        )}
        {noteEdit ? (
          /* Markdown 编辑器：等宽 textarea + 预览区（编辑态下双栏，移动端上下） */
          <div className="flex flex-col gap-3 md:flex-row">
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="用 Markdown 记笔记…"
              className={`${INPUT_CLS} min-h-40 flex-1 p-3 font-mono text-base`}
            />
            <div className="min-h-40 flex-1 rounded-sm bg-surface-container-low p-3">
              <MarkdownView source={note} />
            </div>
          </div>
        ) : (
          <MarkdownView source={notePreview} />
        )}
      </section>

      {/* AI 关卡页弹窗（沙箱 iframe：无同源权限，CSP 由服务路由下发） */}
      {levelOpen !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4" onClick={() => setLevelOpen(null)}>
          <div className="flex h-[80dvh] w-full max-w-2xl flex-col overflow-hidden rounded-[8px] bg-surface-container-lowest shadow-lg" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-surface-container-high px-4 py-2.5">
              <h4 className="font-serif text-title-sm text-on-surface">本句闯关 · AI 关卡</h4>
              <button
                onClick={() => setLevelOpen(null)}
                aria-label="关闭关卡"
                className="flex size-8 items-center justify-center rounded-sm text-on-surface-variant transition-colors hover:bg-surface-container-high hover:text-on-surface"
              >
                <span className="material-symbols-outlined text-lg">close</span>
              </button>
            </div>
            {/* sandbox 不带 allow-same-origin：页面脚本无法触达父页与 Cookie */}
            <iframe
              src={`/artifacts/${levelOpen}`}
              title="AI 关卡"
              sandbox="allow-scripts"
              className="flex-1 border-0"
            />
          </div>
        </div>
      )}

      {/* toast 提示（复用全局样式，居底浮出） */}
      {toast && (
        <div className="fixed inset-x-0 bottom-24 z-40 flex justify-center md:bottom-8">
          <p className="rounded-sm bg-on-surface px-4 py-2 text-label-md text-surface">{toast}</p>
        </div>
      )}

      {/* 点词气泡：朗读中提示 + 加生词 */}
      {wordPopover && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setWordPopover(null)} />
          {/* 气泡卡：白卡浮层（点外遮罩层关闭）；纵排——操作行 + 失败提示行 */}
          <div
            className="fixed z-50 flex flex-col gap-1 rounded-[8px] bg-surface-container-lowest px-3 py-2 text-body-sm shadow-panel"
            style={{ left: Math.min(wordPopover.x, window.innerWidth - 180), top: wordPopover.y + 16 }}
          >
            {/* 操作行 */}
            <div className="flex items-center gap-2">
              {/* 单词本体：可再次朗读 */}
              <button
                className="font-serif font-medium text-shell-seal"
                onClick={() => usePlayer.getState().speakWord(wordPopover.word)}
              >
                {wordPopover.word}
              </button>
              <span className="text-label-md text-outline">朗读中…</span>
              {/* 加生词本：气泡内唯一主操作（深朱小按钮；提交中禁用防重复） */}
              <button
                className={PRIMARY_BTN_SM}
                onClick={() => addWord.mutate(wordPopover.word)}
                disabled={addWord.isPending}
              >
                <span aria-hidden className="material-symbols-outlined text-sm">
                  {addWord.isPending ? 'hourglass_top' : 'add'}
                </span>
                生词本
              </button>
            </div>
            {/* 收录失败：气泡内就地提示（气泡不关闭，可直接重试） */}
            {addWord.isError && (
              <p role="alert" className="text-label-md text-destructive">
                收录失败：{(addWord.error as Error).message}
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * 操作小按钮（冷灰压印 chip）
 */
function ActionChip({
  icon,
  label,
  onClick,
  busy,
}: {
  icon: string;
  label: string;
  onClick: () => void;
  busy?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={busy}
      className="flex items-center gap-1.5 rounded-sm bg-surface-container px-3 py-1.5 text-label-md text-on-surface transition-colors hover:bg-surface-container-high disabled:opacity-40"
    >
      <span className="material-symbols-outlined text-base text-outline">{busy ? 'hourglass_top' : icon}</span>
      {label}
    </button>
  );
}
