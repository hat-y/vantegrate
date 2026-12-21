// @vitest-environment jsdom

/**
 * The Arconte "Consola" tab is the Sellium chat console in Arconte mode (L19, T13): the list calls
 * use `scope=arconte`, the Vistas column shows the Arconte views with their counts, the filters
 * Canal / Estado / Proveedor go to the server, rows carry the "ARC-… · estado" chip and link under
 * `/arconte/consola`, the thread shows the document cards right after the message that carried each
 * one, and every console action (reply, Tomar) stays under the `tool.chat-console-*` grants. The
 * Sellium mode keeps asking for what it always asked. Only the network is faked.
 */

import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  ArconteConversationDocuments,
  ArconteDocument,
  ChatConversationDto,
} from "@vantegrate/api-types";
import { renderWithQuery } from "@/core/lib/query/testUtils";
import {
  clearPrefs,
  installLayoutStubs,
  setFrameWidth,
  setViewport,
} from "./consoleTestHarness";
import {
  COUNTS,
  FOLDER,
  NOW,
  conversationDto,
  reply,
  type Reply,
} from "./chatApiFixtures";

let pathname = "/arconte/consola";
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search),
}));

const { default: ChatConsoleInbox } = await import("../ChatConsoleInbox");
const { default: ChatConsoleLayout } = await import("../ChatConsoleLayout");
const { default: ChatConversationBody } =
  await import("../ChatConversationBody");
const { ChatConsoleModeProvider } = await import("../ChatConsoleMode");

const ARCONTE_COUNTS = {
  all: 5,
  review: 2,
  error: 1,
  approved: 3,
  mine: 1,
  exported: 4,
};
const ROWS: ChatConversationDto[] = [
  conversationDto("c1", {
    displayName: "Marcela Giménez",
    latestDocument: {
      id: "d1",
      code: "ARC-000147",
      status: "review",
      supplierName: "Pampa Norte S.R.L.",
    },
    documentCount: 2,
  }),
  conversationDto("c2", {
    displayName: "Ferretería Sur",
    latestDocument: { id: "d2", code: "ARC-000149", status: "error" },
    documentCount: 1,
  }),
];

const fetchMock = vi.fn();
let listBody: (params: URLSearchParams) => unknown;

function backend(url: string) {
  const u = new URL(url, "http://localhost");
  if (u.pathname === "/api/chat/conversations")
    return reply({ body: listBody(u.searchParams) });
  if (u.pathname === "/api/chat/views/counts") {
    return reply({
      body:
        u.searchParams.get("scope") === "arconte"
          ? { ...COUNTS, arconte: ARCONTE_COUNTS }
          : COUNTS,
    });
  }
  if (u.pathname === "/api/chat/folders")
    return reply({ body: { folders: [FOLDER], unfiledCount: 7 } });
  return reply({ status: 404, body: {} });
}
const calls = (path: string) =>
  fetchMock.mock.calls
    .map(([u]) => new URL(u as string, "http://localhost"))
    .filter((u) => u.pathname === path);

