'use client';

/**
 * 「测验」标签页（需求 12：选择题、填空题、问答题）
 *
 * 流程：生成（LLM 任务，轮询进度）→ 作答（逐题交互）→ 交卷判分（服务端）
 * → 问答自评（对照参考答案「掌握/未掌握」，两段式）→ 成绩与解析 → 错题回顾。
 * 重新出题会替换当前测验，走共享确认弹窗（ConfirmDialog）二次确认。
 */

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { api, type JobDTO } from '@/lib/api';
import { errMsg } from '@/lib/format';
import { isLoadFailure } from '@/lib/queries';
import { quizTypeLabel } from '@/lib/quiz';
import { INPUT_CLS, PRIMARY_BTN_SM, SECONDARY_BTN_SM } from '@/lib/ui-classes';

/**
 * 选择题选项钮着色（交卷判对 → 误选 → 已选 → 默认；早返回拍平多态，
 * 底色/文字色一处给全不在元素上重复）
 */
function optionTone(right: boolean, wrongPick: boolean, picked: boolean): string {
  if (right) return 'border-shell-bamboo bg-shell-bamboo/10 text-shell-bamboo';
  if (wrongPick) return 'border-destructive bg-destructive/5 text-destructive';
  if (picked) return 'border-shell-seal bg-primary-fixed/50 text-shell-seal';
  return 'border-surface-container-high text-on-surface hover:bg-surface-container-low';
}

/** 测验数据（与 lib/quiz 的 zod schema 对应的客户端形态） */
type QQuizData = {
  title: string;
  questions: Array<
    | { type: 'choice'; stem: string; options: string[]; answer: number; explanation: string }
    | { type: 'cloze'; sentence: string; answer: string; hint?: string; explanation: string }
    | { type: 'qa'; question: string; referenceAnswer: string; explanation?: string }
  >;
};

/** 判分结果项（attemptId 供问答自评回写） */
interface GradeResult {
  index: number;
  correct: boolean;
  reference?: string;
  attemptId: number;
}

/** 错题形态（演练场页的全局错题回顾共用这份接口口径） */
export interface WrongDTO {
  id: number;
  type: string;
  question: QQuizData['questions'][number];
  userAnswer: string | null;
  createdAt: string;
}

/** 出题任务快照：/api/jobs/:id 返回的任务字段子集（状态声明与轮询返回值共用，不各抄一份） */
type GenJob = Pick<JobDTO, 'status' | 'progress' | 'message' | 'error'>;

/**
 * 测验标签页
 * @param props.materialId 材料 id
 * @param props.active    当前是否为激活页签（组件常驻挂载，首次激活才取数）
 */
