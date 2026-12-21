/**
 * 卷首抬头卡单源（首页「案头今研」/ 材料集详情页共用）
 *
 * 卷对象页的统一页头，与首页同款：
 * - 面包屑（藏经阁 → 卷名 + 私享藏本）+ 卡角淡朱水印（卷面印文或卷名首字）
 * - 深朱竖条衬线卷名 + 题记引文 + 韵数徽记行（在卷材料 / 卷册总长 / 经卷句藏 / 最近研习）
 * - 动作组插槽（两页各给各的：首页「导入 / 入卷查阅」，卷详情页「导入 / 编辑装帧 / 删除」）
 * - 卷册修研总度缎带（进度条 + 百分比 + 续研书签「即刻续研」或未开卷注记）
 * 两页页头各写一份会随调色与文案漂移，故抽为单一出处（类串原样取自首页）。
 */

import Link from 'next/link';
import type { ReactNode } from 'react';
import { parseCollectionCover } from '@pinglc/core';
import { firstGlyph, fmtDuration, fmtRelative, progressTone } from '@/lib/format';
import type { HomeCollection, HomeResumePoint } from './types';

/** 卷首抬头卡属性 */
interface CollectionHeaderProps {
  /** 卷聚合数据（名称 / 题记 / 统计 / 进度；口径同 /api/home） */
  collection: HomeCollection;
  /** 续研书签（归属本卷时传入；null = 未开卷或书签不属本卷 → 缎带显示未开卷注记） */
  resume: HomeResumePoint | null;
  /** 动作组插槽（桌面渲染在抬头卡右侧，移动端落在题名下方） */
  actions: ReactNode;
}

/**
 * 卷首抬头卡组件
 * @param props 见 CollectionHeaderProps
 */
