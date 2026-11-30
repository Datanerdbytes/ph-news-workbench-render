// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState, type ReactNode } from "react";

vi.mock("@/lib/reels/presets.preview", () => ({
  mountPreset: vi.fn(() => null),
}));
vi.mock("@/lib/reels/effects.preview", () => ({
  mountReelEffect: vi.fn(() => null),
}));
vi.mock("@/components/publishing/publish-page", () => ({
  FieldLabel: ({
    htmlFor,
    children,
  }: {
    htmlFor?: string;
    children?: ReactNode;
  }) => <label htmlFor={htmlFor}>{children}</label>,
  inputClass: "",
}));

import { AnimationPicker, type SlotLoops, type SlotSelection } from "./animation-picker";
import { defaultPresetValues } from "@/lib/reels/presets";

/**
 * Stateful harness so slot assignment round-trips through the same handlers
 * the reels page wires up (select → editor block → remove).
 */
function Harness({
  onFieldChange = vi.fn(),
}: {
  onFieldChange?: (presetId: string, key: string, text: string) => void;
}) {
  const [slots, setSlots] = useState<SlotSelection>({
    start: null,
    middle: null,
    end: null,
  });
  const [loops, setLoops] = useState<SlotLoops>({
    start: false,
    middle: false,
    end: false,
  });
  const [values, setValues] = useState(defaultPresetValues);
  const [effectId, setEffectId] = useState<string | null>(null);
  return (
    <AnimationPicker
      slots={slots}
      loops={loops}
      values={values}
      effectId={effectId}
      onEffectChange={setEffectId}
      onSelect={(slot, id) => setSlots((current) => ({ ...current, [slot]: id }))}
      onLoopChange={(slot, loop) => setLoops((current) => ({ ...current, [slot]: loop }))}
      onFieldChange={(presetId, key, text) => {
        setValues((current) => ({
          ...current,
          [presetId]: { ...current[presetId], [key]: text },
        }));
        onFieldChange(presetId, key, text);
      }}
    />
  );
}

function slotTab(name: "Start" | "Middle" | "End"): HTMLButtonElement {
  return screen.getByRole("button", { name }) as HTMLButtonElement;
}

function presetCard(name: string): HTMLButtonElement {
  // Preset cards carry no aria-label; the editor's remove buttons do —
  // filter them out so /Kinetic Headline/ doesn't match "Remove Kinetic
  // Headline from the start slot".
  const card = screen
    .getAllByRole("button", { name: new RegExp(name) })
    .find((el) => el.getAttribute("aria-label") === null);
  if (!card) throw new Error(`No preset card matching ${name}`);
  return card as HTMLButtonElement;
}

afterEach(cleanup);

