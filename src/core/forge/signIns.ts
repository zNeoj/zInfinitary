import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  type ForgeKind,
  hostOfAddress,
  isPublicForgeHost,
  type KnownForgeHost,
  kindByName,
} from "@shared/forge";
import {
  type CommitIdentity,
  commitIdentitySchema,
  type ForgeBrowserSignIn,
  type ForgeCliSignInResult,
  type ForgeKeySignIn,
  type ForgeKeySignInResult,
  type ForgeServerView,
  type ForgeSignInFlow,
  type ForgeSignInState,
  type ForgeStartProblem,
  type ForgesView,
  forgeAccountKey,
  isForgeHostName,
} from "@shared/forges";
import {
  GITHUB_CLI_KEPT_MS,
  type GitHubCli,
  type GitHubCliToken,
  isGitHubCliPath,
} from "./githubCli";

/**
 * The app's own sign-ins where projects live (git integration PR 1.2,
 * `docs/forge.md`): a sibling of the account vault, never a row in the
 * provider catalog and never visible to routing. One or more accounts per
 * host, the first of them in the host's own file, which every earlier
 * version and every other computer reads:
 *
 *   userData/forges/<host>/            0700
 *       sign-in.json                   0600 { token, scopes, login, createdAt,
 *                                             refreshToken?, expiresAt?, refreshExpiresAt?,
 *                                             kind?, gitUser?, way?, program?,
 *                                             generation?, attributionGeneration? }
 *       commit-identity.json          0600 optional { generation, identity }
 *       default-account               0600 optional { login } - the account the app
 *                                             uses when it is asked for none, when
 *                                             that is not sign-in.json's
 *       accounts/<login>/             0700 one per further account, its login in lower case
 *           sign-in.json              0600 the same record
 *           commit-identity.json      0600 optional
 *   userData/forges/health.log         0600 one dated line per change of health
 *
 * Two readers only: this file (for the forge's requests and the health
 * read) and the app's own git helper (`resources/git-askpass`), which git
 * runs when a project's host asks who is pushing. The sign-in never rides
 * an environment variable, an argument, a log line, a timeline event or a
 * card. Signing out deletes that account: the host's directory once no
 * account is left. GitHub offers an OAuth App with no secret no way to
 * revoke a sign-in from the app, so the person revokes it on GitHub's own
 * page if they want it gone there too.
 *
 * The host's own `sign-in.json` is the default account whatever its login:
 * a person with one account reads exactly what they read before, in the
 * same file, without a `default-account` file. Further accounts live in a
 * folder of their own, and making one the default only names it - no file
 * moves, so `sign-in.json` stays the file the helper and older builds read.
 *
 * Health follows the five-rule contract (`src/core/accounts/credentialHealth.ts`)
 * on the supervisor's tick: the host's answer to "who is this" is `ok`; its
 * refusal is `needs_reauth` only on proof - a sign-in with nothing to renew
 * it, a refused renewal, or a refusal that survived a real renewal; an
 * unreachable or rate-limited host is `unavailable` and retried; a store
 * the app cannot read is `unknown`.
 *
 * A short-lived sign-in (GitHub gives every OAuth App registered since
 * 2026-08-14 eight-hour sign-ins by default, `providers/github/oauth.ts`)
 * keeps its refresh token and renews itself: ahead of its end on the tick
 * and before a forge request, and once when the host refuses it. A refresh
 * token works once, so renewals run one at a time per host. The owner's
 * first sign-in died eight hours in because the app kept only the access
 * token (`docs/forge.md`).
 * Nothing here is ever required: with no sign-in there is nothing to check
 * and nothing to say.
 *
 * A key host - GitHub Enterprise, gitlab.com or a self-hosted GitLab
 * (`docs/forge.md`, "Hosts on your own server"), or bitbucket.org with an
 * Atlassian API token ("Bitbucket sign-in and projects") -
 * keeps its sign-in in the same file under its own name, with the kind of
 * host it is and the user name git gives it, read by the same two readers.
 * Without an application registered there, the person makes a key on the
 * host's own page and Settings hands it here
 * once (`signInWithKey`): the host is asked who the key is before it is
 * kept, and that same read is its health. The hosts this service knows
 * (`knownHosts`) are the public key hosts, the ones with a sign-in on file,
 * and the ones the
 * person's projects live on (`projectHosts`), each with its kind; a kind
 * of server plugs in as one more `ForgeServer`. GitLab also offers browser
 * sign-in with a public Application ID registered on that host, kept with
 * the sign-in so the same renewal owner can refresh it after a restart.
 *
 * A GitHub host may instead sign in through GitHub CLI (`docs/forge.md`,
 * "GitHub CLI's sign-in"), for a person whose organization blocks
 * third-party OAuth apps such as the app's: the file then names the way
 * (`cli`) and the program's path and holds no token. `token` asks that
 * program at the moment a sign-in is needed, keeps its answer a minute and
 * drops it on a refusal; the git helper asks it the same way. GitHub CLI
 * refreshes its own token, so nothing here renews it, and only the person
 * signs GitHub CLI in again. Everything above `token` stays as it is.
 *
 * Every change of health, every completed sign-in and every sign-out is one
 * dated line in `health.log` (and the console): the states and what the
 * host answered - its HTTP status, or why it could not be asked - and never
 * the sign-in. So are the app's start and quit, once anyone has signed in
 * here: whether a sign-in is on file and since when. A packaged app's
 * console reaches no file, and a clean 401 once left no trace of when the
 * host began refusing (the owner's first sign-in, revoked on GitHub while
 * the app was closed; `docs/forge.md`).
 */

export type ForgeSignInRecord = {
  generation?: string;
  attributionGeneration?: string;
  token: string;
  scopes: string[];
  login: string | null;
  /** The host's numeric id for this account, where it gives one (GitHub's private commit email). */
  userId?: number;
  createdAt: number;
  /** A short-lived sign-in's renewal: the refresh token, and when each runs out. */
  refreshToken?: string;
  expiresAt?: number;
  refreshExpiresAt?: number;
  /** A host on the person's own server: the kind of host it is ("github"). */
  kind?: ForgeKind;
  /** The user name git gives the host; the git helper says `x-access-token` without one. */
  gitUser?: string;
  /** Public application identifier for renewing a browser sign-in on this host. */
  applicationId?: string;
  /** The sign-in is GitHub CLI's: `token` is empty and never on disk, `program` is asked for it. */
  way?: "cli";
  /** GitHub CLI's path on this computer, which the git helper runs too. */
  program?: string;
};

export const SIGN_IN_FILE = "sign-in.json";
export const ACCOUNTS_DIR = "accounts";
export const DEFAULT_ACCOUNT_FILE = "default-account";
export const HEALTH_LOG = "health.log";
export const HEALTH_LOG_MAX_BYTES = 64 * 1024;
/** A short-lived sign-in renews this long before it runs out: ten of the tick's minutes. */
export const RENEW_LEAD_MS = 10 * 60_000;

function attributionGeneration(record: ForgeSignInRecord): string {
  return record.attributionGeneration ?? generation(record);
}

function generation(record: ForgeSignInRecord): string {
  return record.generation ?? `legacy:${record.createdAt}`;
}

export function commitIdentityRevision(record: ForgeSignInRecord): string {
  return createHash("sha256")
    .update(JSON.stringify([generation(record), record.login]))
    .digest("hex");
}

/** A host’s private directory owns its accounts: each one’s sign-in and optional attribution. */
export class ForgeSignInStore {
  constructor(readonly root: string) {}

  dirFor(host: string): string {
    if (!isForgeHostName(host)) throw new Error(`not a host name: ${host}`);
    return join(this.root, host);
  }

  /** One further account's folder, named by its login in lower case. */
  accountDir(host: string, login: string): string {
    return join(this.dirFor(host), ACCOUNTS_DIR, accountFolder(login));
  }

  /** The host's own sign-in file: the first account's, and the default while none is named. */
  private ownDir(host: string): string {
    return this.dirFor(host);
  }

  /**
   * The account `default-account` names, when its folder holds a file; null
   * for the host's own file. A name whose account has gone is no default.
   */
  namedDefault(host: string): string | null {
    try {
      const saved = JSON.parse(
        readFileSync(join(this.dirFor(host), DEFAULT_ACCOUNT_FILE), "utf8"),
      ) as { login?: unknown };
      const login = typeof saved.login === "string" ? saved.login.toLowerCase() : "";
      if (!isAccountFolder(login)) return null;
      return filePresent(join(this.accountDir(host, login), SIGN_IN_FILE)) ? login : null;
    } catch {
      return null;
    }
  }

