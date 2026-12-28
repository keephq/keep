import { renderHook, waitFor } from "@testing-library/react";
import { useApi } from "@/shared/lib/hooks/useApi";
import { useReportData } from "../use-report-data";

const get = jest.fn();
const api = { isReady: () => true, get };

// Reads the URL the way the server does
const parseRequest = (url: string) => new URL(url, "http://keep.test");

describe("useReportData", () => {
  beforeEach(() => {
    get.mockReset().mockResolvedValue({});
    (useApi as jest.Mock).mockReturnValue(api);
  });

  it.each([
    [
      "relative time range",
      "is_candidate == false && creation_time >= '2026-12-22T10:00:00.000Z'",
    ],
    [
      "absolute time range",
      "is_candidate == false && creation_time >= '2026-12-01T00:00:00.000Z' && creation_time <= '2026-12-07T23:59:59.999Z'",
    ],
    ["special characters", "name == 'a+b & c=d #1 100%'"],
  ])("sends the whole CEL to the server: %s", async (_, cel) => {
    const { result } = renderHook(() => useReportData(cel));
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(get).toHaveBeenCalledTimes(1);
    const { pathname, searchParams } = parseRequest(get.mock.calls[0][0]);
    expect(pathname).toBe("/incidents/report");
    expect(Array.from(searchParams.keys())).toEqual(["cel"]);
    expect(searchParams.get("cel")).toBe(cel);
  });

  it("sends no cel parameter when there is no filter", async () => {
    const { result } = renderHook(() => useReportData(""));
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(get).toHaveBeenCalledWith("/incidents/report");
  });
});
