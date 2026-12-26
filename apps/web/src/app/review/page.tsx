'use client';

/**
 * 智能复习页（需求 18：多题型训练牢记生词，FSRS-6 调度）
 *
 * 题型按词自适应（种子确定）：
 * - cloze 原句挖空（有原句时）：原句中目标词挖空 → 4 选 1
 * - listen 听音选词：TTS 朗读 → 4 词选 1
 * - meaning 释义选词（有 AI 笔记时）：中文释义 → 4 词选 1
 * 答后四档评分（again/hard/good/easy）→ FSRS 调度 → 下一词。
 * 「忘了」的词 FSRS 会排到明天（当日不再调度），当日内由「再练遗忘词」
 * 重学一轮——纯本地重看，不写 FSRS 状态。
 * 视觉：案头壳稿冷灰词汇，与首页同构（页头 = 面包屑 + 衬线题名；题干 / 结算 = 白卡；
 * 选项 = 白卡瓦片，答对竹青 / 误选破红）。
 */

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { seededPick, seededShuffle, type SRating } from '@pinglc/core';
import { api } from '@/lib/api';
import { errMsg } from '@/lib/format';
import { ttsAudioUrl } from '@/lib/ttsUrl';
import { escapeRegExp } from '@/lib/regexp';

/** 队列项（与 /api/review/queue 响应契约一致） */
interface QueueItem {
  wordId: number;
  lemma: string;
  displayForm: string;
  aiNoteMd: string | null;
  reps: number;
  isNew: boolean;
  cueText: string | null;
}

/** 队列响应 */
interface QueueResp {
  queue: QueueItem[];
  pool: string[];
  stats: { totalWords: number; dueCount: number; newCount: number };
}

/** 从 AI 笔记里抽「释义」首行（粗解析，够用）。题干按纯文本展示，标记要去掉：成对剥
 *  「**粗体**」与行首「*强调*」对（开闭标记须紧贴非空白——`2 ** 3 和 **粗**` 只配上真
 *  那一对，孤星算式不动）；强调对必须先于列表符剥，否则 ^[-*] 会把「*n.*」的开星当
 *  列表符吃掉，残成「n.*」。再去列表符（- / *，后接空白可有可无，「-n.」也覆盖）。
 *  截断按码点数，emoji 不截半 */
