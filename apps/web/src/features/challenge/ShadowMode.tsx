'use client';

/**
 * 跟读评分 / 影子跟读玩法（需求 17 玩法三、四，共用组件）
 *
 * - shadow_score（跟读评分）：先听原句 → 录音 → AI 评分
 * - shadowing（影子跟读）：原句播放与录音同时开始（同步跟读），句尾自动停，同法评分
 * 评分双路径（/api/cues/:id/shadow-score 自动路由）：配置口语评测档案时走云端
 * SOE（三维分 + 词级着色）；否则本地 STT 近似评分（词级 diff）。
 */

import { useState } from 'react';
import type { ShadowScoreDTO, SpeechEvalWord } from '@pinglc/core';
import { api } from '@/lib/api';
import type { CueDTO } from '@/lib/api';
import { useRecorder } from '@/features/practice/useRecorder';
import { playSentenceOnce, stopPlayback } from '@/features/practice/playUtils';
import { ChallengeShell, MODE_CARD_BASE, MODE_CARD_BTN, MODE_PRIMARY_BTN, useChallengeRun } from './ChallengeShell';
import type { RecorderState } from '@/features/practice/useRecorder';

/** 评分响应（契约见 @pinglc/core ShadowScoreDTO） */
type ScoreResp = ShadowScoreDTO;

/**
 * 词级徽标着色：按评测 matchTag 与词准确度
 * matchTag 语义（腾讯 SOE）：0 匹配 / 1 增读 / 2 漏读 / 3 错读 / 4 未录入
 * @param w 词级评分
 */
function wordChipClass(w: SpeechEvalWord): string {
  if (w.matchTag === 2) return 'text-outline line-through'; // 漏读：该读没读
  if (w.matchTag === 1 || w.matchTag === 3) return 'text-destructive'; // 增读/错读
  if (w.matchTag === 4) return 'text-outline'; // 未录入：评测词典无此词，中性灰
  return w.accuracy >= 80 ? 'text-shell-bamboo' : 'text-ochre'; // 匹配词：按准确度分色
}

/**
 * 评分分色的档位文案与色调（按分数三档，早返回不嵌套三元）
 * @param score 评分（0~100）
 * @returns [评语, 分数字色类]
 */
function scoreVerdict(score: number): [string, string] {
  if (score >= 80) return ['发音清晰，词句完整', 'text-shell-bamboo'];
  if (score >= 60) return ['大体正确，注意漏词或发音', 'text-ochre'];
  return ['再练一遍——漏词较多或发音不清', 'text-destructive'];
}

/**
 * 录音键的图标与文案（早返回不嵌套三元）：录音中 = 停止；影子跟读 = 同步起播；否则 = 录音
 * @param mode      玩法模式
 * @param state     录音器状态
 * @param elapsedMs 已录时长
 */
function recordFace(mode: 'shadow_score' | 'shadowing', state: RecorderState, elapsedMs: number): { icon: string; label: string } {
  if (state === 'recording') return { icon: 'stop_circle', label: `停止 ${(elapsedMs / 1000).toFixed(1)}s` };
  if (mode === 'shadowing') return { icon: 'play_circle', label: '同步跟读（播放+录音）' };
  return { icon: 'mic', label: '录音跟读' };
}

/**
 * 跟读玩法（双模式）
 * @param props.mode shadow_score=先听后读；shadowing=同步跟读
 */