  /** The logins with a folder under `accounts/`, lower case and sorted, without reading a file. */
  accountLogins(host: string): string[] {
    try {
      return readdirSync(join(this.dirFor(host), ACCOUNTS_DIR), { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && isAccountFolder(entry.name))
        .map((entry) => entry.name)
        .sort();
    } catch {
      return [];
    }
  }

  /**
   * Where one login's sign-in lives: its folder, the folder whose record the
   * host now answers with that login (a renamed account), or the host's own
   * file when that login is the account there. A host with no sign-in at all
   * puts the first login in the host's own file, so one account reads as
   * before.
   */
  loginDir(host: string, login: string): string {
    const found = this.folderForLogin(host, login.trim().toLowerCase());
    if (found) return found;
    if (this.readAt(this.ownDir(host)) === undefined && this.accountLogins(host).length === 0)
      return this.ownDir(host);
    return this.accountDir(host, login);
  }

  /** The folder holding one login's sign-in: its own name, or the login its record now answers with. */
  private folderForLogin(host: string, login: string): string | undefined {
    const own = this.readAt(this.ownDir(host));
    if (own && own !== "unreadable" && own.login?.toLowerCase() === login) return this.ownDir(host);
    for (const folder of this.accountLogins(host)) {
      const dir = this.accountDir(host, folder);
      if (folder === login) return dir;
      const record = this.readAt(dir);
      if (record && record !== "unreadable" && record.login?.toLowerCase() === login) return dir;
    }
    return undefined;
  }

  /** The folder the default account's files live in; `login` names another account's. */
  placeOf(host: string, login?: string | null): string {
    if (login) return this.loginDir(host, login);
    const named = this.namedDefault(host);
    if (named) return this.accountDir(host, named);
    const own = this.readAt(this.ownDir(host));
    if (own !== undefined || this.accountLogins(host).length === 0) return this.ownDir(host);
    // The default's own file went while other accounts stayed: the first of
    // them is the default, by the same rule `namedDefault` checks nothing for.
    return this.accountDir(host, this.accountLogins(host)[0] as string);
  }

  /** Whether an account is the default one; no login asks about the default itself. */
  isDefault(host: string, login?: string | null): boolean {
    if (!login) return true;
    const place = this.placeOf(host);
    return this.loginDir(host, login) === place;
  }

  /** The hosts with a directory, whatever state their file is in. */
  hosts(): string[] {
    if (!existsSync(this.root)) return [];
    return readdirSync(this.root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && isForgeHostName(entry.name))
      .map((entry) => entry.name)
      .sort();
  }

  /**
   * The sign-in, nothing when there is none, `unreadable` when the file is
   * there but broken. No login reads the default account's.
   */
  read(host: string, login?: string | null): ForgeSignInRecord | "unreadable" | undefined {
    return this.readAt(this.placeOf(host, login));
  }

  private readAt(dir: string): ForgeSignInRecord | "unreadable" | undefined {
    const file = join(dir, SIGN_IN_FILE);
    if (!existsSync(file)) return undefined;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<ForgeSignInRecord>;
      const cli =
        parsed.way === "cli" &&
        typeof parsed.program === "string" &&
        isGitHubCliPath(parsed.program);
      if (cli) {
        if (parsed.token !== undefined) return "unreadable";
      } else if (typeof parsed.token !== "string" || !parsed.token) return "unreadable";
      return {
        ...(typeof parsed.generation === "string" ? { generation: parsed.generation } : {}),
        ...(typeof parsed.attributionGeneration === "string"
          ? { attributionGeneration: parsed.attributionGeneration }
          : {}),
        token: cli ? "" : (parsed.token as string),
        scopes: Array.isArray(parsed.scopes)
          ? parsed.scopes.filter((s) => typeof s === "string")
          : [],
        login: typeof parsed.login === "string" ? parsed.login : null,
        ...(typeof parsed.userId === "number" ? { userId: parsed.userId } : {}),
        createdAt: typeof parsed.createdAt === "number" ? parsed.createdAt : 0,
        ...(typeof parsed.refreshToken === "string" && parsed.refreshToken
          ? { refreshToken: parsed.refreshToken }
          : {}),
        ...(typeof parsed.expiresAt === "number" ? { expiresAt: parsed.expiresAt } : {}),
        ...(typeof parsed.refreshExpiresAt === "number"
          ? { refreshExpiresAt: parsed.refreshExpiresAt }
          : {}),
        ...(typeof parsed.kind === "string" && parsed.kind ? { kind: parsed.kind } : {}),
        ...(typeof parsed.applicationId === "string" && parsed.applicationId
          ? { applicationId: parsed.applicationId }
          : {}),
        ...(typeof parsed.gitUser === "string" && parsed.gitUser
          ? { gitUser: parsed.gitUser }
          : {}),
        ...(cli ? { way: "cli" as const, program: parsed.program } : {}),
      };
    } catch {
      return "unreadable";
    }
  }

  commitIdentity(
    host: string,
    login?: string | null,
    current?: ForgeSignInRecord,
  ): CommitIdentity | null {
    const dir = this.placeOf(host, login);
    try {
      const saved = JSON.parse(readFileSync(join(dir, "commit-identity.json"), "utf8"));
      const record = current ?? this.readAt(dir);
      if (!record || record === "unreadable" || typeof saved.generation !== "string")
        throw new Error();
      if (attributionGeneration(record) !== saved.generation) return null;
      return commitIdentitySchema.parse(saved.identity);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new Error(`Cannot read the commit identity for ${host}.`);
    }
  }

  setCommitIdentity(
    host: string,
    identity: CommitIdentity | null,
    expected: string,
    login?: string | null,
  ): void {
    const dir = this.placeOf(host, login);
    const record = this.readAt(dir);
    if (!record || record === "unreadable" || commitIdentityRevision(record) !== expected)
      throw new Error(
        `The connection to ${host} changed. Open its current settings before saving.`,
      );
    const file = join(dir, "commit-identity.json");
    if (identity === null) rmSync(file, { force: true });
    else {
      const value = {
        generation: attributionGeneration(record),
        identity: commitIdentitySchema.parse(identity),
      };
      const temp = `${file}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
      renameSync(temp, file);
    }
  }

  /**
   * Keep a sign-in the host confirmed: the same login renews its own file, so
   * its identity stays; another login joins beside the accounts already here.
   */
  replace(host: string, record: ForgeSignInRecord): void {
    const dir = record.login ? this.loginDir(host, record.login) : this.placeOf(host);
    const previous = this.readAt(dir);
    const sameAccount =
      previous && previous !== "unreadable" && record.login && previous.login === record.login;
    // A new sign-in invalidates outstanding editor and health reads, even when
    // its verified account still owns the identity. Both changes publish atomically.
    const { attributionGeneration: _oldOwner, ...fresh } = record;
    this.writeAt(dir, {
      ...fresh,
      generation: randomUUID(),
      ...(sameAccount ? { attributionGeneration: attributionGeneration(previous) } : {}),
    });
  }

  /** Name the account the app uses when it is asked for none; null names the host's own file. */
  setDefault(host: string, login: string | null): void {
    const file = join(this.dirFor(host), DEFAULT_ACCOUNT_FILE);
    if (login === null) {
      rmSync(file, { force: true });
      return;
    }
    const lower = accountFolder(login);
    if (this.read(host, lower) === undefined)
      throw new Error(`No ${lower} account is signed in on ${host}.`);
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ login: lower })}\n`, { mode: 0o600 });
    renameSync(temp, file);
  }

  /**
   * Every account on a host, the default first: its login (null where the
   * file is unreadable or the host never answered) and whether it is the one
   * the app uses when asked for none. A host with one account has one row.
   */
  accounts(host: string): { login: string | null; default: boolean }[] {
    const named = this.namedDefault(host);
    const defaultDir = this.placeOf(host);
    const own = this.ownDir(host);
    const out: { login: string | null; default: boolean; dir: string }[] = [];
    const push = (dir: string, fallback: string | null, isDefault: boolean) => {
      if (out.some((entry) => entry.dir === dir)) return;
      const record = this.readAt(dir);
      if (record === undefined) return;
      out.push({
        login:
          record === "unreadable" ? (isDefault ? named : fallback) : (record.login ?? fallback),
        default: isDefault,
        dir,
      });
    };
    push(defaultDir, named, true);
    if (own !== defaultDir) push(own, null, false);
    for (const folder of this.accountLogins(host)) {
      const dir = this.accountDir(host, folder);
      push(dir, folder, false);
    }
    return out.map(({ login, default: isDefault }) => ({ login, default: isDefault }));
  }

