import React from "react";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { AlertCommentsModal } from "../alert-comments-modal";
import { useApi } from "@/shared/lib/hooks/useApi";
import { useSession } from "next-auth/react";
import { useConfig } from "@/utils/hooks/useConfig";
import { AuthType } from "@/utils/authenticationType";
import { useAlerts, type AlertDto } from "@/entities/alerts/model";

jest.mock("@/entities/alerts/model", () => ({
  useAlerts: jest.fn(),
}));

// The global next-auth mock (jest.setup.ts) returns a fixed session; this file
// overrides it with a controllable mock so tests can vary email and role.
jest.mock("next-auth/react", () => ({
  useSession: jest.fn(),
}));

// The global useConfig mock (jest.setup.ts) returns an empty config; this file
// overrides it so tests can vary AUTH_TYPE (e.g. NO_AUTH mode).
jest.mock("@/utils/hooks/useConfig", () => ({
  useConfig: jest.fn(),
}));

// The websocket hook is mocked so the live-update test can trigger the
// "poll-alerts" callback directly (no real Pusher client in jsdom).
jest.mock("@/utils/hooks/usePusher", () => ({
  useWebsocket: jest.fn().mockReturnValue({
    bind: jest.fn(),
    unbind: jest.fn(),
  }),
}));

// jsdom does not implement scrollIntoView (used by the auto-scroll effect).
Element.prototype.scrollIntoView = jest.fn();

// Minimal alert fixture: the modal only reads name and fingerprint.
const alertFixture = {
  id: "alert-1",
  fingerprint: "fp/with/slashes",
  name: "Test Alert",
} as AlertDto;

const CURRENT_USER_EMAIL = "alice@example.com";

const commentFixture = (overrides: Partial<Record<string, unknown>> = {}) => ({
  id: "comment-1",
  fingerprint: "fp/with/slashes",
  user_id: CURRENT_USER_EMAIL,
  comment: "First comment",
  created_at: "2026-01-15T10:00:00",
  edited_at: null,
  edited: false,
  ...overrides,
});

