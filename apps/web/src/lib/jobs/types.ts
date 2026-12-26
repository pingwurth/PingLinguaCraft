/**
 * 任务契约常量（叶子模块：不依赖任何业务代码）
 *
 * 「任务类型 + 载荷键」在创建任务、管线分发、读取时自愈三处都要用到；各写一份字面量的话，
 * 改键名时创建侧会跟着变、管线与自愈查询却静默失效。放这里让三处引用同一来源。
 * 不放进 pipeline.ts 或 stale-pending.ts：两者互相引用会成环。
 */

/** 句子 AI 解析任务（收藏解析）：载荷 { favoriteId } */
export const AI_ANALYSIS_JOB = { type: 'ai_analysis', payloadKey: 'favoriteId' } as const;

/** 单词类任务的载荷键（AI 笔记 / 深学卡 / 辨析产物共用） */
export const WORD_PAYLOAD_KEY = 'wordId' as const;

/** 单词 AI 笔记任务：载荷 { wordId } */
export const AI_NOTE_JOB = { type: 'ai_note', payloadKey: WORD_PAYLOAD_KEY } as const;

/** 深学卡任务（载荷同单词类：{ wordId }） */
export const DEEP_CARD_JOB = { type: 'deep_card', payloadKey: WORD_PAYLOAD_KEY } as const;

/** 模型下载任务（设置页「下载模型」；暂无载荷键，载荷经引擎提交直传） */
export const MODEL_DOWNLOAD_JOB = { type: 'model_download' } as const;

/** 辨析矩阵任务（载荷同单词类：{ wordId }） */
export const DISCRIMINATE_JOB = { type: 'discriminate', payloadKey: WORD_PAYLOAD_KEY } as const;

/** 任务未终态（queued/running）：自愈 SQL、轮询间隔、按钮置灰共用的单一判据来源 */
export const ACTIVE_JOB_STATUSES = ['queued', 'running'] as const;

/**
 * 任务活跃谓词：未终态即活跃（单源 ACTIVE_JOB_STATUSES，与自愈查询同一口径）
 * @param job 任务（至少含 status）
 */
export function isJobActive(job: { status: string }): boolean {
  return (ACTIVE_JOB_STATUSES as readonly string[]).includes(job.status);
}

/** 解析任务载荷（键名取自常量：改键名时读取处与这里同时报编译错；值经 JSON 往返，管线入口再校验） */
export type FavoriteAnalysisPayload = { [AI_ANALYSIS_JOB.payloadKey]: unknown };

/** 单词类任务载荷（AI 笔记与深学卡 / 辨析产物共用；值经 JSON 往返，管线入口再校验） */
export type WordJobPayload = { [WORD_PAYLOAD_KEY]: unknown };
