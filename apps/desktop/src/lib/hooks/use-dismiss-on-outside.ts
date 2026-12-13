/**
 * 弹层「点外面 / Esc 收起」的共用 effect。
 *
 * 三处下拉菜单各抄过一份（布局菜单、多开分列、模拟器「添加屏幕」）；
 * 后者还多两件事：窗口 resize 时收起（弹层位置会失效）、Esc 收起后把焦点还给触发按钮。
 * 这些行为都保留成可选项，调用点只传自己需要的。
 */
import { type RefObject, useEffect, useRef } from 'react';

export interface DismissOnOutsideOptions {
  /** Esc 是否收起（默认 true） */
  escape?: boolean;
  /** 窗口 resize 时收起（默认 false） */
  onResize?: boolean;
  /** 点外面的监听是否走捕获阶段（默认 false，和原实现一致） */
  capture?: boolean;
  /** Esc 收起后把焦点还给触发按钮（点外面收起时不调用） */
  restoreFocus?: () => void;
  /** 命中这些选择器的元素（portal 到 body 的嵌套菜单/对话框）不算“外面” */
  ignore?: string;
}

/**
 * `open` 为 true 时监听「点这些 root 以外的地方」与 Esc，命中就调用 `onDismiss`。
 *
 * 监听只在 `open` 切换（以及选项本身变化）时重挂，和原先各处的 `[open]` 依赖一致；
 * 最新的回调与 ref 通过 latest-ref 读取，避免调用点每次渲染都重挂监听。
 */
export function useDismissOnOutside(
  open: boolean,
  onDismiss: () => void,
  roots: readonly RefObject<Element | null>[],
  options: DismissOnOutsideOptions = {},
): void {
  const { escape = true, onResize = false, capture = false, restoreFocus, ignore } = options;
  const latest = useRef({ onDismiss, roots, restoreFocus });
  useEffect(() => {
    latest.current = { onDismiss, roots, restoreFocus };
  });

  useEffect(() => {
    if (!open) {
      return;
    }
    const isInside = (target: EventTarget | null): boolean =>
      latest.current.roots.some((root) => root.current?.contains(target as Node))
      || (ignore ? Boolean((target as Element | null)?.closest?.(ignore)) : false);
    const dismiss = (): void => latest.current.onDismiss();
    const onPointerDown = (event: PointerEvent): void => {
      if (!isInside(event.target)) {
        dismiss();
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        dismiss();
        latest.current.restoreFocus?.();
      }
    };
    const onWindowResize = (): void => dismiss();

    document.addEventListener('pointerdown', onPointerDown, capture);
    if (escape) {
      document.addEventListener('keydown', onKeyDown);
    }
    if (onResize) {
      window.addEventListener('resize', onWindowResize);
    }
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, capture);
      if (escape) {
        document.removeEventListener('keydown', onKeyDown);
      }
      if (onResize) {
        window.removeEventListener('resize', onWindowResize);
      }
    };
  }, [open, escape, onResize, capture, ignore]);
}
