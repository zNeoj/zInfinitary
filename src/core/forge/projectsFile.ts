import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The projects file in each forge host's folder (`docs/forge.md`, "The
 * project's account"): which account a project's git answers with, read by
 * `resources/git-askpass` and by a session's account (`projectAccountIn`).
 * On this Mac `homeForges.ts` writes it from the registry; on a computer
 * that runs work the prepare order writes or removes one entry
 * (`WorkingCopies`), never a shell and never per call. It holds logins, no
 * token, and nothing it prints reaches a person.
 *
 *   userData/forges/<host>/projects.json   0600 { "owner/name": "login" }
 *
 * The keys are `owner/name` in lower case without `.git`, one entry to a
 * line, which is what the helper reads. Each side writes its own file from
 * its own rows, so a stale entry lives only until the next write.
 */
export const PROJECTS_FILE = "projects.json";

const fileOf = (root: string, host: string) => join(root, host, PROJECTS_FILE);

/** Each address on a host and the account it is saved with; empty when there is no file. */
export function projectsOf(root: string, host: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(fileOf(root, host), "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).flatMap(([address, account]) =>
        typeof account === "string" && account
          ? [[address.trim().toLowerCase(), account.trim().toLowerCase()] as const]
          : [],
      ),
    );
  } catch {
    return {};
  }
}

/** The account one project's address is saved with; null when this host names none. */
export function projectAccountIn(
  root: string,
  host: string,
  owner?: string,
  name?: string,
): string | null {
  if (!owner || !name) return null;
  return projectsOf(root, host)[`${owner}/${name}`.trim().toLowerCase()] ?? null;
}

/** Replace one host's file, whole: the single writer of what git answers for each address. */
export function writeProjects(root: string, host: string, projects: Record<string, string>): void {
  const file = fileOf(root, host);
  const entries = Object.entries(projects)
    .map(
      ([address, account]) => [address.trim().toLowerCase(), account.trim().toLowerCase()] as const,
    )
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  if (entries.length === 0) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(join(root, host), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  const lines = entries.map(
    ([address, account]) => `  ${JSON.stringify(address)}: ${JSON.stringify(account)}`,
  );
  writeFileSync(temp, `{\n${lines.join(",\n")}\n}\n`, { mode: 0o600 });
  renameSync(temp, file);
}
