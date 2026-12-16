"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@tremor/react";
import TimeAgo from "react-timeago";
import { AlertDto, useAlerts } from "@/entities/alerts/model";
import Modal from "@/components/ui/Modal";
import { useApi } from "@/shared/lib/hooks/useApi";
import { useConfig } from "@/utils/hooks/useConfig";
import { AuthType } from "@/utils/authenticationType";
import { useHydratedSession as useSession } from "@/shared/lib/hooks/useHydratedSession";
import { showErrorToast } from "@/shared/ui";
import { useWebsocket } from "@/utils/hooks/usePusher";
import { parsePollAlertsPayload } from "@/utils/hooks/useAlertPolling";

// Backend timestamps are naive UTC (no timezone designator); without a Z
// suffix the browser parses them as local time and relative dates skew.
const toUtcDate = (timestamp: string) =>
  new Date(/[zZ]$|[+-]\d{2}:?\d{2}$/.test(timestamp) ? timestamp : `${timestamp}Z`);

// Page size for thread pagination: the modal loads the newest page first
// (order=desc) and pages towards older entries on demand, so no comment
// ever becomes unreachable on long threads.
const COMMENTS_PAGE_SIZE = 200;

interface AlertComment {
  id: string;
  fingerprint: string;
  user_id: string;
  comment: string;
  created_at: string;
  edited_at: string | null;
  edited: boolean;
}

interface AlertCommentsModalProps {
  handleClose: () => void;
  alert: AlertDto | null;
}

