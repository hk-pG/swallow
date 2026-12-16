import type { ItemListReport, ItemMetadata } from "@swallow/shared";
import { describe, expect, it, vi } from "vitest";
import { createItemReload } from "./itemReload";

function item(id: string): ItemMetadata {
  return {
    id,
    name: id,
    ext: "png",
    size: 1,
    width: 1,
    height: 1,
    star: 0,
    colorLabel: null,
    annotation: "",
    url: null,
    tags: [],
    folders: [],
    isDeleted: false,
    createdAt: 0,
    modifiedAt: 0,
  };
}

describe("createItemReload", () => {
  const library = { name: "lib", path: "/lib" };
  const empty = { items: [], skippedCount: 0 };
  const partial = { items: [item("a")], skippedCount: 1 };

  it("clears rows and warning when no library is open", async () => {
    const reload = createItemReload(vi.fn());
    const publish = vi.fn();
    await reload(null, publish);
    expect(publish).toHaveBeenCalledWith(empty);
  });

  it("keeps the current report when refreshing, but resets it on reopen", async () => {
    const reload = createItemReload(vi.fn().mockResolvedValue(partial));
    const publish = vi.fn();

    await reload(library, publish);
    expect(publish.mock.calls).toEqual([[empty], [partial]]);
    publish.mockClear();

    await reload(library, publish);
    expect(publish.mock.calls).toEqual([[partial]]);
    publish.mockClear();

    await reload({ ...library }, publish);
    expect(publish.mock.calls).toEqual([[empty], [partial]]);
  });

  it("drops stale rows and warning after a library switch", async () => {
    let releaseSlow: (report: ItemListReport) => void = () => {};
    const slow = new Promise<ItemListReport>((resolve) => {
      releaseSlow = resolve;
    });
    const fresh = { items: [item("new")], skippedCount: 0 };
    const listItems = vi.fn().mockReturnValueOnce(slow).mockResolvedValueOnce(fresh);
    const reload = createItemReload(listItems);
    const publish = vi.fn();

    const first = reload(library, publish);
    await reload({ name: "new", path: "/new" }, publish);
    expect(listItems).toHaveBeenLastCalledWith("/new");
    releaseSlow(partial);
    await first;

    expect(publish.mock.calls).toEqual([[empty], [empty], [fresh]]);
  });
});
