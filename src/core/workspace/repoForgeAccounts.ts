import { forgeOf, type KnownForgeHost } from "@shared/forge";
import { type RepoForgeAccount, type RepoView, repoForgeAccountSchema } from "@shared/repos";
import type { AppDatabase } from "../storage/db";

/**
 * A project's account where it lives, as its row keeps it (docs/forge.md,
 * "The project's account"): the reader every project view goes through, the
 * record a listing starts it with, and the two writes - the person's own
 * choice and the account the app found. `RepoRegistry` remains the one
 * writer of the row; this module owns what it writes there.
 */

/** A project's account as its row keeps it; a garbled value reads as none, so the app finds one again. */
export function forgeAccountOf(json: string): { forgeAccount?: RepoForgeAccount } {
  try {
    const parsed = repoForgeAccountSchema.safeParse(JSON.parse(json));
    return parsed.success ? { forgeAccount: parsed.data } : {};
  } catch {
    return {};
  }
}

/**
 * The account a new project starts with: the one whose list offered it, a
 * fact the person already met. It is the owner's when the address's owner is
 * that account, else the account that could read it.
 */
export function listedForgeAccount(
  login: string,
  origin: string | null,
  knownHosts: readonly KnownForgeHost[],
): RepoForgeAccount {
  const owner = forgeOf(origin, knownHosts).owner ?? "";
  return {
    login,
    how: "detected",
    because: login.toLowerCase() === owner.toLowerCase() ? "owner" : "access",
  };
}

/**
 * The account a new project starts with, written after its row's insert so a
 * record opened before the column existed can still be seeded.
 */
export function recordListedAccount(db: AppDatabase, id: string, account: RepoForgeAccount): void {
  // i18n-exempt: SQL, never shown
  db.prepare("UPDATE repos SET forge_account = ? WHERE id = ?").run(JSON.stringify(account), id);
}

/**
 * Record the account the app found for a project from the facts; a person's
 * choice stays, and nothing is written when the row already says it. Answers
 * whether the row changed.
 */
export function recordDetectedAccount(
  db: AppDatabase,
  repo: RepoView,
  account: { login: string; because: NonNullable<RepoForgeAccount["because"]> } | null,
): boolean {
  if (repo.forgeAccount?.how === "chosen") return false;
  const same = account
    ? repo.forgeAccount?.login === account.login && repo.forgeAccount?.because === account.because
    : repo.forgeAccount === undefined;
  if (same) return false;
  // i18n-exempt: SQL, never shown
  db.prepare("UPDATE repos SET forge_account = ? WHERE id = ?").run(
    account ? JSON.stringify({ ...account, how: "detected" }) : null,
    repo.id,
  );
  return true;
}

/** The person's own pick, kept as chosen so no reading moves it again; null lets the app find one. */
export function recordChosenAccount(db: AppDatabase, id: string, login: string | null): void {
  // i18n-exempt: SQL, never shown
  db.prepare("UPDATE repos SET forge_account = ? WHERE id = ?").run(
    login === null ? null : JSON.stringify({ login, how: "chosen" }),
    id,
  );
}
