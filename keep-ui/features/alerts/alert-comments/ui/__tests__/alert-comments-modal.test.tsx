import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { AlertCommentsModal } from "../alert-comments-modal";
import { useApi } from "@/shared/lib/hooks/useApi";
import { useAlerts, type AlertDto } from "@/entities/alerts/model";

jest.mock("@/entities/alerts/model", () => ({
  useAlerts: jest.fn(),
}));

// jsdom does not implement scrollIntoView (used by the auto-scroll effect).
Element.prototype.scrollIntoView = jest.fn();

// Minimal alert fixture: the modal only reads name and fingerprint.
const alertFixture = {
  id: "alert-1",
  fingerprint: "fp/with/slashes",
  name: "Test Alert",
} as AlertDto;

const commentFixture = (overrides: Partial<Record<string, unknown>> = {}) => ({
  id: "comment-1",
  timestamp: "2026-01-15T10:00:00Z",
  fingerprint: "fp/with/slashes",
  action: "comment",
  user_id: "alice",
  description: "First comment",
  mentions: [],
  ...overrides,
});

describe("AlertCommentsModal", () => {
  const alertsMutatorMock = jest.fn();
  const handleCloseMock = jest.fn();

  const getApiMock = () => {
    const api = (useApi as jest.Mock)();
    return api;
  };

  const renderModal = () =>
    render(
      <AlertCommentsModal alert={alertFixture} handleClose={handleCloseMock} />
    );

  beforeEach(() => {
    jest.clearAllMocks();
    (useAlerts as jest.Mock).mockReturnValue({
      alertsMutator: alertsMutatorMock,
    });
  });

  it('renders "No comments yet" when the thread is empty', async () => {
    getApiMock().get.mockResolvedValueOnce([]);

    renderModal();

    expect(await screen.findByText("No comments yet")).toBeInTheDocument();
  });

  it("renders author and description rows, stripping the legacy note prefix", async () => {
    getApiMock().get.mockResolvedValueOnce([
      commentFixture(),
      commentFixture({
        id: "comment-2",
        user_id: "bob",
        description:
          "Comment added by bob@example.com - Legacy note from the old flow",
      }),
    ]);

    renderModal();

    expect(await screen.findByText("alice")).toBeInTheDocument();
    expect(screen.getByText("First comment")).toBeInTheDocument();
    expect(screen.getByText("bob")).toBeInTheDocument();
    // The legacy "Comment added by ..." prefix is stripped for display only.
    expect(
      screen.getByText("Legacy note from the old flow")
    ).toBeInTheDocument();
    expect(screen.queryByText(/Comment added by/)).not.toBeInTheDocument();
    expect(screen.getAllByTestId("comment-row")).toHaveLength(2);
  });

  it("submits the comment and refreshes alerts on success", async () => {
    const apiMock = getApiMock();
    apiMock.get.mockResolvedValueOnce([]);
    apiMock.post.mockResolvedValueOnce(
      commentFixture({
        id: "comment-2",
        user_id: "current-user",
        description: "Hello there",
      })
    );

    renderModal();

    await screen.findByText("No comments yet");

    fireEvent.change(screen.getByTestId("comment-input"), {
      target: { value: "Hello there" },
    });
    fireEvent.click(screen.getByTestId("submit-comment"));

    await waitFor(() => {
      // The fingerprint is URL-encoded in the request path.
      expect(apiMock.post).toHaveBeenCalledWith(
        "/alerts/fp%2Fwith%2Fslashes/comments",
        { comment: "Hello there" }
      );
    });
    expect(alertsMutatorMock).toHaveBeenCalled();
    // The textarea is cleared after a successful post.
    await waitFor(() => {
      expect(screen.getByTestId("comment-input")).toHaveValue("");
    });
    // The created comment is appended to the thread.
    expect(await screen.findByText("Hello there")).toBeInTheDocument();
  });

  it("keeps the textarea content when the post fails", async () => {
    const apiMock = getApiMock();
    apiMock.get.mockResolvedValueOnce([]);
    apiMock.post.mockRejectedValueOnce(
      new Error("Comment must be between 1 and 4096 characters")
    );

    renderModal();

    await screen.findByText("No comments yet");

    fireEvent.change(screen.getByTestId("comment-input"), {
      target: { value: "A comment that fails" },
    });
    fireEvent.click(screen.getByTestId("submit-comment"));

    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalled();
    });
    // The draft is preserved so the user can retry.
    expect(screen.getByTestId("comment-input")).toHaveValue(
      "A comment that fails"
    );
    expect(alertsMutatorMock).not.toHaveBeenCalled();
    expect(handleCloseMock).not.toHaveBeenCalled();
  });
});