describe("AnimationPicker", () => {
  it("places an accessible Effects tab beside Animations with keyboard navigation", () => {
    render(<Harness />);
    const animations = screen.getByRole("tab", { name: "Animations" });
    const effects = screen.getByRole("tab", { name: "Effects" });
    expect(animations).toHaveAttribute("aria-selected", "true");
    expect(effects).toHaveAttribute("tabindex", "-1");

    fireEvent.keyDown(animations, { key: "ArrowRight" });
    expect(effects).toHaveFocus();
    expect(effects).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "Effects" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start" })).not.toBeInTheDocument();

    fireEvent.keyDown(effects, { key: "ArrowLeft" });
    expect(animations).toHaveFocus();
    expect(screen.getByRole("button", { name: "Start" })).toBeInTheDocument();
  });

  it("selects and removes Midnight Ink without losing animation selections", () => {
    render(<Harness />);
    fireEvent.click(presetCard("Kinetic Headline"));
    fireEvent.click(screen.getByRole("tab", { name: "Effects" }));
    const effectCard = screen.getByRole("button", { name: /Midnight-blue tint/ });
    fireEvent.click(effectCard);
    expect(effectCard).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByRole("tab", { name: "Animations" }));
    expect(screen.getByLabelText("Headline text")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Effects" }));
    expect(screen.getByRole("button", { name: /Midnight-blue tint/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    fireEvent.click(screen.getByRole("button", { name: "Remove Midnight Ink effect" }));
    expect(screen.getByRole("button", { name: /Midnight-blue tint/ })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("opens on the start slot and only offers start-compatible presets", () => {
    render(<Harness />);
    expect(slotTab("Start").getAttribute("aria-pressed")).toBe("true");
    expect(presetCard("Kinetic Headline")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /End Card/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Quote Reveal/ })).toBeNull();
  });

  it("switches the gallery to the chosen slot's compatible presets", () => {
    render(<Harness />);
    fireEvent.click(slotTab("End"));
    expect(presetCard("End Card")).toBeTruthy();
    expect(presetCard("Logo Sting")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Kinetic Headline/ })).toBeNull();
  });

  it("attaches a preset to the active slot and shows its editor", () => {
    render(<Harness />);
    fireEvent.click(presetCard("Kinetic Headline"));
    expect(presetCard("Kinetic Headline").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByLabelText("Headline text")).toBeTruthy();
    // Tap the same card again to detach it.
    fireEvent.click(presetCard("Kinetic Headline"));
    expect(screen.queryByLabelText("Headline text")).toBeNull();
  });

  it("clears the active slot from the None card", () => {
    render(<Harness />);
    fireEvent.click(slotTab("End"));
    fireEvent.click(presetCard("End Card"));
    expect(screen.getByLabelText("End card text")).toBeTruthy();
    fireEvent.click(presetCard("Clear slot"));
    expect(screen.queryByLabelText("End card text")).toBeNull();
  });

  it("toggles looping for the start slot", () => {
    render(<Harness />);
    fireEvent.click(presetCard("Kinetic Headline"));
    const loop = screen.getByRole("checkbox") as HTMLInputElement;
    expect(loop.checked).toBe(false);
    fireEvent.click(loop);
    expect(loop.checked).toBe(true);
    expect(
      screen.getByText(/Repeats every 3\.4s — each pass follows the one before/)
    ).toBeTruthy();
  });

  it("describes a streamed loop as scrolling rather than repeating", () => {
    render(<Harness />);
    fireEvent.click(presetCard("Breaking Banner"));
    fireEvent.click(screen.getByRole("checkbox"));
    expect(
      screen.getByText(
        "Keeps scrolling through the reel, stopping when the end animation starts."
      )
    ).toBeTruthy();
  });

  it("offers no loop toggle in the end slot — the end effect closes the reel", () => {
    render(<Harness />);
    fireEvent.click(slotTab("End"));
    fireEvent.click(presetCard("End Card"));
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByText("Plays last 4s.")).toBeTruthy();
  });

  it("flags cards that are attached to another slot", () => {
    render(<Harness />);
    fireEvent.click(presetCard("Logo Sting"));
    fireEvent.click(slotTab("End"));
    expect(presetCard("Logo Sting").textContent).toContain("start");
  });

  it("gives same-preset editors unique input ids per slot", () => {
    render(<Harness />);
    fireEvent.click(presetCard("Logo Sting")); // start slot
    fireEvent.click(slotTab("End"));
    fireEvent.click(presetCard("Logo Sting")); // end slot
    const startInput = document.getElementById(
      "preset-start-logosting-text"
    ) as HTMLInputElement | null;
    const endInput = document.getElementById(
      "preset-end-logosting-text"
    ) as HTMLInputElement | null;
    if (!startInput || !endInput) throw new Error("both slot editors should render inputs");
    expect(startInput.id).not.toBe(endInput.id);
    // Each label points at its own slot's input.
    const startLabel = document.querySelector(
      'label[for="preset-start-logosting-text"]'
    );
    const endLabel = document.querySelector(
      'label[for="preset-end-logosting-text"]'
    );
    expect(startLabel && endLabel).toBeTruthy();
  });

  it("edits field values through onFieldChange", () => {
    const onFieldChange = vi.fn();
    render(<Harness onFieldChange={onFieldChange} />);
    fireEvent.click(presetCard("Kinetic Headline"));
    fireEvent.change(screen.getByLabelText("Headline text"), {
      target: { value: "Flood aid arrives" },
    });
    expect(onFieldChange).toHaveBeenCalledWith("headline", "text", "Flood aid arrives");
  });

  it("caps end card text at four words and shows the counter", () => {
    const onFieldChange = vi.fn();
    render(<Harness onFieldChange={onFieldChange} />);
    fireEvent.click(slotTab("End"));
    fireEvent.click(presetCard("End Card"));
    const input = screen.getByLabelText("End card text") as HTMLInputElement;

    expect(input).toHaveValue("Follow for daily news");
    expect(screen.getByText("4/4 words")).toBeInTheDocument();

    fireEvent.change(input, { target: { value: "One two three four five" } });

    expect(input).toHaveValue("One two three four");
    expect(onFieldChange).toHaveBeenLastCalledWith(
      "endcard",
      "text",
      "One two three four"
    );
    expect(screen.getByText("4/4 words")).toBeInTheDocument();
  });

  it("filters the gallery by category", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Branding" }));
    expect(presetCard("Logo Sting")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Kinetic Headline/ })).toBeNull();
  });

  it("removes an attachment from its editor's remove button", () => {
    render(<Harness />);
    fireEvent.click(presetCard("Kinetic Headline"));
    fireEvent.click(
      screen.getByRole("button", { name: "Remove Kinetic Headline from the start slot" })
    );
    expect(screen.queryByLabelText("Headline text")).toBeNull();
    expect(screen.queryByText("Pick an animation that opens the reel.")).toBeNull();
  });
});