beforeEach(() => {
  installLayoutStubs();
  clearPrefs();
  setViewport(1600);
  setFrameWidth(1600);
  pathname = "/arconte/consola";
  listBody = () => ({ conversations: ROWS });
  fetchMock.mockReset().mockImplementation(async (url: string) => backend(url));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const arconteInbox = () =>
  renderWithQuery(
    <ChatConsoleModeProvider mode="arconte">
      <ChatConsoleLayout
        userKey="u1"
        sidebar={<ChatConsoleInbox mode="arconte" />}
      >
        <div />
      </ChatConsoleLayout>
    </ChatConsoleModeProvider>,
  );

describe("the list in Arconte mode", () => {
  it("asks the chat API for the Arconte scope: list, counts and folders", async () => {
    arconteInbox();
    expect(
      await screen.findByRole("link", { name: /Marcela Giménez/ }),
    ).toBeTruthy();
    expect(calls("/api/chat/conversations")[0].searchParams.get("scope")).toBe(
      "arconte",
    );
    expect(
      calls("/api/chat/conversations")[0].searchParams.get("view"),
    ).toBeNull();
    await waitFor(() =>
      expect(calls("/api/chat/views/counts").length).toBeGreaterThan(0),
    );
    expect(calls("/api/chat/views/counts")[0].searchParams.get("scope")).toBe(
      "arconte",
    );
    expect(calls("/api/chat/folders")[0].searchParams.get("scope")).toBe(
      "arconte",
    );
  });

  it("shows the Arconte views with the counts of the API instead of the Sellium ones", async () => {
    arconteInbox();
    const bar = await screen.findByRole("navigation", {
      name: "Vistas de Arconte",
    });
    for (const name of [
      "Todas con documentos, 5",
      "Para revisar, 2",
      "Con error, 1",
      "Listas para exportar, 3",
      "Mías, 1",
      "Exportadas, 4",
    ]) {
      expect(await within(bar).findByRole("button", { name })).toBeTruthy();
    }
    expect(
      within(bar).queryByRole("button", { name: /Necesitan persona/ }),
    ).toBeNull();
  });

  it("a view asks the server for it, and a search ignores the view but keeps the scope", async () => {
    arconteInbox();
    fireEvent.click(
      await screen.findByRole("button", { name: "Para revisar, 2" }),
    );
    await waitFor(() =>
      expect(
        calls("/api/chat/conversations").some(
          (u) => u.searchParams.get("view") === "review",
        ),
      ).toBe(true),
    );
    const review = calls("/api/chat/conversations").find(
      (u) => u.searchParams.get("view") === "review",
    )!;
    expect(review.searchParams.get("scope")).toBe("arconte");

    fireEvent.change(
      screen.getByRole("searchbox", {
        name: "Buscar proveedor, comprobante o código",
      }),
      {
        target: { value: "ARC-000147" },
      },
    );
    await waitFor(() =>
      expect(
        calls("/api/chat/conversations").some(
          (u) => u.searchParams.get("search") === "ARC-000147",
        ),
      ).toBe(true),
    );
    const searched = calls("/api/chat/conversations").find(
      (u) => u.searchParams.get("search") === "ARC-000147",
    )!;
    expect(searched.searchParams.get("scope")).toBe("arconte");
    expect(searched.searchParams.get("view")).toBeNull();
  });

  it("sends Canal, Estado and Proveedor to the server", async () => {
    arconteInbox();
    await screen.findByRole("link", { name: /Marcela Giménez/ });
    fireEvent.click(screen.getByRole("button", { name: /Filtros de Arconte/ }));
    fireEvent.change(screen.getByLabelText("Canal"), {
      target: { value: "Web" },
    });
    fireEvent.change(screen.getByLabelText("Estado del documento"), {
      target: { value: "error" },
    });
    fireEvent.change(screen.getByLabelText("Proveedor"), {
      target: { value: "Pampa" },
    });
    await waitFor(() =>
      expect(
        calls("/api/chat/conversations").some(
          (u) =>
            u.searchParams.get("channel") === "Web" &&
            u.searchParams.get("estado") === "error" &&
            u.searchParams.get("proveedor") === "Pampa",
        ),
      ).toBe(true),
    );
    expect(
      screen.getByRole("button", { name: /Filtros de Arconte/ }).textContent,
    ).toContain("3");
  });

  it("writes the document chip on each row and links the thread under /arconte/consola", async () => {
    arconteInbox();
    const first = await screen.findByRole("link", { name: /Marcela Giménez/ });
    expect(first.getAttribute("href")).toBe("/arconte/consola/c1");
    expect(within(first).getByText("ARC-000147 · En revisión")).toBeTruthy();
    expect(within(first).getByText("+1")).toBeTruthy();
    const second = screen.getByRole("link", { name: /Ferretería Sur/ });
    expect(within(second).getByText("ARC-000149 · Con error")).toBeTruthy();
    expect(within(second).queryByText(/^\+\d/)).toBeNull();
  });

  it("keeps the folder rail and does not explain the shared line to the operator", async () => {
    arconteInbox();
    expect(
      await screen.findByRole("button", { name: /Reclamos/ }),
    ).toBeTruthy();
    expect(screen.queryByRole("note")).toBeNull();
    expect(screen.queryByText(/Queda en las dos/)).toBeNull();
  });
});

describe("the list in Sellium mode", () => {
  it("is the console Arconte mounts: same views and list, links under /arconte/consola", async () => {
    pathname = "/arconte/consola";
    listBody = () => ({ conversations: [conversationDto("c1")] });
    renderWithQuery(
      <ChatConsoleLayout
        userKey="u1"
        sidebar={<ChatConsoleInbox basePath="/arconte/consola" />}
      >
        <div />
      </ChatConsoleLayout>,
    );
    const row = await screen.findByRole("link", { name: /Contacto c1/ });
    expect(row.getAttribute("href")).toBe("/arconte/consola/c1");
    expect(calls("/api/chat/conversations")[0].searchParams.get("scope")).toBeNull();
    expect(await screen.findByRole("button", { name: "Necesitan persona, 1" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Para revisar/ })).toBeNull();
    expect(screen.getByRole("navigation", { name: "Vistas de la bandeja" })).toBeTruthy();
  });

  it("is unchanged: no scope, Sellium views, links under /sellium/chat-console, no chip, no note", async () => {
    pathname = "/sellium/chat-console";
    listBody = () => ({ conversations: [conversationDto("c1")] });
    renderWithQuery(
      <ChatConsoleLayout userKey="u1" sidebar={<ChatConsoleInbox />}>
        <div />
      </ChatConsoleLayout>,
    );
    const row = await screen.findByRole("link", { name: /Contacto c1/ });
    expect(row.getAttribute("href")).toBe("/sellium/chat-console/c1");
    expect(
      calls("/api/chat/conversations")[0].searchParams.get("scope"),
    ).toBeNull();
    expect(
      await screen.findByRole("button", { name: "Necesitan persona, 1" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Para revisar/ })).toBeNull();
    expect(screen.queryByRole("note")).toBeNull();
    expect(
      calls("/api/chat/views/counts")[0].searchParams.get("scope"),
    ).toBeNull();
  });
});

// ---- The thread -----------------------------------------------------------------------------

const MESSAGES = [
  {
    id: "m1",
    conversationId: "c1",
    text: "Les mando la factura",
    isInbound: true,
    isAgentMessage: false,
    isHumanMessage: false,
    displayName: "Marcela",
    sentDate: NOW,
    source: "channel",
  },
  {
    id: "m2",
    conversationId: "c1",
    text: "Recibimos tu factura A",
    isInbound: false,
    isAgentMessage: true,
    isHumanMessage: false,
    sentDate: NOW,
    source: "arconte",
  },
];
const DOCUMENT = {
  id: "doc-1",
  code: "ARC-000147",
  status: "review",
  source: "whatsapp",
  sourceReference: "c1:m1",
  supplierName: "Pampa Norte S.R.L.",
  totalAmount: "1210.00",
  currency: "ARS",
  supplierForeign: false,
} as unknown as ArconteDocument;

let me: Reply;
const meWith = (permissions: string[]): Reply => ({
  body: { user: { email: "a@b.test", role_key: "admin", permissions } },
});

function threadBackend(url: string) {
  const u = new URL(url, "http://localhost");
  if (u.pathname === "/api/auth/me") return reply(me);
  if (u.pathname === "/api/chat/conversations/c1/messages")
    return reply({
      body: { messages: [], nextCursor: null, latestCursor: null },
    });
  if (u.pathname === "/api/arconte/conversations/c1/documents") {
    const body: ArconteConversationDocuments = { documents: [DOCUMENT] };
    // The Arconte client reads the text of the answer.
    return { ...reply({ body }), text: async () => JSON.stringify(body) };
  }
  return reply({ status: 404, body: {} });
}

const thread = (
  mode: "arconte" | "sellium",
  isHumanInTheLoop = false,
  framed = false,
) =>
  renderWithQuery(
    <ChatConsoleModeProvider mode={mode}>
      {framed ? (
        <ChatConsoleLayout userKey="u1" sidebar={<div />}>
          {body(isHumanInTheLoop)}
        </ChatConsoleLayout>
      ) : (
        body(isHumanInTheLoop)
      )}
    </ChatConsoleModeProvider>,
  );

const body = (isHumanInTheLoop: boolean) => (
  <ChatConversationBody
    conversationId="c1"
    initialMessages={MESSAGES as never}
    isHumanInTheLoop={isHumanInTheLoop}
    lastMessageDate={NOW}
    channel="Whatsapp"
    contactTitle="Marcela Giménez"
    contactSubtitle={null}
    rating={null}
    needsHumanIntervention={false}
    isClosed={false}
  />
);

describe("the thread in Arconte mode", () => {
  beforeEach(() => {
    pathname = "/arconte/consola/c1";
    me = meWith([
      "tool.chat-console-read:execute",
      "tool.chat-console-send:execute",
      "tool.chat-console-take-control:execute",
      "tool.chat-console-return-control:execute",
    ]);
    fetchMock
      .mockReset()
      .mockImplementation(async (url: string) => threadBackend(url));
  });

  it("shows «Sin acceso» in the card for the document fields the person cannot read", async () => {
    // beforeEach grants only the console tool: no `arconte_documents.<field>:read` at all.
    thread("arconte");
    const card = await screen.findByRole("article", {
      name: "Documento enviado a Arconte ARC-000147",
    });
    await waitFor(() =>
      expect(within(card).getAllByText("Sin acceso")).toHaveLength(2),
    );
    expect(within(card).queryByText("Pampa Norte S.R.L.")).toBeNull();
    expect(within(card).queryByText(/1\.210,00/)).toBeNull();
    expect(within(card).getByText("ARC-000147")).toBeTruthy();
  });

  it("shows the document card right after the message that carried it", async () => {
    me = meWith([
      "tool.chat-console-read:execute",
      "arconte_documents.supplierName:read",
      "arconte_documents.totalAmount:read",
    ]);
    thread("arconte");
    const card = await screen.findByRole("article", {
      name: "Documento enviado a Arconte ARC-000147",
    });
    expect(within(card).getByText("Enviado a Arconte")).toBeTruthy();
    expect(within(card).getByText("ARC-000147")).toBeTruthy();
    expect(within(card).getByText("En revisión")).toBeTruthy();
    expect(within(card).getByText("Pampa Norte S.R.L.")).toBeTruthy();
    expect(within(card).getByText(/1\.210,00/)).toBeTruthy();
    expect(
      within(card)
        .getByRole("link", { name: /Abrir en Arconte/ })
        .getAttribute("href"),
    ).toBe("/arconte/documentos/doc-1");
    // The card follows m1 (the message that carried it), not the later automatic reply.
    const first = screen
      .getByText("Les mando la factura")
      .closest("[data-message-role]")!;
    const reply2 = screen
      .getByText("Recibimos tu factura A")
      .closest("[data-message-role]")!;
    expect(
      first.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      card.compareDocumentPosition(reply2) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(calls("/api/arconte/conversations/c1/documents")).toHaveLength(1);
  });

  it("keeps the console actions: Tomar and the reply box under the console grants", async () => {
    thread("arconte");
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Tomar" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    expect(screen.getByRole("link", { name: /Abrir en Arconte/ })).toBeTruthy();
    cleanup();
    thread("arconte", true);
    await waitFor(() =>
      expect(
        (screen.getByRole("textbox") as HTMLTextAreaElement).disabled,
      ).toBe(false),
    );
    expect(screen.getByRole("button", { name: "Devolver" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Enviar mensaje" })).toBeTruthy();
  });

  it("does not offer them without the console grants", async () => {
    me = meWith(["tool.chat-console-read:execute"]);
    thread("arconte");
    await waitFor(() =>
      expect(
        screen.getByText(
          "Solo lectura: no podés enviar mensajes en esta conversación.",
        ),
      ).toBeTruthy(),
    );
    expect(screen.queryByRole("button", { name: "Tomar" })).toBeNull();
  });

  it("the back link of the header goes to the Arconte list on a phone", async () => {
    setViewport(400);
    thread("arconte", false, true);
    const back = await screen.findByRole("link", {
      name: "Volver a las conversaciones",
    });
    expect(back.getAttribute("href")).toBe("/arconte/consola");
  });
});

describe("the thread in Sellium mode", () => {
  it("is unchanged: no document cards and no request for Arconte documents", async () => {
    pathname = "/sellium/chat-console/c1";
    me = meWith(["tool.chat-console-send:execute"]);
    fetchMock
      .mockReset()
      .mockImplementation(async (url: string) => threadBackend(url));
    thread("sellium", true);
    await waitFor(() =>
      expect(
        (screen.getByRole("textbox") as HTMLTextAreaElement).disabled,
      ).toBe(false),
    );
    expect(screen.queryByTestId("arconte-card")).toBeNull();
    expect(calls("/api/arconte/conversations/c1/documents")).toHaveLength(0);
  });
});
