'use client';

/**
 * 单句听写玩法（需求 17 玩法二）
 *
 * 逐句：听句（可重听）→ 默写 → diffSentence 词级判分；得分即本句成绩。
 */

import { useEffect, useState } from 'react';
import { diffSentence } from '@pinglc/core';
import { playSentenceOnce } from '@/features/practice/playUtils';
import { api } from '@/lib/api';
import type { CueDTO } from '@/lib/api';
import { INPUT_CLS } from '@/lib/ui-classes';
import { ChallengeShell, MODE_CARD_BTN, MODE_PRIMARY_BTN, diffTone, useChallengeRun } from './ChallengeShell';

/**
 * 单句听写玩法
 */
export function DictationMode({
  cues,
  materialId,
  onExit,
}: {
  cues: CueDTO[];
  materialId: number;
  onExit: () => void;
}) {
  const run = useChallengeRun(cues.length);
  const cue = cues[run.current];
  const [typed, setTyped] = useState('');
  const [result, setResult] = useState<ReturnType<typeof diffSentence> | null>(null);

  // 换句下标（解构为基本值供 effect 依赖；run 每次渲染都是新对象）
  const { current: runCurrent } = run;
  // 换句即清作答态（「再来一轮」restart 只重置状态机，本地作答须随之清理）
  useEffect(() => {
    setTyped('');
    setResult(null);
  }, [runCurrent]);

  const next = (score: number) => {
    run.advance(score);
    if (run.current + 1 >= cues.length) {
      const total = [...run.scores, score];
      // 经 api() 统一错误契约，失败告警不静默（结算视图不渲染 children）
      void api(`/api/materials/${materialId}/challenge`, {
        method: 'POST',
        body: JSON.stringify({ mode: 'dictation', score: Math.round(total.reduce((a, b) => a + b, 0) / total.length) }),
      }).catch((err: unknown) => console.warn('闯关成绩上报失败（不影响本轮）', err));
    }
  };

  if (!cue) return null;

  return (
    <ChallengeShell
      cues={cues}
      title="单句听写"
      current={run.current}
      onExit={onExit}
      finished={run.finished}
      finalScore={run.scores.length ? Math.round(run.scores.reduce((a, b) => a + b, 0) / run.scores.length) : null}
      onRestart={run.restart}
    >
      {/* 听句（可反复听；白卡动作钮） */}
      <button type="button" onClick={() => playSentenceOnce(cue.startMs, cue.endMs)} className={MODE_CARD_BTN}>
        <span aria-hidden className="material-symbols-outlined text-2xl text-shell-seal">volume_up</span>
        听本句（可反复听）
      </button>

      {/* 默写输入 */}
      <textarea
        value={typed}
        onChange={(e) => {
          setTyped(e.target.value);
          setResult(null);
        }}
        placeholder="默写整句…"
        aria-label="默写整句"
        disabled={!!result}
        className={`${INPUT_CLS} min-h-24 w-full p-3 font-serif text-base`}
      />

      {/* 判分结果（浅卡面板）：逐词着色 + 本句得分 */}
      {result && (
        <div className="flex flex-wrap gap-1.5 rounded-sm bg-surface-container-low p-3">
          {result.items.map((it, i) => (
            /* 单词判分徽标（悬停看你的拼写） */
            <span
              key={i}
              className={diffTone(it.status)}
              title={`${it.status}${it.typed && it.target ? `（你写 ${it.typed}）` : ''}`}
            >
              {it.target || it.typed}
            </span>
          ))}
          {/* 本句得分 */}
          <span className="ml-auto self-center text-label-sm text-outline">
            本句 {Math.round(result.score * 100)} 分
          </span>
        </div>
      )}

      {/* 操作排：判分并下一句（未判分）/ 下一句（已判分） */}
      <div className="flex gap-2">
        {!result ? (
          <button
            type="button"
            onClick={() => setResult(diffSentence(cue.textEn, typed))}
            disabled={!typed.trim()}
            className={`${MODE_PRIMARY_BTN} flex-1`}
          >
            判分并下一句
          </button>
        ) : (
          <button
            type="button"
            onClick={() => next(Math.round(result.score * 100))}
            className={`${MODE_PRIMARY_BTN} flex-1`}
          >
            下一句
          </button>
        )}
      </div>
    </ChallengeShell>
  );
}
