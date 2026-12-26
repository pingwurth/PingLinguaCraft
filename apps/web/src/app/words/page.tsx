'use client';

/**
 * 词藏页（需求 14：多个生词本、笔记 Markdown 编辑+预览、AI 自动生成单词笔记）
 *
 * 左右布局（移动上下）：词本列表 + 当前词本词表；
 * 词项展开：显示/编辑笔记、AI 笔记生成与查看。
 * 视觉：案头壳稿冷灰词汇，与首页同构（词本列表 = 侧栏导航同款活动态；词条 = 白卡；
 * 「生成 / 重新生成」键走 genBtnCls 单源）。
 */

import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery } from '@tanstack/react-query';
import { MarkdownView } from '@/components/MarkdownView';
import { api } from '@/lib/api';
import { waitForJob } from '@/lib/jobs/wait';
import { isLoadFailure } from '@/lib/queries';
import { genLabel, hasDeepArtifact, useArtifactGenerate } from '@/lib/useArtifactGeneration';
import { INPUT_CLS, PRIMARY_BTN_SM, SECONDARY_BTN_SM, genBtnCls } from '@/lib/ui-classes';

/** 错误信息提取（网络异常与服务端 { error } 统一为可展示文本；非 Error 拒绝给中性兜底，
 *  调用点自行加「生成失败 / 保存失败 / 装载失败」前缀） */
function errMsg(e: unknown): string {
  return e instanceof Error && e.message ? e.message : '未知错误';
}

/** 词本形态 */
interface BookDTO {
  id: number;
  name: string;
  description: string | null;
  wordCount: number;
}

/** 单词形态 */
interface WordDTO {
  id: number;
  lemma: string;
  displayForm: string;
  noteMd: string | null;
  aiNoteMd: string | null;
  aiNoteStatus: 'none' | 'pending' | 'ready' | 'failed';
  status: string;
  originCueId: number | null;
}

/**
 * 词藏页组件
 */
