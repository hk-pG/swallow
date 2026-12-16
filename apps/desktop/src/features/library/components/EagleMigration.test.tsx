import type { EagleMigrationPreview } from "@swallow/shared";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pickFolders } from "../../../platform/dialog";
import { inspectEagleLibrary, migrateEagleLibrary } from "../api";
import { EagleMigration } from "./EagleMigration";

vi.mock("../../../platform/dialog", () => ({ pickFolders: vi.fn() }));
vi.mock("../api", () => ({ inspectEagleLibrary: vi.fn(), migrateEagleLibrary: vi.fn() }));

const preview: EagleMigrationPreview = {
  candidates: 3,
  skipped: 4,
  folders: 1,
  protectedFolders: 2,
  issues: [{ entry: "A.info", reason: "元ファイルが見つかりません" }],
};

function openAndInspect() {
  fireEvent.click(screen.getByRole("button", { name: "Eagle から移行…" }));
  fireEvent.click(screen.getByRole("button", { name: "Eagle ライブラリを選んで事前確認…" }));
}

describe("Eagle library migration", () => {
  afterEach(cleanup);

  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("shows skip reasons before requesting a new destination and opens only on request", async () => {
    const onOpen = vi.fn();
    vi.mocked(pickFolders)
      .mockResolvedValueOnce(["/Users/test/original.library"])
      .mockResolvedValueOnce(["/Users/test/copies"]);
    vi.mocked(inspectEagleLibrary).mockResolvedValue(preview);
    vi.mocked(migrateEagleLibrary).mockResolvedValue({
      library: { name: "移行テスト", path: "/Users/test/copies/移行テスト" },
      report: preview,
    });
    render(<EagleMigration onOpen={onOpen} />);
    openAndInspect();
    await screen.findByText("3 件、フォルダ 1 件、対象外 4 件");
    expect(screen.getByText("A.info: 元ファイルが見つかりません")).toBeDefined();
    expect(screen.getByText(/パスワード付きのフォルダとその配下 2 件/)).toBeDefined();
    expect(migrateEagleLibrary).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("新しいライブラリ名"), {
      target: { value: "移行テスト" },
    });
    fireEvent.click(screen.getByRole("button", { name: "コピー先を選んでコピー…" }));
    await screen.findByText("コピー完了");
    expect(migrateEagleLibrary).toHaveBeenCalledWith(
      "/Users/test/original.library",
      "/Users/test/copies",
      "移行テスト",
      preview,
    );
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "コピーしたライブラリを開く" }));
    expect(onOpen).toHaveBeenCalledWith("/Users/test/copies/移行テスト");
  });

  it("does not offer copying when there were no importable files", async () => {
    vi.mocked(pickFolders).mockResolvedValue(["/Users/test/empty.library"]);
    vi.mocked(inspectEagleLibrary).mockResolvedValue({
      candidates: 0,
      skipped: 0,
      folders: 0,
      protectedFolders: 0,
      issues: [],
    });
    render(<EagleMigration onOpen={vi.fn()} />);
    openAndInspect();
    await screen.findByText("0 件、フォルダ 0 件、対象外 0 件");
    expect(screen.queryByRole("button", { name: "コピー先を選んでコピー…" })).toBeNull();
    expect(migrateEagleLibrary).not.toHaveBeenCalled();
  });

  it("handles destination cancellation and reports failed copies without an open action", async () => {
    vi.mocked(pickFolders)
      .mockResolvedValueOnce(["/Users/test/original.library"])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(["/Users/test/copies"]);
    vi.mocked(inspectEagleLibrary).mockResolvedValue(preview);
    vi.mocked(migrateEagleLibrary).mockRejectedValue("コピー先が既にあります");
    render(<EagleMigration onOpen={vi.fn()} />);
    openAndInspect();
    const copy = await screen.findByRole<HTMLButtonElement>("button", {
      name: "コピー先を選んでコピー…",
    });
    fireEvent.click(copy);
    await waitFor(() => expect(copy.disabled).toBe(false));
    expect(migrateEagleLibrary).not.toHaveBeenCalled();
    fireEvent.click(copy);
    expect((await screen.findByRole("alert")).textContent).toBe("コピー先が既にあります");
    expect(screen.queryByRole("button", { name: "コピーしたライブラリを開く" })).toBeNull();
  });
});
