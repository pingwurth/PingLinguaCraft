/**
 * 整材料重 STT API（需求 9：支持整个音频/视频重新 STT）
 * POST /api/materials/[id]/restt  Body: { sttProfileId?, translateProfileId? }
 */

import { NextResponse } from 'next/server';
import { createJob, startPipeline } from '@/lib/jobs/pipeline';
import { materialNotFound, parseIdParam } from '@/lib/server/params';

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
  const body = (await request.json().catch(() => ({}))) as {
    sttProfileId?: number;
    translateProfileId?: number;
  };
  const jobId = createJob({
    type: 'restt',
    materialId: pid,
    payload: { sttProfileId: body.sttProfileId, translateProfileId: body.translateProfileId },
  });
  startPipeline(jobId);
  return NextResponse.json({ jobId }, { status: 202 });
}