  /** Whether a sign-in file is here for an account, readable or not, without reading what it holds. */
  present(host: string, login?: string | null): boolean {
    if (login) return filePresent(join(this.loginDir(host, login), SIGN_IN_FILE));
    if (filePresent(join(this.ownDir(host), SIGN_IN_FILE))) return true;
    return this.accountLogins(host).some((entry) =>
      filePresent(join(this.accountDir(host, entry), SIGN_IN_FILE)),
    );
  }

  /**
   * The hosts with a sign-in file here, readable or not, without reading any
   * file: null where the folder cannot be listed, so an unreadable store is
   * never read as none.
   */
  presentHosts(): string[] | null {
    try {
      if (statSync(this.root, { throwIfNoEntry: false }) === undefined) return [];
      return readdirSync(this.root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && isForgeHostName(entry.name))
        .map((entry) => entry.name)
        .filter((host) => this.present(host));
    } catch {
      return null;
    }
  }

  /** Write one account's file, whole, never readable by anyone else even mid-write. */
  write(host: string, record: ForgeSignInRecord, login?: string | null): void {
    this.writeAt(this.placeOf(host, login), record);
  }

  private writeAt(dir: string, record: ForgeSignInRecord): void {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, SIGN_IN_FILE);
    const temp = `${file}.${process.pid}.tmp`;
    // GitHub CLI's sign-in is asked for each time: its token is never written.
    const { token, ...rest } = record;
    const kept = record.way === "cli" ? rest : record;
    // One line: the git helper reads the token field with a line tool.
    writeFileSync(temp, `${JSON.stringify(kept)}\n`, { mode: 0o600 });
    renameSync(temp, file);
  }

  /**
   * Forget one account, the default when none is named: its folder, and the
   * host's whole directory once no account is left. Another account on the
   * same host is never touched, and a named default that goes hands the
   * default back to the host's own file or the first account left.
   */
  remove(host: string, login?: string | null): void {
    const dir = this.placeOf(host, login);
    const named = this.namedDefault(host);
    if (dir === this.ownDir(host)) {
      // The host's own file keeps its folder: the other accounts live beside it.
      rmSync(join(dir, SIGN_IN_FILE), { force: true });
      rmSync(join(dir, "commit-identity.json"), { force: true });
    } else {
      rmSync(dir, { recursive: true, force: true });
    }
    if (named && this.accountDir(host, named) === dir)
      rmSync(join(this.dirFor(host), DEFAULT_ACCOUNT_FILE), { force: true });
    // No account left on the host: its directory goes, as signing out always did.
    if (this.readAt(this.ownDir(host)) === undefined && this.accountLogins(host).length === 0)
      rmSync(this.dirFor(host), { recursive: true, force: true });
  }

  /**
   * One line of the health log, at the store's root beside every host's
   * directory - never inside one, so signing out keeps the history. Past
   * its size the log keeps its newest half, whole lines only.
   */
  appendHealth(line: string): void {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const file = join(this.root, HEALTH_LOG);
    appendFileSync(file, `${line}\n`, { mode: 0o600 });
    if (statSync(file).size <= HEALTH_LOG_MAX_BYTES) return;
    const text = readFileSync(file);
    const tail = text.subarray(text.length - HEALTH_LOG_MAX_BYTES / 2);
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, tail.subarray(tail.indexOf(10) + 1), { mode: 0o600 });
    renameSync(temp, file);
  }
}

/** What a host answers when asked who a sign-in is; `status` is its HTTP status, where it answered. */
export type ForgeWhoAmI =
  | {
      state: "ok";
      login: string;
      /** The host's numeric id for the account, where its answer carries one. */
      userId?: number;
      status?: number;
      scopes?: string[];
      /** The user name git gives this sign-in, where the host names one per person (Bitbucket Data Center). */
      gitUser?: string;
    }
  | { state: "rejected"; status?: number }
  | { state: "unavailable"; reason: string; status?: number };

export type ForgeDeviceCode = {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresInS: number;
  intervalS: number;
};

/** A sign-in as the host hands it over; a short-lived one carries its lifetime and refresh token. */
export type ForgeIssued = {
  token: string;
  scopes: string[];
  refreshToken?: string;
  expiresInS?: number;
  refreshExpiresInS?: number;
};

export type ForgeDeviceResult =
  | ({ outcome: "signed-in" } & ForgeIssued)
  | { outcome: "expired" }
  | { outcome: "denied" }
  | { outcome: "cancelled" };

/**
 * One host's sign-in, as this service asks it (`providers/github/oauth.ts`):
 * a code the person enters on the host's page (`start`, `wait`), or, for a
 * host on the person's own server, a key the person makes there (`server`).
 */
export type ForgeSignInProvider = {
  host: string;
  name: string;
  /** A host on the person's own server: its kind and offered methods. */
  server?: ForgeServerView;
  applicationId?: string;
  start?: (signal?: AbortSignal) => Promise<ForgeDeviceCode>;
  wait?: (code: ForgeDeviceCode, signal: AbortSignal) => Promise<ForgeDeviceResult>;
  whoAmI: (token: string) => Promise<ForgeWhoAmI>;
  /** Renew a short-lived sign-in with its refresh token; a host without them has none. */
  renew?: (refreshToken: string) => Promise<ForgeRenewal>;
};

/**
 * A browser sign-in the host would not start, with the reason its answer
 * gave. The message names the status and OAuth error code only, never the
 * Application ID or the host's own text.
 */
export class ForgeStartError extends Error {
  constructor(
    readonly problem: ForgeStartProblem,
    detail: string,
  ) {
    super(`${problem}: ${detail}`);
    this.name = "ForgeStartError";
  }
}

/** The host's answer to a renewal: a new pair, a refusal (the proof), or no answer. */
export type ForgeRenewal =
  | ({ outcome: "renewed" } & ForgeIssued)
  | { outcome: "refused"; reason: string }
  | { outcome: "unavailable"; reason: string };

/** What a renewal came to here; `superseded` is a sign-out or a new sign-in while the host answered. */
type Renewal =
  | { outcome: "renewed" }
  | { outcome: "superseded" }
  | { outcome: "refused"; reason: string }
  | { outcome: "unavailable"; reason: string };

/** A change of one account's health, for the account's card and feed line. */
export type ForgeHealthChange = {
  host: string;
  /** The account whose health changed; null for the default account of that host. */
  login: string | null;
  name: string;
  from: ForgeSignInState | "none";
  to: ForgeSignInState | "none";
};

type Health = { state: ForgeSignInState; login: string | null };

/**
 * How one sign-in that showed its code ended, for whoever started it: a
 * computer that runs work telling its home (`src/core/helper/forges.ts`).
 * `denied` is the person saying no on the host's page; `cancelled` is a
 * Cancel, a sign-out, or a newer sign-in taking the screen.
 */
export type ForgeSignInEnding = "signed-in" | "expired" | "denied" | "cancelled" | "failed";

type Flight = {
  flow: ForgeSignInFlow;
  abort: AbortController;
  onEnd?: ((ending: ForgeSignInEnding) => void) | undefined;
};

/**
 * A kind of host the person runs on their own server, which signs in with
 * a key made there (`providers/github/oauth.ts` `createGitHubServer`): what
 * it is called, the user name git gives it, and one host's sign-in.
 */
export type ForgeServer = ForgeServerView & {
  kind: ForgeKind;
  gitUser: string;
  /** Public hosts of this kind that also sign in with a key, rather than a device code. */
  hosts?: readonly string[];
  /** The keys this kind issues, when they hold more than `KEY` allows (an Atlassian token's `=`). */
  keyPattern?: RegExp;
  signIn: (host: string, applicationId?: string) => ForgeSignInProvider;
};