function extractMeaning(aiNote: string | null): string | null {
  if (!aiNote) return null;
  const m = aiNote.match(/##\s*释义\s*\n+([\s\S]*?)(?:\n\n|\n##|$)/);
  if (!m) return null;
  const line = m[1]!
    .trim()
    .split('\n')[0]!
    .replace(/\*\*(\S(?:[^*]*\S)?)\*\*/g, '$1')
    .replace(/^\*(\S(?:[^*]*\S)?)\*/, '$1')
    .replace(/^[-*]\s*/, '')
    // 列表符后可能再跟强调对（「- *n.* 名词」）：行首强调对先剥不到它，剥完列表符补一次
    .replace(/^\*(\S(?:[^*]*\S)?)\*/, '$1')
    .trim();
  return line.length > 2 ? Array.from(line).slice(0, 60).join('') : null;
}

/** 四档评分钮（需求 18：按记忆程度）：[档位, 文案, 配色类]——每档各给全套配色类，
 *  禁止四档共用一个前景色（描边档没有底色，共用浅色前景会让文字融进页底） */
const RATINGS: ReadonlyArray<readonly [SRating, string, string]> = [
  ['again', '忘了', 'bg-destructive text-destructive-foreground hover:bg-primary-hover'],
  ['hard', '困难', 'border border-ochre/50 text-ochre hover:bg-ochre/10'],
  ['good', '记得', 'border border-shell-bamboo/60 text-shell-bamboo hover:bg-shell-bamboo/10'],
  ['easy', '轻松', 'border border-surface-container-high bg-surface-container-lowest text-on-surface hover:bg-surface-container-low'],
];

/**
 * 选项状态（早返回拍平，不嵌套三元）：未答 = idle；作答后正确答案（无论是否选中）= right；
 * 误选项 = wrong；其余无关项 = idle
 * @param opt    本选项词
 * @param picked 已选项（null = 未作答）
 * @param isRight 本选项是否正确答案
 */
function optionState(opt: string, picked: string | null, isRight: boolean): 'idle' | 'right' | 'wrong' {
  if (picked === null) return 'idle';
  if (isRight) return 'right';
  return opt === picked ? 'wrong' : 'idle';
}

/**
 * 选项钮着色（早返回拍平三态：答对 / 揭示的正确答案 = 竹青染底；误选 = 破红染底；其余中性）
 * @param state 选项状态
 */
function optionTone(state: 'idle' | 'right' | 'wrong'): string {
  if (state === 'right') return 'bg-shell-bamboo/10 text-shell-bamboo';
  if (state === 'wrong') return 'bg-destructive/10 text-destructive';
  return 'bg-surface-container-lowest text-on-surface';
}

/**
 * 复习页组件
 */
export default function ReviewPage() {
  const [index, setIndex] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  /** 本轮标记「忘了」的词（结算后可「再练遗忘词」） */
  const [againItems, setAgainItems] = useState<QueueItem[]>([]);
  /** 再练轮队列（null=普通轮；再练轮不写 FSRS，只本地重看） */
  const [relearnItems, setRelearnItems] = useState<QueueItem[] | null>(null);

  // gcTime 0：离开页面即弃缓存——重新进入必取新队列，杜绝把上轮旧快照
  // （刚复习完的词已被推到未来）再次播种成题
  const queueQuery = useQuery({
    queryKey: ['review-queue'],
    queryFn: () => api<QueueResp>('/api/review/queue?limit=20'),
    gcTime: 0,
  });
  // 本轮快照：session 为空且不在「重启中」时才播种——中途任何 refetch
  // （断线重连等）都不换题也不换干扰池（pool 随机抽样后若中途 refetch 换池，
  // 当前题的选项会被整组换掉、与已选 picked 错位）；「再来一轮」置重启旗标
  // 防旧缓存回灌，待 refetch 返回的新数据显式播种
  const [session, setSession] = useState<{ items: QueueItem[]; pool: string[] } | null>(null);
  const restarting = useRef(false);
  useEffect(() => {
    if (!restarting.current && session === null && queueQuery.data) {
      setSession({ items: queueQuery.data.queue, pool: queueQuery.data.pool });
    }
  }, [session, queueQuery.data]);
  const items = relearnItems ?? session?.items ?? [];
  // 池引用稳定化（快照后不变；?? [] 的空数组需 memo，防抖动 drill 依赖）
  const pool = useMemo(() => session?.pool ?? [], [session]);
  const item = items[index];

  /** 本词题型（种子确定）：优先级 cloze > listen > meaning，按词与轮次散列 */
  const drill = useMemo(() => {
    if (!item) return null as null | { type: 'cloze' | 'listen' | 'meaning'; options: string[]; stem: string };
    const meaning = extractMeaning(item.aiNoteMd);
    const types: Array<'cloze' | 'listen' | 'meaning'> = [];
    if (item.cueText && new RegExp(`\\b${escapeRegExp(item.lemma)}\\w*\\b`, 'i').test(item.cueText)) types.push('cloze');
    types.push('listen');
    if (meaning) types.push('meaning');
    const type = types[index % types.length]!;
    // 干扰项：池中种子采样 3 个（排除同词；seededPick 只做 3 次交换，
    // 不必整池洗牌 200 词）
    const distractors = seededPick(
      pool.filter((p) => p !== item.lemma),
      3,
      `${item.wordId}-${index}`
    );
    const options = seededShuffle([item.lemma, ...distractors], `${item.wordId}-opt-${index}`);
    const stem =
      type === 'cloze'
        ? item.cueText!.replace(new RegExp(`\\b(${escapeRegExp(item.lemma)}\\w*)\\b`, 'i'), '＿＿＿')
        : type === 'meaning'
          ? meaning!
          : '';
    return { type, options, stem };
  }, [item, index, pool]);

  /** 评分提交（仅普通轮；再练轮不写 FSRS） */
  const answer = useMutation({
    mutationFn: (rating: SRating) =>
      api<{ scheduledDays: number }>(`/api/review/answer`, {
        method: 'POST',
        body: JSON.stringify({ wordId: item!.wordId, rating }),
      }),
    onSuccess: (_r, rating) => {
      if (rating === 'again') setAgainItems((prev) => [...prev, item!]);
      setPicked(null);
      setIndex((i) => i + 1);
    },
    // 失败静默是复习闭环核心写路径的大忌：isError 置位后卡片停在原处并提示
  });

  return (
    /* 页面容器：与首页同款冷灰页底；答题流窄列 */
    <div className="w-full bg-surface px-5 py-6 md:px-10 md:py-10 md:pb-16">
      <div className="mx-auto w-full max-w-2xl">
        {/* 页头：面包屑（词藏 → 静思复习）+ 题名 + 到期统计 + 进度计数 / 手册入口 */}
        <header className="mb-5 flex flex-wrap items-center gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            {/* 面包屑：上级页「文墨词札」+ 本页名 */}
            <nav
              aria-label="所在位置"
              className="flex items-center gap-2 text-label-md text-on-surface-variant"
            >
              <Link
                href="/words"
                className="flex items-center gap-1 transition-colors hover:text-shell-seal"
              >
                <span aria-hidden className="material-symbols-outlined text-base">history_edu</span>
                <span>文墨词札</span>
              </Link>
              <span aria-hidden className="text-outline/50">/</span>
              <span className="text-title-sm tracking-wide text-on-surface">静思复习</span>
            </nav>
            {/* 页标题 */}
            <h1 className="font-serif text-headline-md font-normal tracking-tight text-on-surface md:text-headline-lg">
              静思复习
            </h1>
            {/* 副标：FSRS 调度与到期统计 */}
            <p className="text-label-sm text-outline">
              FSRS-6 调度 · {queueQuery.data?.stats.dueCount ?? 0} 词到期
            </p>
          </div>
          {/* 右侧：进度计数 chip + 研习手册深研入口（当前词直达手册页） */}
          <div className="flex shrink-0 items-center gap-2">
            {/* 进度计数 */}
            <span className="rounded-sm bg-surface-container px-2.5 py-1 text-label-md tabular-nums text-on-surface-variant">
              {Math.min(index, items.length)} / {items.length}
            </span>
            {/* 手册深研入口（有当前词时出现）。新标签页打开：同标签页跳走会让复习页卸载，
                本轮未提交的作答丢失 */}
            {item && (
              <Link
                href={`/manual?wordId=${item.wordId}`}
                target="_blank"
                rel="noopener"
                prefetch={false}
                aria-label={`研习手册深研 ${item.displayForm}`}
                title="研习手册深研"
                className="flex size-9 items-center justify-center rounded-sm bg-surface-container text-on-surface-variant transition-colors hover:bg-surface-container-high hover:text-on-surface"
              >
                <span aria-hidden className="material-symbols-outlined">menu_book</span>
              </Link>
            )}
          </div>
        </header>

        {queueQuery.isLoading ? (
          /* 首次装载中 */
          <p className="py-16 text-center text-body-sm text-on-surface-variant">装载中…</p>
        ) : queueQuery.isError && session === null ? (
          /* 队列拉取失败且无快照可用：给出提示与重试入口（而非渲染空页）；
             已有本轮快照时后台 refetch 的瞬时失败不打断答题 */
          <div className="flex flex-col items-center rounded-[8px] bg-surface-container-lowest px-6 py-12 text-center shadow-sm">
            {/* 失败图标 */}
            <span aria-hidden className="material-symbols-outlined mb-2 text-4xl text-destructive">
              cloud_off
            </span>
            {/* 失败标题 */}
            <p className="font-serif text-headline-md text-on-surface">取题失败</p>
            {/* 失败原因 */}
            <p className="mt-1 text-body-sm text-on-surface-variant">{errMsg(queueQuery.error)}</p>
            {/* 重试：主按钮 */}
            <button
              type="button"
              onClick={() => void queueQuery.refetch()}
              className="mt-4 flex items-center gap-1.5 rounded-sm bg-shell-seal px-5 py-2 text-title-sm text-on-shell-seal transition-colors hover:bg-primary"
            >
              <span aria-hidden className="material-symbols-outlined text-lg">refresh</span>
              重试
            </button>
          </div>
        ) : queueQuery.isFetching && session === null ? (
          /* 缓存弃用后的重新取题 */
          <p className="py-16 text-center text-body-sm text-on-surface-variant">取题中…</p>
        ) : session !== null && items.length === 0 ? (
          /* 今日无待复习 */
          <div className="flex flex-col items-center rounded-[8px] bg-surface-container-lowest px-6 py-12 text-center shadow-sm">
            {/* 完成图标 */}
            <span aria-hidden className="material-symbols-outlined mb-2 text-4xl text-shell-bamboo">
              task_alt
            </span>
            {/* 标题 */}
            <p className="font-serif text-headline-md text-on-surface">今日无待复习</p>
            {/* 引导 */}
            <p className="mt-1 text-body-sm text-on-surface-variant">
              新收录的生词会立即进入队列；去播放页点词收藏吧。
            </p>
            {/* 去精读：主按钮 */}
            <Link
              href="/"
              className="mt-4 flex items-center gap-1.5 rounded-sm bg-shell-seal px-4 py-2 text-title-sm text-on-shell-seal transition-colors hover:bg-primary"
            >
              去精读
            </Link>
          </div>
        ) : session !== null && index >= items.length && items.length > 0 ? (
          /* 本轮结算（普通轮含「再练遗忘词」；再练轮收尾） */
          <div className="flex flex-col items-center rounded-[8px] bg-surface-container-lowest px-6 py-12 text-center shadow-sm">
            {/* 结算图标 */}
            <span aria-hidden className="material-symbols-outlined mb-2 text-4xl text-shell-bamboo">
              military_tech
            </span>
            {/* 结算标题 */}
            <p className="font-serif text-headline-md text-on-surface">
              {relearnItems !== null ? '再练完成' : '本轮完成'}
            </p>
            {/* 结算统计 */}
            <p className="mt-2 text-body-sm text-on-surface-variant">
              复习 {items.length} 词
              {relearnItems === null && againItems.length > 0 ? `，其中 ${againItems.length} 词标记「忘了」` : ''}
            </p>
            {/* 遗忘词清单 */}
            {relearnItems === null && againItems.length > 0 && (
              <p className="mt-1 text-label-md text-destructive">
                {againItems.map((a) => a.displayForm).join(' · ')}
              </p>
            )}
            {/* 结算动作组 */}
            <div className="mt-5 flex flex-wrap justify-center gap-3">
              {/* 再练遗忘词：同日重看一轮（不写 FSRS）；赭褐描边 = 进行中提醒 */}
              {relearnItems === null && againItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setIndex(0);
                    setPicked(null);
                    setRelearnItems(againItems);
                  }}
                  className="flex items-center gap-1.5 rounded-sm border border-ochre/50 px-5 py-2 text-title-sm text-ochre transition-colors hover:bg-ochre/10"
                >
                  <span aria-hidden className="material-symbols-outlined text-lg">replay</span>
                  再练遗忘词（{againItems.length}）
                </button>
              )}
              {/* 再来一轮：弃快照重取队列（次按钮） */}
              <button
                type="button"
                onClick={async () => {
                  setIndex(0);
                  setPicked(null);
                  setAgainItems([]);
                  setRelearnItems(null);
                  restarting.current = true; // 阻断 effect 用旧缓存回灌
                  setSession(null);
                  try {
                    // v5 refetch 失败不 reject（结果带 isError），此处按结果状态判定：
                    // 失败时 fresh.data 即上一份快照——回退旧队列可再战一轮，不白屏
                    const fresh = await queueQuery.refetch();
                    if (fresh.data) setSession({ items: fresh.data.queue, pool: fresh.data.pool });
                    else if (queueQuery.data) setSession({ items: queueQuery.data.queue, pool: queueQuery.data.pool });
                  } finally {
                    restarting.current = false;
                  }
                }}
                className="flex items-center gap-1.5 rounded-sm bg-surface-container px-5 py-2 text-title-sm text-on-surface transition-colors hover:bg-surface-container-high"
              >
                <span aria-hidden className="material-symbols-outlined text-lg">restart_alt</span>
                再来一轮
              </button>
              {/* 返回词藏：主按钮 */}
              <Link
                href="/words"
                className="flex items-center gap-1.5 rounded-sm bg-shell-seal px-5 py-2 text-title-sm text-on-shell-seal transition-colors hover:bg-primary"
              >
                回词藏
              </Link>
            </div>
          </div>
        ) : item && drill ? (
          /* 单词卡 */
          <div className="flex flex-col gap-4">
            {/* 新词/复习标记：新词中性 chip；复习中竹青 chip */}
            <span
              className={`self-start rounded-sm px-2.5 py-0.5 text-label-sm ${
                item.isNew ? 'bg-surface-container text-on-surface-variant' : 'bg-shell-bamboo/10 text-shell-bamboo'
              }`}
            >
              {item.isNew ? '新词' : `第 ${item.reps + 1} 次复习`}
            </span>

            {/* 题干：原句挖空 */}
            {drill.type === 'cloze' && (
              <div className="rounded-[8px] bg-surface-container-lowest p-5 shadow-sm">
                {/* 题型提示 */}
                <p className="mb-2 text-label-sm text-outline">原句挖空 —— 选出空缺的词</p>
                {/* 挖空句 */}
                <p className="font-serif text-lg leading-relaxed text-on-surface">{drill.stem}</p>
              </div>
            )}
            {/* 题干：听音辨词 */}
            {drill.type === 'listen' && (
              <div className="flex flex-col items-center rounded-[8px] bg-surface-container-lowest p-6 shadow-sm">
                {/* 题型提示 */}
                <p className="mb-3 text-label-sm text-outline">听音辨词 —— 选出你听到的词</p>
                {/* TTS 播放按钮（深朱圆钮） */}
                <button
                  type="button"
                  onClick={() => {
                    /* 版本化 URL：TTS 档案切换后不命中旧音色缓存 */
                    void ttsAudioUrl(item.displayForm).then((u) => {
                      new Audio(u).play().catch(() => undefined);
                    });
                  }}
                  className="flex size-16 items-center justify-center rounded-full bg-shell-seal text-on-shell-seal shadow-sm transition-colors hover:bg-primary"
                  aria-label="播放单词读音"
                >
                  <span aria-hidden className="material-symbols-outlined text-3xl">volume_up</span>
                </button>
                {/* 可反复听提示 */}
                <p className="mt-2 text-label-sm text-outline">可反复听</p>
              </div>
            )}
            {/* 题干：释义辨词 */}
            {drill.type === 'meaning' && (
              <div className="rounded-[8px] bg-surface-container-lowest p-5 shadow-sm">
                {/* 题型提示 */}
                <p className="mb-2 text-label-sm text-outline">释义辨词 —— 哪个词符合此义</p>
                {/* 释义 */}
                <p className="text-body-md text-on-surface">{drill.stem}</p>
              </div>
            )}

            {/* 选项（4 选 1；作答后禁用并着色反馈） */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {drill.options.map((opt) => {
                const isRight = opt === item.lemma;
                const state = optionState(opt, picked, isRight);
                return (
                  /* 单个选项瓦片：白卡；答对 / 正确答案竹青染底，误选破红染底，作答后无关项减淡 */
                  <button
                    key={opt}
                    type="button"
                    disabled={picked !== null}
                    aria-pressed={picked === opt}
                    onClick={() => setPicked(opt)}
                    className={`rounded-[8px] px-4 py-3 text-left font-serif text-headline-sm leading-snug shadow-sm transition-shadow enabled:hover:shadow-md ${
                      state === 'idle' && picked !== null ? 'opacity-50 ' : ''
                    }${optionTone(state)}`}
                  >
                    {opt}
                  </button>
                );
              })}
            </div>

            {/* 作答反馈与评分（选择后出现；再练轮只「继续」不评分） */}
            {picked !== null && (
              <div className="flex flex-col gap-2">
                {/* 对错反馈行 */}
                <p className="text-center text-body-sm text-on-surface-variant">
                  {picked === item.lemma ? '✓ 正确' : `× 正确答案：${item.lemma}`}
                  {relearnItems === null ? ' —— 你的记忆程度？' : ''}
                </p>
                {relearnItems !== null ? (
                  /* 再练轮：继续下一词（不写 FSRS） */
                  <button
                    type="button"
                    onClick={() => {
                      setPicked(null);
                      setIndex((i) => i + 1);
                    }}
                    className="rounded-sm bg-shell-seal py-2.5 text-label-md text-on-shell-seal shadow-sm transition-colors hover:bg-primary"
                  >
                    继续
                  </button>
                ) : (
                  /* 四档评分（需求 18：按记忆程度；配色见 RATINGS 单表） */
                  <div className="grid grid-cols-4 gap-2">
                    {RATINGS.map(([rating, label, cls]) => (
                      /* 单个评分按钮 */
                      <button
                        key={rating}
                        type="button"
                        onClick={() => answer.mutate(rating)}
                        disabled={answer.isPending}
                        className={`rounded-sm py-2.5 text-label-md transition-colors disabled:opacity-50 ${cls}`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
                {/* 评分提交失败提示（卡片停在原处，可直接重点） */}
                {answer.isError && (
                  <p role="alert" className="text-center text-label-md text-destructive">
                    提交失败：{errMsg(answer.error)}，答案尚未记录，请重试
                  </p>
                )}
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