export function ShadowMode({
  cues,
  materialId,
  mode,
  onExit,
}: {
  cues: CueDTO[];
  materialId: number;
  mode: 'shadow_score' | 'shadowing';
  onExit: () => void;
}) {
  const run = useChallengeRun(cues.length);
  const cue = cues[run.current];
  const [result, setResult] = useState<ScoreResp | null>(null);
  const [scoring, setScoring] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** 录音完成 → 提交评分 */
  const recorder = useRecorder({
    onDone: async (r) => {
      if (!cue) return;
      setScoring(true);
      setError(null);
      try {
        const resp = await fetch(`/api/cues/${cue.id}/shadow-score`, {
          method: 'POST',
          body: r.blob,
        });
        const data = (await resp.json()) as ScoreResp & { error?: string };
        if (!resp.ok || data.error) throw new Error(data.error ?? '评分失败');
        setResult(data);
      } catch (err) {
        // 场景兜底文案保留不加前缀：服务端可能回同名「评分失败」，叠词反而难读（QA TC-S07-020 按原文契约）
        setError(err instanceof Error && err.message ? err.message : '评分失败');
      } finally {
        setScoring(false);
      }
    },
  });

  const startRecording = () => {
    if (!cue) return;
    setResult(null);
    if (mode === 'shadowing') {
      // 影子跟读：先等录音就绪（首次还需过权限框，耗时不定）再起播——旧实现
      // 播放先跑、录音晚几百毫秒，句首必错位、评分白扣准确度
      void recorder.start().then(() => playSentenceOnce(cue.startMs, cue.endMs));
    } else {
      void recorder.start();
    }
  };

  const next = (score: number) => {
    setResult(null);
    setError(null);
    stopPlayback();
    run.advance(score);
    if (run.current + 1 >= cues.length) {
      const total = [...run.scores, score];
      // 经 api() 统一错误契约，失败告警不静默（结算视图不渲染 children）
      void api(`/api/materials/${materialId}/challenge`, {
        method: 'POST',
        body: JSON.stringify({ mode, score: Math.round(total.reduce((a, b) => a + b, 0) / total.length) }),
      }).catch((err: unknown) => console.warn('闯关成绩上报失败（不影响本轮）', err));
    }
  };

  if (!cue) return null;
  /* 录音键图标 / 文案（录音态与玩法模式共同决定） */
  const face = recordFace(mode, recorder.state, recorder.elapsedMs);

  return (
    <ChallengeShell
      cues={cues}
      title={mode === 'shadowing' ? '影子跟读' : '跟读评分'}
      current={run.current}
      onExit={onExit}
      finished={run.finished}
      finalScore={run.scores.length ? Math.round(run.scores.reduce((a, b) => a + b, 0) / run.scores.length) : null}
      onRestart={run.restart}
    >
      {/* 原句对照（白卡） */}
      <div className="rounded-[8px] bg-surface-container-lowest p-4 shadow-sm">
        {/* 英文原句 */}
        <p className="font-serif text-lg leading-relaxed text-on-surface">{cue.textEn}</p>
        {/* 中文译文 */}
        {cue.textZh && <p className="mt-1 text-body-sm text-on-surface-variant">{cue.textZh}</p>}
      </div>

      {/* 操作区：听（仅 shadow_score）/ 录 / 停 */}
      <div className={`grid gap-2 ${mode === 'shadow_score' ? 'grid-cols-2' : 'grid-cols-1'}`}>
        {/* 先听原句（录音中禁用） */}
        {mode === 'shadow_score' && (
          <button
            type="button"
            onClick={() => playSentenceOnce(cue.startMs, cue.endMs)}
            disabled={recorder.state === 'recording'}
            className={MODE_CARD_BTN}
          >
            <span aria-hidden className="material-symbols-outlined text-2xl text-shell-seal">volume_up</span>
            先听原句
          </button>
        )}
        {/* 录音 / 停止（录音中换破红实底） */}
        <button
          type="button"
          onClick={() => (recorder.state === 'recording' ? recorder.stop() : startRecording())}
          className={`${MODE_CARD_BASE} shadow-sm transition-colors ${
            recorder.state === 'recording'
              ? 'bg-destructive text-destructive-foreground'
              : 'bg-shell-seal text-on-shell-seal hover:bg-primary'
          }`}
        >
          {/* 录音键图标 */}
          <span aria-hidden className="material-symbols-outlined text-2xl">{face.icon}</span>
          {/* 录音键文案（录音中带已录秒数） */}
          <span>{face.label}</span>
        </button>
      </div>

      {/* 录音器错误（权限 / HTTPS） */}
      {recorder.error && (
        <p role="alert" className="rounded-sm border border-destructive/40 bg-destructive/5 p-3 text-label-md text-destructive">
          {recorder.error}
        </p>
      )}
      {/* AI 评分进行中 */}
      {scoring && <p className="text-center text-label-md text-ochre">AI 评分中…</p>}
      {/* 评分失败原因 */}
      {error && (
        <p role="alert" className="rounded-sm border border-destructive/40 bg-destructive/5 p-3 text-label-md text-destructive">
          {error}
        </p>
      )}

      {/* 评分结果（白卡） */}
      {result && (
        <div className="rounded-[8px] bg-surface-container-lowest p-4 shadow-sm">
          {/* 分数行：大字分数 + 评语 / 听到你说 / 备注 */}
          <div className="flex items-center gap-3">
            {/* 分数（按分数三档着色） */}
            <span className={`font-serif text-headline-lg ${scoreVerdict(result.score)[1]}`}>{result.score}</span>
            {/* 评语文本 */}
            <div className="text-label-md text-on-surface-variant">
              {/* 评语 */}
              <p className="text-body-sm text-on-surface">{scoreVerdict(result.score)[0]}</p>
              {/* 本地近似评分：识别到的内容 */}
              {result.heard && <p className="mt-1 italic">听到你说：{result.heard.slice(0, 120)}</p>}
              {/* 引擎备注（如降级说明） */}
              {result.note && <p className="mt-1">{result.note}</p>}
            </div>
          </div>
          {/* 云端口语评测：三维分 + 词级着色（绿=好 黄=待改进 红=增读/错读 灰删除=漏读 灰=未收录） */}
          {result.engine === 'soe' && result.detail && (
            <>
              {/* 三维分：准确 / 流利 / 完整 */}
              <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-surface-container-high pt-3 text-label-md text-on-surface-variant">
                {/* 准确度（0~100） */}
                <span>准确 <b className="text-on-surface">{Math.round(result.detail.accuracy)}</b></span>
                {/* 流利度（0~100） */}
                <span>流利 <b className="text-on-surface">{Math.round(result.detail.fluency)}</b></span>
                {/* 完成度（0~1，展示为百分比） */}
                <span>完整 <b className="text-on-surface">{Math.round(result.detail.completion * 100)}%</b></span>
              </div>
              {/* 词级徽标排 */}
              {result.detail.words.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-x-2 gap-y-1 font-serif text-base leading-relaxed">
                  {/* 逐词徽标：着色规则见 wordChipClass（悬停看准确度） */}
                  {result.detail.words.map((w, i) => (
                    <span key={`${w.word}-${i}`} className={wordChipClass(w)} title={`准确度 ${Math.round(w.accuracy)}`}>
                      {w.word}
                    </span>
                  ))}
                </div>
              )}
              {/* 图例 */}
              <p className="mt-2 text-label-sm text-outline">
                灰删除线=漏读 · 红=增读/错读 · 灰=未收录词 · 黄=待改进 · 绿=良好
              </p>
            </>
          )}
          {/* 下一句：成绩取本次评分 */}
          <button type="button" onClick={() => next(result.score)} className={`${MODE_PRIMARY_BTN} mt-3 w-full`}>
            下一句
          </button>
        </div>
      )}
    </ChallengeShell>
  );
}