export function QuizTab({ materialId, active }: { materialId: number; active: boolean }) {
  const qc = useQueryClient();
  /** 作答数组（长度与题目数一致；换卷/重新生成时随 artifactId 重置） */
  const [answers, setAnswers] = useState<Array<number | string | null>>([]);
  const [submitted, setSubmitted] = useState(false);
  const [grade, setGrade] = useState<{ results: GradeResult[]; correctCount: number; total: number } | null>(null);
  /** 问答自评结果（attemptId → 是否掌握） */
  const [selfChecks, setSelfChecks] = useState<Record<number, boolean>>({});
  const [showWrong, setShowWrong] = useState(false);
  /** 重新出题确认弹窗开关（替换当前测验前二次确认） */
  const [askRegen, setAskRegen] = useState(false);
  /** 生成任务 id（非空即轮询中） */
  const [genJobId, setGenJobId] = useState<string | null>(null);
  /* 出题任务快照（见 GenJob） */
  const [genStatus, setGenStatus] = useState<GenJob | null>(null);
  /* 常驻挂载后首次取数推迟到页签第一次被打开：从不点开测验就不白取一份测验产物。
     渲染期派生（不用 effect）：首次激活的那一帧就进入装载态，不闪现预渲染的「尚未出题」 */
  const [everActive, setEverActive] = useState(active);
  if (active && !everActive) setEverActive(true);

  /* 最新测验 */
  const quizQuery = useQuery({
    queryKey: ['quiz', materialId],
    queryFn: () => api<{ quiz: { artifactId: number; provider: string | null; data: QQuizData } | null; wrongCount: number }>(`/api/materials/${materialId}/quiz`),
    enabled: everActive,
  });

  /* 常驻挂载丢掉了 useQuery 的 refetchOnMount：页签再次激活时补一次重取，错题回顾的
     ['quiz-wrong'] 查询一并失效重取（别让题面与回顾两份数据各旧各的）——否则另一台
     设备生成的测验 / 错题数要等窗口聚焦才刷新。守卫两层：仅 false→true 跳变触发
     （StrictMode 双跑不误发），且首次激活不重取——渲染期 everActive 已让 enabled
     发起装载，再 refetch 会取消重发、连发两份。守卫初值 !active：挂载即激活时那次
     装载发生在挂载当次，此后的跳变都是真再激活、应当重取 */
  const prevActiveRef = useRef(active);
  const firstActivationRef = useRef(!active);
  useEffect(() => {
    const wasActive = prevActiveRef.current;
    prevActiveRef.current = active;
    if (!active || wasActive) return;
    if (firstActivationRef.current) {
      firstActivationRef.current = false;
      return;
    }
    void quizQuery.refetch();
    void qc.invalidateQueries({ queryKey: ['quiz-wrong', materialId] });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只随激活跳变触发；quizQuery 对象身份随查询状态变化，进依赖会无限重取
  }, [active, qc, materialId]);

  const questions = quizQuery.data?.quiz?.data.questions ?? [];
  const artifactId = quizQuery.data?.quiz?.artifactId ?? null;

  /* 换卷/重新生成：重置作答与判分状态（answers 按题目数初始化——空数组无法记录作答） */
  useEffect(() => {
    setAnswers(questions.map(() => null));
    setSubmitted(false);
    setGrade(null);
    setSelfChecks({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artifactId]);

  /* 生成任务轮询（组件卸载/换任务时清理定时器） */
  useEffect(() => {
    if (!genJobId) return;
    let stopped = false;
    const timer = setInterval(async () => {
      try {
        const { job } = await api<{ job: GenJob }>(`/api/jobs/${genJobId}`);
        if (stopped) return;
        setGenStatus(job);
        if (job.status === 'succeeded' || job.status === 'failed') {
          clearInterval(timer);
          setGenJobId(null);
          void qc.invalidateQueries({ queryKey: ['quiz', materialId] });
        }
      } catch {
        /* 轮询失败继续 */
      }
    }, 1500);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [genJobId, materialId, qc]);

  /* 生成新测验 */
  const generate = useMutation({
    mutationFn: () => api<{ jobId: string }>(`/api/materials/${materialId}/quiz`, { method: 'POST' }),
    // 再次发起就清掉上一次的失败快照：否则提交期间按钮上方还挂着旧的「出题失败：…」
    onMutate: () => setGenStatus(null),
    onSuccess: (r) => {
      setGenJobId(r.jobId);
      setGenStatus({ status: 'queued', progress: 0, message: '出题排队中…', error: null });
    },
  });

  /** 交卷 / 自评后刷新测验相关缓存：演练场的错题回顾一并失效——它有 60s 新鲜窗口，
   *  不失效的话做完一套新测验回到演练场，看到的还是交卷前的错题列表 */
  const refreshQuizCaches = () => {
    void qc.invalidateQueries({ queryKey: ['quiz', materialId] });
    void qc.invalidateQueries({ queryKey: ['practice-wrong'] });
    void qc.invalidateQueries({ queryKey: ['quiz-wrong', materialId] });
  };

  /* 交卷 */
  const submit = useMutation({
    mutationFn: () =>
      api<{ results: GradeResult[]; correctCount: number; total: number }>(
        `/api/materials/${materialId}/quiz/attempt`,
        { method: 'POST', body: JSON.stringify({ artifactId: quizQuery.data!.quiz!.artifactId, answers }) }
      ),
    onSuccess: (r) => {
      setGrade(r);
      setSubmitted(true);
      refreshQuizCaches();
    },
  });

  /* 问答自评回写（两段式：交卷见参考答案后再评） */
  const selfCheck = useMutation({
    mutationFn: (v: { attemptId: number; correct: boolean }) =>
      api<{ ok: boolean }>(`/api/materials/${materialId}/quiz/self-check`, {
        method: 'POST',
        body: JSON.stringify(v),
      }),
    onSuccess: (_r, v) => {
      setSelfChecks((prev) => ({ ...prev, [v.attemptId]: v.correct }));
      setGrade((prev) =>
        prev
          ? {
              ...prev,
              correctCount: prev.correctCount + (v.correct ? 1 : 0),
              results: prev.results.map((x) => (x.attemptId === v.attemptId ? { ...x, correct: v.correct } : x)),
            }
          : prev
      );
      refreshQuizCaches();
    },
  });

  /* 错题列表 */
  const wrong = useQuery({
    queryKey: ['quiz-wrong', materialId],
    queryFn: () => api<{ wrong: WrongDTO[] }>(`/api/materials/${materialId}/quiz/attempt`),
    enabled: showWrong,
  });

  /** 错题回顾列表（早返回拍平四态：装载 / 失败 / 空 / 列表，不嵌套三元） */
  const renderWrongList = () => {
    if (wrong.isLoading) {
      return <p className="text-body-sm text-on-surface-variant">装载中…</p>;
    }
    if (isLoadFailure(wrong)) {
      /* 装载失败 ≠ 没有错题：装不出来落进「保持！」会误导（带原因） */
      return <p className="text-body-sm text-destructive">错题装载失败：{errMsg(wrong.error)}</p>;
    }
    if ((wrong.data?.wrong ?? []).length === 0) {
      return <p className="text-body-sm text-on-surface-variant">没有错题，保持！</p>;
    }
    return (
      <div className="flex flex-col gap-2">
        {(wrong.data?.wrong ?? []).map((w) => (
          <div key={w.id} className="rounded-sm bg-surface-container-low p-3 text-body-sm">
            <p className="font-medium">
              <span className="mr-1 text-outline">[{quizTypeLabel(w.type)}]</span>
              {w.question.type === 'choice' ? w.question.stem : w.question.type === 'cloze' ? w.question.sentence : w.question.question}
            </p>
            {w.userAnswer && w.userAnswer !== 'self-ok' && (
              <p className="mt-1 text-destructive">你的作答：{w.userAnswer}</p>
            )}
            <p className="mt-1 text-shell-bamboo">
              正确答案：
              {w.question.type === 'choice'
                ? w.question.options[w.question.answer]
                : w.question.type === 'cloze'
                  ? w.question.answer
                  : w.question.referenceAnswer}
            </p>
            {'explanation' in w.question && w.question.explanation && (
              <p className="mt-1 text-on-surface-variant">{w.question.explanation}</p>
            )}
          </div>
        ))}
      </div>
    );
  };

  const generating = genJobId !== null;

  /** 出题失败提示：任务失败（原因在 job.error）或发起失败（POST 直接 4xx）。进度卡随任务终态
   *  卸载，失败原因由它承接；「没有测验」与「已有测验」两条渲染路径都要渲染，各早返回不嵌套三元 */
  const renderGenError = () => {
    if (generate.isError) {
      return (
        <p role="alert" className="max-w-sm text-body-sm text-destructive">
          出题失败：{errMsg(generate.error)}
        </p>
      );
    }
    if (!generating && genStatus?.status === 'failed') {
      return (
        <p role="alert" className="max-w-sm text-body-sm text-destructive">
          出题失败：{genStatus.error ?? '可重试'}
        </p>
      );
    }
    return null;
  };

  /* —— 渲染 —— */

  if (!everActive || quizQuery.isLoading) {
    return <div className="py-16 text-center text-body-sm text-on-surface-variant">装载中…</div>;
  }

  /* 装载失败：与「尚未出题」分开——装不出来 ≠ 没有，落进空态会引导用户再花一次 LLM 调用去生成。
     只在没有可用缓存时接管：交卷后的后台重取偶发失败时缓存还在，整屏报错会把刚判完的卷面冲掉 */
  if (isLoadFailure(quizQuery)) {
    return (
      <div className="flex flex-col items-center gap-3 py-16" role="alert">
        {/* 失败原因 */}
        <p className="text-center text-body-sm text-destructive">测验装载失败：{errMsg(quizQuery.error)}</p>
        {/* 重试 */}
        <button type="button" className={SECONDARY_BTN_SM} onClick={() => void quizQuery.refetch()}>
          重试
        </button>
      </div>
    );
  }

  /* 无测验 / 生成中 */
  if (!quizQuery.data?.quiz) {
    return (
      <div className="flex flex-col items-center gap-4 py-12">
        <span className="material-symbols-outlined text-4xl text-outline">quiz</span>
        <p className="font-serif text-lg text-on-surface">尚未出题</p>
        <p className="max-w-sm text-center text-body-sm text-on-surface-variant">
          AI 将基于本材料的句段命制 5 道题：2 选择 · 2 填空 · 1 问答（需在设置页配置 LLM 档案）
        </p>
        {/* 出题进行中：进度卡 */}
        {generating && (
          <div className="w-full max-w-sm rounded-[8px] bg-surface-container-lowest p-4 shadow-sm">
            <p className="text-label-md text-ochre">{genStatus?.message ?? '出题中…'}</p>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-container-highest">
              <div
                className="h-full rounded-full bg-primary transition-all duration-500"
                style={{ width: `${Math.max(5, (genStatus?.progress ?? 0) * 100)}%` }}
              />
            </div>
          </div>
        )}
        {/* 出题失败提示（任务失败 / 发起失败） */}
        {renderGenError()}
        {/* 生成 / 重新生成 */}
        {!generating && (
          <button
            onClick={() => generate.mutate()}
            disabled={generate.isPending}
            className="rounded-sm bg-shell-seal px-6 py-2.5 text-body-sm text-on-shell-seal shadow-sm transition-colors hover:bg-primary disabled:opacity-40"
          >
            {generate.isPending ? '提交中…' : genStatus?.status === 'failed' ? '重新生成' : '生成测验'}
          </button>
        )}
      </div>
    );
  }

  const data = quizQuery.data.quiz.data;

  return (
    /* 测验容器 */
    <div className="flex flex-col gap-4 py-4">
      {/* 卷头：标题 + 重新生成 + 错题入口 */}
      <header className="flex items-center gap-2">
        <h3 className="font-serif text-lg text-on-surface">{data.title}</h3>
        <span className="shrink-0 whitespace-nowrap text-label-md text-outline">{quizQuery.data.quiz.provider ?? ''}</span>
        <button
          onClick={() => {
            if (!generating) setAskRegen(true);
          }}
          disabled={generating}
          className={`${SECONDARY_BTN_SM} ml-auto shrink-0 whitespace-nowrap`}
        >
          {generating ? '出题中…' : '重新出题'}
        </button>
        <button
          type="button"
          onClick={() => setShowWrong((v) => !v)}
          aria-expanded={showWrong}
          className={`${SECONDARY_BTN_SM} shrink-0 whitespace-nowrap`}
        >
          错题 {quizQuery.data.wrongCount}
        </button>
      </header>

      {/* 出题失败提示：已有测验时走卷头「重新出题」，失败后页面仍是这一支，提示要在这里承接 */}
      {renderGenError()}

      {/* 成绩条（交卷后；问答自评会实时更新） */}
      {grade && (
        <div className={`rounded-sm border p-3 text-body-sm ${grade.correctCount === grade.total ? 'border-shell-bamboo/40 bg-shell-bamboo/10 text-shell-bamboo' : 'border-shell-seal/20 bg-primary-fixed/40 text-shell-seal'}`}>
          成绩：{grade.correctCount} / {grade.total}
          {grade.correctCount === grade.total ? ' · 全对！' : '（错题已入错题本，可回顾重练）'}
        </div>
      )}

      {/* 题目列表 */}
      {data.questions.map((q, qi) => {
        const result = grade?.results[qi];
        const qaChecked = result ? selfChecks[result.attemptId] : undefined;
        return (
          <article key={qi} className="rounded-[8px] bg-surface-container-lowest p-4 shadow-sm">
            <p className="mb-3 font-serif text-base leading-relaxed text-on-surface">
              <span className="mr-2 text-outline">Q{qi + 1}</span>
              {q.type === 'choice' ? q.stem : q.type === 'cloze' ? q.sentence : q.question}
            </p>

            {/* 选择题 */}
            {q.type === 'choice' &&
              q.options.map((opt, oi) => {
                const picked = answers[qi] === oi;
                const right = submitted && oi === q.answer;
                const wrongPick = submitted && picked && oi !== q.answer;
                return (
                  <button
                    key={oi}
                    disabled={submitted}
                    onClick={() => setAnswers((prev) => prev.map((v, i) => (i === qi ? oi : v)))}
                    className={`mb-1.5 block w-full rounded-sm border px-3 py-2 text-left text-body-sm transition-colors ${optionTone(right, wrongPick, picked)}`}
                  >
                    {String.fromCharCode(65 + oi)}. {opt}
                  </button>
                );
              })}

            {/* 填空题 */}
            {q.type === 'cloze' && !submitted && (
              <>
                {q.hint && <p className="mb-2 text-body-sm text-outline">提示：{q.hint}</p>}
                <input
                  value={(answers[qi] as string) ?? ''}
                  onChange={(e) => setAnswers((prev) => prev.map((v, i) => (i === qi ? e.target.value : v)))}
                  placeholder="填入挖掉的词…"
                  className={`${INPUT_CLS} w-full px-3 py-2 text-body-sm`}
                />
              </>
            )}

            {/* 问答题：作答输入 */}
            {q.type === 'qa' && !submitted && (
              <textarea
                value={(answers[qi] as string) ?? ''}
                onChange={(e) => setAnswers((prev) => prev.map((v, i) => (i === qi ? e.target.value : v)))}
                placeholder="用自己的话回答…"
                className={`${INPUT_CLS} min-h-20 w-full p-2.5 text-body-sm`}
              />
            )}

            {/* 问答题：交卷后 = 参考答案 + 两段式自评 */}
            {q.type === 'qa' && submitted && (
              <div className="rounded-sm bg-surface-container-low p-3 text-body-sm">
                <p className="text-body-sm text-on-surface-variant">你的回答</p>
                <p className="mt-1">{(answers[qi] as string) || '（未作答）'}</p>
                <p className="mt-2 text-body-sm text-on-surface-variant">参考答案</p>
                <p className="mt-1 font-serif">{q.referenceAnswer}</p>
                {qaChecked === undefined ? (
                  <div className="mt-3 flex items-center gap-2">
                    <span className="text-body-sm text-on-surface-variant">对照后自评：</span>
                    {/* 提交中禁用双按钮：连点会重复 POST，成功后的 qaChecked 才是幂等闸 */}
                    <button
                      onClick={() => result && selfCheck.mutate({ attemptId: result.attemptId, correct: true })}
                      disabled={selfCheck.isPending}
                      className={PRIMARY_BTN_SM}
                    >
                      我掌握了
                    </button>
                    <button
                      onClick={() => result && selfCheck.mutate({ attemptId: result.attemptId, correct: false })}
                      disabled={selfCheck.isPending}
                      className="rounded-sm bg-surface-container px-3 py-1 text-label-md text-on-surface transition-colors hover:bg-surface-container-high disabled:opacity-40"
                    >
                      还没掌握
                    </button>
                  </div>
                ) : (
                  <p className={`mt-3 text-body-sm ${qaChecked ? 'text-shell-bamboo' : 'text-destructive'}`}>
                    {qaChecked ? '✓ 已自评掌握' : '未掌握 —— 已记入错题本'}
                  </p>
                )}
              </div>
            )}

            {/* 解析（交卷后；qa 的解析随参考答案展示） */}
            {submitted && q.type !== 'qa' && (
              <div className="mt-3 border-t border-surface-container-high pt-2 text-body-sm leading-relaxed text-on-surface-variant">
                <span className="font-medium text-on-surface">解析：</span>
                {q.explanation}
                {q.type === 'cloze' && <span className="ml-1 text-shell-bamboo">答案：{q.answer}</span>}
              </div>
            )}
          </article>
        );
      })}

      {/* 交卷失败：就地提示（作答保留，可直接重试） */}
      {submit.isError && (
        <p role="alert" className="text-body-sm text-destructive">
          交卷失败：{errMsg(submit.error)}
        </p>
      )}

      {/* 交卷 / 重做 */}
      {!submitted ? (
        <button
          onClick={() => submit.mutate()}
          disabled={submit.isPending || answers.every((a) => a === null || a === '')}
          className="rounded-sm bg-shell-seal py-3 text-body-sm text-on-shell-seal shadow-sm transition-colors hover:bg-primary disabled:opacity-40"
        >
          {submit.isPending ? '判分中…' : '交卷（问答题交卷后对照参考答案自评）'}
        </button>
      ) : (
        <button
          onClick={() => {
            setSubmitted(false);
            setGrade(null);
            setSelfChecks({});
            setAnswers(data.questions.map(() => null));
          }}
          className="rounded-sm bg-surface-container py-3 text-body-sm text-on-surface transition-colors hover:bg-surface-container-high"
        >
          重做本卷
        </button>
      )}

      {/* 错题回顾面板 */}
      {showWrong && (
        <section className="rounded-[8px] bg-surface-container-lowest p-4 shadow-sm">
          <h4 className="mb-3 text-title-sm text-on-surface">错题回顾</h4>
          {renderWrongList()}
        </section>
      )}

      {/* 重新出题确认（替换当前测验，作答记录保留）：共享确认弹窗，出题进行中不弹 */}
      <ConfirmDialog
        open={askRegen}
        title="重新出题"
        icon="restart_alt"
        destructive
        confirmLabel="确认重新出题"
        onConfirm={() => {
          setAskRegen(false);
          generate.mutate();
        }}
        onClose={() => setAskRegen(false)}
        body="重新生成将替换当前测验（作答记录保留），确定？"
      />
    </div>
  );
}
