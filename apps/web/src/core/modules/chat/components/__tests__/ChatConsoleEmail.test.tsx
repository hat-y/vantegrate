// @vitest-environment jsdom

/**
 * An Email conversation in the single console (odd/tasks/email-console-channel.md, T2, S3/S4):
 * its message is plain cleaned text headed by the subject, shown as a heading plus the body with
 * its line breaks and never interpreted as markdown; the Arconte documents the mail created are
 * chips linking to each document; and there is no reply box, only a read-only hint. Only the
 * network is faked.
 */

import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { ArconteConversationDocuments, ArconteDocument } from "@vantegrate/api-types";
import { renderWithQuery } from "@/core/lib/query/testUtils";
import { installLayoutStubs, setFrameWidth, setViewport } from "./consoleTestHarness";
import { NOW, reply } from "./chatApiFixtures";

vi.mock("next/navigation", () => ({
  usePathname: () => "/sellium/chat-console/e1",
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const { default: ChatConversationBody } = await import("../ChatConversationBody");
const { ChatConsoleModeProvider } = await import("../ChatConsoleMode");

const MESSAGES = [
  {
    id: "m1",
    conversationId: "e1",
    text: "Factura A-0001 de marzo\nHola,\n**no** es negrita\n- uno\n- dos\n\n<b>no es html</b>",
    isInbound: true,
    isAgentMessage: false,
    isHumanMessage: false,
    displayName: "ana@proveedor.test",
    sentDate: NOW,
    source: "channel",
  },
];

const doc = (id: string, code: string) =>
  ({
    id,
    code,
    status: "review",
    source: "email",
    sourceReference: `e1:m1`,
    fileName: `${code}.pdf`,
    supplierName: "Proveedor SA",
    totalAmount: "100.00",
    currency: "ARS",
    supplierForeign: false,
  }) as unknown as ArconteDocument;

const fetchMock = vi.fn();
let permissions: string[];

function backend(url: string) {
  const u = new URL(url, "http://localhost");
  if (u.pathname === "/api/auth/me")
    return reply({ body: { user: { email: "a@b.test", role_key: "admin", permissions } } });
  if (u.pathname === "/api/chat/conversations/e1/messages")
    return reply({ body: { messages: [], nextCursor: null, latestCursor: null } });
  if (u.pathname === "/api/arconte/conversations/e1/documents") {
    const body: ArconteConversationDocuments = { documents: [doc("d1", "ARC-000201"), doc("d2", "ARC-000202")] };
    return { ...reply({ body }), text: async () => JSON.stringify(body) };
  }
  return reply({ status: 404, body: {} });
}
const calls = (path: string) =>
  fetchMock.mock.calls.map(([u]) => new URL(u as string, "http://localhost")).filter((u) => u.pathname === path);

beforeEach(() => {
  installLayoutStubs();
  setViewport(1600);
  setFrameWidth(1600);
  permissions = ["tool.chat-console-read:execute", "tool.chat-console-send:execute"];
  fetchMock.mockReset().mockImplementation(async (url: string) => backend(url));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const thread = (mode: "arconte" | "sellium", channel = "Email") =>
  renderWithQuery(
    <ChatConsoleModeProvider mode={mode}>
      <ChatConversationBody
        conversationId="e1"
        initialMessages={MESSAGES as never}
        isHumanInTheLoop={false}
        lastMessageDate={NOW}
        channel={channel}
        contactTitle="ana@proveedor.test"
        contactSubtitle={null}
        rating={null}
        needsHumanIntervention={false}
        isClosed={false}
      />
    </ChatConsoleModeProvider>,
  );

describe("an Email conversation", () => {
  it("shows the subject as a heading and the body as plain text with its line breaks", async () => {
    thread("sellium");
    const heading = await screen.findByRole("heading", { name: "Factura A-0001 de marzo" });
    const bubble = heading.closest("[data-message-role]") as HTMLElement;
    const body = within(bubble).getByTestId("email-body");
    expect(body.textContent).toBe("Hola,\n**no** es negrita\n- uno\n- dos\n\n<b>no es html</b>");
    expect(body.className).toContain("whitespace-pre-wrap");
    // Not markdown: no bold, no list, no HTML element came out of the mail text.
    expect(bubble.querySelector("strong, b, ul, li")).toBeNull();
  });

  it("shows hostile text literally: no img and no link come out of it", async () => {
    const hostile = "<img src=x onerror=alert(1)>\n[x](javascript:alert(1))";
    renderWithQuery(
      <ChatConsoleModeProvider mode="sellium">
        <ChatConversationBody
          conversationId="e1"
          initialMessages={[{ ...MESSAGES[0], text: `Asunto\n${hostile}` }] as never}
          isHumanInTheLoop={false}
          lastMessageDate={NOW}
          channel="Email"
          contactTitle="ana@proveedor.test"
          contactSubtitle={null}
          rating={null}
          needsHumanIntervention={false}
          isClosed={false}
        />
      </ChatConsoleModeProvider>,
    );
    const heading = await screen.findByRole("heading", { name: "Asunto" });
    const bubble = heading.closest("[data-message-role]") as HTMLElement;
    expect(within(bubble).getByTestId("email-body").textContent).toBe(hostile);
    expect(bubble.querySelector("img, a")).toBeNull();
  });

  it.each(["sellium", "arconte"] as const)("links each document of the mail in chips (%s)", async (mode) => {
    thread(mode);
    const first = await screen.findByRole("link", { name: /ARC-000201/ });
    const second = screen.getByRole("link", { name: /ARC-000202/ });
    expect(first.getAttribute("href")).toBe("/arconte/documentos/d1");
    expect(second.getAttribute("href")).toBe("/arconte/documentos/d2");
    expect(calls("/api/arconte/conversations/e1/documents").length).toBeGreaterThan(0);
  });

  it("has no reply box, only a hint that email conversations are read-only", async () => {
    thread("sellium");
    expect(await screen.findByText("Las conversaciones por correo son de solo lectura.")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Enviar mensaje" })).toBeNull();
  });

  it("keeps the thread without chips when the documents cannot be read", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      new URL(url, "http://localhost").pathname === "/api/arconte/conversations/e1/documents"
        ? reply({ status: 403, body: {} })
        : backend(url),
    );
    thread("sellium");
    await screen.findByRole("heading", { name: "Factura A-0001 de marzo" });
    await waitFor(() => expect(calls("/api/arconte/conversations/e1/documents").length).toBeGreaterThan(0));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("link", { name: /ARC-/ })).toBeNull();
  });
});

describe("a WhatsApp conversation (unchanged)", () => {
  it("keeps its reply box, renders markdown and asks for no documents in Sellium mode", async () => {
    thread("sellium", "Whatsapp");
    await waitFor(() => expect(screen.getByRole("textbox")).toBeTruthy());
    expect(screen.queryByRole("heading", { name: "Factura A-0001 de marzo" })).toBeNull();
    expect(screen.queryByText("Las conversaciones por correo son de solo lectura.")).toBeNull();
    expect(calls("/api/arconte/conversations/e1/documents")).toHaveLength(0);
  });
});

describe("a 409 CHANNEL_READ_ONLY from the send endpoint", () => {
  it("says the conversation is read-only instead of a generic failure", async () => {
    const { default: MessageComposer } = await import("../MessageComposer");
    fetchMock.mockImplementation(async (url: string, init?: { method?: string }) =>
      new URL(url, "http://localhost").pathname === "/api/chat/messages/e1" && init?.method === "POST"
        ? reply({ status: 409, body: { code: "CHANNEL_READ_ONLY", message: "read only" } })
        : backend(url),
    );
    renderWithQuery(
      <ChatConsoleModeProvider mode="sellium">
        <MessageComposer conversationId="e1" isHumanInTheLoop lastMessageDate={NOW} />
      </ChatConsoleModeProvider>,
    );
    const box = await screen.findByRole("textbox");
    await waitFor(() => expect((box as HTMLTextAreaElement).disabled).toBe(false));
    fireEvent.change(box, { target: { value: "hola" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar mensaje" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Las conversaciones por correo son de solo lectura.");
  });
});
