"use client";

import React, { useEffect, useRef, useState } from "react";
import { Button } from "@tremor/react";
import TimeAgo from "react-timeago";
import { AlertDto, CommentMentionDto, useAlerts } from "@/entities/alerts/model";
import Modal from "@/components/ui/Modal";
import { useApi } from "@/shared/lib/hooks/useApi";
import { showErrorToast } from "@/shared/ui";

// Matches the audit entries written by the legacy "note" flow.
// Only display is stripped; new comments are stored as pure text.
const LEGACY_COMMENT_PREFIX = /^Comment added by .+ - /;

// Backend timestamps are naive UTC (no timezone designator); without a Z
// suffix the browser parses them as local time and relative dates skew.
const toUtcDate = (timestamp: string) =>
  new Date(/[zZ]$|[+-]\d{2}:?\d{2}$/.test(timestamp) ? timestamp : `${timestamp}Z`);

interface AlertComment {
  id: string;
  timestamp: string;
  fingerprint: string;
  action: string;
  user_id: string;
  description: string;
  mentions?: CommentMentionDto[] | null;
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
  const { alertsMutator } = useAlerts();
  const [comments, setComments] = useState<AlertComment[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [commentText, setCommentText] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const feedBottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!alert) {
      setComments([]);
      setCommentText("");
      return;
    }
    let isStale = false;
    setIsLoading(true);
    api
      .get<AlertComment[]>(
        `/alerts/${encodeURIComponent(alert.fingerprint)}/comments?limit=200`
      )
      .then((data) => {
        if (!isStale) {
          // The backend returns the thread ascending by timestamp.
          setComments(data ?? []);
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
  }, [alert, api]);

  // Auto-scroll to the newest comment on open and after sending.
  useEffect(() => {
    feedBottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [comments.length, alert]);

  // if this modal should not be open, do nothing
  if (!alert) return null;

  const handleSubmit = async () => {
    const trimmedComment = commentText.trim();
    if (!trimmedComment) {
      return;
    }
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
    } catch (error) {
      // The server detail (e.g. length validation) is surfaced by the toast.
      showErrorToast(error);
    } finally {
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
          comments.map((comment) => (
            <div
              key={comment.id}
              className="border-b border-gray-200 pb-2 last:border-b-0"
              data-testid="comment-row"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-gray-900">
                  {comment.user_id}
                </span>
                <TimeAgo
                  date={toUtcDate(comment.timestamp)}
                  title={toUtcDate(comment.timestamp).toISOString()}
                  live={false}
                  className="text-xs text-gray-500"
                />
              </div>
              {/* Render as a plain string so comment text is never interpreted as HTML */}
              <p className="text-sm text-gray-700 whitespace-pre-wrap">
                {comment.description.replace(LEGACY_COMMENT_PREFIX, "")}
              </p>
            </div>
          ))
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