export type ForgeSignInsOptions = {
  store: ForgeSignInStore;
  /** The hosts that offer a sign-in whatever the person has: github.com's code. */
  providers: ForgeSignInProvider[];
  /** The kinds of server a host can be added as by its address and a key: GitHub Enterprise. */
  servers?: ForgeServer[];
  /** The hosts on the person's own server their projects live on, with each one's kind. */
  projectHosts?: () => readonly KnownForgeHost[];
  /** A key sign-in was kept: that host's projects are its kind's projects now. */
  onSignedIn?: (known: KnownForgeHost) => void;
  /** How many of the person's projects live on a host, for the row's words. */
  /** How many projects go through one account of a host, the default's when no login is named. */
  projectsOn: (host: string, login?: string | null) => number;
  /** The whole view, after every change. */
  push: (view: ForgesView) => void;
  onHealthChange?: (change: ForgeHealthChange) => void;
  /**
   * A sign-in that was already ok has a new token - renewed by itself, or
   * replaced by the person's new sign-in - so work a refusal held for it
   * can go again; health stays ok, so no health change says so.
   */
  onRenewed?: (host: string, login: string | null) => void;
  /** The person's own GitHub CLI, which a GitHub host may sign in through. */
  cli?: GitHubCli;
  log?: (message: string) => void;
  now?: () => number;
};

export class ForgeSignIns {
  private readonly health = new Map<string, Health>();
  private flight: Flight | undefined;
  private starting: { host: string; abort: AbortController } | undefined;
  private ended: ForgesView["ended"] = null;
  private readonly checking = new Map<string, Promise<void>>();
  private readonly renewing = new Map<string, Promise<Renewal>>();
  private readonly onServers = new Map<string, ForgeSignInProvider>();
  /** GitHub CLI's last answer per host, kept a minute; one ask at a time per host. */
  private readonly cliTokens = new Map<string, { token: string; at: number }>();
  private readonly cliAsking = new Map<string, Promise<GitHubCliToken>>();

  constructor(private readonly options: ForgeSignInsOptions) {
    for (const { host, login } of options.store
      .hosts()
      .flatMap((host) =>
        options.store.accounts(host).map((account) => ({ host, login: account.login })),
      )) {
      const record = options.store.read(host, login);
      this.health.set(this.keyOf(host, login), {
        state: "unknown",
        login: record && record !== "unreadable" ? record.login : null,
      });
    }
    // The view's GitHub CLI line follows a program installed or removed while the app runs.
    options.cli?.onFound?.(() => this.pushView());
  }

  /**
   * The name one account is known by: its own login with its host, and the
   * host alone for an account the host has not named yet. Health and the
   * health log follow the account, so making another one the default moves
   * neither.
   */
  private keyOf(host: string, login?: string | null): string {
    if (login) return forgeAccountKey(host, login);
    const record = this.options.store.read(host);
    const resolved = record && record !== "unreadable" ? record.login : null;
    return resolved ? forgeAccountKey(host, resolved) : host;
  }

  commitIdentity(host: string, login?: string | null): CommitIdentity | null {
    return this.options.store.commitIdentity(host, login);
  }

  setCommitIdentity(
    host: string,
    identity: CommitIdentity | null,
    expected: string,
    login?: string | null,
  ): void {
    const kind = kindByName(host) ?? this.knownHosts().find((item) => item.host === host)?.kind;
    if ((kind !== "github" && kind !== "gitlab") || !this.isSignedIn(host, login))
      throw new Error(`No GitHub or GitLab connection for ${host}.`);
    this.options.store.setCommitIdentity(host, identity, expected, login);
    this.pushView();
  }

  /**
   * Make one account the one the app uses when a request names none. Only
   * the name changes: every file stays where it is, so the host's own
   * `sign-in.json` keeps serving earlier builds and the git helper.
   */
  setDefaultAccount(host: string, login: string): void {
    this.options.store.setDefault(host, login);
    this.pushView();
  }

  private identityView(host: string, record: ForgeSignInRecord, login: string | null) {
    try {
      return this.options.store.commitIdentity(host, login, record);
    } catch {
      return "unreadable" as const;
    }
  }

  view(): ForgesView {
    const signIns = this.signedInAccounts().map(({ host, login, default: isDefault }) => {
      const record = this.options.store.read(host, login);
      const health = this.health.get(this.keyOf(host, login));
      return {
        host,
        account: login ? login.toLowerCase() : null,
        default: isDefault,
        name: this.provider(host)?.name ?? host,
        login: health?.login ?? (record && record !== "unreadable" ? record.login : null),
        state: record === "unreadable" ? ("unknown" as const) : (health?.state ?? "unknown"),
        ...(record &&
        record !== "unreadable" &&
        ["github", "gitlab"].includes(record.kind ?? kindByName(host) ?? "github")
          ? {
              commitIdentity: this.identityView(host, record, login),
              identityRevision: commitIdentityRevision(record),
              // A GitHub account with no identity saved yet carries its private
              // address and its login, which the row offers with one Save.
              ...(record.login &&
              record.userId !== undefined &&
              this.identityView(host, record, login) === null &&
              (record.kind ?? kindByName(host) ?? "github") === "github"
                ? {
                    suggestedIdentity: {
                      name: record.login,
                      email: `${record.userId}+${record.login}@users.noreply.github.com`,
                    },
                  }
                : {}),
            }
          : {}),
        // A project follows its own account; one from before accounts counts for the default.
        projects: this.options.projectsOn(host, login),
        since: record && record !== "unreadable" ? record.createdAt : 0,
        ...(record && record !== "unreadable" && record.applicationId
          ? { applicationId: record.applicationId }
          : {}),
        ...serverOf(this.provider(host)),
        ...(record && record !== "unreadable" && record.way ? { way: record.way } : {}),
      };
    });
    return {
      signIns,
      hosts: [
        ...this.options.providers.map((provider) => ({
          host: provider.host,
          name: provider.name,
        })),
        ...this.knownHosts().flatMap(({ host }) => {
          const provider = this.provider(host);
          return provider ? [{ host, name: provider.name, ...serverOf(provider) }] : [];
        }),
      ],
      servers: (this.options.servers ?? []).map(({ kind, name, browser }) => ({
        kind,
        name,
        ...(browser ? { browser } : {}),
      })),
      flow: this.flight?.flow ?? null,
      ended: this.ended,
      ...(this.options.cli?.find() ? { githubCli: true } : {}),
    };
  }

  nameOf(host: string): string | undefined {
    return this.provider(host)?.name;
  }

  /**
   * The hosts on the person's own server this service knows, each with its
   * kind: every one with a key sign-in on file, and every one the person's
   * projects live on. A project's address on one of them is that kind's
   * project (`forgeOf`'s `known`), and a kind of server the app does not
   * offer here is not known.
   */
  knownHosts(): KnownForgeHost[] {
    return forgeKnownHosts(this.options);
  }

  /**
   * The hosts git answers with the app's sign-in alone, every other
   * helper set aside (`hostEnv`): each host that offers the code, whatever
   * the person has, and each host on the person's own server with a sign-in
   * on file. One the app holds no sign-in for keeps the person's own
   * helpers, as it did before the app knew it.
   */
  gitHosts(): string[] {
    return forgeGitHosts(this.options, { servers: true });
  }

  /** Whether an account has a sign-in on file (whatever its health); no login asks the default's. */
  isSignedIn(host: string, login?: string | null): boolean {
    const record = this.options.store.read(host, login);
    return record !== undefined && record !== "unreadable";
  }

  /** Whether a sign-in file is here, readable or not, without reading its token. */
  present(host: string, login?: string | null): boolean {
    return this.options.store.present(host, login);
  }

  /** The hosts with a sign-in file here, without reading one; null where that cannot be told. */
  presentHosts(): string[] | null {
    return this.options.store.presentHosts();
  }

  /**
   * Who the host last said the account is, or who the file says it is until
   * the host answers once, so a row and its integration name the same login.
   */
  loginOf(host: string, login?: string | null): string | null {
    const health = this.health.get(this.keyOf(host, login));
    if (health?.login) return health.login;
    const record = this.options.store.read(host, login);
    return record && record !== "unreadable" ? record.login : null;
  }

  stateOf(host: string, login?: string | null): ForgeSignInState | undefined {
    return this.health.get(this.keyOf(host, login))?.state;
  }

  /**
   * The app's sign-in for a host as one typed fact (git integration PR
   * 1.3, the Firstmate's context): undefined where the host offers no
   * sign-in here, null where it offers one and none is on file, else who
   * the host last said the person is and the sign-in's health. An
   * unreadable file is a sign-in in `unknown` health, never absent.
   */
  signInOn(
    host: string,
  ): { name: string; login: string | null; state: ForgeSignInState } | null | undefined {
    const name = this.nameOf(host);
    if (!name) return undefined;
    const record = this.options.store.read(host);
    if (record === undefined) return null;
    const health = this.health.get(this.keyOf(host));
    return {
      name,
      login: health?.login ?? (record === "unreadable" ? null : record.login),
      state: record === "unreadable" ? "unknown" : (health?.state ?? "unknown"),
    };
  }

