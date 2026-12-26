/**
 * 引擎状态判据与呈现（设置页状态卡与桌面顶栏状态灯共用单源）
 */

import type { EngineInfo } from '@/lib/api';
import type { UseQueryResult } from '@tanstack/react-query';

/** 引擎状态键 */
export type EngineStatus = 'error' | 'loading' | 'healthy' | 'down';

/**
 * 由 ['engine'] 查询结果得出状态键：先看快照再看失败——react-query 在 refetch 失败时
 * 保留上一次成功的 data，一次瞬时网络抖动不该把顶栏状态灯从「在线」翻成「查询失败」；
 * 确实没有快照（首次装载失败 / 接口持续不可达）才落 error
 * @param engine 引擎健康查询结果（形状取 EngineInfo 投影，与接口字段口径单源）
 * @returns 状态键
 */
export function engineStatusOf(engine: UseQueryResult<Pick<EngineInfo, 'healthy'>>): EngineStatus {
  if (engine.isPending) return 'loading';
  if (engine.data) return engine.data.healthy ? 'healthy' : 'down';
  return 'error';
}

/** 非在线态的状态点颜色（中性灰） */
const NEUTRAL_DOT = 'bg-surface-container-highest';

/** 状态键 → 呈现：bar = 顶栏状态灯文案，card = 设置页状态卡文案；颜色一律用语义 token */
export const ENGINE_STATUS_META: Record<
  EngineStatus,
  { bar: string; card: string; dot: string; cardDot: string }
> = {
  error: { bar: '引擎状态未知 · 查询失败', card: '状态未知（查询失败）', dot: NEUTRAL_DOT, cardDot: NEUTRAL_DOT },
  loading: { bar: '引擎探询中…', card: '查询中…', dot: NEUTRAL_DOT, cardDot: NEUTRAL_DOT },
  healthy: { bar: '引擎在线 · 本地推理', card: '运行中', dot: 'bg-shell-bamboo', cardDot: 'bg-shell-bamboo' },
  // 未启动的颜色两处刻意不同：顶栏状态灯常驻，引擎是可选组件，用中性灰不催促；
  // 设置页状态卡是处置入口（文案直接给出启动命令），用破红提示
  down: { bar: '引擎休眠 · 离线', card: '未启动（./scripts/start.sh engine）', dot: NEUTRAL_DOT, cardDot: 'bg-destructive' },
};
