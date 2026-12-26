/**
 * 整材料重 STT API（需求 9：支持整个音频/视频重新 STT）
 * POST /api/materials/[id]/restt  Body: { sttProfileId?, translateProfileId? }
 */

import { NextResponse } from 'next/server';
import { createJob, startPipeline } from '@/lib/jobs/pipeline';
import { isOptPosInt, materialNotFound, parseIdParam, readJsonBody } from '@/lib/server/params';

export const runtime = 'nodejs';

/**
 * POST —— 创建整材料重 STT 管线任务（重转写 → 重译 → 统计）
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const pid = parseIdParam(id);
  if (pid === null) return NextResponse.json({ error: '参数非法' }, { status: 400 });
  // 建任务前确认材料存在且未软删（jobs.material_id 外键：不存在的 id 此前撞外键抛 500）
  const notFound = materialNotFound(pid);
  if (notFound) return notFound;
  const body = await readJsonBody<{ sttProfileId?: number; translateProfileId?: number }>(request);
  if (body === null) return NextResponse.json({ error: '请求体非法' }, { status: 400 });
  // 载荷防御：档案 id 脏值此前直进任务载荷，下游 === 失配静默回落默认档案
  if (!isOptPosInt(body.sttProfileId) || !isOptPosInt(body.translateProfileId)) {
    return NextResponse.json({ error: 'sttProfileId / translateProfileId 须为正整数' }, { status: 400 });
  }
  const jobId = createJob({
    type: 'restt',
    materialId: pid,
    payload: { sttProfileId: body.sttProfileId, translateProfileId: body.translateProfileId },
  });
  startPipeline(jobId);
  return NextResponse.json({ jobId }, { status: 202 });
}
