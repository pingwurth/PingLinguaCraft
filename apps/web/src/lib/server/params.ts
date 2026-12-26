/**
 * API 路由参数防御（单一来源）
 *
 * 动态段数值 id 一律经 parseIdParam 解析：NaN/非整数/非正数返回 null，
 * 路由层转 400。此前约 30 个路由各自 `Number(id)` 不设防——非法 id 以 NaN
 * 进 SQL 匹配 0 行静默 200，或触发下游无谓的清理动作（存量 scan 出的
 * 40 条 high 同根因，规则已沉淀进 .opencodereview/rule.json）。
 * JSON 请求体一律经 readJsonBody 读取：旧模式 `(await request.json()) as T`
 * 是纯编译期断言——非法 JSON 抛 SyntaxError 变 500，null/原始值让下游取属性
 * 抛 TypeError。
 * 建任务类路由在建 jobs 行之前还要过 materialNotFound：jobs.material_id 是外键，
 * 不存在的材料 id 此前直接撞外键抛 SqliteError 变 500。
 */

import { NextResponse } from 'next/server';
import { and, eq, isNull } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { cues, materials } from '@/lib/db/schema';

/**
 * 解析动态路由的数值 id 参数
 * @param raw 路径参数原始值（undefined/null 容忍）
 * @returns 合法正整数（≤ 2^53-1，更大整数会丢精度、以 REAL 进 SQL 绑定）返回其值，否则 null（调用方返回 400）
 */
export function parseIdParam(raw: string | undefined | null): number | null {
  const n = Number(raw);
  return isReqPosInt(n) ? n : null;
}

/**
 * 安全读取 JSON 请求体（解析守卫）
 * @param request Request 对象
 * @returns 合法 JSON 对象返回其值；非法 JSON / null / 非对象（原始值/数组）
 *          返回 null（调用方返回 400）
 */
export async function readJsonBody<T extends object>(request: Request): Promise<T | null> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return null;
  }
  if (body == null || typeof body !== 'object' || Array.isArray(body)) return null;
  return body as T;
}

/**
 * 必填体载正整数校验（收藏 cueId / 上传 collectionId 等必填 body id 闸的单一来源）
 * @param v 待验值
 * @returns 正整数返回 true（非数字 / 非整数 / 非正 / 超 2^53-1 均 false——越界整数会丢精度、以 REAL 进 SQL 绑定）
 */
export function isReqPosInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= Number.MAX_SAFE_INTEGER;
}

/**
 * 可选体载整数参数校验（body 可选 id / FK 闸的单一来源，words 收录语境等用）
 * @param v 待验值（JSON 反序列化产物，运行时类型未知）
 * @returns undefined/null（视同未提供，与写入侧 `?? null` 同口径）或正整数返回 true
 */
export function isOptPosInt(v: unknown): v is number | undefined | null {
  return v === undefined || v === null || isReqPosInt(v);
}

/**
 * 非负整数校验（时长类参数，0 合法；同含 2^53-1 上界）
 * @param v 待验值
 * @returns 非负整数返回 true
 */
export function isNonNegInt(v: unknown): v is number {
  return v === 0 || isReqPosInt(v);
}

/**
 * 布尔 force 旗标判定（重生成 / 清译类载荷的单一来源）：显式 true 才算真——
 * 字符串 "false"、1 等 truthy 非 true 值不得触发不可逆操作（清译文 / 覆盖产物）
 * @param v 待验值
 */
export function isForceFlag(v: unknown): boolean {
  return v === true;
}

/**
 * 句段存在性闸（建任务 / 写入类句段路由的入口检查）
 * @param id 已过 parseIdParam 的句段 id
 * @returns 句段不存在时返回 404 响应（调用方直接 return），否则 null
 */
export function cueNotFound(id: number): NextResponse | null {
  const row = getDb()
    .select({ id: cues.id })
    .from(cues)
    .where(eq(cues.id, id))
    .get();
  return row ? null : NextResponse.json({ error: '句段不存在' }, { status: 404 });
}

/**
 * 材料存在性闸（建任务 / 写入类路由的入口检查）
 * @param id 已过 parseIdParam 的材料 id
 * @returns 材料不存在或已软删时返回 404 响应（调用方直接 return），否则 null
 */
export function materialNotFound(id: number): NextResponse | null {
  const row = getDb()
    .select({ id: materials.id })
    .from(materials)
    .where(and(eq(materials.id, id), isNull(materials.deletedAt)))
    .get();
  return row ? null : NextResponse.json({ error: '材料不存在' }, { status: 404 });
}
