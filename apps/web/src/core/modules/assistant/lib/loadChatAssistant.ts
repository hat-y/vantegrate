import "server-only";
import { BackendError } from "@/core/lib/errors/userError";
import type { ChatAssistantState } from "../components/ChatAssistantSettings";
import { getChatAssistant } from "./assistantRuntimeClient";

/** What the «Asistente del chat» page can show of who attends. */
export async function loadChatAssistant(): Promise<ChatAssistantState> {
  try {
    return { kind: "ready", value: await getChatAssistant() };
  } catch (err) {
    const status = err instanceof BackendError ? err.status : (err as { status?: number }).status;
    return status === 403 ? { kind: "forbidden" } : { kind: "error" };
  }
}
