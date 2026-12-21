'use client';

/**
 * 「听写」标签页（需求 10：两种模式切换 —— 选词拼句 / 完整句子听写）
 *
 * - 选词拼句：当前句的词块（种子洗牌可复现 + 邻句干扰词）按序点选拼句，即时校验
 * - 全句听写：听句（可重听/慢速）→ 输入 → core.diffSentence 逐词判分（typo 宽容）
 * - 句间导航：上一句/下一句；跳转当前播放句
 */

import { useMemo, useState } from 'react';
import { extractWords, seededShuffle, diffSentence, type SentenceDiff, type WordDiffStatus } from '@pinglc/core';
import { usePlayer } from '@/features/player/store';
import { playSentenceOnce } from './playUtils';
import type { CueDTO } from '@/lib/api';
import { INPUT_CLS } from '@/lib/ui-classes';

/** 听写模式 */
type DictationMode = 'assembly' | 'full';

/** 逐词判分着色单表（早返回查表替代嵌套三元）：correct 竹青 / typo 赭褐 /
 *  extra 多写删除线 / wrong·missing 漏写错写波浪线 */
const DIFF_TONE: Record<WordDiffStatus, string> = {
  correct: 'text-shell-bamboo',
  typo: 'text-ochre',
  extra: 'text-destructive line-through',
  wrong: 'text-destructive underline decoration-wavy',
  missing: 'text-destructive underline decoration-wavy',
};

/**
 * 听写标签页
 * @param props.cues 全部句段
 */
