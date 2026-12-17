// @vitest-environment jsdom
import type { ReactNode } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TtsProviderId } from "@/lib/tts/providers";

const { toastMock, connectionMock } = vi.hoisted(() => ({
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
  connectionMock: {
    loading: false,
    connected: false,
    refreshing: false,
    page: null as { name: string } | null,
    connect: vi.fn(),
    disconnect: vi.fn(),
  },
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: {
    href: string;
    children?: ReactNode;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/components/app-frame", () => ({
  AppFrame: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/components/facebook-connection", () => ({
  useFacebookConnection: () => connectionMock,
}));

vi.mock("@/components/publishing/page-selection", () => ({
  PageAvatar: () => null,
  useManagedPages: () => ({ pages: [], setPrimaryPage: vi.fn() }),
}));

vi.mock("@/lib/auth-client", () => ({
  authClient: {
    useSession: () => ({
      data: { user: { name: "Test Owner", email: "owner@example.com" } },
    }),
    changePassword: vi.fn(),
  },
}));

vi.mock("sonner", () => ({ toast: toastMock }));

import SettingsPage from "./page";

type Workspace = {
  id: string;
  name: string;
  role: string;
  memberCount: number;
  aiModel: string | null;
  defaultModel: string;
  ttsProvider: TtsProviderId;
  ttsConfigured: boolean;
  assemblyAiKeyConfigured: boolean;
  assemblyAiVoiceIds: string[];
  elevenLabsKeyConfigured: boolean;
  elevenLabsVoiceIds: string[];
  transcriptApiKeyConfigured: boolean;
  youtubeTranscriptsEnabled: boolean;
};

const baseWorkspace: Workspace = {
  id: "workspace-1",
  name: "Test Newsroom",
  role: "owner",
  memberCount: 2,
  aiModel: null,
  defaultModel: "google/gemma-4-31b-it:free",
  ttsProvider: "azure",
  ttsConfigured: true,
  assemblyAiKeyConfigured: false,
  assemblyAiVoiceIds: [],
  elevenLabsKeyConfigured: false,
  elevenLabsVoiceIds: [],
  transcriptApiKeyConfigured: false,
  youtubeTranscriptsEnabled: true,
};

const fetchMock = vi.fn();
let workspace: Workspace;
let patchResponse: Response | null;
let storageReport: unknown;

const baseStorageReport = {
  driver: "local",
  totalBytes: 388_000_000,
  areas: [
    { name: "compose", bytes: 385_000_000 },
    { name: "avatars", bytes: 3_000_000 },
  ],
  trackedUploads: 12,
  reclaimable: { count: 3, bytes: 246_000_000 },
};

function jsonResponse(payload: unknown, ok = true) {
  return { ok, json: async () => payload } as Response;
}

function ttsSection() {
  return screen.getByRole("heading", { name: "Text-to-speech" }).closest("section")!;
}

function transcriptSection() {
  return screen.getByRole("heading", { name: "YouTube transcripts" }).closest("section")!;
}

/** The page opens on the General tab; every panel is mounted on demand. */
async function renderSettings() {
  const view = render(<SettingsPage />);
  // The tab list is always present, whichever tab a deep link selects.
  await waitFor(() =>
    expect(
      screen.getByRole("tablist", { name: "Settings sections" }),
    ).toBeInTheDocument(),
  );
  return view;
}

/** The voice-over controls only exist once the AI & Voice tab is open. */
async function openAiTab() {
  fireEvent.click(screen.getByRole("tab", { name: "AI & Voice" }));
  await waitFor(() =>
    expect(
      within(ttsSection()).getByRole("radio", { name: /^Azure Speech/ }),
    ).toBeEnabled(),
  );
}

async function renderAiSettings() {
  const view = await renderSettings();
  await openAiTab();
  return view;
}

beforeEach(() => {
  vi.clearAllMocks();
  workspace = { ...baseWorkspace };
  patchResponse = null;
  storageReport = baseStorageReport;
  connectionMock.loading = false;
  connectionMock.connected = false;
  connectionMock.refreshing = false;
  connectionMock.page = null;
  // Each test starts from a clean URL — a previous tab click leaves a
  // ?tab= parameter behind that would otherwise win over the next test's hash.
  window.history.replaceState(null, "", "/");
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/workspace") {
      if (init?.method === "PATCH") {
        if (patchResponse) return patchResponse;
        const body = JSON.parse(String(init.body));
        if (body.ttsProvider) {
          workspace = {
            ...workspace,
            ttsProvider: body.ttsProvider,
            ttsConfigured:
              body.ttsProvider === "azure" ||
              (body.ttsProvider === "elevenlabs"
                ? workspace.elevenLabsKeyConfigured
                : workspace.assemblyAiKeyConfigured),
          };
        }
        if (Object.hasOwn(body, "assemblyaiApiKey")) {
          workspace = {
            ...workspace,
            assemblyAiKeyConfigured: body.assemblyaiApiKey !== null,
            ...(body.assemblyaiApiKey === null
              ? { ttsProvider: "azure" as const, ttsConfigured: true }
              : {}),
          };
        }
        if (Object.hasOwn(body, "assemblyaiVoiceIds")) {
          workspace = {
            ...workspace,
            assemblyAiVoiceIds: body.assemblyaiVoiceIds,
          };
        }
        if (Object.hasOwn(body, "elevenlabsApiKey")) {
          workspace = {
            ...workspace,
            elevenLabsKeyConfigured: body.elevenlabsApiKey !== null,
            ...(body.elevenlabsApiKey === null
              ? { ttsProvider: "azure" as const, ttsConfigured: true }
              : {}),
          };
        }
        if (Object.hasOwn(body, "elevenlabsVoiceIds")) {
          workspace = {
            ...workspace,
            elevenLabsVoiceIds: body.elevenlabsVoiceIds,
          };
        }
        if (Object.hasOwn(body, "transcriptApiKey")) {
          workspace = {
            ...workspace,
            transcriptApiKeyConfigured: body.transcriptApiKey !== null,
          };
        }
        return jsonResponse(workspace);
      }
      return jsonResponse(workspace);
    }
    if (url === "/api/settings/storage") {
      if (init?.method === "POST") return jsonResponse({ deleted: 3 });
      return jsonResponse(storageReport);
    }
    if (url === "/api/preferences") {
      return jsonResponse({ theme: "ink-white" });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The TTS section has one form per provider; scope queries by its labeled input. */
function providerForm(
  section: { getByLabelText: (id: string) => HTMLElement },
  labelText: string,
) {
  const form = section.getByLabelText(labelText).closest("form");
  if (!(form instanceof HTMLElement)) throw new Error(`Missing form for ${labelText}`);
  return within(form);
}

/**
 * Reveals a provider's settings block by clicking its row: a provider with a
 * saved key switches to it, one without expands its setup block in place.
 * Either way the block's forms are queryable right after the click.
 */
function revealProviderSettings(
  section: { getByRole: (...args: [string, options?: object]) => HTMLElement },
  providerName: string,
) {
  fireEvent.click(section.getByRole("radio", { name: new RegExp(`^${providerName}`) }));
}

/** Opens the confirmation dialog for a destructive trigger and returns it. */
function openConfirmDialog(triggerName: string) {
  fireEvent.click(screen.getByRole("button", { name: triggerName }));
  return screen.getByRole("dialog");
}

describe("SettingsPage layout", () => {
  it("opens on the General tab and shows one section at a time", async () => {
    await renderSettings();

    expect(screen.getByRole("tab", { name: "General" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("heading", { name: "Workspace" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Your account" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Text-to-speech" })).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "AI & Voice" }));

    expect(screen.getByRole("tab", { name: "AI & Voice" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("heading", { name: "Text-to-speech" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Workspace" })).toBeNull();
  });

  it("labels each panel with the tab that owns it", async () => {
    await renderSettings();

    fireEvent.click(screen.getByRole("tab", { name: "Appearance" }));

    const panel = screen.getByRole("tabpanel");
    expect(panel).toHaveAttribute("id", "settings-panel-appearance");
    expect(panel).toHaveAttribute("aria-labelledby", "settings-tab-appearance");
    expect(
      screen.getByRole("tab", { name: "Appearance" }),
    ).toHaveAttribute("aria-controls", "settings-panel-appearance");
  });

  it("moves between tabs with the arrow keys", async () => {
    await renderSettings();

    const general = screen.getByRole("tab", { name: "General" });
    general.focus();
    fireEvent.keyDown(general, { key: "ArrowRight" });

    const appearance = screen.getByRole("tab", { name: "Appearance" });
    expect(appearance).toHaveAttribute("aria-selected", "true");
    expect(appearance).toHaveFocus();

    fireEvent.keyDown(appearance, { key: "End" });
    const publishing = screen.getByRole("tab", { name: "Publishing" });
    expect(publishing).toHaveAttribute("aria-selected", "true");
    expect(publishing).toHaveFocus();

    fireEvent.keyDown(publishing, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "General" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("opens the tab that owns a deep-linked anchor", async () => {
    window.history.replaceState(null, "", "/#text-to-speech");
    await renderSettings();

    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "AI & Voice" })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );
    expect(screen.getByRole("heading", { name: "Text-to-speech" })).toBeInTheDocument();
  });

  it("marks owner-managed cards so editors can see why they do not respond", async () => {
    await renderAiSettings();

    expect(within(ttsSection()).getByText("Owner only")).toBeInTheDocument();
  });
});

describe("SettingsPage destructive confirmations", () => {
  it("opens a confirmation dialog without changing anything", async () => {
    // AssemblyAI must be the active provider for its settings — and the
    // removal trigger inside them — to be revealed.
    workspace = {
      ...baseWorkspace,
      ttsProvider: "assemblyai",
      assemblyAiKeyConfigured: true,
    };
    await renderAiSettings();
    const section = within(ttsSection());
    const callsBefore = fetchMock.mock.calls.length;

    const dialog = openConfirmDialog("Remove AssemblyAI API key");

    expect(
      within(dialog).getByRole("heading", { name: "Remove AssemblyAI API key" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(/switches an active AssemblyAI workspace back/),
    ).toBeInTheDocument();
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
    expect(section.getByText("API key saved.")).toBeInTheDocument();
  });

  it("cancels without sending a request", async () => {
    workspace = {
      ...baseWorkspace,
      ttsProvider: "assemblyai",
      assemblyAiKeyConfigured: true,
    };
    await renderAiSettings();
    const callsBefore = fetchMock.mock.calls.length;

    const dialog = openConfirmDialog("Remove AssemblyAI API key");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
  });

  it("removes the key once the dialog is confirmed", async () => {
    workspace = {
      ...baseWorkspace,
      ttsProvider: "assemblyai",
      assemblyAiKeyConfigured: true,
    };
    await renderAiSettings();
    const section = within(ttsSection());

    const dialog = openConfirmDialog("Remove AssemblyAI API key");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove key" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/workspace", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assemblyaiApiKey: null, ttsProvider: "azure" }),
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).toBeNull(),
    );
    // Removing the key switches the workspace back to Azure Speech, so the
    // AssemblyAI settings collapse with the provider now inactive.
    expect(section.queryByLabelText("AssemblyAI API key")).toBeNull();
    expect(section.getByRole("radio", { name: /^Azure Speech/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    revealProviderSettings(section, "AssemblyAI");
    expect(section.getByText("No AssemblyAI API key saved.")).toBeInTheDocument();
    expect(
      section.queryByRole("button", { name: "Remove AssemblyAI API key" }),
    ).toBeNull();
  });

  it("keeps the dialog open and shows the failure when the removal is rejected", async () => {
    workspace = {
      ...baseWorkspace,
      ttsProvider: "assemblyai",
      assemblyAiKeyConfigured: true,
    };
    patchResponse = jsonResponse({ error: "Could not remove the key." }, false);
    await renderAiSettings();

    const dialog = openConfirmDialog("Remove AssemblyAI API key");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove key" }));

    await waitFor(() =>
      expect(within(dialog).getByRole("alert")).toHaveTextContent(
        "Could not remove the key.",
      ),
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("confirms the Facebook Page disconnect in its own dialog", async () => {
    connectionMock.connected = true;
    connectionMock.page = { name: "The Daily Buzz" };
    await renderSettings();
    fireEvent.click(screen.getByRole("tab", { name: "Publishing" }));

    const dialog = openConfirmDialog("Disconnect Facebook Page");
    expect(
      within(dialog).getByRole("heading", { name: "Disconnect Facebook Page" }),
    ).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(connectionMock.disconnect).toHaveBeenCalled());
  });
});

describe("SettingsPage text-to-speech", () => {
  it("exposes accessible provider and password controls without displaying a saved secret", async () => {
    await renderAiSettings();
    const section = within(ttsSection());
    const azure = section.getByRole("radio", { name: /^Azure Speech/ });
    const assemblyai = section.getByRole("radio", { name: /^AssemblyAI/ });

    expect(
      section.getByRole("radiogroup", { name: "Text-to-speech provider" }),
    ).toBeInTheDocument();
    expect(azure).toHaveAttribute("aria-checked", "true");
    expect(assemblyai).toHaveAttribute("aria-checked", "false");
    // An inactive provider's settings stay hidden until revealed.
    expect(section.queryByLabelText("AssemblyAI API key")).toBeNull();
    expect(section.queryByLabelText("AssemblyAI cloned voice IDs")).toBeNull();

    revealProviderSettings(section, "AssemblyAI");
    const keyInput = section.getByLabelText("AssemblyAI API key");
    const voiceIdsInput = section.getByLabelText("AssemblyAI cloned voice IDs");

    expect(assemblyai).toHaveAttribute("aria-checked", "false");
    expect(keyInput).toHaveAttribute("type", "password");
    expect(keyInput).toHaveAttribute("autocomplete", "off");
    expect(keyInput).toHaveValue("");
    expect(keyInput).toHaveAccessibleDescription(/encrypted at rest and never returned/);
    expect(voiceIdsInput).toHaveValue("");
    expect(voiceIdsInput).toHaveAccessibleDescription(/one cloned voice ID per line/);
    const keyForm = providerForm(section, "AssemblyAI API key");
    const voiceForm = providerForm(section, "AssemblyAI cloned voice IDs");
    expect(voiceForm.getByRole("button", { name: "Save voice IDs" })).toBeEnabled();
    expect(keyForm.getByRole("button", { name: "Save key" })).toBeDisabled();
    expect(
      keyForm.queryByRole("button", { name: "Remove AssemblyAI API key" }),
    ).toBeNull();
    expect(section.getByText("No AssemblyAI API key saved.")).toBeInTheDocument();
    expect(
      section.getByText("Azure Speech is ready for voice-over generation."),
    ).toBeInTheDocument();
    expect(ttsSection()).not.toHaveTextContent("assemblyai-test-secret");
  });

  it("saves an AssemblyAI key, clears the password, and never renders the secret", async () => {
    const secret = "assemblyai-test-secret";
    await renderAiSettings();
    const section = within(ttsSection());
    revealProviderSettings(section, "AssemblyAI");
    const keyInput = section.getByLabelText("AssemblyAI API key");

    fireEvent.change(keyInput, { target: { value: secret } });
    const keyForm = providerForm(section, "AssemblyAI API key");
    expect(keyForm.getByRole("button", { name: "Save key" })).toBeEnabled();
    fireEvent.click(keyForm.getByRole("button", { name: "Save key" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/workspace", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assemblyaiApiKey: secret }),
      }),
    );
    expect(await keyForm.findByText("API key saved.")).toBeInTheDocument();
    expect(keyInput).toHaveValue("");
    expect(keyInput).toHaveAttribute("type", "password");
    expect(keyForm.getByRole("button", { name: "Save key" })).toBeDisabled();
    expect(
      keyForm.getByRole("button", { name: "Remove AssemblyAI API key" }),
    ).toBeEnabled();
    expect(ttsSection()).not.toHaveTextContent(secret);
    expect(JSON.stringify(toastMock.success.mock.calls)).not.toContain(secret);
  });

  it("switches to a configured AssemblyAI provider and updates its status", async () => {
    workspace = { ...baseWorkspace, assemblyAiKeyConfigured: true };
    await renderAiSettings();
    const section = within(ttsSection());

    fireEvent.click(section.getByRole("radio", { name: /^AssemblyAI/ }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/workspace", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ttsProvider: "assemblyai" }),
      }),
    );
    await waitFor(() =>
      expect(section.getByRole("radio", { name: /^AssemblyAI/ })).toHaveAttribute(
        "aria-checked",
        "true",
      ),
    );
    expect(
      section.getByText("AssemblyAI is ready for voice-over generation."),
    ).toBeInTheDocument();
  });

  it("saves an ElevenLabs key and voice IDs and switches to ElevenLabs", async () => {
    await renderAiSettings();
    const section = within(ttsSection());
    revealProviderSettings(section, "ElevenLabs");
    const keyForm = providerForm(section, "ElevenLabs API key");

    expect(section.getByRole("radio", { name: /^ElevenLabs/ })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(section.getByText("No ElevenLabs API key saved.")).toBeInTheDocument();

    fireEvent.change(keyForm.getByLabelText("ElevenLabs API key"), {
      target: { value: "elevenlabs-test-secret" },
    });
    fireEvent.click(keyForm.getByRole("button", { name: "Save key" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/workspace", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ elevenlabsApiKey: "elevenlabs-test-secret" }),
      }),
    );
    expect(await keyForm.findByText("API key saved.")).toBeInTheDocument();
    expect(
      keyForm.getByRole("button", { name: "Remove ElevenLabs API key" }),
    ).toBeEnabled();
    expect(ttsSection()).not.toHaveTextContent("elevenlabs-test-secret");

    fireEvent.click(section.getByRole("radio", { name: /^ElevenLabs/ }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/workspace", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ttsProvider: "elevenlabs" }),
      }),
    );
    await waitFor(() =>
      expect(section.getByRole("radio", { name: /^ElevenLabs/ })).toHaveAttribute(
        "aria-checked",
        "true",
      ),
    );

    const voiceForm = providerForm(section, "ElevenLabs voice IDs");
    fireEvent.change(voiceForm.getByLabelText("ElevenLabs voice IDs"), {
      target: { value: " custom-voice-id " },
    });
    fireEvent.click(voiceForm.getByRole("button", { name: "Save voice IDs" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/workspace", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ elevenlabsVoiceIds: ["custom-voice-id"] }),
      }),
    );
    expect(
      await voiceForm.findByText("1 custom voice saved."),
    ).toBeInTheDocument();
  });

  it("blocks switching without a key, expands setup in place, and announces the requirement inline", async () => {
    await renderAiSettings();
    const section = within(ttsSection());
    expect(section.queryByLabelText("AssemblyAI API key")).toBeNull();

    fireEvent.click(section.getByRole("radio", { name: /^AssemblyAI/ }));

    expect(section.getByRole("alert")).toHaveTextContent(
      "Save an AssemblyAI API key below before switching providers.",
    );
    expect(section.getByRole("radio", { name: /^Azure Speech/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    // Option A: the refused switch expands that provider's settings right
    // below its row instead of dead-ending the setup flow.
    expect(section.getByLabelText("AssemblyAI API key")).toBeEnabled();
    expect(section.getByLabelText("AssemblyAI cloned voice IDs")).toBeEnabled();
    expect(
      fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH"),
    ).toBe(false);
  });

  it("saves normalized cloned voice IDs one per line", async () => {
    await renderAiSettings();
    const section = within(ttsSection());
    revealProviderSettings(section, "AssemblyAI");
    const voiceIdsInput = section.getByLabelText("AssemblyAI cloned voice IDs");

    fireEvent.change(voiceIdsInput, {
      target: { value: " cloned-one \n\ncloned-two\nCLONED-ONE" },
    });
    const voiceForm = providerForm(section, "AssemblyAI cloned voice IDs");
    fireEvent.click(voiceForm.getByRole("button", { name: "Save voice IDs" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/workspace", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          assemblyaiVoiceIds: ["cloned-one", "cloned-two"],
        }),
      }),
    );
    expect(await section.findByText("2 cloned voices saved.")).toBeInTheDocument();
    expect(voiceIdsInput).toHaveValue("cloned-one\ncloned-two");
  });

  it("clears cloned voice IDs when the textarea is emptied", async () => {
    workspace = { ...baseWorkspace, assemblyAiVoiceIds: ["cloned-voice"] };
    await renderAiSettings();
    const section = within(ttsSection());
    revealProviderSettings(section, "AssemblyAI");
    const voiceIdsInput = section.getByLabelText("AssemblyAI cloned voice IDs");

    fireEvent.change(voiceIdsInput, { target: { value: "" } });
    const voiceForm = providerForm(section, "AssemblyAI cloned voice IDs");
    fireEvent.click(voiceForm.getByRole("button", { name: "Save voice IDs" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/workspace", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assemblyaiVoiceIds: [] }),
      }),
    );
    expect(await section.findByText("0 cloned voices saved.")).toBeInTheDocument();
  });

  it("rejects invalid cloned voice IDs before sending a request", async () => {
    await renderAiSettings();
    const section = within(ttsSection());
    revealProviderSettings(section, "AssemblyAI");

    fireEvent.change(section.getByLabelText("AssemblyAI cloned voice IDs"), {
      target: { value: "bad id" },
    });
    const voiceForm = providerForm(section, "AssemblyAI cloned voice IDs");
    fireEvent.click(voiceForm.getByRole("button", { name: "Save voice IDs" }));

    expect(section.getByRole("alert")).toHaveTextContent(
      "Enter up to 20 valid AssemblyAI voice IDs",
    );
    expect(
      fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH"),
    ).toBe(false);
  });

  it("surfaces key-save failures as an inline alert", async () => {
    patchResponse = jsonResponse(
      { error: "AssemblyAI rejected this key." },
      false,
    );
    await renderAiSettings();
    const section = within(ttsSection());
    revealProviderSettings(section, "AssemblyAI");

    fireEvent.change(section.getByLabelText("AssemblyAI API key"), {
      target: { value: "assemblyai-test-secret" },
    });
    const keyForm = providerForm(section, "AssemblyAI API key");
    fireEvent.click(keyForm.getByRole("button", { name: "Save key" }));

    await waitFor(() =>
      expect(section.getByRole("alert")).toHaveTextContent(
        "AssemblyAI rejected this key.",
      ),
    );
    expect(section.getByText("No AssemblyAI API key saved.")).toBeInTheDocument();
    expect(ttsSection()).not.toHaveTextContent("assemblyai-test-secret");
  });
});

describe("SettingsPage YouTube transcripts", () => {
  it("shows a password field and saves the workspace key without rendering it", async () => {
    const secret = "transcript-test-secret";
    await renderSettings();
    await openAiTab();
    const section = within(transcriptSection());
    const input = section.getByLabelText("TranscriptAPI key");

    expect(input).toHaveAttribute("type", "password");
    expect(input).toHaveAccessibleDescription(/encrypted at rest,? and never returned/);
    expect(input).toHaveValue("");
    expect(section.getByText("No TranscriptAPI key saved.")).toBeInTheDocument();

    fireEvent.change(input, { target: { value: secret } });
    fireEvent.click(section.getByRole("button", { name: "Save key" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/workspace", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transcriptApiKey: secret }),
      }),
    );
    expect(await section.findByText("API key saved.")).toBeInTheDocument();
    expect(input).toHaveValue("");
    expect(transcriptSection()).not.toHaveTextContent(secret);
  });

  it("confirms key removal while preserving existing transcripts", async () => {
    workspace = { ...baseWorkspace, transcriptApiKeyConfigured: true };
    await renderSettings();
    await openAiTab();
    const section = within(transcriptSection());

    const dialog = openConfirmDialog("Remove TranscriptAPI key");
    expect(
      within(dialog).getByText(/keeps existing transcripts/),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove key" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/workspace", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transcriptApiKey: null }),
      }),
    );
    expect(await section.findByText("No TranscriptAPI key saved.")).toBeInTheDocument();
    expect(
      section.queryByRole("button", { name: "Remove TranscriptAPI key" }),
    ).toBeNull();
  });

  it("allows owners to prepare the key while extraction is disabled", async () => {
    workspace = { ...baseWorkspace, youtubeTranscriptsEnabled: false };
    await renderSettings();
    await openAiTab();
    const section = within(transcriptSection());

    expect(section.getByLabelText("TranscriptAPI key")).toBeEnabled();
    expect(section.getByRole("button", { name: "Save key" })).toBeDisabled();
    expect(section.getByText(/currently disabled on this server/)).toBeInTheDocument();
  });
});

describe("SettingsPage local storage", () => {
  function storageSection() {
    return screen.getByRole("heading", { name: "Local storage" }).closest("section")!;
  }

  it("shows usage and cleans up unused uploads after confirmation", async () => {
    await renderSettings();
    const section = within(storageSection());

    expect(await section.findByText(/388 MB/)).toBeInTheDocument();
    expect(section.getByText(/246 MB/)).toBeInTheDocument();

    const dialog = openConfirmDialog("Clean up unused uploads");
    expect(
      within(dialog).getByRole("heading", { name: "Clean up unused uploads" }),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Clean up" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/settings/storage",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith(
        expect.stringContaining("3"),
      ),
    );
  });

  it("hides storage management from editors", async () => {
    workspace = { ...baseWorkspace, role: "editor" };
    await renderSettings();

    expect(
      screen.queryByRole("heading", { name: "Local storage" }),
    ).toBeNull();
  });
});
