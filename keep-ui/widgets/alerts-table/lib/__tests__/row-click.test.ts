import { isInteractiveClickTarget } from "@/widgets/alerts-table/lib/row-click";

describe("isInteractiveClickTarget", () => {
  it.each([
    ["button", "button", null],
    ["input", "input", null],
    ["link", "a", null],
    ["element with role=button", "div", "role-button"],
    ["element with menu class", "div", "menu"],
    ["element with prevent-row-click class", "div", "prevent-row-click"],
    ["element with tremor-Select-root class", "div", "tremor-Select-root"],
    [
      "element with tremor-MultiSelect-root class",
      "div",
      "tremor-MultiSelect-root",
    ],
    ["element with menu-open class", "div", "menu-open"],
  ])("is true for a %s", (_name, tagName, marker) => {
    const element = document.createElement(tagName);
    if (marker === "role-button") {
      element.setAttribute("role", "button");
    } else if (marker !== null) {
      element.className = marker;
    }
    expect(isInteractiveClickTarget(element)).toBe(true);
  });

  it("is true for a span nested inside a button", () => {
    const button = document.createElement("button");
    const span = document.createElement("span");
    button.appendChild(span);
    expect(isInteractiveClickTarget(span)).toBe(true);
  });

  it("is false for a plain span", () => {
    const span = document.createElement("span");
    expect(isInteractiveClickTarget(span)).toBe(false);
  });

  it("is false for a div with no matching ancestor", () => {
    const outer = document.createElement("div");
    const inner = document.createElement("div");
    outer.appendChild(inner);
    expect(isInteractiveClickTarget(inner)).toBe(false);
  });

  it("is false for null", () => {
    expect(isInteractiveClickTarget(null)).toBe(false);
  });

  it("is false for a non-Element target (string)", () => {
    const target = "button" as unknown as EventTarget;
    expect(isInteractiveClickTarget(target)).toBe(false);
  });

  it("is false for a non-Element target (plain object)", () => {
    const target = { classList: {} } as unknown as EventTarget;
    expect(isInteractiveClickTarget(target)).toBe(false);
  });
});