  /**
   * The sign-in a forge sends with a request: the account's, or the default's
   * when none is named. Read at call time, never kept in memory; a
   * short-lived one about to run out is renewed first.
   */
  async token(host: string, login?: string | null): Promise<string | undefined> {
    const record = this.usable(host, login);
    if (record?.way === "cli") {
      const asked = await this.askCli(host, login, record, false);
      return "token" in asked ? asked.token : undefined;
    }
    if (!record || !this.expiring(record)) return record?.token;
    await this.renew(host, login, record);
    return this.usable(host, login)?.token;
  }

  /**
   * Start the device flow for a host: a code to enter on the host's page.
   * A flow already in flight is ended first, so there is only ever one
   * code on screen. Resolves once the code is known; the person's answer
   * arrives later as a push, and once to `onEnd` when it is given. A flow
   * that could not start throws and calls nothing.
   */
  async signIn(
    host: string,
    options: { onEnd?: (ending: ForgeSignInEnding) => void } = {},
  ): Promise<ForgeSignInFlow> {
    const provider = this.provider(host);
    if (!provider) throw new Error(`${host} offers no sign-in`);
    const { start, wait } = provider;
    if (!start || !wait) throw new Error(`${host} signs in with a key made there, not a code`);
    this.cancel();
    this.ended = null;
    const abort = new AbortController();
    const starting = { host, abort };
    this.starting = starting;
    let code: ForgeDeviceCode;
    try {
      code = await start(abort.signal);
    } catch (caught) {
      if (this.starting !== starting) throw new Error("Sign-in cancelled");
      this.starting = undefined;
      this.ended = {
        host,
        end: "failed",
        ...(caught instanceof ForgeStartError ? { problem: caught.problem } : {}),
      };
      this.log(`sign-in to ${host} could not start: ${messageOf(caught)}`);
      this.pushView();
      throw caught;
    }
    if (this.starting !== starting) throw new Error("Sign-in cancelled");
    this.starting = undefined;
    const flow: ForgeSignInFlow = {
      host,
      userCode: code.userCode,
      verificationUri: code.verificationUri,
      expiresAt: this.now() + code.expiresInS * 1000,
    };
    const flight: Flight = { flow, abort, onEnd: options.onEnd };
    this.flight = flight;
    this.pushView();
    void this.finish(provider, wait, code, flight);
    return flow;
  }

  /** Start the existing code flow using a public application registered on this host. */
  async signInWithBrowser(
    input: ForgeBrowserSignIn,
    options: { onEnd?: (ending: ForgeSignInEnding) => void } = {},
  ): Promise<ForgeSignInFlow> {
    const host = hostOfAddress(input.address);
    const server = this.serverFor(input.kind);
    if (
      !host ||
      !isForgeHostName(host) ||
      !server?.browser ||
      this.options.providers.some((provider) => provider.host === host) ||
      (isPublicForgeHost(host) && !server.hosts?.includes(host)) ||
      (kindByName(host) !== undefined && kindByName(host) !== server.kind) ||
      !/^[A-Za-z0-9_-]{20,256}$/.test(input.applicationId.trim())
    )
      throw new Error("Check the server address and Application ID");
    this.onServers.set(host, server.signIn(host, input.applicationId.trim()));
    return this.signIn(host, options);
  }

  /**
   * Sign in to a host on the person's own server with a key they made
   * there; `kind` is the kind of server they chose. The address may be the
   * host's name, a page on it, or a project's address there. The host is
   * asked who the key is first, and only a key it answers for is kept:
   * refused, unreachable, or an address that does not answer as that kind
   * of server does, the answer says which and nothing is written. The key
   * is never logged, and never handed back.
   */
  async signInWithKey(input: ForgeKeySignIn): Promise<ForgeKeySignInResult> {
    const host = hostOfAddress(input.address);
    if (!host || !isForgeHostName(host)) return { ok: false, problem: "address", host: null };
    if (this.options.providers.some((provider) => provider.host === host)) {
      return { ok: false, problem: "public-host", host };
    }
    const server = this.serverFor(input.kind);
    const named = kindByName(host);
    if (
      !server ||
      (isPublicForgeHost(host) && !server.hosts?.includes(host)) ||
      (named !== undefined && named !== server.kind)
    ) {
      return { ok: false, problem: "not-server", host };
    }
    const key = input.key.trim();
    if (!(server.keyPattern ?? KEY).test(key)) return { ok: false, problem: "key", host };
    const provider = server.signIn(host);
    const reading = await whoAmI(provider, key);
    if (reading.state !== "ok") {
      const status = reading.status;
      const problem =
        reading.state === "rejected" || status === 403
          ? "refused"
          : status === undefined || status >= 500
            ? "unreachable"
            : "not-server";
      this.log(`sign-in to ${host} with a key was not kept: ${answerOf(reading)}`);
      return { ok: false, problem, host };
    }
    this.onServers.set(host, provider);
    if (this.flight?.flow.host === host || this.starting?.host === host) this.cancel();
    const account = this.keyOf(host, reading.login);
    const before = this.health.get(account)?.state ?? "none";
    this.options.store.replace(host, {
      token: key,
      scopes: reading.scopes ?? [],
      login: reading.login,
      ...(reading.userId !== undefined ? { userId: reading.userId } : {}),
      createdAt: this.now(),
      kind: server.kind,
      gitUser: reading.gitUser ?? server.gitUser,
    });
    this.health.set(account, { state: "ok", login: reading.login });
    if (this.ended?.host === host) this.ended = null;
    this.record(account, before, "ok", `signed in with a key, ${answerOf(reading)}`);
    this.signedIn(host, reading.login, before, "ok");
    this.options.onSignedIn?.({ host, kind: server.kind });
    this.pushView();
    return { ok: true, host };
  }

  /**
   * Sign in to a GitHub host through GitHub CLI's own sign-in: github.com,
   * or a GitHub Enterprise host by its address. GitHub CLI is asked for its
   * token and the host who that is, and only a sign-in the host answers for
   * is kept - as the way and the program's path, never the token. The app
   * never runs GitHub CLI's own sign-in.
   */
  async signInWithCli(address: string): Promise<ForgeCliSignInResult> {
    const host = hostOfAddress(address);
    if (!host || !isForgeHostName(host)) return { ok: false, problem: "not-github", host: null };
    const offered = this.options.providers.find((provider) => provider.host === host);
    const server = this.serverFor("github");
    const named = kindByName(host);
    const known = this.knownHosts().find((entry) => entry.host === host)?.kind;
    let provider: ForgeSignInProvider | undefined;
    if (offered) {
      if ((named ?? "github") === "github") provider = offered;
    } else if (
      server &&
      !(isPublicForgeHost(host) && !server.hosts?.includes(host)) &&
      (named ?? "github") === "github" &&
      (known ?? "github") === "github"
    ) {
      provider = server.signIn(host);
    }
    if (!provider) return { ok: false, problem: "not-github", host };
    const program = this.options.cli?.find();
    if (!this.options.cli || !program) return { ok: false, problem: "missing", host };
    const asked = await this.options.cli
      .token(program, host)
      .catch((caught): GitHubCliToken => ({ problem: "failed", reason: messageOf(caught) }));
    if (!("token" in asked)) {
      this.log(`sign-in to ${host} through GitHub CLI was not kept: ${asked.reason}`);
      return { ok: false, problem: asked.problem, host };
    }
    const reading = await whoAmI(provider, asked.token);
    if (reading.state !== "ok") {
      const status = reading.status;
      const problem = reading.state === "rejected" || status === 403 ? "refused" : "unreachable";
      this.log(`sign-in to ${host} through GitHub CLI was not kept: ${answerOf(reading)}`);
      return { ok: false, problem, host };
    }
    if (!offered) this.onServers.set(host, provider);
    if (this.flight?.flow.host === host || this.starting?.host === host) this.cancel();
    const account = this.keyOf(host, reading.login);
    const before = this.health.get(account)?.state ?? "none";
    this.options.store.replace(host, {
      token: "",
      scopes: reading.scopes ?? [],
      login: reading.login,
      ...(reading.userId !== undefined ? { userId: reading.userId } : {}),
      createdAt: this.now(),
      ...(offered || !server ? {} : { kind: server.kind, gitUser: server.gitUser }),
      way: "cli",
      program,
    });
    this.cliTokens.set(account, { token: asked.token, at: this.now() });
    this.health.set(account, { state: "ok", login: reading.login });
    if (this.ended?.host === host) this.ended = null;
    this.record(account, before, "ok", `signed in through GitHub CLI, ${answerOf(reading)}`);
    this.signedIn(host, reading.login, before, "ok");
    if (!offered && server) this.options.onSignedIn?.({ host, kind: server.kind });
    this.pushView();
    return { ok: true, host };
  }

