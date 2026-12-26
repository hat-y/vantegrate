"use client";

// «Quién atiende» (T28b5): in whose name the chat assistant acts in this company, and which of the
// published assistants attends. Both go to the flow with every message.

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ChatAssistantDto, ChatAssistantPersonDto } from "@vantegrate/api-types";
import {
  SetupField,
  SetupGroup,
  setupBtnPrimary,
  setupInput,
} from "@/core/setup/components/ui";
import { LoadFailure } from "@/core/setup/components/ui/LoadFailure";
import { saveChatAssistantAction } from "@/core/modules/assistant/lib/assistantRuntimeActions";

/** What the page could load of the setting. */
export type ChatAssistantState =
  | { kind: "ready"; value: ChatAssistantDto }
  | { kind: "forbidden" }
  | { kind: "error" };

const TITLE = "Quién atiende";
const HINT = "Vale para todos los chats de la empresa.";
const NOT_SAVED = "No se pudo guardar. Intentá de nuevo.";

/**
 * Why the orders go to a person with the saved choice; empty when the assistant can load them. The
 * person is named by the field above, so every text fits the two lines reserved on a phone.
 */
function warningOf(person: ChatAssistantPersonDto | undefined): string {
  if (!person) return "Sin nadie elegido, los pedidos pasan a una persona.";
  if (!person.active) return "Esa persona está inactiva: los pedidos pasan a una persona.";
  if (person.canCreateCustomers) {
    return person.canCreateOrders ? "" : "No puede cargar pedidos: pasan a una persona.";
  }
  return person.canCreateOrders
    ? "No puede cargar clientes: los pedidos pasan a una persona."
    : "No puede cargar clientes ni pedidos: pasan a una persona.";
}

export default function ChatAssistantSettings({
  state,
  canWrite,
  checking = false,
}: {
  state: ChatAssistantState;
  canWrite: boolean;
  /** The permissions are still loading: nothing can be changed, and it is not yet read-only. */
  checking?: boolean;
}): React.ReactElement {
  const router = useRouter();
  if (state.kind === "ready") {
    return <ChatAssistantForm initial={state.value} canWrite={canWrite} checking={checking} />;
  }
  return (
    <SetupGroup id="chat-assistant" title={TITLE} hint={HINT}>
      <div className="py-4">
        {state.kind === "forbidden" ? (
          <p className="text-sm text-text-muted">
            No tenés permiso para ver quién atiende. Pedíselo a un administrador.
          </p>
        ) : (
          <LoadFailure
            message="No se pudo cargar quién atiende."
            onRetry={() => router.refresh()}
          />
        )}
      </div>
    </SetupGroup>
  );
}

function ChatAssistantForm({
  initial,
  canWrite,
  checking,
}: {
  initial: ChatAssistantDto;
  canWrite: boolean;
  checking: boolean;
}): React.ReactElement {
  // What the server last said (a reload of the page or the answer to a save), and apart from it
  // what is being chosen and not yet saved, which a reload keeps.
  const [loaded, setLoaded] = useState(initial);
  const [saved, setSaved] = useState(initial);
  if (loaded !== initial) {
    setLoaded(initial);
    setSaved(initial);
  }
  const [chosenUser, setChosenUser] = useState<string | null>(null);
  const [chosenBot, setChosenBot] = useState<string | null>(null);
  const [save, setSave] = useState<
    { kind: "idle" } | { kind: "saving" } | { kind: "saved" } | { kind: "error"; message: string }
  >({ kind: "idle" });

  const { person, people, bots } = saved;
  const savedUser = person?.id ?? "";
  const savedBot = saved.attendingBotId ?? "";
  const userId = chosenUser ?? savedUser;
  // A chosen assistant that is no longer published cannot stay chosen.
  const botId = bots.some((b) => b.botId === chosenBot) ? (chosenBot ?? savedBot) : savedBot;
  const dirty = userId !== savedUser || botId !== savedBot;
  // Whoever is chosen stays listed, even after being deactivated.
  const options = person && !people.some((p) => p.id === person.id) ? [person, ...people] : people;
  const repeated = (name: string) => bots.filter((b) => b.name === name).length > 1;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!dirty || save.kind === "saving") return;
    setSave({ kind: "saving" });
    try {
      const result = await saveChatAssistantAction({
        userId: userId || null,
        // Untouched, the assistant stays unchosen: the latest published one keeps attending.
        botId: botId !== savedBot ? botId || null : (saved.botId ?? null),
      });
      if (!result.ok) {
        setSave({ kind: "error", message: result.error });
        return;
      }
      setSaved(result.value);
      setChosenUser(null);
      setChosenBot(null);
      setSave({ kind: "saved" });
    } catch {
      setSave({ kind: "error", message: NOT_SAVED });
    }
  };

  const change =
    (set: (value: string | null) => void, current: string) =>
    (event: React.ChangeEvent<HTMLSelectElement>) => {
      set(event.target.value === current ? null : event.target.value);
      setSave({ kind: "idle" });
    };
  const locked = !canWrite || save.kind === "saving";

  return (
    <SetupGroup id="chat-assistant" title={TITLE} hint={HINT}>
      <form onSubmit={submit} className="space-y-4 py-4">
        <SetupField
          id="chat-assistant-person"
          label="A nombre de quién actúa"
          hint="Los clientes y pedidos que cargue el asistente quedan a su nombre y con sus permisos."
        >
          {(aria) => (
            <select {...aria} className={setupInput} value={userId} disabled={locked} onChange={change(setChosenUser, savedUser)}>
              <option value="">Nadie</option>
              {options.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id === person?.id && !person.active ? `${p.name} (inactiva)` : p.name}
                </option>
              ))}
            </select>
          )}
        </SetupField>
        {/* Always there, so saving moves nothing below it. */}
        <p data-testid="assistant-person-warning" role="status" className="min-h-10 max-w-[56ch] text-sm font-medium text-text-main">
          {userId === savedUser ? warningOf(person) : ""}
        </p>
        {people.length === 0 ? (
          <p className="text-sm text-text-muted">No hay personas activas para elegir.</p>
        ) : null}
        {bots.length === 0 ? (
          <p className="text-sm text-text-muted">
            Todavía no hay un asistente publicado. Publicá una versión para que atienda.
          </p>
        ) : null}
        {bots.length > 1 ? (
          <SetupField id="chat-assistant-bot" label="Qué asistente atiende">
            {(aria) => (
              <select {...aria} className={setupInput} value={botId} disabled={locked} onChange={change(setChosenBot, savedBot)}>
                {bots.map((b) => (
                  <option key={b.botId} value={b.botId}>
                    {repeated(b.name) ? `${b.name} (${b.botId})` : b.name}
                  </option>
                ))}
              </select>
            )}
          </SetupField>
        ) : null}
        {save.kind === "error" ? (
          <p role="alert" className="text-sm font-medium text-status-danger">
            {save.message}
          </p>
        ) : null}
        {canWrite || checking ? (
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              className={setupBtnPrimary}
              disabled={!canWrite || !dirty || save.kind === "saving"}
              aria-busy={save.kind === "saving"}
            >
              Guardar
            </button>
            <span aria-live="polite" className="text-sm text-text-muted">
              {save.kind === "saving" ? "Guardando…" : save.kind === "saved" ? "Cambios guardados." : ""}
            </span>
          </div>
        ) : (
          <p className="flex min-h-11 items-center text-sm text-text-muted sm:min-h-9">
            Solo lectura: no tenés permiso para cambiarlo.
          </p>
        )}
      </form>
    </SetupGroup>
  );
}