export const AlertCommentsModal = ({
  handleClose,
  alert,
}: AlertCommentsModalProps) => {
  const api = useApi();
  const { data: session } = useSession();
  const { data: configData } = useConfig();
  // In NO_AUTH mode the backend grants the admin role to the session, so it
  // may edit and delete any comment.
  const isNoAuthMode = (configData?.AUTH_TYPE as AuthType) === AuthType.NOAUTH;
  const { alertsMutator } = useAlerts();
  const { bind, unbind } = useWebsocket();
  const [comments, setComments] = useState<AlertComment[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);
  const [hasOlderComments, setHasOlderComments] = useState(false);
  const [commentText, setCommentText] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const feedBottomRef = useRef<HTMLDivElement | null>(null);
  // synchronous mirrors of the in-flight flags: the async handlers must not
  // re-enter while a request is running, even within the same tick (e.g. a
  // double Ctrl+Enter), because React state alone is not updated synchronously
  const isSubmittingRef = useRef(false);
  const isSavingEditRef = useRef(false);
  const isDeletingRef = useRef(false);

  const fingerprint = alert?.fingerprint;

  // fetch the newest page (desc) and reverse it for ascending display
  const fetchNewestPage = useCallback(async (): Promise<AlertComment[]> => {
    if (!fingerprint) {
      return [];
    }
    const data = await api.get<AlertComment[]>(
      `/alerts/${encodeURIComponent(fingerprint)}/comments?limit=${COMMENTS_PAGE_SIZE}&order=desc`
    );
    return (data ?? []).slice().reverse();
  }, [api, fingerprint]);

  useEffect(() => {
    if (!alert) {
      setComments([]);
      setCommentText("");
      // Clear transient edit/delete state so reopening the same alert does not
      // resurrect a stale edit draft or "Confirm delete?" confirmation.
      setEditingId(null);
      setEditDraft("");
      setPendingDeleteId(null);
      setHasOlderComments(false);
      return;
    }
    let isStale = false;
    setIsLoading(true);
    fetchNewestPage()
      .then((thread) => {
        if (!isStale) {
          setComments(thread);
          setHasOlderComments(thread.length === COMMENTS_PAGE_SIZE);
        }
      })
      .catch((error) => {
        if (!isStale) {
          showErrorToast(error);
        }
      })
      .finally(() => {
        if (!isStale) {
          setIsLoading(false);
        }
      });
    return () => {
      isStale = true;
    };
  }, [alert, fetchNewestPage]);

  // merge a freshly fetched newest window into the loaded thread, keeping
  // the older pages the user has already loaded ("Load older comments")
  const mergeNewestComments = useCallback((newestAsc: AlertComment[]) => {
    setComments((prev) => {
      const newestIds = new Set(newestAsc.map((comment) => comment.id));
      const newestOldestTimestamp = newestAsc.length
        ? newestAsc[0].created_at
        : null;
      const older = newestOldestTimestamp
        ? prev.filter(
            (comment) =>
              !newestIds.has(comment.id) &&
              comment.created_at < newestOldestTimestamp
          )
        : [];
      return [...older, ...newestAsc];
    });
  }, []);

  // live updates: the backend reuses the "poll-alerts" event when comments
  // change; refresh the open thread silently (no loading flicker)
  useEffect(() => {
    if (!alert) {
      return;
    }
    const callback = (eventData: unknown) => {
      const fingerprints = parsePollAlertsPayload(eventData);
      if (
        fingerprints.length === 0 ||
        fingerprints.includes(alert.fingerprint)
      ) {
        fetchNewestPage()
          .then(mergeNewestComments)
          .catch(() => {
            // silent: the periodic alerts refetch covers this case
          });
      }
    };
    bind("poll-alerts", callback);
    // block body: unbind returns the channel, and an effect destructor must
    // return void
    return () => {
      unbind("poll-alerts", callback);
    };
  }, [alert, bind, unbind, fetchNewestPage, mergeNewestComments]);

  // Auto-scroll to the newest comment when the modal opens; deliberately
  // NOT on every comments change so "Load older comments" does not yank
  // the viewport to the bottom.
  useEffect(() => {
    feedBottomRef.current?.scrollIntoView({ behavior: "smooth" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per alert
  }, [alert?.fingerprint]);

  // if this modal should not be open, do nothing
  if (!alert) return null;

  const canEditComment = (comment: AlertComment) =>
    comment.user_id === session?.user?.email ||
    session?.userRole === "admin" ||
    // In NO_AUTH mode the session email ("keep") never matches the bearer
    // identity stored on comments ("keep-user-for-no-auth-purposes"), so the
    // comment author check above cannot fire; the backend treats NO_AUTH as
    // admin, mirror that here.
    isNoAuthMode;

  const startEdit = (comment: AlertComment) => {
    setPendingDeleteId(null);
    setEditingId(comment.id);
    setEditDraft(comment.comment);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditDraft("");
  };

  const handleLoadOlder = async () => {
    if (isLoadingOlder) {
      return;
    }
    setIsLoadingOlder(true);
    try {
      const olderDesc = await api.get<AlertComment[]>(
        `/alerts/${encodeURIComponent(alert.fingerprint)}/comments?limit=${COMMENTS_PAGE_SIZE}&order=desc&offset=${comments.length}`
      );
      setHasOlderComments(olderDesc.length === COMMENTS_PAGE_SIZE);
      setComments((prev) => [...olderDesc.slice().reverse(), ...prev]);
    } catch (error) {
      showErrorToast(error);
    } finally {
      setIsLoadingOlder(false);
    }
  };

  const handleSaveEdit = async (comment: AlertComment) => {
    if (!editDraft.trim() || isSavingEditRef.current) {
      return;
    }
    isSavingEditRef.current = true;
    setIsSavingEdit(true);
    try {
      const updated = await api.patch<AlertComment>(
        `/alerts/${encodeURIComponent(alert.fingerprint)}/comments/${comment.id}`,
        { comment: editDraft }
      );
      setComments((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      cancelEdit();
    } catch (error) {
      // Keep the row in edit mode with the draft so the user can retry.
      showErrorToast(error);
    } finally {
      isSavingEditRef.current = false;
      setIsSavingEdit(false);
    }
  };

  const requestDelete = (comment: AlertComment) => {
    cancelEdit();
    setPendingDeleteId(comment.id);
  };

  const handleDelete = async (comment: AlertComment) => {
    if (isDeletingRef.current) {
      return;
    }
    isDeletingRef.current = true;
    setIsDeleting(true);
    try {
      await api.delete(
        `/alerts/${encodeURIComponent(alert.fingerprint)}/comments/${comment.id}`
      );
      setComments((prev) => prev.filter((c) => c.id !== comment.id));
      setPendingDeleteId(null);
      // comments_count in the alerts table may change after a deletion.
      alertsMutator();
    } catch (error) {
      showErrorToast(error);
    } finally {
      isDeletingRef.current = false;
      setIsDeleting(false);
    }
  };

  const handleSubmit = async () => {
    const trimmedComment = commentText.trim();
    if (!trimmedComment || isSubmittingRef.current) {
      return;
    }
    isSubmittingRef.current = true;
    setIsSubmitting(true);
    try {
      const created = await api.post<AlertComment>(
        `/alerts/${encodeURIComponent(alert.fingerprint)}/comments`,
        { comment: commentText }
      );
      setCommentText("");
      // The thread is ascending by timestamp, so append the new comment.
      setComments((prev) => [...prev, created]);
      alertsMutator();
      feedBottomRef.current?.scrollIntoView({ behavior: "smooth" });
    } catch (error) {
      // The server detail (e.g. length validation) is surfaced by the toast.
      showErrorToast(error);
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      handleSubmit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      handleClose();
    }
  };

  const isOpen = alert !== null;

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      beforeTitle={alert.name}
      title="Comments"
      data-testid="alert-comments-modal"
    >
      <div
        className="mt-4 overflow-y-auto max-h-96 min-h-16 space-y-3 pr-1"
        data-testid="comments-feed"
      >
        {isLoading ? (
          <p className="text-sm text-gray-500">Loading comments...</p>
        ) : comments.length === 0 ? (
          <p className="text-sm text-gray-500">No comments yet</p>
        ) : (
          <>
            {hasOlderComments && (
              <div className="flex justify-center pb-1">
                <Button
                  onClick={handleLoadOlder}
                  variant="secondary"
                  color="orange"
                  size="xs"
                  loading={isLoadingOlder}
                  data-testid="load-older-comments"
                >
                  Load older comments
                </Button>
              </div>
            )}
            {comments.map((comment) => {
              const isEditing = editingId === comment.id;
              const isPendingDelete = pendingDeleteId === comment.id;
              return (
                <div
                  key={comment.id}
                  className="border-b border-gray-200 pb-2 last:border-b-0"
                  data-testid="comment-row"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-gray-900">
                      {comment.user_id}
                    </span>
                    <div className="flex items-center gap-2">
                      <TimeAgo
                        date={toUtcDate(comment.created_at)}
                        title={toUtcDate(comment.created_at).toISOString()}
                        live={false}
                        className="text-xs text-gray-500"
                      />
                      {comment.edited && (
                        <span
                          className="text-xs text-gray-400"
                          data-testid="comment-edited-marker"
                        >
                          (edited
                          {comment.edited_at && (
                            <>
                              {" "}
                              <TimeAgo
                                date={toUtcDate(comment.edited_at)}
                                title={toUtcDate(comment.edited_at).toISOString()}
                                live={false}
                              />
                            </>
                          )}
                          )
                        </span>
                      )}
                      {canEditComment(comment) && !isEditing && (
                        <span className="flex items-center gap-2">
                          {isPendingDelete ? (
                            <>
                              <button
                                onClick={() => handleDelete(comment)}
                                disabled={isDeleting}
                                className="text-xs text-gray-500 hover:text-red-500 disabled:opacity-50"
                                data-testid="confirm-delete-comment"
                              >
                                Confirm delete?
                              </button>
                              <button
                                onClick={() => setPendingDeleteId(null)}
                                className="text-xs text-gray-500 hover:text-orange-500"
                                data-testid="cancel-delete-comment"
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <>
                              {editingId === null && (
                                <button
                                  onClick={() => startEdit(comment)}
                                  className="text-xs text-gray-500 hover:text-orange-500"
                                  data-testid="edit-comment"
                                >
                                  Edit
                                </button>
                              )}
                              {pendingDeleteId === null && (
                                <button
                                  onClick={() => requestDelete(comment)}
                                  className="text-xs text-gray-500 hover:text-red-500"
                                  data-testid="delete-comment"
                                >
                                  Delete
                                </button>
                              )}
                            </>
                          )}
                        </span>
                      )}
                    </div>
                  </div>
                  {isEditing ? (
                    <div className="mt-1">
                      <textarea
                        className="w-full border border-gray-200 rounded-lg p-2 text-sm focus:outline-none focus:border-orange-300 focus:ring-1 focus:ring-orange-300"
                        rows={3}
                        value={editDraft}
                        onChange={(event) => setEditDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Escape") {
                            event.preventDefault();
                            event.stopPropagation();
                            cancelEdit();
                          }
                        }}
                        data-testid="edit-comment-input"
                      />
                      <div className="mt-2 flex justify-end gap-2">
                        <Button
                          onClick={cancelEdit}
                          variant="secondary"
                          color="orange"
                          size="sm"
                          data-testid="cancel-comment-edit"
                        >
                          Cancel
                        </Button>
                        <Button
                          onClick={() => handleSaveEdit(comment)}
                          color="orange"
                          size="sm"
                          disabled={!editDraft.trim() || isSavingEdit}
                          data-testid="save-comment-edit"
                        >
                          Save
                        </Button>
                      </div>
                    </div>
                  ) : (
                    // Render as a plain string so comment text is never interpreted as HTML
                    <p className="text-sm text-gray-700 whitespace-pre-wrap">
                      {comment.comment}
                    </p>
                  )}
                </div>
              );
            })}
          </>
        )}
        <div ref={feedBottomRef} />
      </div>
      <div className="mt-4">
        <textarea
          className="w-full border border-gray-200 rounded-lg p-2 text-sm focus:outline-none focus:border-orange-300 focus:ring-1 focus:ring-orange-300"
          rows={3}
          placeholder="Add a comment..."
          value={commentText}
          onChange={(event) => setCommentText(event.target.value)}
          onKeyDown={handleKeyDown}
          data-testid="comment-input"
        />
        <div className="mt-3 flex justify-end gap-2">
          <Button onClick={handleClose} variant="secondary" color="orange">
            Close
          </Button>
          <Button
            onClick={handleSubmit}
            color="orange"
            disabled={!commentText.trim() || isSubmitting}
            data-testid="submit-comment"
          >
            Comment
          </Button>
        </div>
      </div>
    </Modal>
  );
};