export function CollectionHeader({ collection, resume, actions }: CollectionHeaderProps) {
  /* 水印字：卷面印文优先，未配置则取卷名首字（firstGlyph 与书影活字底共用
     单源——剥「《 前缀、码点级取字；全空兜底「文」） */
  const watermark =
    parseCollectionCover(collection.cover)?.seal || firstGlyph(collection.name) || '文';

  return (
    /* 抬头卡：浅卡 + 裁切（水印沉在卡角） */
    <section className="relative mb-6 overflow-hidden rounded-[8px] bg-surface-container-low p-5 shadow-sm md:p-8">
      {/* 淡朱水印：卷面印文/卷名首字（纯装饰，右上沉底，不挡内容） */}
      <div
        aria-hidden
        className="pointer-events-none absolute -bottom-10 -right-4 select-none text-shell-seal opacity-[0.05]"
      >
        <span className="font-serif text-[160px] leading-none">{watermark}</span>
      </div>
      {/* 面包屑：藏经阁（/library）→ 卷名；「私享藏本」为单用户自托管注记 */}
      <nav
        aria-label="所在位置"
        className="relative mb-4 flex items-center gap-2 text-label-md text-on-surface-variant"
      >
        <Link
          href="/library"
          className="flex items-center gap-1 transition-colors hover:text-shell-seal"
        >
          <span className="material-symbols-outlined text-base">shelves</span>
          <span>藏经阁</span>
        </Link>
        <span aria-hidden className="text-outline/50">/</span>
        <span className="truncate text-title-sm tracking-wide text-on-surface">
          {collection.name}
        </span>
        <span className="shrink-0 rounded-xl bg-surface-container px-2 py-0.5 text-[11px] text-on-surface-variant">
          私享藏本
        </span>
      </nav>
      {/* 主区：左（卷名/题记/徽记）8 栅格 + 右（动作组）4 栅格 */}
      <div className="relative grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        <div className="flex flex-col gap-2 lg:col-span-8">
          {/* 卷名行：深朱竖条 + 衬线大标（移动 28px / 桌面 36px） */}
          <div className="flex items-center gap-2">
            <span aria-hidden className="inline-block h-8 w-2.5 shrink-0 rounded-sm bg-shell-seal" />
            <h1 className="font-serif text-headline-md font-normal tracking-tight text-on-surface md:text-headline-lg">
              {collection.name}
            </h1>
          </div>
          {/* 题记引文（可空）：压印底 + 衬线斜体 */}
          {collection.description && (
            <p className="rounded-sm bg-surface-container-lowest/60 px-3 py-2 font-serif text-base italic leading-relaxed text-on-surface-variant">
              「{collection.description}」
            </p>
          )}
          {/* 韵数徽记行：在卷材料 / 卷册总长 / 经卷句藏（带梯级）/ 最近研习 */}
          <div className="flex flex-wrap items-center gap-2 pt-1 text-body-sm text-on-surface-variant">
            {/* 徽记：在卷材料 */}
            <span className="flex items-center gap-1.5 rounded-sm bg-surface-container px-2 py-1">
              <span aria-hidden className="material-symbols-outlined text-[18px] text-outline">
                collections_bookmark
              </span>
              <span>
                在卷材料：
                <strong className="text-title-sm text-on-surface">{collection.materialCount} 篇</strong>
              </span>
            </span>
            {/* 徽记：卷册总长（未导入材料时给注记而非 0 秒） */}
            <span className="flex items-center gap-1.5 rounded-sm bg-surface-container px-2 py-1">
              <span aria-hidden className="material-symbols-outlined text-[18px] text-outline">
                schedule
              </span>
              <span>
                卷册总长：
                <strong className="text-title-sm text-on-surface">
                  {collection.totalDurationMs > 0 ? fmtDuration(collection.totalDurationMs) : '尚未导入'}
                </strong>
              </span>
            </span>
            {/* 徽记：经卷句藏（竹青呼应词藏强调色；梯级可空） */}
            <span className="flex items-center gap-1.5 rounded-sm bg-surface-container px-2 py-1">
              <span aria-hidden className="material-symbols-outlined text-[18px] text-shell-bamboo">
                translate
              </span>
              <span>
                经卷句藏：
                <strong className="text-title-sm text-shell-bamboo">{collection.sentenceCount} 句</strong>
                {collection.cefrLevel && (
                  <span className="text-outline">（梯级 {collection.cefrLevel}）</span>
                )}
              </span>
            </span>
            {/* 徽记：最近研习（从未研习给「未开卷」） */}
            <span className="flex items-center gap-1.5 rounded-sm bg-surface-container px-2 py-1">
              <span aria-hidden className="material-symbols-outlined text-[18px] text-outline">
                calendar_today
              </span>
              <span>
                最近研习：
                <strong className="text-title-sm text-on-surface">
                  {collection.lastStudiedAt ? fmtRelative(collection.lastStudiedAt) : '未开卷'}
                </strong>
              </span>
            </span>
          </div>
        </div>
        {/* 动作组插槽：由调用方给（纵向堆叠，桌面右对齐） */}
        <div className="relative flex flex-col items-stretch justify-end gap-2 lg:col-span-4 lg:items-end">
          {actions}
        </div>
      </div>
      {/* 修研总度缎带：贴卡底通栏（负 margin 吃掉内边距）+ 半染底 */}
      <div className="relative -mx-5 -mb-5 mt-6 flex flex-col gap-3 bg-surface-container/60 px-5 py-3 sm:flex-row sm:items-center sm:justify-between md:-mx-8 md:-mb-8 md:px-8">
        {/* 左：卷册修研总度进度条 + 百分比（≥60% 深朱 / 进行中竹青，与藏经阁稿一致） */}
        <div className="flex items-center gap-3">
          <span className="shrink-0 uppercase tracking-wider text-label-sm text-outline">
            卷册修研总度
          </span>
          <div className="h-2 w-40 overflow-hidden rounded-full bg-surface-container-highest">
            <div
              className={`h-full rounded-full transition-all duration-500 ${
                collection.progressPct > 0 ? progressTone(collection.progressPct) : ''
              }`}
              style={{ width: `${collection.progressPct}%` }}
            />
          </div>
          <span className="text-title-sm text-shell-bamboo">{collection.progressPct}%</span>
        </div>
        {/* 右：续研书签（材料/句位/即刻续研）或未开卷注记 */}
        {resume ? (
          <div className="flex items-center gap-3">
            <span className="min-w-0 text-label-sm text-on-surface-variant">
              上次研习{' '}
              <span className="text-on-surface">{resume.materialTitle}</span> · 第{' '}
              <span className="font-semibold text-shell-seal">{resume.maxCueIndex + 1}</span> 句
              / 共 {resume.cueCount} 句
            </span>
            <Link
              href={`/material/${resume.materialId}`}
              className="flex shrink-0 items-center gap-1 rounded-sm bg-shell-seal px-3 py-1.5 text-label-md text-on-shell-seal transition-colors hover:bg-primary"
            >
              <span aria-hidden className="material-symbols-outlined text-base">
                play_arrow
              </span>
              即刻续研
            </Link>
          </div>
        ) : (
          <span className="flex items-center gap-1.5 text-label-sm text-outline">
            <span aria-hidden className="size-2 rounded-full bg-outline/50" />
            尚未开卷 · 从第一篇开始
          </span>
        )}
      </div>
    </section>
  );
}
