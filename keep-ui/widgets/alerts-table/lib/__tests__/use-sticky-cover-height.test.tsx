import { useRef } from "react";
import { act, renderHook } from "@testing-library/react";
import {
  getScrollContainer,
  useStickyCoverHeight,
} from "../use-sticky-cover-height";

// jsdom has no IntersectionObserver; tests install a recording mock. The
// mock keeps every instance so tests can inspect constructor options, the
// observed targets, disconnection and drive the callback with geometry.
interface MockEntry {
  isIntersecting: boolean;
  // Top of the sentinel relative to the viewport.
  boundingTop: number;
  // Top of the root bounds; undefined exercises the hook fallback that
  // reads the container rect (0 in jsdom) plus the padding.
  rootTop?: number;
}

class MockIntersectionObserver {
  static instances: MockIntersectionObserver[] = [];

  callback: IntersectionObserverCallback;
  options: IntersectionObserverInit | undefined;
  targets: Element[] = [];
  disconnected = false;

  constructor(
    callback: IntersectionObserverCallback,
    options?: IntersectionObserverInit
  ) {
    this.callback = callback;
    this.options = options;
    MockIntersectionObserver.instances.push(this);
  }

  observe(target: Element) {
    this.targets.push(target);
  }

  disconnect() {
    this.disconnected = true;
  }

  unobserve() {}

  trigger(entry: MockEntry) {
    this.callback(
      [
        {
          isIntersecting: entry.isIntersecting,
          boundingClientRect: { top: entry.boundingTop },
          rootBounds:
            entry.rootTop === undefined
              ? null
              : ({ top: entry.rootTop } as DOMRectReadOnly),
        } as unknown as IntersectionObserverEntry,
      ],
      this as unknown as IntersectionObserver
    );
  }
}

const realIntersectionObserver = window.IntersectionObserver;

beforeEach(() => {
  MockIntersectionObserver.instances = [];
  window.IntersectionObserver =
    MockIntersectionObserver as unknown as typeof IntersectionObserver;
});

afterEach(() => {
  window.IntersectionObserver = realIntersectionObserver;
  document.body.innerHTML = "";
});

// A scroll container with inline overflow and padding, wrapping the sentinel
// the hook observes. jsdom reflects inline styles in computed styles.
const buildScrollDom = (paddingTop: string) => {
  const scrollContainer = document.createElement("div");
  scrollContainer.style.overflowY = "auto";
  scrollContainer.style.paddingTop = paddingTop;
  const sentinel = document.createElement("div");
  scrollContainer.appendChild(sentinel);
  document.body.appendChild(scrollContainer);
  return { scrollContainer, sentinel };
};

// A real ref, like the component holds: an inline object would change its
// identity on every rerender and restart the effect.
const renderAtSentinel = (sentinel: HTMLElement) =>
  renderHook(() => {
    const sentinelRef = useRef<HTMLElement | null>(sentinel);
    return useStickyCoverHeight(sentinelRef);
  });

describe("getScrollContainer", () => {
  it("finds the nearest ancestor with scrollable overflow-y", () => {
    const { scrollContainer, sentinel } = buildScrollDom("24px");
    expect(getScrollContainer(sentinel)).toBe(scrollContainer);
  });

  it("returns null without a scrollable ancestor and for null input", () => {
    const sentinel = document.createElement("div");
    document.body.appendChild(sentinel);
    expect(getScrollContainer(sentinel)).toBeNull();
    expect(getScrollContainer(null)).toBeNull();
  });
});