export default function WordsPage() {
  const [activeBook, setActiveBook] = useState<number | null>(null);
  const [newBook, setNewBook] = useState('');
  const [expanded, setExpanded] = useState<number | null>(null);

  /* 词本列表 */
  const books = useQuery({
    queryKey: ['word-books'],
    queryFn: () => api<{ books: BookDTO[] }>('/api/word-books'),
  });
  const bookList = books.data?.books ?? [];
  const current = activeBook ?? bookList[0]?.id ?? null;

  /* 当前词本的词表（有 AI 笔记在途时轮询，任务落定后行状态随之刷新） */
  const words = useQuery({
    queryKey: ['words', current],
    queryFn: () => api<{ words: WordDTO[] }>(`/api/word-books/${current}`),
    enabled: !!current,
    refetchInterval: (q) =>
      (q.state.data?.words ?? []).some((w) => w.aiNoteStatus === 'pending') ? 2500 : false,
  });

  /* 建词本 */
  const createBook = useMutation({
    mutationFn: () => api('/api/word-books', { method: 'POST', body: JSON.stringify({ name: newBook }) }),
    onSuccess: () => {
      setNewBook('');
      void books.refetch();
    },
  });

  /** 生成 AI 笔记（任务内联轮询至终态；失败向下抛由 isPending/isError 呈现） */
  const genNote = useMutation({
    mutationFn: async (wordId: number) => {
      const r = await api<{ jobId: string }>(`/api/words/${wordId}/ai-note`, { method: 'POST' });
      await waitForJob(r.jobId);
    },
    // onSettled 而非 onSuccess：失败/超时时任务可能仍已落库（如超时前瞬间
    // 完成），无论成败都刷新词表，行状态反映 DB 真实落点
    onSettled: () => void words.refetch(),
  });

  /** 词表：装载 / 失败 / 空 / 列表（早返回，不嵌套三元） */
  const renderWords = () => {
    /* 词本未选定（词本列表还在装载 / 没有任何词本 / 词本列表失败）：词表查询未启用、
       isLoading 恒为 false，不拦就会落进「此本尚空」——装载期闪一下错态，无词本时与
       左栏「还没有词本」提示打架；这三种情况左栏自有装载 / 空态 / 失败提示 */
    if (!current) return null;
    if (words.isLoading) return (
      /* 装载中 */
      <p className="py-12 text-center text-body-sm text-on-surface-variant">装载中…</p>
    );
    if (isLoadFailure(words)) return (
      /* 装载失败且无已取数据（失败 ≠ 此本尚空）；有缓存数据时后台轮询偶发失败
         不清掉已有列表——正在编辑的笔记输入不该被一次网络抖动冲掉 */
      <p className="py-12 text-center text-body-sm text-destructive">
        词表装载失败：{errMsg(words.error)}
      </p>
    );
    if ((words.data?.words ?? []).length === 0) return (
      /* 空态：首页空态惯用语 */
      <section className="flex flex-col items-center justify-center rounded-[8px] border border-dashed border-outline-variant/60 bg-surface-container-lowest/50 px-6 py-16 text-center">
        {/* 空态图标 */}
        <span aria-hidden className="material-symbols-outlined mb-3 text-4xl text-outline">
          history_edu
        </span>
        {/* 空态标题 */}
        <p className="font-serif text-lg text-on-surface">此本尚空</p>
        {/* 空态引导 */}
        <p className="mt-1 max-w-sm text-body-sm text-on-surface-variant">
          在播放页点词 →「生词本」收录
        </p>
      </section>
    );
    return (
      /* 词条卡列表 */
      <div className="flex flex-col gap-2">
        {(words.data?.words ?? []).map((w) => (
          <WordRow
            key={w.id}
            word={w}
            expanded={expanded === w.id}
            onToggle={() => setExpanded(expanded === w.id ? null : w.id)}
            onGenNote={() => genNote.mutate(w.id)}
            // 以 mutation 自身的 variables（发起时的 wordId）判行，而非
            // 当前端开行——A 生成中收起转开 B 时，B 不会误显「生成中」；
            // 服务端已落 pending 的行（在途时重进页面）同样禁用，防重复建任务
            notePending={w.aiNoteStatus === 'pending' || (genNote.isPending && genNote.variables === w.id)}
            noteError={genNote.isError && genNote.variables === w.id ? errMsg(genNote.error) : null}
            onSaved={() => void words.refetch()}
          />
        ))}
      </div>
    );
  };

  return (
    /* 页面容器：与首页同款冷灰页底；内容限宽 */
    <div className="w-full bg-surface px-5 py-6 md:px-10 md:py-10 md:pb-16">
      <div className="mx-auto w-full max-w-6xl">
        {/* 页头：小签 + 衬线大标 + 副标（含复习 / 手册内链） */}
        <header className="mb-6 flex flex-col gap-1">
          {/* 卷首小签 */}
          <span className="self-start rounded-xl bg-surface-container-high px-2 py-0.5 text-label-sm uppercase tracking-widest text-on-surface-variant">
            文墨词札 · 划词日积
          </span>
          {/* 页标题 */}
          <h1 className="font-serif text-headline-md font-normal tracking-tight text-on-surface md:text-headline-lg">
            词藏
          </h1>
          {/* 副标：复习与深研入口指引 */}
          <p className="text-body-sm text-on-surface-variant">
            划词收录，日积月累 ——{' '}
            <Link href="/review" className="text-shell-bamboo transition-colors hover:text-on-surface">
              智能复习
            </Link>{' '}
            轮转牢记 ·{' '}
            <Link href="/manual" className="text-shell-bamboo transition-colors hover:text-on-surface">
              研习手册
            </Link>{' '}
            深研一词
          </p>
        </header>

        <div className="flex flex-col gap-6 md:flex-row">
          {/* 词本列表栏 */}
          <aside className="w-full shrink-0 md:w-56">
            {/* 新建词本卡（输入 + 新建钮） */}
            <form
              className="flex gap-2 rounded-[8px] bg-surface-container-lowest p-3 shadow-sm"
              onSubmit={(e) => {
                e.preventDefault();
                if (newBook.trim()) createBook.mutate();
              }}
            >
              {/* 新词本名输入 */}
              <input
                value={newBook}
                onChange={(e) => setNewBook(e.target.value)}
                placeholder="新词本名"
                aria-label="新词本名"
                className={`${INPUT_CLS} min-w-0 flex-1 px-3 py-1.5 text-base md:text-body-sm`}
              />
              {/* 新建钮（空名禁用；提交中示忙） */}
              <button
                type="submit"
                disabled={!newBook.trim() || createBook.isPending}
                className={SECONDARY_BTN_SM}
              >
                <span aria-hidden className="material-symbols-outlined text-sm">
                  {createBook.isPending ? 'hourglass_top' : 'add'}
                </span>
                新建
              </button>
            </form>
            {/* 建词本失败就地提示（空名 / 重名 / 网络错误） */}
            {createBook.isError && (
              <p role="alert" className="mb-3 text-label-md text-destructive">
                词本创建失败：{errMsg(createBook.error)}
              </p>
            )}
            {/* 词本列表真装载失败（失败且无缓存数据 ≠ 还没有词本）；有缓存时后台重取偶发失败不清列表 */}
            {isLoadFailure(books) && (
              <p role="alert" className="mb-3 text-label-md text-destructive">
                词本列表装载失败：{errMsg(books.error)}
              </p>
            )}
            {/* 词本项：活动态 = 高阶容器染底半粗（与壳层侧栏导航同款） */}
            {bookList.map((b) => (
              <button
                key={b.id}
                aria-pressed={current === b.id}
                onClick={() => setActiveBook(b.id)}
                className={`mb-1 flex w-full items-center justify-between rounded-md px-3 py-2 text-body-sm transition-colors ${
                  current === b.id
                    ? 'bg-surface-container-highest font-semibold text-on-surface'
                    : 'text-on-surface-variant hover:bg-surface-container hover:text-on-surface'
                }`}
              >
                {/* 词本名 */}
                <span className="truncate">{b.name}</span>
                {/* 词数注脚 */}
                <span className="ml-2 shrink-0 text-label-sm text-outline">{b.wordCount}</span>
              </button>
            ))}
            {/* 无词本提示（装载完成后才判定，避免装载期误报） */}
            {bookList.length === 0 && !books.isLoading && !isLoadFailure(books) && (
              <p className="rounded-sm border border-dashed border-outline-variant/60 p-4 text-center text-body-sm text-on-surface-variant">
                还没有词本；在播放页点词即可收入默认词本
              </p>
            )}
          </aside>

          {/* 词表栏（三态分离：装载 / 失败 / 空 / 列表） */}
          <section className="min-w-0 flex-1">
            {renderWords()}
          </section>
        </div>
      </div>
    </div>
  );
}