  /** How an account's sign-in on file is made: GitHub CLI's, or the app's own. */
  wayOf(host: string, login?: string | null): "cli" | undefined {
    return this.usable(host, login)?.way;
  }

  /** How many accounts one host holds: a card says who it signs in while more than one is here. */
  accountCount(host: string): number {
    return this.options.store.accounts(host).length;
  }

  /** The person's Cancel: the code stops being asked about. */
  cancel(): void {
    this.starting?.abort.abort();
    this.starting = undefined;
    const flight = this.flight;
    if (!flight) return;
    this.flight = undefined;
    flight.abort.abort();
    flight.onEnd?.("cancelled");
    this.pushView();
  }

  /**
   * Forget one account's sign-in: its files go, and so does anything said
   * about it. No login asks for the default account's; the other accounts of
   * the host stay exactly as they are.
   */
  signOut(host: string, login?: string | null): void {
    if (this.flight?.flow.host === host || this.starting?.host === host) this.cancel();
    const account = this.keyOf(host, login);
    const before = this.health.get(account)?.state ?? "none";
    // Asked before the files go: once they have, another account may hold the
    // default, and the card to take down is the one this account raised.
    const wasDefault = this.options.store.isDefault(host, login);
    this.options.store.remove(host, login);
    this.onServers.delete(host);
    this.cliTokens.delete(account);
    this.health.delete(account);
    this.ended = null;
    this.record(account, before, "none", "signed out");
    this.changed(host, login, before, "none", wasDefault);
    this.pushView();
  }

  /**
   * The tick's health read, for every account with a sign-in: the host's own
   * answer to who the person is. Concurrent asks for one account share a read.
   */
  async checkHealth(): Promise<void> {
    await Promise.all(
      this.signedInAccounts().map(({ host, login }) => this.checkHost(host, login)),
    );
  }

  /** Ask one account now, as the tick would (the integration's Check now). */
  checkNow(host: string, login?: string | null): Promise<void> {
    return this.checkHost(host, login);
  }

  /**
   * A forge request the host refused as the sign-in (a 401): not proof on
   * its own - the health read asks the host again, and its answer is what
   * the row and the card follow.
   */
  rejected(host: string, login?: string | null): void {
    this.cliTokens.delete(this.keyOf(host, login));
    void this.checkHost(host, login);
  }

  private checkHost(host: string, login?: string | null): Promise<void> {
    const account = this.keyOf(host, login);
    const running = this.checking.get(account);
    if (running) return running;
    const check = this.readHealth(host, login).finally(() => this.checking.delete(account));
    this.checking.set(account, check);
    return check;
  }

  private identify(
    host: string,
    account: string | null | undefined,
    record: ForgeSignInRecord,
    login: string | null,
  ): void {
    // The host may answer with another login for the same sign-in, as it does
    // when a person renames their GitHub account: the files stay where they
    // are and the record carries the new name, so a rename never strands the
    // account's identity in a folder nothing looks in.
    this.options.store.write(host, { ...record, login }, account);
  }

  private async readHealth(host: string, login?: string | null): Promise<void> {
    const provider = this.provider(host);
    const record = this.options.store.read(host, login);
    if (record === undefined) return;
    const account = this.keyOf(host, login);
    const before = this.health.get(account);
    let next: Health;
    let answer: string;
    if (record === "unreadable" || !provider) {
      next = { state: "unknown", login: before?.login ?? null };
      answer = "the sign-in file is unreadable";
    } else if (record.way === "cli") {
      const read = await this.readCliHealth(host, login, provider, record, before);
      if (!read) return;
      ({ next, answer } = read);
    } else {
      let current = record;
      let renewal: Renewal | undefined;
      if (this.expiring(current)) {
        renewal = await this.renew(host, login, current);
        current = this.usable(host, login) ?? current;
      }
      let reading = await whoAmI(provider, current.token);
      if (reading.state === "rejected" && renewal?.outcome !== "renewed" && current.refreshToken) {
        renewal = await this.renew(host, login, current);
        if (renewal.outcome === "renewed" || renewal.outcome === "superseded") {
          current = this.usable(host, login) ?? current;
          reading = await whoAmI(provider, current.token);
        }
      }
      // Signed out while the read was in flight: nothing to record.
      const latest = this.usable(host, login);
      if (
        !latest ||
        commitIdentityRevision(latest) !== commitIdentityRevision(record) ||
        latest.token !== current.token
      )
        return;
      answer = `${answerOf(reading)}${renewalNote(renewal)}`;
      const who = before?.login ?? latest.login;
      if (reading.state === "ok") {
        next = { state: "ok", login: reading.login };
        if (reading.login !== latest.login) {
          this.identify(host, login, latest, reading.login);
        }
      } else if (reading.state === "rejected" && renewal?.outcome !== "unavailable") {
        next = { state: "needs_reauth", login: who };
      } else {
        next = { state: "unavailable", login: who };
      }
    }
    // A renamed account keeps its health under the name the host now gives it.
    const keyed = next.login ? this.keyOf(host, next.login) : account;
    if (keyed !== account) this.health.delete(account);
    this.health.set(keyed, next);
    if (before?.state !== next.state) {
      this.record(keyed, before?.state ?? "unknown", next.state, answer);
    }
    if (before?.state !== next.state || before?.login !== next.login) {
      this.changed(host, login, before?.state ?? "unknown", next.state);
      this.pushView();
    }
  }

  /**
   * The health read of a sign-in through GitHub CLI: GitHub CLI asked
   * afresh, then the host asked who that is. GitHub CLI holding no sign-in,
   * or the host refusing it, is `needs_reauth` - only the person signs
   * GitHub CLI in again; a program gone from its path is `unknown`, and one
   * that could not be asked is `unavailable`. Undefined when signed out
   * while it read.
   */
  private async readCliHealth(
    host: string,
    login: string | null | undefined,
    provider: ForgeSignInProvider,
    record: ForgeSignInRecord,
    before: Health | undefined,
  ): Promise<{ next: Health; answer: string } | undefined> {
    const account = this.keyOf(host, login);
    this.cliTokens.delete(account);
    const asked = await this.askCli(host, login, record, true);
    const latest = this.usable(host, login);
    if (latest?.way !== "cli" || commitIdentityRevision(latest) !== commitIdentityRevision(record))
      return undefined;
    const who = before?.login ?? latest.login;
    if (!("token" in asked)) {
      const state: ForgeSignInState =
        asked.problem === "none"
          ? "needs_reauth"
          : asked.problem === "missing"
            ? "unknown"
            : "unavailable";
      return { next: { state, login: who }, answer: asked.reason };
    }
    const reading = await whoAmI(provider, asked.token);
    const now = this.usable(host, login);
    if (now?.way !== "cli" || commitIdentityRevision(now) !== commitIdentityRevision(record))
      return undefined;
    const answer = `through GitHub CLI, ${answerOf(reading)}`;
    if (reading.state === "ok") {
      if (reading.login !== now.login) this.identify(host, login, now, reading.login);
      return { next: { state: "ok", login: reading.login }, answer };
    }
    this.cliTokens.delete(account);
    return {
      next: { state: reading.state === "rejected" ? "needs_reauth" : "unavailable", login: who },
      answer,
    };
  }