describe("useStickyCoverHeight", () => {
  it("returns 0 and constructs nothing without IntersectionObserver", () => {
    (
      window as { IntersectionObserver?: typeof IntersectionObserver }
    ).IntersectionObserver = undefined;
    const { sentinel } = buildScrollDom("24px");
    const { result } = renderAtSentinel(sentinel);
    expect(result.current).toBe(0);
    expect(MockIntersectionObserver.instances).toHaveLength(0);
  });

  it("returns 0 and constructs nothing without a scroll container", () => {
    const sentinel = document.createElement("div");
    document.body.appendChild(sentinel);
    const { result } = renderAtSentinel(sentinel);
    expect(result.current).toBe(0);
    expect(MockIntersectionObserver.instances).toHaveLength(0);
  });

  it("observes the sentinel against the padded container root", () => {
    const { scrollContainer, sentinel } = buildScrollDom("24px");
    const { result } = renderAtSentinel(sentinel);

    const instance = MockIntersectionObserver.instances[0];
    expect(instance).toBeDefined();
    expect(instance.options?.root).toBe(scrollContainer);
    expect(instance.options?.rootMargin).toBe("-24px 0px 0px 0px");
    expect(instance.targets).toEqual([sentinel]);
    expect(result.current).toBe(0);

    // Intersecting: at rest, no cover.
    act(() =>
      instance.trigger({ isIntersecting: true, boundingTop: 0, rootTop: 0 })
    );
    expect(result.current).toBe(0);
    // Not intersecting and above the root: the header is stuck.
    act(() =>
      instance.trigger({ isIntersecting: false, boundingTop: -24, rootTop: 0 })
    );
    expect(result.current).toBe(24);
  });

  // jsdom rects are all zeros: the fallback rootTop is 0 + the padding.
  it("falls back to the container rect plus padding without rootBounds", () => {
    const { sentinel } = buildScrollDom("24px");
    const { result } = renderAtSentinel(sentinel);

    const instance = MockIntersectionObserver.instances[0];
    // A sentinel inside the padding strip (top between the container top 0
    // and the content edge 24) is stuck, so the fallback must add the
    // padding instead of comparing against 0.
    act(() => instance.trigger({ isIntersecting: false, boundingTop: 10 }));
    expect(result.current).toBe(24);

    // Fully above the container: still stuck.
    act(() => instance.trigger({ isIntersecting: false, boundingTop: -10 }));
    expect(result.current).toBe(24);

    // Below the container top: on its way in, no cover.
    act(() => instance.trigger({ isIntersecting: false, boundingTop: 500 }));
    expect(result.current).toBe(0);
  });

  it("gives no cover for a section below the root", () => {
    const { sentinel } = buildScrollDom("24px");
    const { result } = renderAtSentinel(sentinel);

    const instance = MockIntersectionObserver.instances[0];
    // Not intersecting, but still on its way in from below.
    act(() =>
      instance.trigger({ isIntersecting: false, boundingTop: 200, rootTop: 0 })
    );
    expect(result.current).toBe(0);
  });

  it("covers the padding for a header stuck above the root", () => {
    const { sentinel } = buildScrollDom("24px");
    const { result } = renderAtSentinel(sentinel);

    const instance = MockIntersectionObserver.instances[0];
    act(() =>
      instance.trigger({ isIntersecting: false, boundingTop: -40, rootTop: 0 })
    );
    expect(result.current).toBe(24);
  });

  it("keeps the cover height 0 when the container has no top padding", () => {
    const { sentinel } = buildScrollDom("0px");
    const { result } = renderAtSentinel(sentinel);

    const instance = MockIntersectionObserver.instances[0];
    expect(instance.options?.rootMargin).toBe("-0px 0px 0px 0px");
    act(() =>
      instance.trigger({ isIntersecting: false, boundingTop: -10, rootTop: 0 })
    );
    expect(result.current).toBe(0);
  });

  it("updates the cover height at the resize event while stuck", () => {
    const { scrollContainer, sentinel } = buildScrollDom("24px");
    const { result } = renderAtSentinel(sentinel);
    const first = MockIntersectionObserver.instances[0];
    act(() =>
      first.trigger({ isIntersecting: false, boundingTop: -24, rootTop: 0 })
    );
    expect(result.current).toBe(24);

    scrollContainer.style.paddingTop = "16px";
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });

    // The new padding applies right at the resize event, before the new
    // observer reports.
    expect(result.current).toBe(16);

    expect(MockIntersectionObserver.instances).toHaveLength(2);
    expect(first.disconnected).toBe(true);
    const second = MockIntersectionObserver.instances[1];
    expect(second.options?.rootMargin).toBe("-16px 0px 0px 0px");
    act(() =>
      second.trigger({ isIntersecting: false, boundingTop: -16, rootTop: 0 })
    );
    expect(result.current).toBe(16);
  });

  it("disconnects and stops listening on unmount", () => {
    const { sentinel } = buildScrollDom("24px");
    const { unmount } = renderAtSentinel(sentinel);
    const instance = MockIntersectionObserver.instances[0];

    unmount();
    expect(instance.disconnected).toBe(true);

    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(MockIntersectionObserver.instances).toHaveLength(1);
  });
});