const mockSession = (overrides: { email?: string; userRole?: string } = {}) => {
  (useSession as jest.Mock).mockReturnValue({
    data: {
      user: { email: overrides.email ?? CURRENT_USER_EMAIL },
      ...(overrides.userRole !== undefined
        ? { userRole: overrides.userRole }
        : {}),
      expires: "2026-12-31",
    },
    status: "authenticated",
  });
};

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
    (useConfig as jest.Mock).mockReturnValue({ data: {} });
    mockSession();
  });

  it('renders "No comments yet" when the thread is empty', async () => {
    getApiMock().get.mockResolvedValueOnce([]);

    renderModal();

    expect(await screen.findByText("No comments yet")).toBeInTheDocument();
  });

  it("renders comment rows verbatim, even text that resembles a legacy note", async () => {
    getApiMock().get.mockResolvedValueOnce([
      commentFixture(),
      commentFixture({
        id: "comment-2",
        user_id: "bob@example.com",
        comment:
          "Comment added by bob@example.com - this is what the user typed",
      }),
    ]);

    renderModal();

    expect(await screen.findByText("alice@example.com")).toBeInTheDocument();
    expect(screen.getByText("First comment")).toBeInTheDocument();
    expect(screen.getByText("bob@example.com")).toBeInTheDocument();
    // User text is never rewritten on display: every row of the alertcomment
    // table is user-authored, so a legacy-style prefix must show as typed.
    expect(
      screen.getByText(
        "Comment added by bob@example.com - this is what the user typed"
      )
    ).toBeInTheDocument();
    expect(screen.getAllByTestId("comment-row")).toHaveLength(2);
  });

  it("renders the (edited) marker with the last edit time", async () => {
    // GET responses are in the backend's desc order: newest first.
    getApiMock().get.mockResolvedValueOnce([
      commentFixture({
        id: "comment-2",
        user_id: "bob@example.com",
        comment: "Plain comment",
        created_at: "2026-01-15T10:05:00",
      }),
      commentFixture({ edited: true, edited_at: "2026-01-15T11:00:00" }),
    ]);

    renderModal();

    expect(await screen.findByText("First comment")).toBeInTheDocument();

    const rows = screen.getAllByTestId("comment-row");
    const marker = within(rows[0]).getByTestId("comment-edited-marker");
    // the marker states the fact of the edit and the last edit time
    expect(marker).toHaveTextContent("(edited");
    expect(within(marker).getByText(/ago/)).toBeInTheDocument();
    expect(
      within(rows[1]).queryByTestId("comment-edited-marker")
    ).not.toBeInTheDocument();
  });

  it("shows Edit and Delete for own comments and hides them for other users' comments", async () => {
    // GET responses are in the backend's desc order: newest first.
    getApiMock().get.mockResolvedValueOnce([
      commentFixture({
        id: "comment-2",
        user_id: "bob@example.com",
        comment: "From Bob",
        created_at: "2026-01-15T10:05:00",
      }),
      commentFixture({ user_id: CURRENT_USER_EMAIL }),
    ]);

    renderModal();

    expect(await screen.findByText("First comment")).toBeInTheDocument();

    const rows = screen.getAllByTestId("comment-row");
    expect(within(rows[0]).getByTestId("edit-comment")).toBeInTheDocument();
    expect(within(rows[0]).getByTestId("delete-comment")).toBeInTheDocument();
    expect(
      within(rows[1]).queryByTestId("edit-comment")
    ).not.toBeInTheDocument();
    expect(
      within(rows[1]).queryByTestId("delete-comment")
    ).not.toBeInTheDocument();
  });

  it("shows Edit and Delete for an admin on other users' comments", async () => {
    mockSession({ email: "admin@example.com", userRole: "admin" });
    getApiMock().get.mockResolvedValueOnce([
      commentFixture({
        id: "comment-2",
        user_id: "bob@example.com",
        comment: "From Bob",
      }),
    ]);

    renderModal();

    expect(await screen.findByText("From Bob")).toBeInTheDocument();

    expect(screen.getByTestId("edit-comment")).toBeInTheDocument();
    expect(screen.getByTestId("delete-comment")).toBeInTheDocument();
  });

  it("shows Edit and Delete in NO_AUTH mode even though the identities differ", async () => {
    // In NO_AUTH the session email is "keep" while comments carry the bearer
    // identity ("keep-user-for-no-auth-purposes"), and the session role is
    // "user"; only the explicit NO_AUTH check makes the controls appear.
    (useConfig as jest.Mock).mockReturnValue({
      data: { AUTH_TYPE: AuthType.NOAUTH },
    });
    mockSession({ email: "keep", userRole: "user" });
    getApiMock().get.mockResolvedValueOnce([
      commentFixture({
        id: "comment-2",
        user_id: "keep-user-for-no-auth-purposes",
        comment: "From Bob",
      }),
    ]);

    renderModal();

    expect(await screen.findByText("From Bob")).toBeInTheDocument();

    expect(screen.getByTestId("edit-comment")).toBeInTheDocument();
    expect(screen.getByTestId("delete-comment")).toBeInTheDocument();
  });

  it("puts the row into an inline edit mode with a prefilled textarea", async () => {
    getApiMock().get.mockResolvedValueOnce([commentFixture()]);

    renderModal();

    await screen.findByText("First comment");

    fireEvent.click(screen.getByTestId("edit-comment"));

    const input = screen.getByTestId("edit-comment-input");
    expect(input).toHaveValue("First comment");
    expect(screen.getByTestId("save-comment-edit")).toBeInTheDocument();
    expect(screen.getByTestId("cancel-comment-edit")).toBeInTheDocument();
    // While one row is being edited no other edit entry points are rendered.
    expect(screen.queryByTestId("edit-comment")).not.toBeInTheDocument();
    expect(screen.queryByTestId("delete-comment")).not.toBeInTheDocument();
  });

  it("cancels the edit on Escape without closing the modal", async () => {
    getApiMock().get.mockResolvedValueOnce([commentFixture()]);

    renderModal();

    await screen.findByText("First comment");

    fireEvent.click(screen.getByTestId("edit-comment"));
    fireEvent.keyDown(screen.getByTestId("edit-comment-input"), {
      key: "Escape",
    });

    expect(
      screen.queryByTestId("edit-comment-input")
    ).not.toBeInTheDocument();
    expect(screen.getByText("First comment")).toBeInTheDocument();
    // Esc cancels the edit, not the modal.
    expect(handleCloseMock).not.toHaveBeenCalled();
  });

  it("saves the edited comment via PATCH and updates the row", async () => {
    const apiMock = getApiMock();
    apiMock.get.mockResolvedValueOnce([commentFixture()]);
    apiMock.patch.mockResolvedValueOnce(
      commentFixture({
        comment: "Updated text",
        edited: true,
        edited_at: "2026-01-15T11:00:00",
      })
    );

    renderModal();

    await screen.findByText("First comment");

    fireEvent.click(screen.getByTestId("edit-comment"));
    fireEvent.change(screen.getByTestId("edit-comment-input"), {
      target: { value: "Updated text" },
    });
    fireEvent.click(screen.getByTestId("save-comment-edit"));

    await waitFor(() => {
      // The fingerprint is URL-encoded in the request path.
      expect(apiMock.patch).toHaveBeenCalledWith(
        "/alerts/fp%2Fwith%2Fslashes/comments/comment-1",
        { comment: "Updated text" }
      );
    });
    // The row shows the updated text and the (edited <time>) marker. The
    // queries run inside waitFor: the async save resolves outside act(), and
    // Tremor's delayed re-renders can detach nodes between a bare findByText
    // and the assertion.
    await waitFor(() => {
      expect(screen.getByText("Updated text")).toBeInTheDocument();
      const marker = screen.getByTestId("comment-edited-marker");
      expect(marker).toHaveTextContent("(edited");
      expect(within(marker).getByText(/ago/)).toBeInTheDocument();
      expect(
        screen.queryByTestId("edit-comment-input")
      ).not.toBeInTheDocument();
    });
    // The comment count does not change on edit, so alerts are not refreshed.
    expect(alertsMutatorMock).not.toHaveBeenCalled();
  });

  it("keeps the edit draft when the patch fails", async () => {
    const apiMock = getApiMock();
    apiMock.get.mockResolvedValueOnce([commentFixture()]);
    apiMock.patch.mockRejectedValueOnce(
      new Error("Comment must be between 1 and 4096 characters")
    );

    renderModal();

    await screen.findByText("First comment");

    fireEvent.click(screen.getByTestId("edit-comment"));
    fireEvent.change(screen.getByTestId("edit-comment-input"), {
      target: { value: "Bad edit" },
    });
    fireEvent.click(screen.getByTestId("save-comment-edit"));

    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalled();
    });
    // The row stays in edit mode with the draft so the user can retry.
    expect(screen.getByTestId("edit-comment-input")).toHaveValue("Bad edit");
    expect(alertsMutatorMock).not.toHaveBeenCalled();
  });

  it("removes the comment after the two-step delete confirm", async () => {
    const apiMock = getApiMock();
    apiMock.get.mockResolvedValueOnce([commentFixture()]);
    apiMock.delete.mockResolvedValueOnce(null);

    renderModal();

    await screen.findByText("First comment");

    // First click only asks for confirmation.
    fireEvent.click(screen.getByTestId("delete-comment"));
    expect(screen.getByTestId("confirm-delete-comment")).toBeInTheDocument();
    expect(screen.getByTestId("cancel-delete-comment")).toBeInTheDocument();
    expect(apiMock.delete).not.toHaveBeenCalled();

    // The third small option cancels the confirmation.
    fireEvent.click(screen.getByTestId("cancel-delete-comment"));
    expect(
      screen.queryByTestId("confirm-delete-comment")
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("delete-comment")).toBeInTheDocument();
    expect(apiMock.delete).not.toHaveBeenCalled();

    // Second round: confirming executes the delete.
    fireEvent.click(screen.getByTestId("delete-comment"));
    fireEvent.click(screen.getByTestId("confirm-delete-comment"));

    await waitFor(() => {
      // The fingerprint is URL-encoded in the request path.
      expect(apiMock.delete).toHaveBeenCalledWith(
        "/alerts/fp%2Fwith%2Fslashes/comments/comment-1"
      );
    });
    // The row is removed from the thread.
    await waitFor(() => {
      expect(screen.getByText("No comments yet")).toBeInTheDocument();
    });
    // comments_count in the alerts table may change after a deletion.
    expect(alertsMutatorMock).toHaveBeenCalled();
  });

  it("resets the delete confirmation state when the modal closes and reopens", async () => {
    const apiMock = getApiMock();
    apiMock.get.mockResolvedValue([commentFixture()]);

    const { rerender } = render(
      <AlertCommentsModal alert={alertFixture} handleClose={handleCloseMock} />
    );

    await screen.findByText("First comment");

    // Enter the two-step delete confirmation.
    fireEvent.click(screen.getByTestId("delete-comment"));
    expect(screen.getByTestId("confirm-delete-comment")).toBeInTheDocument();

    // Close the modal and reopen the same alert.
    rerender(<AlertCommentsModal alert={null} handleClose={handleCloseMock} />);
    rerender(
      <AlertCommentsModal alert={alertFixture} handleClose={handleCloseMock} />
    );

    // The stale "Confirm delete?" state must not be resurrected.
    await screen.findByText("First comment");
    expect(
      screen.queryByTestId("confirm-delete-comment")
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("delete-comment")).toBeInTheDocument();
    expect(apiMock.delete).not.toHaveBeenCalled();
  });

  it("submits the comment and refreshes alerts on success", async () => {
    const apiMock = getApiMock();
    apiMock.get.mockResolvedValueOnce([]);
    apiMock.post.mockResolvedValueOnce(
      commentFixture({
        id: "comment-2",
        user_id: "current-user",
        comment: "Hello there",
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

  it("loads the newest page first and pages older comments in on demand", async () => {
    const apiMock = getApiMock();
    const makeComment = (i: number) =>
      commentFixture({
        id: `comment-${i}`,
        comment: `comment ${i}`,
        created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, 0, i))
          .toISOString()
          .slice(0, 19),
      });
    // The backend answers order=desc: the newest 200 comments first.
    const newestPage = Array.from({ length: 200 }, (_, i) =>
      makeComment(199 - i)
    );
    apiMock.get.mockResolvedValueOnce(newestPage);

    renderModal();

    // The newest comment is displayed at the bottom (ascending display).
    expect(await screen.findByText("comment 199")).toBeInTheDocument();
    expect(apiMock.get).toHaveBeenCalledWith(
      expect.stringContaining("order=desc")
    );
    // A full page means there may be older comments behind it.
    expect(screen.getByTestId("load-older-comments")).toBeInTheDocument();

    apiMock.get.mockResolvedValueOnce([makeComment(-1)]);
    fireEvent.click(screen.getByTestId("load-older-comments"));

    // The older comment is prepended above the previously loaded page.
    expect(await screen.findByText("comment -1")).toBeInTheDocument();
    const rows = screen.getAllByTestId("comment-row");
    expect(within(rows[0]).getByText("comment -1")).toBeInTheDocument();
    // The fetched page was shorter than a full page, so nothing older remains.
    expect(screen.queryByTestId("load-older-comments")).not.toBeInTheDocument();
    expect(rows).toHaveLength(201);
  });

  it("refreshes the open thread when a poll-alerts event names its fingerprint", async () => {
    const { useWebsocket } = jest.requireMock("@/utils/hooks/usePusher");
    const bindMock = jest.fn();
    (useWebsocket as jest.Mock).mockReturnValue({
      bind: bindMock,
      unbind: jest.fn(),
    });
    const apiMock = getApiMock();
    apiMock.get.mockResolvedValueOnce([commentFixture()]);
    apiMock.get.mockResolvedValueOnce([
      commentFixture(),
      commentFixture({
        id: "comment-2",
        user_id: "bob@example.com",
        comment: "Live reply",
        created_at: "2026-01-15T10:05:00",
      }),
    ]);

    renderModal();
    await screen.findByText("First comment");

    const pollCall = bindMock.mock.calls.find((call) => call[0] === "poll-alerts");
    expect(pollCall).toBeDefined();
    const [, onPollAlerts] = pollCall!;

    // Another user's comment arrives; the backend emits poll-alerts with
    // this thread's fingerprint and the modal refreshes without a reload.
    onPollAlerts({ fingerprints: ["fp/with/slashes"] });

    expect(await screen.findByText("Live reply")).toBeInTheDocument();
    expect(screen.getAllByTestId("comment-row")).toHaveLength(2);
  });

  it("ignores a second submit while the first request is in flight", async () => {
    const apiMock = getApiMock();
    let resolvePost: (value: unknown) => void = () => {};
    apiMock.get.mockResolvedValueOnce([]);
    apiMock.post.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePost = resolve;
        })
    );

    renderModal();
    await screen.findByText("No comments yet");

    fireEvent.change(screen.getByTestId("comment-input"), {
      target: { value: "posted exactly once" },
    });
    const submit = screen.getByTestId("submit-comment");
    // Both clicks land in the same tick: the in-flight ref must swallow
    // the second one (double Ctrl+Enter), no duplicate comment.
    fireEvent.click(submit);
    fireEvent.click(submit);

    expect(apiMock.post).toHaveBeenCalledTimes(1);

    resolvePost(
      commentFixture({ id: "comment-2", comment: "posted exactly once" })
    );
    await screen.findByText("posted exactly once");
    expect(apiMock.post).toHaveBeenCalledTimes(1);
  });
});
