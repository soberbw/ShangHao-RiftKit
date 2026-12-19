import {
  useLayoutEffect,
  useRef,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
} from "react";

/**
 * 滚动区域上下边缘的「渐隐 + 毛玻璃」状态同步（对齐上号语音聊天框的滚动边缘效果）：
 * 只在视口上方 / 下方确实还有被裁掉的内容时，才给外层容器挂上 data-content-above / data-content-below，
 * 滚到顶 / 滚到底后对应边缘的渐隐和模糊自动消失，不会盖住第一项和最后一项。
 */
export function useScrollEdgeFade(
  viewportRef: RefObject<HTMLElement | null>,
  listRef: RefObject<HTMLElement | null>,
): void {
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const list = listRef.current;
    if (!viewport || !list) return;
    let frame = 0;
    const update = () => {
      const { clientHeight, scrollHeight, scrollTop } = list;
      viewport.toggleAttribute("data-content-above", scrollTop > 2);
      viewport.toggleAttribute("data-content-below", scrollHeight - clientHeight - scrollTop > 2);
    };
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    };
    const resize = new ResizeObserver(schedule);
    const contents = new MutationObserver(schedule);
    resize.observe(list);
    contents.observe(list, { childList: true, subtree: true, characterData: true });
    list.addEventListener("scroll", update, { passive: true });
    list.addEventListener("load", schedule, true);
    update();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      contents.disconnect();
      list.removeEventListener("scroll", update);
      list.removeEventListener("load", schedule, true);
      viewport.removeAttribute("data-content-above");
      viewport.removeAttribute("data-content-below");
    };
  }, [viewportRef, listRef]);
}

/**
 * 带上下渐隐 + 毛玻璃的滚动区域。
 * - `className`：外层占位容器（flex-1 / min-h-0 / max-h-[…] 等布局类放这里）；
 * - `innerClassName`：真正滚动的内容容器（sg-scroll、padding、grid、space-y 等原滚动类放这里）。
 * 样式见 tokens.css 的 `.sg-edge-viewport` / `.sg-edge-list`。
 */
export function ScrollEdgeFade({
  className = "",
  innerClassName = "",
  innerProps,
  children,
}: {
  className?: string;
  innerClassName?: string;
  /** 透传给内层滚动容器的属性（如 aria-label / role） */
  innerProps?: HTMLAttributes<HTMLDivElement>;
  children: ReactNode;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useScrollEdgeFade(viewportRef, listRef);
  return (
    <div ref={viewportRef} className={`sg-edge-viewport ${className}`}>
      <div ref={listRef} className={`sg-edge-list ${innerClassName}`} {...innerProps}>
        {children}
      </div>
    </div>
  );
}