  /**
   * GitHub CLI's token for an account: the one it gave within the last
   * minute, unless `fresh`, else asked of the program the file names.
   * Concurrent asks for one account share one run.
   */
  private askCli(
    host: string,
    login: string | null | undefined,
    record: ForgeSignInRecord,
    fresh: boolean,
  ): Promise<GitHubCliToken> {
    const account = this.keyOf(host, login);
    const kept = this.cliTokens.get(account);
    if (!fresh && kept && this.now() - kept.at < GITHUB_CLI_KEPT_MS) {
      return Promise.resolve({ token: kept.token });
    }
    const revision = commitIdentityRevision(record);
    const key = `${account}:${revision}`;
    const running = this.cliAsking.get(key);
    if (running) return running;
    const cli = this.options.cli;
    const program = record.program;
    const asking = (
      cli && program
        ? cli.token(program, host)
        : Promise.resolve<GitHubCliToken>({
            problem: "missing",
            reason: "GitHub CLI is not available here",
          })
    )
      .catch((caught): GitHubCliToken => ({ problem: "failed", reason: messageOf(caught) }))
      .then((answer) => {
        // Signed out, or signed in another way, while it answered: keep nothing.
        const current = this.usable(host, login);
        if (!current || commitIdentityRevision(current) !== revision)
          return { problem: "failed" as const, reason: "superseded" };
        if ("token" in answer && current.way === "cli") {
          this.cliTokens.set(account, { token: answer.token, at: this.now() });
        }
        return answer;
      })
      .finally(() => this.cliAsking.delete(key));
    this.cliAsking.set(key, asking);
    return asking;
  }

  private async finish(
    provider: ForgeSignInProvider,
    wait: NonNullable<ForgeSignInProvider["wait"]>,
    code: ForgeDeviceCode,
    flight: Flight,
  ): Promise<void> {
    let result: ForgeDeviceResult;
    try {
      result = await wait(code, flight.abort.signal);
    } catch (caught) {
      if (this.flight !== flight) return;
      this.flight = undefined;
      this.ended = { host: provider.host, end: "failed" };
      this.log(`sign-in to ${provider.host} failed: ${messageOf(caught)}`);
      flight.onEnd?.("failed");
      this.pushView();
      return;
    }
    if (this.flight !== flight) return;
    if (result.outcome === "expired") {
      this.flight = undefined;
      this.ended = { host: provider.host, end: "expired" };
      flight.onEnd?.("expired");
      this.pushView();
      return;
    }
    // The person said no on the host's page, or cancelled here: quiet.
    if (result.outcome !== "signed-in") {
      this.flight = undefined;
      flight.onEnd?.(result.outcome);
      this.pushView();
      return;
    }
    const issuedAt = this.now();
    const reading = await whoAmI(provider, result.token);
    // Cancellation, sign-out or a replacement while the health read answered wins.
    if (this.flight !== flight) return;
    this.flight = undefined;
    const server = provider.server ? this.serverFor(provider.server.kind) : undefined;
    const login = reading.state === "ok" ? reading.login : null;
    const account = this.keyOf(provider.host, login);
    const before = this.health.get(account)?.state ?? "none";
    const lifetime = lifetimeOf(result, issuedAt);
    this.options.store.replace(provider.host, {
      token: result.token,
      scopes: result.scopes,
      login,
      ...(reading.state === "ok" && reading.userId !== undefined ? { userId: reading.userId } : {}),
      createdAt: this.now(),
      ...lifetime,
      ...(server ? { kind: server.kind, gitUser: server.gitUser } : {}),
      ...(provider.applicationId ? { applicationId: provider.applicationId } : {}),
    });
    const state: ForgeSignInState =
      reading.state === "ok" ? "ok" : reading.state === "rejected" ? "needs_reauth" : "unavailable";
    this.health.set(this.keyOf(provider.host, login), {
      state,
      login: reading.state === "ok" ? reading.login : null,
    });
    this.record(
      account,
      before,
      state,
      `signed in, ${answerOf(reading)}${lifetime.expiresAt ? `, short-lived until ${isoOf(lifetime.expiresAt)}` : ""}`,
    );
    this.signedIn(provider.host, login, before, state);
    if (server) this.options.onSignedIn?.({ host: provider.host, kind: server.kind });
    flight.onEnd?.("signed-in");
    this.pushView();
  }

  /**
   * The app's start or quit in the health log, one line per host that
   * offers a sign-in, once anyone has signed in here (the store exists):
   * whether a sign-in is on file and since when, and its last health read -
   * never the sign-in. A sign-in that dies while the app is closed is then
   * bracketed by the quit that last saw it and the start after.
   */
  recordApp(moment: "start" | "quit"): void {
    if (!existsSync(this.options.store.root)) return;
    const servers = this.knownHosts()
      .map(({ host }) => host)
      .filter((host) => this.options.store.present(host));
    for (const host of [...this.options.providers.map((provider) => provider.host), ...servers]) {
      const accounts = this.options.store.accounts(host);
      for (const { login } of accounts.length > 0 ? accounts : [{ login: null }]) {
        const record = this.options.store.read(host, login);
        const onFile =
          record === undefined
            ? "not signed in"
            : record === "unreadable"
              ? "the sign-in file is unreadable"
              : `signed in${record.way === "cli" ? " through GitHub CLI" : ""} since ${isoOf(record.createdAt)}${record.expiresAt ? `, short-lived until ${isoOf(record.expiresAt)}` : ""}`;
        const state = this.health.get(this.keyOf(host, login))?.state;
        const lastRead = state && state !== "unknown" ? `, last read ${state}` : "";
        this.write(
          `${isoOf(this.now())} ${this.keyOf(host, login)} app ${moment}: ${onFile}${lastRead}`,
        );
      }
    }
  }

  /**
   * Renew a short-lived sign-in with its refresh token, one renewal at a
   * time per account: a refresh token works once, so two racing would spend
   * it twice and the second would read as a refusal.
   */
  private renew(
    host: string,
    login: string | null | undefined,
    record: ForgeSignInRecord,
  ): Promise<Renewal> {
    const account = this.keyOf(host, login);
    const running = this.renewing.get(account);
    if (running) return running;
    const renewal = this.runRenewal(host, login, record).finally(() =>
      this.renewing.delete(account),
    );
    this.renewing.set(account, renewal);
    return renewal;
  }

  private async runRenewal(
    host: string,
    login: string | null | undefined,
    record: ForgeSignInRecord,
  ): Promise<Renewal> {
    // A new, unfinished registration may be cached for Retry; it never renews the saved sign-in.
    const provider =
      record.applicationId && record.kind
        ? this.serverFor(record.kind)?.signIn(host, record.applicationId)
        : this.provider(host);
    const refreshToken = record.refreshToken;
    if (!provider?.renew || !refreshToken) {
      return { outcome: "unavailable", reason: "nothing renews this sign-in" };
    }
    const answer = await provider
      .renew(refreshToken)
      .catch((caught): ForgeRenewal => ({ outcome: "unavailable", reason: messageOf(caught) }));
    // Signed out, or signed in afresh, while the host answered: the file is
    // no longer this sign-in's, and nothing here may overwrite it.
    const now = this.usable(host, login);
    if (!now || generation(now) !== generation(record) || now.refreshToken !== refreshToken)
      return { outcome: "superseded" };
    const at = this.now();
    const account = this.keyOf(host, login);
    if (answer.outcome === "renewed") {
      const { refreshToken: _spent, expiresAt: _ended, refreshExpiresAt: _lapsed, ...kept } = now;
      const lifetime = lifetimeOf(answer, at);
      this.options.store.write(
        host,
        {
          ...kept,
          token: answer.token,
          scopes: answer.scopes.length > 0 ? answer.scopes : now.scopes,
          ...lifetime,
        },
        login,
      );
      this.write(
        `${isoOf(at)} ${account} sign-in renewed${lifetime.expiresAt ? `, short-lived until ${isoOf(lifetime.expiresAt)}` : ""}`,
      );
      this.options.onRenewed?.(host, login ?? null);
      return { outcome: "renewed" };
    }
    if (answer.outcome === "refused") {
      // A refused refresh token never works again: keep the sign-in, drop it.
      const { refreshToken: _refused, refreshExpiresAt: _lapsed, ...kept } = now;
      this.options.store.write(host, kept, login);
    }
    this.write(`${isoOf(at)} ${account} sign-in renewal ${answer.outcome} (${answer.reason})`);
    return answer;
  }

  private usable(host: string, login?: string | null): ForgeSignInRecord | undefined {
    const record = this.options.store.read(host, login);
    return record && record !== "unreadable" ? record : undefined;
  }

  private expiring(record: ForgeSignInRecord): boolean {
    return (
      record.refreshToken !== undefined &&
      record.expiresAt !== undefined &&
      this.now() >= record.expiresAt - RENEW_LEAD_MS
    );
  }

  private record(
    account: string,
    from: ForgeSignInState | "none",
    to: ForgeSignInState | "none",
    answer: string,
  ): void {
    this.write(`${isoOf(this.now())} ${account} sign-in ${from} -> ${to} (${answer})`);
  }

