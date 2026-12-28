import { act, renderHook, waitFor } from "@testing-library/react";
import { useAlerts } from "../useAlerts";

// The hook resolves the api object through useApi; the tests control both
// readiness and the recorded fetches through these mocks. The references
// are resolved lazily (inside the returned useApi function), so the jest
// hoisting of the factory does not hit the not-yet-initialized consts.
const mockApiGet = jest.fn();
const mockApiIsReady = jest.fn(() => true);

jest.mock("@/shared/lib/hooks/useApi", () => ({
  useApi: () => ({
    isReady: mockApiIsReady,
    get: mockApiGet,
  }),
}));

describe("useAlertAudit SWR key", () => {
  beforeEach(() => {
    mockApiGet.mockClear().mockResolvedValue([]);
    mockApiIsReady.mockClear().mockReturnValue(true);
  });

  it("does not fetch when the query is explicitly null", async () => {
    const { result } = renderHook(() =>
      useAlerts().useAlertAudit(
        "key-test-null",
        { revalidateOnFocus: false },
        null
      )
    );

    // Flush pending promises twice so an (unexpected) fetch would have
    // started and been recorded.
    await act(async () => {});
    await act(async () => {});

    expect(result.current.data).toBeUndefined();
    expect(mockApiGet).not.toHaveBeenCalled();
  });

  it("fetches the audit endpoint without a query string when the query is undefined", async () => {
    // A fingerprint unique per test keeps SWR's request deduplication from
    // hiding the fetcher call behind a cache hit of another test.
    renderHook(() =>
      useAlerts().useAlertAudit("key-test-plain", { revalidateOnFocus: false })
    );

    await waitFor(() => expect(mockApiGet).toHaveBeenCalledTimes(1));
    expect(mockApiGet).toHaveBeenCalledWith("/alerts/key-test-plain/audit");
  });

  it("appends the query string after the audit path", async () => {
    renderHook(() =>
      useAlerts().useAlertAudit(
        "key-test-query",
        { revalidateOnFocus: false },
        "groups=transitions&limit=500"
      )
    );

    await waitFor(() => expect(mockApiGet).toHaveBeenCalledTimes(1));
    expect(mockApiGet).toHaveBeenCalledWith(
      "/alerts/key-test-query/audit?groups=transitions&limit=500"
    );
  });
});
