// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReelPhoto } from "@/lib/reels/photos";
import { ReelPhotoPicker } from "./reel-photo-picker";

vi.mock("next/image", () => ({
  default: ({ src, alt }: { src: string; alt: string }) => (
    <span role="img" aria-label={alt} data-src={src} />
  ),
}));

function photo(id: string, name: string): ReelPhoto {
  return {
    id,
    name,
    file: new File(["x"], name, { type: "image/jpeg" }),
    url: `blob:${id}`,
    width: 1080,
    height: 1920,
  };
}

afterEach(cleanup);

describe("ReelPhotoPicker", () => {
  it("adds files through an accessible multi-photo input", () => {
    const onAdd = vi.fn();
    render(
      <ReelPhotoPicker
        photos={[]}
        busy={false}
        disabled={false}
        onAdd={onAdd}
        onRemove={vi.fn()}
        onMove={vi.fn()}
      />,
    );
    const file = new File(["x"], "one.jpg", { type: "image/jpeg" });
    fireEvent.change(screen.getByLabelText("Add photos to the reel"), {
      target: { files: [file] },
    });
    expect(onAdd).toHaveBeenCalledWith([file]);
  });

  it("shows ordered photos and wires move/remove controls", () => {
    const onMove = vi.fn();
    const onRemove = vi.fn();
    render(
      <ReelPhotoPicker
        photos={[photo("1", "one.jpg"), photo("2", "two.jpg")]}
        busy={false}
        disabled={false}
        onAdd={vi.fn()}
        onRemove={onRemove}
        onMove={onMove}
      />,
    );

    expect(screen.getByRole("img", { name: "Photo 1" })).toBeInTheDocument();
    expect(screen.getByText("1 of 2 · 1080×1920")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Move one.jpg up" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Move one.jpg down" }));
    expect(onMove).toHaveBeenCalledWith("1", 1);
    fireEvent.click(screen.getByRole("button", { name: "Remove two.jpg" }));
    expect(onRemove).toHaveBeenCalledWith("2");
  });

  it("disables structural controls while processing or locked", () => {
    render(
      <ReelPhotoPicker
        photos={[photo("1", "one.jpg")]}
        busy
        disabled
        onAdd={vi.fn()}
        onRemove={vi.fn()}
        onMove={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Add photos" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Remove one.jpg" })).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("Processing photos");
  });
});