/**
 * 单词条：折叠态（词条+状态）与展开态（笔记编辑/预览 + AI 笔记）
 * @param props.word        单词数据
 * @param props.expanded    是否展开
 * @param props.onToggle    展开/收起回调
 * @param props.onGenNote   生成 AI 笔记回调
 * @param props.notePending AI 笔记生成中（父级 mutation 状态下发，驱动按钮禁用与文案）
 * @param props.noteError   AI 笔记生成失败信息（null=无失败）
 * @param props.onSaved     保存笔记后的刷新回调
 */
function WordRow({
  word,
  expanded,
  onToggle,
  onGenNote,
  notePending,
  noteError,
  onSaved,
}: {
  word: WordDTO;
  expanded: boolean;
  onToggle: () => void;
  onGenNote: () => void;
  /** AI 笔记生成中（本页 mutation 在途，或服务端 aiNoteStatus=pending；驱动按钮禁用与文案） */
  notePending: boolean;
  /** AI 笔记生成失败信息（null=无失败） */
  noteError: string | null;
  onSaved: () => void;
}) {
  const [editNote, setEditNote] = useState(false);
  const [note, setNote] = useState(word.noteMd ?? '');
  /* 已有 AI 笔记（标签 / 按钮文案 / 折叠头徽标共用一个判据）= 有内容且不在途：重新生成失败的行
     仍留有上一次的内容，同样算「已有」（否则徽标消失、按钮退回「生成」）；与下方正文的
     「有内容才渲染」同一口径 */
  const hasAiNote = !!word.aiNoteMd && word.aiNoteStatus !== 'pending';
  // 按钮文案走 genLabel 单源（与词源/辨析/深学卡同口径：进行中优先于已有产物）
  const noteLabel = genLabel(hasAiNote, notePending);

  /* ---- 深学卡（词源拓扑 + 仿写构架，M4；生成回路走 useArtifactGenerate 单源）---- */
  const deep = useQuery({
    queryKey: ['deep', word.id],
    queryFn: () =>
      api<{
        etymology: { origin: string; roots: Array<{ part: string; meaning: string; lang?: string }>; related: Array<{ word: string; relation: string }> } | null;
        frames: Array<{ pattern: string; tip?: string }> | null;
      }>(`/api/words/${word.id}/deep`),
    enabled: expanded,
  });
  /* 「已有产物」谓词走 hasDeepArtifact 单源（与手册页词源卡同判据；
     force 判定与按钮文案共用——两处写开会漂移出「文案说重新生成、
     实际却走幂等分支」的错位） */
  const hasDeep = hasDeepArtifact(deep.data);
  const genDeep = useArtifactGenerate(word.id, 'deep', () => hasDeep, () => void deep.refetch());

  const saveNote = useMutation({
    mutationFn: () =>
      api(`/api/words/${word.id}`, { method: 'PATCH', body: JSON.stringify({ noteMd: note }) }),
    onSuccess: () => {
      setEditNote(false);
      onSaved();
    },
  });

  return (
    /* 词条容器：白卡 */
    <div className="rounded-[8px] bg-surface-container-lowest shadow-sm">
      {/* 折叠头：词条 + AI/人工笔记标记 + 深研入口（py-3 在折叠钮上：整行
          高度都是展开/收起热区——挪到容器上的话上下留白带的点按会失效） */}
      <div className="flex items-center gap-2 px-4">
        {/* 展开 / 收起热区（整行） */}
        <button
          onClick={onToggle}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-3 py-3 text-left"
        >
          {/* 词条 */}
          <span className="font-serif text-headline-sm text-on-surface">{word.displayForm}</span>
          {/* 标签排：笔记（中性）/ AI（竹青）/ 生成中（赭褐） */}
          <span className="ml-auto flex shrink-0 gap-1.5">
            {word.noteMd && (
              <span className="rounded-sm bg-surface-container px-2 py-0.5 text-label-sm text-on-surface-variant">
                笔记
              </span>
            )}
            {hasAiNote && (
              <span className="rounded-sm bg-shell-bamboo/10 px-2 py-0.5 text-label-sm text-shell-bamboo">
                AI
              </span>
            )}
            {word.aiNoteStatus === 'pending' && (
              <span className="rounded-sm bg-ochre/10 px-2 py-0.5 text-label-sm text-ochre">
                生成中
              </span>
            )}
          </span>
          {/* 展开箭头 */}
          <span aria-hidden className="material-symbols-outlined shrink-0 text-lg text-outline">
            {expanded ? 'expand_less' : 'expand_more'}
          </span>
        </button>
        {/* 研习手册深研入口：直达该词的手册页（语境/词源/辨析/拼字/仿写）。
            size-10 ≥44px 级触控目标并留 gap：紧贴折叠钮的 32px 小热区在触屏上
            稍偏一点就会误触展开/收起 */}
        <Link
          href={`/manual?wordId=${word.id}`}
          aria-label={`研习手册深研 ${word.displayForm}`}
          className="ml-1 flex size-10 shrink-0 items-center justify-center rounded-sm text-on-surface-variant transition-colors hover:bg-surface-container hover:text-on-surface"
        >
          <span aria-hidden className="material-symbols-outlined text-lg">menu_book</span>
        </Link>
      </div>

      {/* 展开体 */}
      {expanded && (
        <div className="border-t border-surface-container-high px-4 pb-4 pt-3">
          {/* 深学卡：词源拓扑 + 仿写构架（M4） */}
          <div className="mb-4">
            <div className="mb-1.5 flex items-center justify-between">
              {/* 小节标题 */}
              <h4 className="text-title-sm text-on-surface">深学卡 · 词源与构架</h4>
              {/* 深学卡生成按钮（pending 全程禁用，防重复建任务） */}
              <button
                onClick={() => genDeep.mutate()}
                disabled={genDeep.isPending}
                className={genBtnCls(hasDeep, genDeep.isPending)}
              >
                <span aria-hidden className="material-symbols-outlined text-sm">
                  {genDeep.isPending ? 'hourglass_top' : 'account_tree'}
                </span>
                {/* 文案走 genLabel 单源（与手册页各产物卡同口径） */}
                {genLabel(hasDeep, genDeep.isPending)}
              </button>
            </div>
            {/* 深学卡生成失败提示 */}
            {genDeep.isError && (
              <p role="alert" className="mb-1.5 text-label-md text-destructive">
                生成失败：{errMsg(genDeep.error)}
              </p>
            )}
            {/* 卡体四态早返回（装载中/失败/内容/空态），不嵌套三元 */}
            {(() => {
              if (deep.isLoading) return <p className="text-body-sm text-on-surface-variant">装载中…</p>;
              if (deep.isError) {
                /* 查询失败 ≠ 尚未生成：如实报错，否则用户会去点一次注定无功的生成 */
                return (
                  <p role="alert" className="text-body-sm text-destructive">
                    深学数据装载失败：{errMsg(deep.error)}
                  </p>
                );
              }
              if (!deep.data?.etymology) {
                return (
                  <p className="text-body-sm text-on-surface-variant">尚未生成（需在设置页配置 LLM 档案）</p>
                );
              }
              return (
                /* 深学内容面板（浅卡） */
                <div className="rounded-sm bg-surface-container-low p-3 text-body-sm">
                  {/* 词源概述 */}
                  <p className="text-body-md text-on-surface">{deep.data.etymology.origin}</p>
                  {/* 构词成分（拓扑根节点） */}
                  {deep.data.etymology.roots.length > 0 && (
                    <div className="mt-2 border-l-2 border-shell-seal/40 pl-3">
                      {deep.data.etymology.roots.map((r, i) => (
                        /* 单个构词成分：词素 — 含义（语种注） */
                        <p key={i}>
                          <span className="font-serif font-medium text-on-surface">{r.part}</span>
                          <span className="text-on-surface-variant"> — {r.meaning}</span>
                          {r.lang && <span className="ml-1 text-label-sm text-outline">（{r.lang}）</span>}
                        </p>
                      ))}
                    </div>
                  )}
                  {/* 同源词 chip 排 */}
                  {deep.data.etymology.related.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {deep.data.etymology.related.map((r, i) => (
                        /* 同源词 chip（悬停看关系） */
                        <span
                          key={i}
                          className="rounded-sm bg-surface-container-lowest px-2 py-0.5 text-on-surface"
                          title={r.relation}
                        >
                          {r.word}
                        </span>
                      ))}
                    </div>
                  )}
                  {/* 仿写构架 */}
                  {deep.data?.frames && deep.data.frames.length > 0 && (
                    <div className="mt-3 border-t border-surface-container-high pt-2">
                      {/* 小节标签 */}
                      <p className="mb-1 text-label-sm text-outline">仿写构架</p>
                      {deep.data.frames.map((f, i) => (
                        /* 单条构架：句式 + 提示 */
                        <p key={i} className="font-serif text-on-surface">
                          {f.pattern}
                          {f.tip && <span className="ml-2 font-sans text-label-sm text-on-surface-variant">{f.tip}</span>}
                        </p>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}
          </div>

          {/* 我的笔记 */}
          <div className="mb-4">
            <div className="mb-1.5 flex items-center justify-between">
              {/* 小节标题 */}
              <h4 className="text-title-sm text-on-surface">我的笔记</h4>
              {editNote ? (
                /* 编辑态：保存（主）+ 取消（次） */
                <span className="flex gap-2">
                  {/* 保存笔记 */}
                  <button
                    onClick={() => saveNote.mutate()}
                    disabled={saveNote.isPending}
                    className={PRIMARY_BTN_SM}
                  >
                    <span aria-hidden className="material-symbols-outlined text-sm">
                      {saveNote.isPending ? 'hourglass_top' : 'check'}
                    </span>
                    保存
                  </button>
                  {/* 取消编辑（放弃未保存改动） */}
                  <button onClick={() => setEditNote(false)} className={SECONDARY_BTN_SM}>
                    取消
                  </button>
                </span>
              ) : (
                /* 预览态：编辑入口 */
                <button
                  onClick={() => {
                    setNote(word.noteMd ?? '');
                    setEditNote(true);
                  }}
                  className={SECONDARY_BTN_SM}
                >
                  <span aria-hidden className="material-symbols-outlined text-sm">edit</span>
                  编辑
                </button>
              )}
            </div>
            {/* 笔记保存失败就地提示（不退出编辑态，输入不丢） */}
            {saveNote.isError && (
              <p role="alert" className="mb-1.5 text-label-md text-destructive">
                笔记保存失败：{errMsg(saveNote.error)}
              </p>
            )}
            {editNote ? (
              /* Markdown 编辑器 */
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Markdown 笔记…"
                aria-label="笔记编辑"
                className={`${INPUT_CLS} min-h-24 w-full p-3 font-mono text-base`}
              />
            ) : (
              /* Markdown 预览 */
              <MarkdownView source={word.noteMd} />
            )}
          </div>

          {/* AI 笔记 */}
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              {/* 小节标题 */}
              <h4 className="text-title-sm text-on-surface">AI 笔记</h4>
              {/* AI 笔记生成按钮（pending 全程禁用，防重复建任务） */}
              <button onClick={onGenNote} disabled={notePending} className={genBtnCls(hasAiNote, notePending)}>
                <span aria-hidden className="material-symbols-outlined text-sm">
                  {notePending ? 'hourglass_top' : 'auto_awesome'}
                </span>
                {noteLabel}
              </button>
            </div>
            {/* AI 笔记生成失败提示 */}
            {noteError && (
              <p role="alert" className="mb-1.5 text-label-md text-destructive">
                生成失败：{noteError}
              </p>
            )}
            {/* 上次生成失败且本页没有更新的失败信息：留痕说明（可重新生成） */}
            {word.aiNoteStatus === 'failed' && !noteError && (
              <p className="mb-1.5 text-body-sm text-destructive">上次生成失败，可重新生成</p>
            )}
            {word.aiNoteStatus === 'pending' ? (
              /* 生成中（任务在途，可留在此页等或稍后回看） */
              <p className="text-body-sm text-ochre">AI 笔记生成中…（可在本页等待，或稍后回来查看）</p>
            ) : word.aiNoteMd ? (
              /* 已生成：Markdown 渲染 */
              <MarkdownView source={word.aiNoteMd} />
            ) : (
              /* 尚未生成 */
              <p className="text-body-sm text-on-surface-variant">尚未生成（需在设置页配置 LLM 档案）</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
