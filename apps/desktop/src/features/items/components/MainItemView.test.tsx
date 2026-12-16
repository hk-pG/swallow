import type { ItemMetadata, LibraryInfo } from "@swallow/shared";
import { EMPTY_SMART_FOLDER_CRITERIA } from "@swallow/shared";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { InspectorPane } from "../../inspector";
import { listItems, onItemImported } from "../api";
import { useItemList } from "../hooks/useItemList";
import { EMPTY_SELECTION } from "../lib/selection";
import { LibraryToolbar } from "./LibraryToolbar";
import { MainItemView, resolveMainEmptyState } from "./MainItemView";

vi.mock("../api", { spy: true });

describe("resolveMainEmptyState", () => {
  it("maps library / items / matches to empty states", () => {
    expect(resolveMainEmptyState(null, 0, 0)).toBe("no-library");
    expect(resolveMainEmptyState("/lib", 0, 0)).toBe("no-items");
    expect(resolveMainEmptyState("/lib", 3, 0)).toBe("no-matches");
    expect(resolveMainEmptyState("/lib", 3, 2)).toBeNull();
  });
});

describe("LibraryToolbar", () => {
  it("renders search and import actions", () => {
    const html = renderToStaticMarkup(
      <LibraryToolbar
        disabled={false}
        query="q"
        onQueryChange={() => {}}
        searchCriteria={EMPTY_SMART_FOLDER_CRITERIA}
        onSearchCriteriaChange={() => {}}
        onClearAdvancedSearch={() => {}}
        folders={[]}
        libraryTagNames={[]}
        appearance={{
          itemView: { itemViewMode: "grid", thumbnailSizeIndex: 1 },
          setItemViewMode: () => {},
          setThumbnailSizeIndex: () => {},
          themeId: "ink",
          colorScheme: "system",
          setThemeId: () => {},
          setColorScheme: () => {},
        }}
        quickLookDisabled={false}
        onQuickLook={() => {}}
        importing={false}
        onPickAndImport={() => {}}
        onPickFoldersAndImport={() => {}}
      />,
    );
    expect(html).toContain('placeholder="名前・タグ・注釈で検索"');
    expect(html).toContain("ファイル取り込み");
    expect(html).toContain("外観");
    expect(html).toContain("インク");
  });
});

describe("InspectorPane", () => {
  const sampleItems = [
    {
      id: "a",
      name: "A",
      ext: "png",
      size: 1,
      width: null,
      height: null,
      tags: ["shared"],
      folders: [],
      annotation: "",
      star: 0,
      colorLabel: "red" as const,
      url: null,
      createdAt: 0,
      modifiedAt: 0,
      isDeleted: false,
    },
    {
      id: "b",
      name: "B",
      ext: "png",
      size: 1,
      width: null,
      height: null,
      tags: ["other"],
      folders: [],
      annotation: "",
      star: 0,
      colorLabel: null,
      url: null,
      createdAt: 0,
      modifiedAt: 0,
      isDeleted: false,
    },
  ];

  it("shows multi-select bulk inspector", () => {
    const html = renderToStaticMarkup(
      <InspectorPane
        appearance={{
          itemView: { itemViewMode: "grid", thumbnailSizeIndex: 1 },
          setItemViewMode: () => {},
          setThumbnailSizeIndex: () => {},
          themeId: "ink",
          colorScheme: "dark",
          setThemeId: () => {},
          setColorScheme: () => {},
        }}
        selectedCount={2}
        selectedItems={sampleItems}
        selected={null}
        folders={[]}
        libraryTagNames={[]}
        onSave={async () => {}}
        onSaveItems={async () => {}}
        onAssignFolder={async () => {}}
        onUnassignFolder={async () => {}}
        onAddTags={async () => {}}
        onRemoveTags={async () => {}}
        onAddTagsToItems={async () => {}}
        onRemoveTagsFromItems={async () => {}}
        trash={{
          trashSelected: async () => {},
          restoreSelected: async () => {},
          purgeSelected: async () => {},
        }}
      />,
    );
    expect(html).toContain("2 件を選択中");
    expect(html).toContain('data-multi-inspector="true"');
    expect(html).toContain("shared");
    expect(html).toContain("other");
    expect(html).toContain("選択中すべてにタグを追加");
    expect(html).toContain("設定");
    expect(html).toContain("インク");
  });
});

const noop = () => {};

const itemViewProps = (itemViewMode: "grid" | "list", visibleItems: ItemMetadata[]) => ({
  libraryPath: "/lib",
  itemCount: visibleItems.length,
  skippedCount: 0,
  onReload: noop,
  visibleItems,
  itemViewMode,
  selection: EMPTY_SELECTION,
  recentLibraries: [] as string[],
  onSelect: noop,
  onSelectAll: noop,
  onClearSelection: noop,
  onCreateLibrary: noop,
  onOpenLibrary: noop,
  onOpenRecent: noop,
});

