"use client";

import { RefObject, useEffect, useState } from "react";

/**
 * Returns the nearest ancestor of the element (starting from its parent)
 * whose computed overflow-y is "auto" or "scroll", or null when there is
 * none.
 */
export function getScrollContainer(
  element: HTMLElement | null
): HTMLElement | null {
  let current = element?.parentElement ?? null;
  while (current) {
    const overflowY = getComputedStyle(current).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

/**
 * Height of the cover to paint above a sticky section header.
 *
 * A sticky header stops at the content edge of its scroll container, so the
 * container's top padding stays visible above it and cards passing through
 * that padding remain on screen. The sentinel sits right above the header
 * and is outside the content box, under the padding edge, exactly while the
 * header is stuck; the observer watches it against the padded content box
 * and the hook returns the padding height to cover for that time. At rest
 * the sentinel is inside the content box and the height is 0; a padding of
 * 0 also gives a cover height of 0. A sentinel below the root is on its way
 * in, not stuck.
 */
export function useStickyCoverHeight(
  sentinelRef: RefObject<HTMLElement | null>
): number {
  const [stuck, setStuck] = useState(false);
  const [paddingTop, setPaddingTop] = useState(0);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    const scrollContainer = getScrollContainer(sentinel);
    if (
      !sentinel ||
      !scrollContainer ||
      typeof IntersectionObserver === "undefined"
    ) {
      return undefined;
    }
    let observer: IntersectionObserver | undefined;
    const observe = () => {
      observer?.disconnect();
      const paddingTop =
        parseFloat(getComputedStyle(scrollContainer).paddingTop) || 0;
      setPaddingTop(paddingTop);
      observer = new IntersectionObserver(
        ([entry]) => {
          const rootTop =
            entry.rootBounds?.top ??
            scrollContainer.getBoundingClientRect().top + paddingTop;
          const stuck =
            !entry.isIntersecting && entry.boundingClientRect.top < rootTop;
          setStuck(stuck);
        },
        { root: scrollContainer, rootMargin: `-${paddingTop}px 0px 0px 0px` }
      );
      observer.observe(sentinel);
    };
    observe();
    // The padding depends on the breakpoint.
    window.addEventListener("resize", observe);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", observe);
    };
  }, [sentinelRef]);

  return stuck ? paddingTop : 0;
}
