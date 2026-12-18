// @vitest-environment jsdom
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  facebookConnection,
  instagramConnection,
  youtubeConnection,
} = vi.hoisted(() => ({
  facebookConnection: {
    loading: false,
    connecting: false,
    refreshing: false,
    unreachable: false,
    configured: true,
    connected: true,
    page: { id: "page1", name: "The Daily Buzz", picture: null },
    scopes: ["pages_manage_posts"],
    connect: vi.fn(),
    disconnect: vi.fn(),
    refresh: vi.fn(),
  },
  instagramConnection: {
    loading: false,
    connecting: false,
    configured: true,
    connected: true,
    unreachable: false,
    ig: { id: "ig1", username: "iamwowie_", picture: null },
    scopes: ["instagram_content_publish"],
    pageId: "page1",
    reason: null,
    detail: null,
    connect: vi.fn(),
    refresh: vi.fn(),
  },
  youtubeConnection: {
    loading: false,
    connecting: false,
    refreshing: false,
    configured: true,
    connected: true,
    unreachable: false,
    account: { id: "UC1", name: "TECH BUZZ" },
    scopes: [
      "https://www.googleapis.com/auth/youtube.upload",
      "https://www.googleapis.com/auth/youtube.readonly",
    ],
    hasRefresh: true,
    tokenExpiresAt: "2026-12-18T04:00:00.000Z",
    connectedAt: "2026-12-18T03:00:00.000Z",
    connect: vi.fn(),
    refresh: vi.fn(),
  },
}));

vi.mock("@/components/app-frame", () => ({
  AppFrame: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/facebook-connection", () => ({
  useFacebookConnection: () => facebookConnection,
}));
vi.mock("@/components/instagram-connection", () => ({
  useInstagramConnection: () => instagramConnection,
}));
vi.mock("@/components/youtube-connection", () => ({
  useYouTubeConnection: () => youtubeConnection,
}));

import AccountsPage from "./page";

beforeEach(() => {
  vi.clearAllMocks();
  facebookConnection.connected = true;
  instagramConnection.connected = true;
  youtubeConnection.connected = true;
  youtubeConnection.loading = false;
  youtubeConnection.unreachable = false;
});

afterEach(() => {
  cleanup();
});

function youtubeSection() {
  return screen
    .getByRole("heading", { name: "YouTube" })
    .closest("section")!;
}

describe("AccountsPage YouTube connection", () => {
  it("shows the connected channel as Live with a working Reconnect", async () => {
    render(<AccountsPage />);
    const section = within(youtubeSection());

    expect(section.getByText("Live")).toBeInTheDocument();
    expect(section.getByText("TECH BUZZ")).toBeInTheDocument();
    expect(section.getByText("youtube.upload")).toBeInTheDocument();
    expect(section.queryByText(/Blocked by Google verification/)).toBeNull();

    fireEvent.click(section.getByRole("button", { name: "Reconnect" }));
    expect(youtubeConnection.connect).toHaveBeenCalledTimes(1);
  });

  it("shows Not connected with a working Connect action when disconnected", async () => {
    youtubeConnection.connected = false;
    render(<AccountsPage />);
    const section = within(youtubeSection());

    expect(section.getByText("Not connected")).toBeInTheDocument();
    // Header button and body button share the label (same pattern as the
    // Instagram section) — either entry point starts the same flow.
    fireEvent.click(section.getAllByRole("button", { name: "Connect YouTube" })[0]);
    expect(youtubeConnection.connect).toHaveBeenCalledTimes(1);
  });
});
