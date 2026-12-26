import type { AlertDto } from "@/entities/alerts/model";
import { selfAssignAlerts } from "../self-assign-alerts";

const first = {
  fingerprint: "first",
  lastReceived: new Date("2026-01-01T12:00:00Z"),
};
const second = {
  fingerprint: "second",
  lastReceived: "2026-01-02T12:00:00Z" as unknown as AlertDto["lastReceived"],
};

describe("selfAssignAlerts", () => {
  it("uses the existing assignment endpoint for each selected alert", async () => {
    const post = jest.fn().mockResolvedValue({ status: "ok" });

    await expect(selfAssignAlerts({ post }, [first, second])).resolves.toEqual({
      succeeded: ["first", "second"],
      failed: [],
    });
    expect(post).toHaveBeenNthCalledWith(
      1,
      "/alerts/first/assign/2026-01-01T12%3A00%3A00.000Z"
    );
    expect(post).toHaveBeenNthCalledWith(
      2,
      "/alerts/second/assign/2026-01-02T12%3A00%3A00Z"
    );
  });

  it("continues assigning other alerts when one fails", async () => {
    const post = jest
      .fn()
      .mockRejectedValueOnce(new Error("Request failed"))
      .mockResolvedValueOnce({ status: "ok" });

    await expect(selfAssignAlerts({ post }, [first, second])).resolves.toEqual({
      succeeded: ["second"],
      failed: ["first"],
    });
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("does not send requests for an empty selection", async () => {
    const post = jest.fn();

    await expect(selfAssignAlerts({ post }, [])).resolves.toEqual({
      succeeded: [],
      failed: [],
    });
    expect(post).not.toHaveBeenCalled();
  });
});
