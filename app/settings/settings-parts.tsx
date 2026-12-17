"use client";

import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { Building2, Palette, Send, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "cn";

/**
 * The four groups the settings page is split into. Each tab is one coherent
 * concern, so the page never mixes workspace identity with publishing.
 */
export type SettingsTabId = "general" | "appearance" | "ai" | "publishing";

type SettingsTabDef = {
  id: SettingsTabId;
  label: string;
  icon: typeof Building2;
};

export const SETTINGS_TABS: readonly SettingsTabDef[] = [
  { id: "general", label: "General", icon: Building2 },
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "ai", label: "AI & Voice", icon: Sparkles },
  { id: "publishing", label: "Publishing", icon: Send },
];

/**
 * Deep-link anchors and the tab that owns them. A link like
 * `/settings#text-to-speech` has to land on the right tab before the browser
 * can scroll to the card, because only the active tab is mounted.
 */
export const SETTINGS_TAB_ANCHORS: Record<string, SettingsTabId> = {
  workspace: "general",
  account: "general",
  "local-storage": "general",
  appearance: "appearance",
  "ai-model": "ai",
  "text-to-speech": "ai",
  "youtube-transcripts": "ai",
  publishing: "publishing",
};

export function isSettingsTabId(value: string): value is SettingsTabId {
  return SETTINGS_TABS.some((tab) => tab.id === value);
}

/**
 * One card shape for the whole page: a titled header that can carry a status
 * indicator and a permission badge, a content area, and an optional footer.
 * The chrome matches the card treatment the rest of the app uses.
 */
export function SettingsCard({
  id,
  title,
  description,
  action,
  footer,
  className,
  children,
}: {
  id?: string;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  footer?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      className={cn(
        // 74px clears the 58px sticky app header plus a little breathing room,
        // so a deep link never lands behind the header.
        "scroll-mt-[74px] rounded-xl border border-border bg-card",
        className
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 border-b border-border/60 px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-[13px] font-semibold leading-tight">{title}</h2>
          {description ? (
            <p className="mt-1 text-[10.5px] leading-relaxed text-muted-foreground">
              {description}
            </p>
          ) : null}
        </div>
        {action ? (
          <div className="flex shrink-0 items-center gap-2">{action}</div>
        ) : null}
      </div>
      <div className="px-4 py-4">{children}</div>
      {footer ? (
        <div className="border-t border-border/60 px-4 py-3">{footer}</div>
      ) : null}
    </section>
  );
}

/**
 * A nested group inside a card — one provider's credentials, for example. It
 * keeps related controls together instead of running them into the card as a
 * flat stack of forms.
 */
export function SettingsBlock({
  title,
  description,
  className,
  children,
}: {
  title: string;
  description?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "rounded-lg border border-border/70 bg-surface-2 p-3.5",
        className
      )}
    >
      <p className="text-[11px] font-semibold leading-tight">{title}</p>
      {description ? (
        <p className="mt-1 text-[10.5px] leading-relaxed text-muted-foreground">
          {description}
        </p>
      ) : null}
      <div className="mt-3 space-y-3">{children}</div>
    </div>
  );
}

/**
 * A status line with an optional trailing action — "API key saved." with the
 * destructive trigger sitting at the far end of the same row.
 */
export function StatusRow({
  children,
  action,
}: {
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-7 flex-wrap items-center justify-between gap-2">
      <span className="text-[10.5px] text-muted-foreground">{children}</span>
      {action ? (
        <div className="flex shrink-0 items-center gap-1.5">{action}</div>
      ) : null}
    </div>
  );
}

/** The shared in-flight indicator for every card that saves something. */
export function SavingIndicator({ active }: { active: boolean }) {
  if (!active) return null;
  return <span className="text-[10.5px] text-muted-foreground">Saving…</span>;
}

/**
 * A switch-shaped marker for a single-choice list: the row that is active
 * shows the knob on the right, the others show it off. It is decoration only —
 * the control is the radio button around it, and `aria-checked` carries the
 * state for assistive technology.
 */
export function ToggleSwitch({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors",
        checked ? "border-ink bg-ink" : "border-line-strong bg-surface-3"
      )}
    >
      <span
        className={cn(
          "absolute size-3.5 rounded-full shadow-sm transition-[left] duration-200",
          checked ? "left-5 bg-paper" : "left-0.5 bg-faint"
        )}
      />
    </span>
  );
}

/**
 * Marks a card whose settings only a workspace owner can change. It is shown
 * to everyone, so an editor can see why the card does not respond for them.
 */
export function OwnerOnlyBadge() {
  return (
    <Badge
      variant="secondary"
      className="h-[18px] px-1.5 text-[9.5px] font-semibold uppercase tracking-[0.08em]"
    >
      Owner only
    </Badge>
  );
}

/**
 * The section switcher. Follows the same pattern as the Downloads page: a
 * roving-tabindex tab list with arrow-key navigation, where only the active
 * tab's panel is mounted.
 */
export function SettingsTabs({
  active,
  onSelect,
}: {
  active: SettingsTabId;
  onSelect: (id: SettingsTabId) => void;
}) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const count = SETTINGS_TABS.length;
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % count;
    else if (event.key === "ArrowLeft") next = (index - 1 + count) % count;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = count - 1;
    else return;
    event.preventDefault();
    const id = SETTINGS_TABS[next].id;
    onSelect(id);
    tabRefs.current[next]?.focus();
  }

  return (
    <div
      role="tablist"
      aria-label="Settings sections"
      className="flex w-full gap-1 overflow-x-auto rounded-xl border border-border bg-surface-2 p-1 sm:w-fit"
    >
      {SETTINGS_TABS.map((tab, index) => {
        const selected = tab.id === active;
        const Icon = tab.icon;
        return (
          <button
            key={tab.id}
            ref={(node) => {
              tabRefs.current[index] = node;
            }}
            id={`settings-tab-${tab.id}`}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={`settings-panel-${tab.id}`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onSelect(tab.id)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className={cn(
              "inline-flex min-h-10 flex-1 items-center justify-center gap-2 rounded-lg px-4 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 sm:flex-none",
              selected
                ? "bg-card text-foreground shadow-sm"
                : "text-muted-foreground hover:bg-surface-3 hover:text-foreground"
            )}
          >
            <Icon className="size-3.5" aria-hidden />
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}
