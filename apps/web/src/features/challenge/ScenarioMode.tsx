'use client';

/**
 * 情景实战玩法（需求 17 玩法六）
 *
 * 逐句：以原句为范例 → 用户结合自身情况仿写 → AI 点评（结构/纠错/地道改写）→ 下一句。
 * 成绩规则：完成全部仿写即 100（创作型玩法不按对错计分，重在完成与反馈）。
 */

import { useEffect, useState } from 'react';
import { MarkdownView } from '@/components/MarkdownView';
import { api } from '@/lib/api';
import type { CueDTO } from '@/lib/api';
import { INPUT_CLS } from '@/lib/ui-classes';
import { ChallengeShell, MODE_PRIMARY_BTN, useChallengeRun } from './ChallengeShell';

/**
 * 情景实战玩法
 */
export function ScenarioMode({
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
  const [text, setText] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 换句下标（解构为基本值供 effect 依赖；run 每次渲染都是新对象）
  const { current: runCurrent } = run;
  // 换句即清作答与点评：「再来一轮」不清本地态时，旧 feedback 会让结算后重开
  // 直接渲染上一轮的「我的仿写 + AI 批阅」面板并隐藏输入框，无法重新仿写
  useEffect(() => {
    setText('');
    setFeedback(null);
    setError(null);
  }, [runCurrent]);

  /** 提交仿写 → AI 点评 */
  const submit = async () => {
    if (!cue || !text.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ feedback: string }>(`/api/cues/${cue.id}/imitate`, {
        method: 'POST',
        body: JSON.stringify({ userText: text }),
      });
      setFeedback(r.feedback);
    } catch (err) {
      // 场景兜底文案保留不加前缀：服务端可能回同名「点评失败」，叠词反而难读（QA S07 按原文契约）
      setError(err instanceof Error && err.message ? err.message : '点评失败');
    } finally {
      setBusy(false);
    }
  };

  const next = () => {
    run.advance(100); // 完成即满分（创作型）
    if (run.current + 1 >= cues.length) {
      // 经 api() 统一错误契约，失败告警不静默（结算视图不渲染 children，
      // setError 不可见，控制台告警是此时唯一可见通道）
      void api(`/api/materials/${materialId}/challenge`, {
        method: 'POST',
        body: JSON.stringify({ mode: 'scenario', score: 100 }),
      }).catch((err: unknown) => console.warn('闯关成绩上报失败（不影响本轮）', err));
    }
  };

  if (!cue) return null;

  return (
    <ChallengeShell
      cues={cues}
      title="情景实战 · 仿写"
      current={run.current}
      onExit={onExit}
      finished={run.finished}
      finalScore={run.scores.length ? 100 : null}
      onRestart={run.restart}
    >
      {/* 范例句（白卡）：原句 + 译文 */}
      <div className="rounded-[8px] bg-surface-container-lowest p-4 shadow-sm">
        {/* 小节标签 */}
        <p className="mb-1 text-label-sm text-outline">范例原句</p>
        {/* 英文原句 */}
        <p className="font-serif text-lg leading-relaxed text-on-surface">{cue.textEn}</p>
        {/* 中文译文 */}
        {cue.textZh && <p className="mt-1 text-body-sm text-on-surface-variant">{cue.textZh}</p>}
      </div>

      {/* 仿写输入（点拨结果出现后收起） */}
      {!feedback && (
        <>
          {/* 仿写文本域 */}
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="用这个句式写你自己的情况…（中英混写也行，AI 会纠正英文）"
            aria-label="仿写输入"
            className={`${INPUT_CLS} min-h-28 w-full p-3 text-base`}
          />
          {/* 点拨失败提示 */}
          {error && (
            <p role="alert" className="rounded-sm border border-destructive/40 bg-destructive/5 p-3 text-label-md text-destructive">
              {error}
            </p>
          )}
          {/* 交 AI 批阅（空输入 / 批阅中禁用） */}
          <button
            type="button"
            onClick={() => void submit()}
            disabled={!text.trim() || busy}
            className={MODE_PRIMARY_BTN}
          >
            <span aria-hidden className="material-symbols-outlined text-lg">
              {busy ? 'hourglass_top' : 'auto_awesome'}
            </span>
            {busy ? 'AI 批阅中…' : '交 AI 批阅'}
          </button>
        </>
      )}

      {/* AI 点评 */}
      {feedback && (
        <>
          {/* 我的仿写（白卡） */}
          <div className="rounded-[8px] bg-surface-container-lowest p-4 shadow-sm">
            {/* 小节标签 */}
            <p className="mb-1 text-label-sm text-outline">我的仿写</p>
            {/* 仿写正文 */}
            <p className="text-body-sm text-on-surface">{text}</p>
          </div>
          {/* AI 批阅（竹青染底面板 = 正向反馈） */}
          <div className="rounded-[8px] bg-shell-bamboo/10 p-4">
            {/* 小节标签 */}
            <p className="mb-1 text-label-sm text-shell-bamboo">AI 批阅</p>
            {/* 批阅内容（Markdown 渲染） */}
            <MarkdownView source={feedback} />
          </div>
          {/* 下一句：完成即满分 */}
          <button type="button" onClick={next} className={MODE_PRIMARY_BTN}>
            下一句
          </button>
        </>
      )}
    </ChallengeShell>
  );
}
