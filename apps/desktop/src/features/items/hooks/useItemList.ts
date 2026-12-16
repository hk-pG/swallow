import type { ItemId, ItemListReport, ItemMetadataPatch, LibraryInfo } from "@swallow/shared";
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useLatest } from "../../../shared/useLatest";
import { listItems, onItemImported, updateItem, updateItems } from "../api";
import { createItemReload } from "../lib/itemReload";

export interface ItemList extends ItemListReport {
  /** Reload the grid. Call after any operation that changes items; do not pass operation details. */
  invalidate: () => Promise<void>;
  saveItem: (id: ItemId, patch: ItemMetadataPatch) => Promise<void>;
  saveItems: (ids: ItemId[], patch: ItemMetadataPatch) => Promise<void>;
}

/**
 * Library item list and its single reload entry point.
 * Import, trash, tags, folders, and inspector save all call `invalidate` without teaching this module why.
 */
export function useItemList(library: LibraryInfo | null): ItemList {
  const libraryPath = library?.path ?? null;
  const activeLibrary = useLatest(library);
  const [report, setReport] = useState<ItemListReport>({ items: [], skippedCount: 0 });
  const reload = useMemo(() => createItemReload(listItems), []);

  const invalidate = useCallback(async () => {
    // An edit or import may finish after its library was closed or reopened.
    if (library !== activeLibrary.current) return;
    await reload(library, setReport);
  }, [library, activeLibrary, reload]);

  useLayoutEffect(() => {
    void invalidate();
  }, [invalidate]);

  useEffect(() => {
    const unlisten = onItemImported(() => void invalidate());
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, [invalidate]);

  const saveItem = useCallback(
    async (id: ItemId, patch: ItemMetadataPatch) => {
      if (!libraryPath) throw new Error("ライブラリが開かれていません");
      await updateItem(libraryPath, id, patch);
      await invalidate();
    },
    [libraryPath, invalidate],
  );

  const saveItems = useCallback(
    async (ids: ItemId[], patch: ItemMetadataPatch) => {
      if (!libraryPath) throw new Error("ライブラリが開かれていません");
      if (ids.length === 0) return;
      await updateItems(libraryPath, ids, patch);
      await invalidate();
    },
    [libraryPath, invalidate],
  );

  return { ...report, invalidate, saveItem, saveItems };
}
