import { addColumn } from "./addColumn";
import type { AppDatabase } from "./db";

/**
 * The GitHub account a project's changes go through (docs/forge.md, "The
 * project's account"), as JSON: its login and whether the person chose it or
 * the app found it. Null on every existing project, which the app resolves
 * from the facts the first time it reads one. `RepoRegistry` is the only
 * writer; a published view reads it. Dropping the column reverses it.
 */
export function addForgeAccountColumn(db: AppDatabase): void {
  addColumn(db, "repos", "forge_account", "TEXT");
}
