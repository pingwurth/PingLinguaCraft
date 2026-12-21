'use client';

/**
 * 行内确认条（共享）—— 嵌在弹窗 / 抽屉内部的二次确认
 *
 * 确认弹窗（ConfirmDialog）不能再叠在另一个模态上：两层各自监听 Escape 与 Tab
 * 陷阱会互相抢焦点。嵌套场景（精读「更多」抽屉的重制段、工坊编辑弹窗内的删除）
 * 改用就地展开的确认条：警示文案 + 取消 + 确认，语义与 ConfirmDialog 一致。
 * 调用方以 `confirmAsk` 之类的状态驱动是否渲染；`disabled` 用于任务进行中封路。
 */

/** 行内确认条属性 */
export interface InlineConfirmProps {
  /** 警示文案（说明后果；通常以「，确定？」收尾） */
  message: string;
  /** 确认钮文案（缺省「确认」） */
  confirmLabel?: string;
  /** 确认回调 */
  onConfirm: () => void;
  /** 取消回调（收起确认条） */
  onCancel: () => void;
  /** 确认钮禁用（任务进行中防重复提交） */
  disabled?: boolean;
}

/**
 * 行内确认条组件
 * @param props 见 InlineConfirmProps
 */
export function InlineConfirm({ message, confirmLabel = '确认', onConfirm, onCancel, disabled = false }: InlineConfirmProps) {
  return (
    /* 确认条：破坏性朱砂描边 + 警示底纹 */
    <div className="mt-1 flex items-center gap-2 rounded-sm border border-destructive/40 bg-destructive/5 px-2.5 py-2">
      {/* 警示文案（单源文案由调用方传入） */}
      <span className="min-w-0 flex-1 text-label-md leading-snug text-on-surface">{message}</span>
      {/* 取消钮：收起确认条，不执行动作 */}
      <button
        type="button"
        onClick={onCancel}
        className="shrink-0 rounded-sm bg-surface-container px-2.5 py-1.5 text-label-md text-on-surface transition-colors hover:bg-surface-container-high"
      >
        取消
      </button>
      {/* 确认钮：朱砂实底（删除/清空类不可逆操作） */}
      <button
        type="button"
        onClick={onConfirm}
        disabled={disabled}
        className="shrink-0 rounded-sm bg-destructive px-2.5 py-1.5 text-label-md font-medium text-destructive-foreground shadow-sm transition-colors hover:bg-primary-hover disabled:opacity-40"
      >
        {confirmLabel}
      </button>
    </div>
  );
}
