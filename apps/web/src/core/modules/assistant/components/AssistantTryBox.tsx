"use client";

import { SetupSection, setupBtn } from "@/core/setup/components/ui";
import { DIRTY_RECOVERY_COPY } from "./AssistantDetailPanel";

/** The three ways to try the selected version; none of them works over unsaved changes. */
export default function AssistantTryBox({
  blocked,
  isDirty,
  hasPublished,
  onOpenPreview,
  onOpenChat,
  onOpenChatReal,
}: {
  /** A lifecycle request is in flight. */
  blocked: boolean;
  isDirty: boolean;
  hasPublished: boolean;
  onOpenPreview: () => void;
  onOpenChat: () => void;
  onOpenChatReal: () => void;
}): React.ReactElement {
  const disabled = isDirty || blocked;
  const title = isDirty ? DIRTY_RECOVERY_COPY : undefined;
  return (
    <SetupSection id="assistant-try" title="Probar una conversación">
      <div className="flex flex-col gap-2">
        <button
          type="button"
          onClick={onOpenPreview}
          disabled={disabled}
          aria-disabled={disabled}
          title={title}
          className={setupBtn}
        >
          Vista previa
        </button>
        <button
          type="button"
          onClick={onOpenChat}
          disabled={disabled}
          aria-disabled={disabled}
          title={title}
          className={setupBtn}
        >
          Probar en chat
        </button>
        <button
          type="button"
          onClick={onOpenChatReal}
          disabled={disabled || !hasPublished}
          aria-disabled={disabled || !hasPublished}
          title={hasPublished ? title : "Publicá un borrador antes de probar el flujo real"}
          className={setupBtn}
        >
          Probar en chat real
        </button>
      </div>
    </SetupSection>
  );
}