  /** A log that cannot be written never stops a read, a sign-in or a quit. */
  private write(line: string): void {
    this.log(line);
    try {
      this.options.store.appendHealth(line);
    } catch (caught) {
      this.log(`could not write the health log: ${messageOf(caught)}`);
    }
  }

  private changed(
    host: string,
    login: string | null | undefined,
    from: ForgeSignInState | "none",
    to: ForgeSignInState | "none",
    wasDefault = this.options.store.isDefault(host, login),
  ): void {
    if (from === to) return;
    // A card and a gate name the default account by its host alone, as every
    // earlier build did, so a change of the default names no login.
    const account = login && !wasDefault ? login : null;
    this.options.onHealthChange?.({
      host,
      login: account,
      name: this.provider(host)?.name ?? host,
      from,
      to,
    });
  }

  /**
   * A new sign-in kept: its health change, or, when the account was already
   * ok, the new token that work a refusal held (a git fetch the old key
   * could not make) waits for.
   */
  private signedIn(
    host: string,
    login: string | null | undefined,
    from: ForgeSignInState | "none",
    to: ForgeSignInState | "none",
  ): void {
    if (from === "ok" && to === "ok") this.options.onRenewed?.(host, login ?? null);
    else this.changed(host, login, from, to);
  }

  private signedInAccounts(): { host: string; login: string | null; default: boolean }[] {
    return this.options.store
      .hosts()
      .flatMap((host) =>
        this.options.store
          .accounts(host)
          .map(({ login, default: isDefault }) => ({ host, login, default: isDefault })),
      );
  }

  /**
   * The host's sign-in: one that offers a code, else the sign-in of a host
   * on the person's own server this service knows (`knownHosts`), or one a
   * kind of server by its name alone (a `.ghe.com` host), with a key.
   */
  private provider(host: string): ForgeSignInProvider | undefined {
    const offered = this.options.providers.find((provider) => provider.host === host);
    if (offered) return offered;
    if (!isForgeHostName(host)) return undefined;
    const made = this.onServers.get(host);
    if (made) return made;
    const kind = this.knownHosts().find((entry) => entry.host === host)?.kind ?? kindByName(host);
    const server = kind ? this.serverFor(kind) : undefined;
    if (!server) return undefined;
    const record = this.usable(host);
    const provider = server.signIn(host, record?.applicationId);
    this.onServers.set(host, provider);
    return provider;
  }

  private serverFor(kind: string): ForgeServer | undefined {
    return this.options.servers?.find((server) => server.kind === kind);
  }

  private pushView(): void {
    this.options.push(this.view());
  }

  private log(message: string): void {
    this.options.log?.(`[forge] ${message}`);
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }
}

function serverOf(provider: ForgeSignInProvider | undefined): { server?: ForgeServerView } {
  return provider?.server ? { server: provider.server } : {};
}

/** A key a host issues: letters, digits, underscores, dashes and dots, nothing else. */
const KEY = /^[A-Za-z0-9_.-]{20,1024}$/;

function whoAmI(provider: ForgeSignInProvider, token: string): Promise<ForgeWhoAmI> {
  return provider
    .whoAmI(token)
    .catch((caught): ForgeWhoAmI => ({ state: "unavailable", reason: messageOf(caught) }));
}

function lifetimeOf(
  issued: Pick<ForgeIssued, "refreshToken" | "expiresInS" | "refreshExpiresInS">,
  at: number,
): Pick<ForgeSignInRecord, "refreshToken" | "expiresAt" | "refreshExpiresAt"> {
  return {
    ...(issued.refreshToken ? { refreshToken: issued.refreshToken } : {}),
    ...(issued.expiresInS !== undefined ? { expiresAt: at + issued.expiresInS * 1000 } : {}),
    ...(issued.refreshExpiresInS !== undefined
      ? { refreshExpiresAt: at + issued.refreshExpiresInS * 1000 }
      : {}),
  };
}

function renewalNote(renewal: Renewal | undefined): string {
  if (!renewal || renewal.outcome === "superseded") return "";
  if (renewal.outcome === "renewed") return ", after a renewal";
  if (renewal.outcome === "refused") return `, the renewal was refused (${renewal.reason})`;
  return `, the renewal could not be asked (${renewal.reason})`;
}

function answerOf(reading: ForgeWhoAmI): string {
  if (reading.state === "unavailable") {
    const { reason, status } = reading;
    return status === undefined || reason.startsWith(String(status))
      ? reason
      : `${status}, ${reason}`;
  }
  return reading.status === undefined ? "no status" : `answered ${reading.status}`;
}

/** A moment as the health log dates it; a stored time too far out to date is written as it is. */
function isoOf(ms: number): string {
  const at = new Date(ms);
  return Number.isNaN(at.getTime()) ? String(ms) : at.toISOString();
}

function messageOf(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

type ForgeHostSources = {
  store: ForgeSignInStore;
  providers: readonly Pick<ForgeSignInProvider, "host">[];
  servers?: readonly Pick<ForgeServer, "kind" | "hosts">[] | undefined;
  projectHosts?: (() => readonly KnownForgeHost[]) | undefined;
};

/**
 * The hosts on the person's own server a store's owner knows, each with
 * its kind (`ForgeSignIns.knownHosts`): each public host a kind of server
 * names, every one with a sign-in on file, and every one the person's
 * projects live on; a kind of server not offered is not known. The home
 * and a computer that runs work read the same rule over their own stores.
 */
export function forgeKnownHosts(sources: ForgeHostSources): KnownForgeHost[] {
  const offered = new Set(sources.providers.map((provider) => provider.host));
  const serverFor = (kind: string) => sources.servers?.some((server) => server.kind === kind);
  const known = new Map<string, ForgeKind>();
  for (const server of sources.servers ?? []) {
    for (const host of server.hosts ?? []) known.set(host, server.kind as ForgeKind);
  }
  for (const host of sources.store.hosts()) {
    if (offered.has(host)) continue;
    const record = sources.store.read(host);
    // A sign-in on file that names no kind is GitHub's, the one kind that ever wrote one.
    const kind = (record && record !== "unreadable" ? record.kind : undefined) ?? "github";
    if (serverFor(kind)) known.set(host, kind);
  }
  for (const entry of sources.projectHosts?.() ?? []) {
    if (offered.has(entry.host) || known.has(entry.host) || !isForgeHostName(entry.host)) continue;
    if (isPublicForgeHost(entry.host) || !serverFor(entry.kind)) continue;
    known.set(entry.host, entry.kind);
  }
  return [...known]
    .map(([host, kind]) => ({ host, kind }))
    .sort((a, b) => a.host.localeCompare(b.host));
}

/** The known hosts a store holds a readable sign-in for, read the same way at home and on a computer. */
export function forgeFiledHosts(sources: ForgeHostSources): string[] {
  return forgeKnownHosts(sources)
    .map(({ host }) => host)
    .filter((host) => {
      const record = sources.store.read(host);
      return record !== undefined && record !== "unreadable";
    });
}

/**
 * The hosts git answers with a computer's own sign-in alone
 * (`ForgeSignIns.gitHosts`), on every computer: each host that offers the
 * code, each host with a sign-in on file, and with `servers` each host of a
 * server the app offers a sign-in to. A computer that runs work leaves the
 * last out: under a home too old to offer that server's sign-in, a project
 * there still clones with the computer's own git login.
 */
export function forgeGitHosts(sources: ForgeHostSources, options: { servers: boolean }): string[] {
  const filed = forgeFiledHosts(sources);
  return [
    ...new Set([
      ...sources.providers.map((provider) => provider.host),
      ...(options.servers ? (sources.servers ?? []).flatMap((server) => server.hosts ?? []) : []),
      ...filed,
    ]),
  ];
}

/** Whether a file is there: true where it cannot be told, so an unreadable record is never read as none. */
function filePresent(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return true;
  }
}

/**
 * A login as its folder is named: GitHub's and GitLab's own letters, in lower
 * case. A login no folder can hold - an email a host answers with, such as
 * Bitbucket Data Center's - keeps its readable part and a digest of the whole,
 * the way an integration id folds a host, so the account is kept rather than
 * refused.
 */
function accountFolder(login: string): string {
  const lower = login.trim().toLowerCase();
  if (isAccountFolder(lower)) return lower;
  const readable = lower
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  const digest = createHash("sha256").update(lower).digest("hex").slice(0, 8);
  return `${readable || "account"}-${digest}`;
}

function isAccountFolder(name: string): boolean {
  return /^[a-z0-9][a-z0-9_.-]{0,99}$/.test(name);
}
