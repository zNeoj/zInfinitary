import { forgeOf, type KnownForgeHost } from "@shared/forge";
import type { RepoView } from "@shared/repos";

/**
 * Which GitHub account a project's changes go through (docs/forge.md, "The
 * project's account"): the person's own choice, else the account whose
 * login is the address's owner, else the one account that can read the
 * repository, and on a tie the default account. Only typed facts decide it -
 * the saved record, the address and what each account's own read answered -
 * so the same facts always name the same account, and the page can say why.
 *
 * The rule never asks GitHub twice for one answer: the caller reads each
 * account once (`findProject`), and an account whose read failed counts as
 * unknown, never as one that cannot read it.
 */

/** Why the app named an account, in the words its page says. */
export type ProjectAccountBecause = "owner" | "access" | "tie" | "default";

export type ProjectAccountChoice = {
  login: string;
  because: ProjectAccountBecause;
};

/**
 * The account the facts name, or null when no account on the host can be
 * named at all. `readable` answers true (this account can see the
 * repository), false (it cannot) or undefined (the read failed, so it says
 * nothing).
 */
export function pickProjectAccount(input: {
  /** The owner in the project's address, as written. */
  owner: string;
  /** Each account signed in on the host, the default first. */
  accounts: readonly string[];
  /** The account the host uses when a request names none. */
  defaultLogin: string | null;
  readable: (login: string) => boolean | undefined;
}): ProjectAccountChoice | null {
  const own = input.owner.toLowerCase();
  const owner = input.accounts.find((login) => login.toLowerCase() === own);
  if (owner) return { login: owner, because: "owner" };
  const readers = input.accounts.filter((login) => input.readable(login) === true);
  if (readers.length === 1) return { login: readers[0] as string, because: "access" };
  if (readers.length > 1) {
    const preferred = input.defaultLogin
      ? readers.find((login) => login.toLowerCase() === input.defaultLogin?.toLowerCase())
      : undefined;
    return { login: preferred ?? (readers[0] as string), because: "tie" };
  }
  const fallback = input.defaultLogin
    ? (input.accounts.find((login) => login.toLowerCase() === input.defaultLogin?.toLowerCase()) ??
      input.defaultLogin)
    : null;
  return fallback ? { login: fallback, because: "default" } : null;
}

/** A project's git may be asked about these addresses: its own and the fork's or the original's. */
export type ProjectAddress = { host: string; address: string };

/**
 * Each address a project's git answers for - its own, and the two a
 * contribution route names - as the host and the `owner/name` the account is
 * saved by (`docs/forge.md`, "The project's account").
 */
export function projectAddresses(
  repo: Pick<RepoView, "origin" | "contribution">,
  known: readonly KnownForgeHost[],
): ProjectAddress[] {
  const addresses = [
    repo.origin,
    ...(repo.contribution
      ? [repo.contribution.upstream.origin, repo.contribution.fork?.origin]
      : []),
  ];
  return addresses.flatMap((address) => {
    const at = forgeOf(address, known);
    return at.host && at.owner && at.name
      ? [{ host: at.host, address: `${at.owner}/${at.name}`.toLowerCase() }]
      : [];
  });
}

/**
 * The account a project's git commits and pushes as, from the rows alone: the
 * same answer the host's projects file holds, so a session reads it without
 * reading what git's helper reads.
 */
export function projectAccountAt(
  repos: readonly RepoView[],
  known: readonly KnownForgeHost[],
  host: string,
  owner?: string,
  name?: string,
): string | null {
  if (!owner || !name) return null;
  const wanted = `${owner}/${name}`.toLowerCase();
  for (const repo of repos) {
    if (!repo.forgeAccount?.login || repo.kind === "personal") continue;
    if (projectAddresses(repo, known).some((at) => at.host === host && at.address === wanted))
      return repo.forgeAccount.login.trim().toLowerCase();
  }
  return null;
}
