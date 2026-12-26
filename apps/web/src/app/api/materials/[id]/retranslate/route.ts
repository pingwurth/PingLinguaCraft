/**
 * 整材料重翻译 API（需求 9：所有字幕重新翻译）
 * POST /api/materials/[id]/retranslate  Body: { force?, translateProfileId? }
 */

import { NextResponse } from 'next/server';
import { createJob, startPipeline } from '@/lib/jobs/pipeline';
import { isForceFlag, isOptPosInt, materialNotFound, parseIdParam, readJsonBody } from '@/lib/server/params';

export const runtime = 'nodejs';

/**
 * POST —— 创建整材料重译管线任务（force=true 清空全部译文重译）
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const pid = parseIdParam(id);
  if (pid === null) return NextResponse.json({ error: '参数非法' }, { status: 400 });
  // 建任务前确认材料存在且未软删（jobs.material_id 外键：不存在的 id 此前撞外键抛 500）
  const notFound = materialNotFound(pid);
  if (notFound) return notFound;
  const body = await readJsonBody<{ force?: boolean; translateProfileId?: number }>(request);
  if (body === null) return NextResponse.json({ error: '请求体非法' }, { status: 400 });
  // force 走单源 isForceFlag：truthy 非 true 值（如 "false"）不得触发清全部译文（不可逆）
  const force = isForceFlag(body.force);
  // 载荷防御：档案 id 脏值此前直进任务载荷，下游 === 失配静默回落默认档案
  if (!isOptPosInt(body.translateProfileId)) {
    return NextResponse.json({ error: 'translateProfileId 须为正整数' }, { status: 400 });
  }
  const jobId = createJob({
    type: 'retranslate',
    materialId: pid,
    payload: { force, translateProfileId: body.translateProfileId },
  });
  startPipeline(jobId);
  return NextResponse.json({ jobId }, { status: 202 });
}
