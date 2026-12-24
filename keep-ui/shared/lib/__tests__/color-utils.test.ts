import {
  getContrastText,
  hashHue,
  hexToHsl,
  hslToRgb,
  normalizeHex,
} from "@/shared/lib/color-utils";

describe("color-utils", () => {
  describe("hashHue", () => {
    it("returns the same hue for the same input", () => {
      expect(hashHue("severity=critical")).toBe(hashHue("severity=critical"));
    });

    it("returns integer hues within 0..359", () => {
      const inputs = [
        "a",
        "cluster=prod-1",
        "labels.environment",
        "zzzz",
        // non-ASCII input built from code points to keep the source ASCII-only
        String.fromCodePoint(0x65e5, 0x672c),
      ];
      for (const input of inputs) {
        const hue = hashHue(input);
        expect(Number.isInteger(hue)).toBe(true);
        expect(hue).toBeGreaterThanOrEqual(0);
        expect(hue).toBeLessThanOrEqual(359);
      }
    });

    it("spreads different inputs across hues", () => {
      const hues = new Set(["a", "b", "c", "d", "e"].map(hashHue));
      expect(hues.size).toBeGreaterThan(1);
    });
  });

  describe("hexToHsl", () => {
    it("converts #ff0000 to h 0, s 100, l 50", () => {
      expect(hexToHsl("#ff0000")).toEqual({ h: 0, s: 100, l: 50 });
    });

    it("converts #00ff00 to h 120, s 100, l 50", () => {
      expect(hexToHsl("#00ff00")).toEqual({ h: 120, s: 100, l: 50 });
    });

    it("converts #0000ff to h 240, s 100, l 50", () => {
      expect(hexToHsl("#0000ff")).toEqual({ h: 240, s: 100, l: 50 });
    });

    it("gives h 0, s 0 for a gray", () => {
      expect(hexToHsl("#808080")).toEqual({ h: 0, s: 0, l: 50 });
    });
  });

  describe("hslToRgb", () => {
    it("converts the red primary exactly", () => {
      expect(hslToRgb(0, 100, 50)).toEqual({ r: 255, g: 0, b: 0 });
    });

    it("returns integer channels within 0..255", () => {
      const hues = [0, 30, 90, 210, 359];
      for (const h of hues) {
        for (const s of [0, 58, 100]) {
          for (const l of [30, 54, 92]) {
            const { r, g, b } = hslToRgb(h, s, l);
            for (const channel of [r, g, b]) {
              expect(Number.isInteger(channel)).toBe(true);
              expect(channel).toBeGreaterThanOrEqual(0);
              expect(channel).toBeLessThanOrEqual(255);
            }
          }
        }
      }
    });

    it("round trips a few colors", () => {
      const cases = [
        { h: 0, s: 100, l: 50 },
        { h: 120, s: 60, l: 45 },
        { h: 210, s: 58, l: 54 },
        { h: 359, s: 82, l: 92 },
      ];
      for (const { h, s, l } of cases) {
        const { r, g, b } = hslToRgb(h, s, l);
        const hex = `#${r.toString(16).padStart(2, "0")}${g
          .toString(16)
          .padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
        const back = hexToHsl(hex);
        // hue wraps at 360, so compare circular distance
        const hueDelta = Math.min(
          Math.abs(back.h - h),
          360 - Math.abs(back.h - h)
        );
        expect(hueDelta).toBeLessThanOrEqual(2);
        // 8-bit quantization is coarse near the light extremes
        expect(Math.abs(back.s - s)).toBeLessThanOrEqual(2);
        expect(Math.abs(back.l - l)).toBeLessThanOrEqual(2);
      }
    });
  });

  describe("getContrastText", () => {
    it("returns dark text for a white background", () => {
      expect(getContrastText("#ffffff")).toBe("#1f2937");
    });

    it("returns white text for a black background", () => {
      expect(getContrastText("#000000")).toBe("#ffffff");
    });

    it("returns white text for a red background", () => {
      // (299 * 255) / 1000 = 76, below the 130 threshold
      expect(getContrastText("#ff0000")).toBe("#ffffff");
    });

    it("returns dark text for a light green background", () => {
      // (587 * 255) / 1000 = 149, above the 130 threshold
      expect(getContrastText("#00ff00")).toBe("#1f2937");
    });
  });

  describe("normalizeHex", () => {
    it("expands a short hex to six digits", () => {
      expect(normalizeHex("#abc")).toBe("#aabbcc");
    });

    it("lowercases a long hex", () => {
      expect(normalizeHex("#AABBCC")).toBe("#aabbcc");
    });

    it.each(["abc", "#12", "#1234", "#12345g", ""])(
      "rejects %s",
      (value: string) => {
        expect(normalizeHex(value)).toBeNull();
      }
    );
  });
});
