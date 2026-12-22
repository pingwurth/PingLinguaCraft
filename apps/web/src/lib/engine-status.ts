/**
 * 引擎状态判据（设置页状态卡与桌面顶栏状态灯共用单源）
 */

import type { UseQueryResult } from '@tanstack/react-query';

/** 引擎状态键 */
export type EngineStatus = 'error' | 'loading' | 'healthy' | 'down';

/**
 * 由 ['engine'] 查询结果得出状态键：查询失败 ≠ 未启动——失败时 data 为空，
 * 不单列就会显示「离线 / 未启动」（查询失败时引擎多半好好的，是 web 自己的接口出了问题）
 * @param engine 引擎健康查询结果
 * @returns 状态键
 */
export function engineStatusOf(engine: UseQueryResult<{ healthy: boolean }>): EngineStatus {
  if (engine.isError) return 'error';
  if (engine.isPending) return 'loading';
  return engine.data.healthy ? 'healthy' : 'down';
}
