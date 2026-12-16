import type { ItemListReport, LibraryInfo } from "@swallow/shared";
import { reportDiagnosticError } from "../../../shared/diagnostic-log";

/**
 * Sequential reload gate: only the latest in-flight load may publish results,
 * so a slow response for a previous library path is dropped.
 * A successful reopen yields a new LibraryInfo even for the same path.
 * Clear the previous session's rows and warning, but keep them during a refresh.
 */
export function createItemReload(listItems: (path: string) => Promise<ItemListReport>) {
  let seq = 0;
  let lastLibrary: LibraryInfo | null | undefined;

  return async (
    library: LibraryInfo | null,
    setReport: (report: ItemListReport) => void,
  ): Promise<void> => {
    if (lastLibrary !== library) {
      lastLibrary = library;
      setReport({ items: [], skippedCount: 0 });
    }

    const current = ++seq;
    if (!library) {
      return;
    }
    try {
      const report = await listItems(library.path);
      if (current === seq) setReport(report);
    } catch (e) {
      reportDiagnosticError("itemReload", e);
    }
  };
}
