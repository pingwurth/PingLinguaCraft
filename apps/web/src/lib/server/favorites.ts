/**
 * 收藏域服务端共享口径单源：快照字段 + 归类归属校验
 *
 * 快照——收藏的两条创建路径——手动收藏（POST /api/favorites）与「AI 解析并收藏」
 * （POST /api/cues/[id]/analyze）——insert 时都必须展开本 helper 的快照字段：
 * cue 消亡（重 STT/重导入的删旧插新、单句删除）后 cueId 置空，收藏展示
 * 完全依赖此时的快照。此前各路由手写字段清单，漏一列即该路径收藏退化为
 * 空句（存量审查拦下过：analyze 路径就是漏写的那条）。
 * 归类——categoryId 的形态 / 在册 / userId 收窄由 invalidCategoryId 单源承担，
 * 三条写入路径（favorites POST/PATCH、analyze）共用。
 */

import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { favoriteCategories } from '@/lib/db/schema';
import { isOptPosInt } from '@/lib/server/params';

/**
 * 取收藏 insert values 的快照字段（展开进 values 即可）
 * @param cue 已查得的 cue 行（至少含 materialId/textEn/textZh）
 * @returns 可直接 spread 的三个快照列
 */
export function favoriteSnapshotOf(cue: {
  materialId: number;
  textEn: string;
  textZh: string | null;
}): { materialId: number; textEn: string; textZh: string | null } {
  return { materialId: cue.materialId, textEn: cue.textEn, textZh: cue.textZh };
}

/**
 * 可选 categoryId 归属校验（形态 / 在册 / userId 收窄的单一来源，三条写入路径——
 * favorites POST / favorites PATCH / cues analyze——共用）
 * @param categoryId 待验值（readJsonBody 产物，运行时类型未知）
 * @returns 合法（undefined/null 或归属当前用户的在册分类）返回 null，否则返回 400 响应
 */
export function invalidCategoryId(categoryId: unknown): NextResponse | null {
  if (!isOptPosInt(categoryId)) return NextResponse.json({ error: 'categoryId 非法' }, { status: 400 });
  if (categoryId === undefined || categoryId === null) return null;
  const ok = getDb()
    .select({ id: favoriteCategories.id })
    .from(favoriteCategories)
    // 单用户约定：user_id 全库预留列，现恒为 1（多用户化时在此收窄为会话用户）
    .where(and(eq(favoriteCategories.id, categoryId), eq(favoriteCategories.userId, 1)))
    .get();
  return ok ? null : NextResponse.json({ error: '分类不存在' }, { status: 400 });
}