function LoadedItemView({
  opened,
  filter = "",
  onSelect = noop,
}: {
  opened: LibraryInfo;
  filter?: string;
  onSelect?: (id: string) => void;
}) {
  const { items, skippedCount, invalidate } = useItemList(opened);
  return (
    <MainItemView
      {...itemViewProps("list", items)}
      libraryPath={opened.path}
      skippedCount={skippedCount}
      onReload={invalidate}
      onSelect={onSelect}
      visibleItems={items.filter((item) => item.name.includes(filter))}
    />
  );
}

describe("MainItemView", () => {
  it("renders no-library empty state with open actions", () => {
    const html = renderToStaticMarkup(
      <MainItemView
        libraryPath={null}
        skippedCount={0}
        onReload={noop}
        itemCount={0}
        visibleItems={[]}
        itemViewMode="grid"
        selection={EMPTY_SELECTION}
        recentLibraries={["/recent/lib"]}
        onSelect={noop}
        onSelectAll={noop}
        onClearSelection={noop}
        onCreateLibrary={noop}
        onOpenLibrary={noop}
        onOpenRecent={noop}
      />,
    );
    expect(html).toContain("ライブラリが開かれていません");
    expect(html).toContain("新規ライブラリを作成");
    expect(html).toContain("/recent/lib");
  });

  it("renders no-items and no-matches placeholders", () => {
    const noItems = renderToStaticMarkup(
      <MainItemView
        libraryPath="/lib"
        skippedCount={0}
        onReload={noop}
        itemCount={0}
        visibleItems={[]}
        itemViewMode="grid"
        selection={EMPTY_SELECTION}
        recentLibraries={[]}
        onSelect={noop}
        onSelectAll={noop}
        onClearSelection={noop}
        onCreateLibrary={noop}
        onOpenLibrary={noop}
        onOpenRecent={noop}
      />,
    );
    expect(noItems).toContain("ファイルをドロップして取り込み");

    const noMatches = renderToStaticMarkup(
      <MainItemView
        libraryPath="/lib"
        skippedCount={0}
        onReload={noop}
        itemCount={2}
        visibleItems={[]}
        itemViewMode="list"
        selection={EMPTY_SELECTION}
        recentLibraries={[]}
        onSelect={noop}
        onSelectAll={noop}
        onClearSelection={noop}
        onCreateLibrary={noop}
        onOpenLibrary={noop}
        onOpenRecent={noop}
      />,
    );
    expect(noMatches).toContain("該当するアイテムがありません");
  });

  const thumbItem: ItemMetadata = {
    id: "thumb",
    name: "photo",
    ext: "png",
    size: 1,
    width: null,
    height: null,
    tags: [],
    folders: [],
    annotation: "",
    star: 0,
    colorLabel: null,
    url: null,
    createdAt: 0,
    modifiedAt: 0,
    isDeleted: false,
  };

  it("keeps a partial-load warning through filtering and selection, and refreshes it on retry or reopen", async () => {
    const library = { name: "lib", path: "/lib" };
    const onSelect = vi.fn();
    vi.mocked(onItemImported).mockResolvedValue(vi.fn());
    vi.mocked(listItems)
      .mockResolvedValueOnce({ items: [thumbItem], skippedCount: 2 })
      .mockResolvedValueOnce({ items: [thumbItem], skippedCount: 0 })
      .mockResolvedValueOnce({ items: [], skippedCount: 1 })
      .mockResolvedValueOnce({ items: [thumbItem], skippedCount: 0 });

    const view = render(<LoadedItemView opened={library} onSelect={onSelect} />);
    const warning = await view.findByRole("alert");
    expect(warning.textContent).toContain("素材 2 件");
    expect(warning.textContent).toContain("「設定」→「開発者」で診断ログ");
    fireEvent.click(view.getByText("photo"));
    expect(onSelect).toHaveBeenCalledWith("thumb", expect.anything());
    view.rerender(<LoadedItemView opened={library} filter="unmatched" />);
    expect(view.getByText("該当するアイテムがありません")).toBeTruthy();
    expect(view.getByRole("alert")).toBe(warning);
    expect(listItems).toHaveBeenCalledTimes(1);

    fireEvent.click(view.getByRole("button", { name: "一覧を再読み込み" }));
    await waitFor(() => expect(view.queryByRole("alert")).toBeNull());

    view.rerender(<LoadedItemView opened={{ ...library }} />);
    expect((await view.findByRole("alert")).textContent).toContain("素材 1 件");
    expect(view.queryByText("ファイルをドロップして取り込み")).toBeNull();
    view.rerender(<LoadedItemView opened={{ name: "other", path: "/other" }} />);
    expect(await view.findByText("photo")).toBeTruthy();
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("sets draggable=false on thumbnail images in grid and list", () => {
    const { container: gridRoot } = render(
      <MainItemView {...itemViewProps("grid", [thumbItem])} />,
    );
    const gridThumb = gridRoot.querySelector("img");
    expect(gridThumb).not.toBeNull();
    expect(gridThumb?.getAttribute("draggable")).toBe("false");

    const { container: listRoot } = render(
      <MainItemView {...itemViewProps("list", [thumbItem])} />,
    );
    const listThumb = listRoot.querySelector("img");
    expect(listThumb).not.toBeNull();
    expect(listThumb?.getAttribute("draggable")).toBe("false");
  });
});
