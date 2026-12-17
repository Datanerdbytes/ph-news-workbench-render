"use client";

import { useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";

export type DestructiveActionId =
  | "assemblyai-key"
  | "elevenlabs-key"
  | "transcript-key"
  | "facebook-page"
  | "storage-cleanup";

export type DestructiveAction = {
  id: DestructiveActionId;
  /** Dialog title — also the trigger's accessible name in most cases. */
  title: string;
  /** What the action actually does, stated before it is confirmed. */
  body: ReactNode;
  confirmLabel: string;
  busyLabel: string;
};

/**
 * The single confirmation surface for every destructive action on the
 * settings page. The trigger is a trash icon; the consequence is read here at
 * the moment of the decision rather than sitting permanently under the form.
 *
 * Focus starts on Cancel, so a stray Enter never removes anything.
 */
export function DestructiveConfirmDialog({
  action,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  action: DestructiveAction | null;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  if (!action) return null;

  return (
    <Modal
      open
      onClose={onCancel}
      title={action.title}
      initialFocusRef={cancelRef}
    >
      <p className="mt-3 text-[12px] leading-relaxed text-muted-foreground">
        {action.body}
      </p>
      {error ? (
        <p
          role="alert"
          className="mt-3 rounded-lg border border-destructive/20 bg-destructive/5 px-3 py-2 text-[11px] leading-relaxed text-destructive"
        >
          {error}
        </p>
      ) : null}
      <div className="mt-5 flex justify-end gap-2">
        <Button
          ref={cancelRef}
          type="button"
          variant="ghost"
          onClick={onCancel}
          disabled={busy}
        >
          Cancel
        </Button>
        <Button
          type="button"
          variant="destructive"
          onClick={onConfirm}
          disabled={busy}
        >
          {busy ? action.busyLabel : action.confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}