export function DictationTab({ cues }: { cues: CueDTO[] }) {
  const activeCueIndex = usePlayer((s) => s.activeCueIndex);
  const [mode, setMode] = useState<DictationMode>('assembly');
  // 听写自持进度（不跟随播放切换；从当前句起）
  const [index, setIndex] = useState(() => Math.max(0, activeCueIndex));
  const cue = cues[index];

  /* ---------- 选词拼句 ---------- */
  // 词块 = 当前句全部词 + 邻句抽 2-4 个干扰词；种子 = material-cue-mode（重试/刷新同排列）
  const [seedSalt, setSeedSalt] = useState(0);
  const tiles = useMemo(() => {
    if (!cue) return [];
    const words = extractWords(cue.textEn);
    // 干扰词：从相邻句抽（当前句没有的）
    const neighbors = [cues[index - 1], cues[index + 1]].filter(Boolean) as CueDTO[];
    const pool = new Set<string>();
    for (const n of neighbors) {
      for (const w of extractWords(n.textEn)) {
        const lower = w.toLowerCase();
        if (!words.some((x) => x.toLowerCase() === lower) && pool.size < 3) pool.add(w);
      }
    }
    return seededShuffle([...words, ...pool], `${cue.materialId}-${cue.id}-assembly-${seedSalt}`);
  }, [cue, cues, index, seedSalt]);
  const [picked, setPicked] = useState<number[]>([]);
  const [checked, setChecked] = useState(false);

  /* ---------- 全句听写 ---------- */
  const [typed, setTyped] = useState('');
  const [diff, setDiff] = useState<SentenceDiff | null>(null);

  /** 切句重置 */
  const goto = (i: number) => {
    const clamped = Math.min(cues.length - 1, Math.max(0, i));
    setIndex(clamped);
    setPicked([]);
    setChecked(false);
    setTyped('');
    setDiff(null);
  };

  /** 原文词表（单次分词，供校验与着色共用——旧实现每词重算 O(n²)） */
  const targetWords = useMemo(() => (cue ? extractWords(cue.textEn) : []), [cue]);

  /** 拼句校验（用户已选词序 vs 原文词序，大小写宽容；换句瞬间索引错位不崩） */
  const assemblyCorrect =
    cue != null &&
    picked.length === targetWords.length &&
    picked.every((ti, i) => (tiles[ti] ?? '').toLowerCase() === (targetWords[i] ?? '').toLowerCase());

  /** 拼装槽词块样式（状态色一处给全，元素上不叠第二个 text-*）：未判分中性 /
   *  整体正确绿；否则逐位对错红绿（空值兜底替代裸断言） */
  const slotClass = (ti: number, pos: number): string => {
    if (!checked) return 'border-transparent text-on-surface';
    if (assemblyCorrect) return 'border-shell-bamboo text-shell-bamboo';
    return (targetWords[pos] ?? '').toLowerCase() === (tiles[ti] ?? '').toLowerCase()
      ? 'border-shell-bamboo text-shell-bamboo'
      : 'border-destructive text-destructive';
  };

  /** 听当前句 */
  const listen = () => {
    if (cue) playSentenceOnce(cue.startMs, cue.endMs);
  };

  if (!cue) {
    return <div className="py-16 text-center text-body-sm text-on-surface-variant">暂无句段</div>;
  }

  return (
    /* 听写容器 */
    <div className="flex flex-col gap-4 py-4">
      {/* 模式切换（需求 10：两种模式；药丸轨同导入页签） */}
      <div className="flex rounded-[8px] bg-surface-container-low p-1 text-label-md text-on-surface-variant">
        <button
          onClick={() => setMode('assembly')}
          className={`flex-1 rounded-sm px-3 py-1.5 transition-colors ${mode === 'assembly' ? 'bg-surface-container-lowest font-semibold text-shell-seal shadow-sm' : 'hover:text-on-surface'}`}
        >
          选词拼句
        </button>
        <button
          onClick={() => setMode('full')}
          className={`flex-1 rounded-sm px-3 py-1.5 transition-colors ${mode === 'full' ? 'bg-surface-container-lowest font-semibold text-shell-seal shadow-sm' : 'hover:text-on-surface'}`}
        >
          全句听写
        </button>
      </div>

      {/* 句导航 + 听句 */}
      <div className="flex items-center gap-2 text-label-md">
        <button onClick={() => goto(index - 1)} disabled={index === 0} className="rounded-sm bg-surface-container px-3 py-1.5 text-label-md text-on-surface transition-colors hover:bg-surface-container-high disabled:opacity-40">
          ‹ 上一句
        </button>
        <span className="text-label-md text-outline">
          第 {index + 1}/{cues.length} 句
        </span>
        <button
          onClick={() => goto(activeCueIndex)}
          className="rounded-sm border border-shell-seal/40 px-2.5 py-1 text-label-md text-shell-seal transition-colors hover:bg-shell-seal hover:text-on-shell-seal"
          title="跳到播放位置"
        >
          回到播放句
        </button>
        <button onClick={() => goto(index + 1)} disabled={index >= cues.length - 1} className="ml-auto rounded-sm bg-surface-container px-3 py-1.5 text-label-md text-on-surface transition-colors hover:bg-surface-container-high disabled:opacity-40">
          下一句 ›
        </button>
      </div>

      {/* 听句按钮（大目标触控） */}
      <button
        onClick={listen}
        className="flex items-center justify-center gap-2 rounded-[8px] bg-surface-container-lowest py-3.5 text-body-sm font-medium text-on-surface shadow-sm transition-shadow hover:shadow-md"
      >
        <span className="material-symbols-outlined text-2xl text-shell-seal">volume_up</span>
        听本句（自动停在句尾）
      </button>

      {mode === 'assembly' ? (
        /* —— 选词拼句 —— */
        <div className="flex flex-col gap-4">
          {/* 拼装槽：已选词序 */}
          <div className="flex min-h-14 flex-wrap items-center gap-1.5 rounded-[8px] border border-dashed border-outline-variant/60 bg-surface-container-low p-2.5">
            {picked.length === 0 && <span className="px-1 text-body-sm text-on-surface-variant">点下方词块，按听到的顺序拼出句子…</span>}
            {picked.map((ti, pos) => (
              <button
                key={`${ti}-${pos}`}
                onClick={() => {
                  if (!checked) setPicked(picked.filter((_, p) => p !== pos));
                }}
                className={`rounded-sm border bg-surface-container-lowest px-2.5 py-1.5 font-serif text-body-sm shadow-sm ${slotClass(ti, pos)}`}
              >
                {tiles[ti]}
              </button>
            ))}
          </div>
          {/* 词块池 */}
          <div className="flex flex-wrap gap-1.5">
            {tiles.map((w, ti) => (
              <button
                key={ti}
                disabled={picked.includes(ti) || checked}
                onClick={() => setPicked([...picked, ti])}
                className="rounded-sm border bg-surface-container-lowest px-3 py-2 font-serif text-body-sm shadow-sm transition-colors hover:bg-surface-container-low disabled:opacity-25"
              >
                {w}
              </button>
            ))}
          </div>
          {/* 校验结果与操作 */}
          {checked ? (
            <div className={`rounded-sm border p-3 text-body-sm ${assemblyCorrect ? 'border-shell-bamboo/40 bg-shell-bamboo/10 text-shell-bamboo' : 'border-destructive/40 bg-destructive/5 text-destructive'}`}>
              {assemblyCorrect ? '✓ 拼对了！' : '× 顺序或用词有误（红块位置不对），再试一次'}
            </div>
          ) : null}
          <div className="flex gap-2">
            {!checked ? (
              <button
                onClick={() => setChecked(true)}
                disabled={picked.length === 0}
                className="flex-1 rounded-sm bg-shell-seal py-2.5 text-body-sm text-on-shell-seal shadow-sm transition-colors hover:bg-primary disabled:opacity-40"
              >
                校验
              </button>
            ) : (
              <>
                <button
                  onClick={() => {
                    setPicked([]);
                    setChecked(false);
                    setSeedSalt((s) => s + 1); // 重洗（新种子）
                  }}
                  className="flex-1 rounded-sm bg-surface-container py-2.5 text-body-sm text-on-surface transition-colors hover:bg-surface-container-high"
                >
                  重洗词块
                </button>
                <button onClick={() => goto(index + 1)} className="flex-1 rounded-sm bg-shell-seal py-2.5 text-body-sm text-on-shell-seal shadow-sm transition-colors hover:bg-primary">
                  下一句
                </button>
              </>
            )}
          </div>
        </div>
      ) : (
        /* —— 全句听写 —— */
        <div className="flex flex-col gap-3">
          <textarea
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              setDiff(null);
            }}
            placeholder="听写整句（大小写与标点不判）…"
            className={`${INPUT_CLS} min-h-24 w-full p-3 font-serif text-base`}
          />
          {diff && (
            /* 逐词判分展示 */
            <div className="flex flex-wrap gap-1.5 rounded-[8px] bg-surface-container-low p-3">
              {diff.items.map((it, i) => (
                <span
                  key={i}
                  className={DIFF_TONE[it.status]}
                  title={`${it.status}${it.typed && it.target ? `（你写 ${it.typed}）` : ''}`}
                >
                  {it.target || it.typed}
                </span>
              ))}
              <span className="ml-auto self-center text-body-sm text-on-surface-variant">
                得分 {Math.round(diff.score * 100)}{diff.exact ? ' · 全对！' : ''}
              </span>
            </div>
          )}
          <div className="flex gap-2">
            <button
              onClick={() => setDiff(diffSentence(cue.textEn, typed))}
              disabled={!typed.trim()}
              className="flex-1 rounded-sm bg-shell-seal py-2.5 text-body-sm text-on-shell-seal shadow-sm transition-colors hover:bg-primary disabled:opacity-40"
            >
              判分
            </button>
            <button
              onClick={() => {
                setTyped('');
                setDiff(null);
              }}
              className="rounded-sm bg-surface-container px-4 py-2.5 text-body-sm text-on-surface transition-colors hover:bg-surface-container-high"
            >
              重写
            </button>
            {diff && (
              <button onClick={() => goto(index + 1)} className="rounded-sm bg-shell-seal px-4 py-2.5 text-body-sm text-on-shell-seal shadow-sm transition-colors hover:bg-primary">
                下一句
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
