/**
 * react-query 谓词单源（web 端）
 *
 * 「装载失败」判定：查询失败且没有可用缓存数据才算真失败——有缓存数据时 UI 应
 * 保留旧数据（后台重取偶发失败不清已有列表、不灰操作钮）。裸 isError 会把窗口
 * 重聚焦后的偶发重取失败放大成整屏失败页。词本/词表页、导入页、收藏页、练习页、
 * 测验卡、语流队列页与语流播放器等读路径同形消费，收敛于此防实现漂移。
 */

/**
 * 判定查询是否处于「装载失败」状态
 * @param q 查询结果（结构化最小面：只要求 isError 与 data，兼容任意 UseQueryResult）
 * @returns 失败且无缓存数据返回 true（精确判 undefined——合法数据本身可为 0/''/false）
 */
export function isLoadFailure(q: { isError: boolean; data: unknown }): boolean {
  return q.isError && q.data === undefined;
}
