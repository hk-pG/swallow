import type { LibraryInfo } from "../api";

export interface EagleMigrationIssue {
  entry: string;
  reason: string;
}

export interface EagleMigrationPreview {
  candidates: number;
  skipped: number;
  folders: number;
  protectedFolders: number;
  issues: EagleMigrationIssue[];
}

export interface EagleMigrationResult {
  library: LibraryInfo;
  report: EagleMigrationPreview;
}
