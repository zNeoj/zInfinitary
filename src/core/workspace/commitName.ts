import { forgeOf } from "@shared/forge";
import { isForgeHostName } from "@shared/forges";
import type { TaskShell } from "../session/session";
import { APP_GIT_EMAIL, APP_GIT_NAME, configValues, effectiveConfigValues, git } from "./git";
import { branchOfTask } from "./taskBranches";

export type CommitName = { name: string; email: string };

/**
 * A session's commit identity, and the account whose git answers in its shell
 * (`docs/forge.md`, "The project's account"): `resources/git-askpass` reads
 * that name from the environment ahead of the address it was saved for.
 */
export type SessionCommit = CommitName & { account?: string };

/**
 * The account one project's address is saved with, read from the same file
 * git's helper reads, so a session commits as the account it pushes as.
 */
export type ProjectAccountOf = (
  host: string,
  project: { owner?: string; name?: string },
) => string | null;

/**
 * The name a crew commit carries when the computer's saved git settings give
 * none: the app's own identity, whose address has no account behind it.
 */
export const CREW_FALLBACK_COMMIT_NAME: CommitName = {
  name: APP_GIT_NAME,
  email: APP_GIT_EMAIL,
};

/** A hung git must not hold a session's open. */
const RESOLVE_TIMEOUT_MS = 10 * 1000;

/**
 * The variables git reads a commit's author from ahead of saved settings,
 * dropped for the read: an app started from a crewmate's shell inherits
 * that shell's pair.
 */
const INHERITED_AUTHOR = { GIT_AUTHOR_NAME: undefined, GIT_AUTHOR_EMAIL: undefined };

/**
 * The name git would commit under in `cwd` from saved settings alone: the
 * repository's, then the person's, then the system's. `useConfigOnly` stops
 * git guessing one from the account and computer names, so a computer with
 * none saved gets the Infinitary name instead of a made-up one.
 */
export async function resolveCommitName(cwd: string, signal?: AbortSignal): Promise<CommitName> {
  const ident = await git(cwd, ["-c", "user.useConfigOnly=true", "var", "GIT_AUTHOR_IDENT"], {
    env: INHERITED_AUTHOR,
    timeoutMs: RESOLVE_TIMEOUT_MS,
    ...(signal ? { signal } : {}),
  }).catch((error: unknown) => {
    if (signal?.aborted) throw error;
    return "";
  });
  // "Name <email> 1764000000 -0800"
  const [, name, email] = /^(.+?) <([^<>]+)> \d+ [+-]\d{4}$/.exec(ident) ?? [];
  return name && email ? { name, email } : CREW_FALLBACK_COMMIT_NAME;
}

export async function sessionCommitName(
  cwd: string,
  task: { branch: string | null | undefined } | { taskId: string },
  identity: (host: string, account: string | null) => CommitName | null,
  accountOf: ProjectAccountOf,
): Promise<SessionCommit> {
  const signal = AbortSignal.timeout(RESOLVE_TIMEOUT_MS);
  // A review can detach HEAD. Attribution belongs to the assigned branch,
  // not its checkout or a URL rewritten to a transport mirror.
  const branch = "branch" in task ? task.branch : await branchOfTask(cwd, task.taskId, signal);
  const values = (key: string) => configValues(cwd, [], key, signal);
  const remote = branch && (await values(`branch.${branch}.remote`)).at(-1);
  const url = effectiveConfigValues(await values(`remote.${remote || "origin"}.url`))[0];
  if (remote && remote !== "." && !url) throw new Error("The task's saved remote has no address.");
  const at = forgeOf(url);
  const host = at.host;
  if (!host || !isForgeHostName(host)) return resolveCommitName(cwd, signal);
  // The project's account, and its identity where one is saved: a project
  // with none keeps the name git resolves, as it always did.
  const account = accountOf(host, at);
  return {
    ...(identity(host, account) ?? (await resolveCommitName(cwd, signal))),
    ...(account ? { account } : {}),
  };
}

/**
 * A crewmate session's shell with its commit name laid over it. Git reads
 * these variables ahead of `-c user.name` and every saved setting, so a
 * command that passes another name that way still commits under this one;
 * a command's own `--author`, or its own `GIT_AUTHOR_*` or
 * `GIT_COMMITTER_*` prefix, still outranks them. The project's account rides
 * beside them, so every git the session runs answers as it.
 */
export function withCommitName(shell: TaskShell | undefined, commit: SessionCommit): TaskShell {
  return {
    env: {
      ...shell?.env,
      GIT_AUTHOR_NAME: commit.name,
      GIT_AUTHOR_EMAIL: commit.email,
      GIT_COMMITTER_NAME: commit.name,
      GIT_COMMITTER_EMAIL: commit.email,
      ...(commit.account ? { INFINITARY_GIT_ACCOUNT: commit.account } : {}),
    },
    path: shell?.path ?? [],
  };
}
