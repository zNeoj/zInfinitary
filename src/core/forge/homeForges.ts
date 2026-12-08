import { join } from "node:path";
import type { FmEvent } from "@shared/events";
import { forgeOf, GITHUB_COM, kindOfHost } from "@shared/forge";
import { type ChangeRequestKind, changeRequestHostAt, changeRequestKind } from "@shared/forgeKinds";
import {
  type ForgeChangeRow,
  type ForgeChangesView,
  type ForgeProject,
  type ForgeProjectListing,
  forgeSignInCardId,
  isForgeHostName,
} from "@shared/forges";
import type { RepoView } from "@shared/repos";
import type { NamingRule } from "@shared/runbooks";
import type { HostCapabilities } from "../host";
import { configureGitSignIn } from "../hostEnv";
import type { CrewSupervisor } from "../orchestrator/crewSupervisor";
import type { FirstmateAgentOptions } from "../orchestrator/firstmateAgent";
import type { AppPaths } from "../paths";
import type { TrackingStore } from "../releaseTracking";
import type { TaskService } from "../tasks/taskService";
import type { RepoRegistry } from "../workspace/repoRegistry";
import type { Forge, ForgeLocation } from "./forge";
import { githubCliFor } from "./githubCli";
import { forgeHealthNoteLine } from "./healthNote";
import {
  conditionalGets,
  createForgeResolver,
  type ForgeBindings,
  forgeSignInProviders,
  forgeSignInServers,
  isSignInForgeFailure,
  remoteProjectsText,
} from "./index";
import { pickProjectAccount, projectAddresses } from "./projectAccounts";
import { projectsOf, writeProjects } from "./projectsFile";
import { BitbucketForge } from "./providers/bitbucket/bitbucketForge";
import { readBitbucketOpenChanges } from "./providers/bitbucket/changes";
import { bitbucketApiBaseFor } from "./providers/bitbucket/client";
import { readDataCenterOpenChanges } from "./providers/bitbucket/dataCenterChanges";
import { bitbucketDataCenterBaseFor } from "./providers/bitbucket/dataCenterClient";
import { DataCenterForge } from "./providers/bitbucket/dataCenterForge";
import { readOpenChanges } from "./providers/github/changes";
import { GitHubForge, githubApiBaseFor } from "./providers/github/githubForge";
import { readGitLabOpenChanges } from "./providers/gitlab/changes";
import { gitlabApiBaseFor } from "./providers/gitlab/client";
import { GitLabForge } from "./providers/gitlab/gitlabForge";
import { type ForgeHealthChange, ForgeSignInStore, ForgeSignIns } from "./signIns";
import { StarRead } from "./starRead";

/**
 * The home's wiring where projects live (git integration PRs 1.1-1.3,
 * docs/forge.md): the app's own sign-ins, GitHub's device flow into
 * userData/forges/<host>/, the only GitHub sign-in the app ever reads, and a
 * key the person makes on each host on their own server (GitHub Enterprise;
 * "Hosts on your own server"). Optional by the captain's standing
 * constraint - nothing asks for one until a listing, a private clone or a
 * proposed change needs it. The dev/e2e endpoint overrides are read only by
 * an unpackaged app. The provider files are fenced to this folder, so this
 * is where the app's GitHub and GitLab forges are built.
 */
export type HomeForges = {
  /** The app's own sign-ins where projects live (PR 1.2): optional, one per host. */
  signIns: ForgeSignIns;
  /** Each project's forge, by its host's kind; a kind with none here is a plain Git host. */
  forgeFor: ReturnType<typeof createForgeResolver>;
  /** A host's own GitHub or GitLab, with no project: what the gateway reads and writes as the account. */
  accountForge: (host?: string) => Forge;
  /**
   * What the first mate's own tools ask of where projects live (PR 1.2):
   * locate_project's listing, and the refusal a clone gets from a host
   * whose sign-in the app lacks.
   */
  access: NonNullable<FirstmateAgentOptions["forges"]>;
  /** The person's open proposed changes where their projects live: the `forge.changes` read. */
  changes: () => Promise<ForgeChangesView>;
  /**
   * Which account a new project's changes go through, read from its facts
   * (`docs/forge.md`, "The project's account"): the listing account proves it
   * can read the repository, without another read.
   */
  assignProjectAccount: (repoId: string, listedBy?: string | undefined) => Promise<void>;
  /**
   * Read again the account of every project on a host the person has not
   * chosen one for: the account that answers unnamed requests changed.
   */
  refreshProjectAccounts: (host: string) => Promise<void>;
  /** The projects on a host the app knows, as its sign-in lists them. */
  projects: (host: string) => Promise<ForgeProject[]>;
  /** The same, and whether the listing read every project or stopped at its page budget. */
  projectsListed: (host: string) => Promise<ForgeProjectListing>;
  /** The integrations read the github.com sign-in: each change to the sign-ins is one of theirs. */
  attachIntegrations: (changed: () => void) => void;
  /**
   * A sign-in where projects live, as the captain meets it (PR 1.2), once
   * the crew holds the stack; then the first read of every sign-in.
   */
  attachCrew: (crew: {
    supervisor: Pick<CrewSupervisor, "cards" | "resumeForgeSignInTasks" | "finishCardForgeSignIn">;
    tasks: Pick<TaskService, "listLive">;
    broadcastEvent: (event: FmEvent) => void;
    /** The version tracking record, where the star ask keeps the github.com sign-in's answer. */
    settings: TrackingStore;
    /** Retries failed project-setup clones waiting on `host`; returns how many resumed. */
    resumeProjectSetups?: (host: string) => Promise<number>;
  }) => void;
};

export function startHomeForges(options: {
  host: Pick<HostCapabilities, "app">;
  paths: Pick<AppPaths, "forgesDir">;
  repos: RepoRegistry;
  /** The active naming runbook's rule, read at each request; null when none is on. */
  namingRule: () => NamingRule | null;
  /** The sign-ins' view, pushed to the window on each change. */
  push: (view: ReturnType<ForgeSignIns["view"]>) => void;
  /**
   * Waited on before a merge or an opened change, which cannot be taken back
   * (`SettledBeforeAct`, docs/devices.md "Before an act that cannot be undone").
   */
  beforeAct?: () => Promise<void>;
}): HomeForges {
  const { host, paths, repos, namingRule } = options;
  const forgeEndpoints = { packaged: host.app.packaged };
  // Every GitHub read the app makes, through one store of answers GitHub
  // tagged: an unchanged answer is a 304 that spends no allowance (INF-2149).
  const githubReads = conditionalGets();
  let onForgeHealth: (change: ForgeHealthChange) => void = () => {};
  let onForgeRenewed: (forgeHost: string, login: string | null) => void = () => {};
  let integrationsChanged: () => void = () => {};
  // One account counts the projects whose changes go through it; a project
  // from before accounts, and one the app has not evaluated yet, belongs to
  // the default (`docs/forge.md`, "The project's account").
  const projectsOnForge = (forgeHost: string, login?: string | null) => {
    const wanted = login?.toLowerCase() ?? null;
    return repos
      .list()
      .filter(
        (repo) =>
          repo.host?.name === forgeHost &&
          (repo.forgeAccount?.login.toLowerCase() ?? null) === wanted,
      ).length;
  };
  // The host's own projects, which is what the health note counts.
  const accountsOnForge = (forgeHost: string) =>
    repos.list().filter((repo) => repo.host?.name === forgeHost).length;
  const signInStore = new ForgeSignInStore(paths.forgesDir);
  const forgeSignIns = new ForgeSignIns({
    store: signInStore,
    providers: forgeSignInProviders({ ...forgeEndpoints, githubFetch: githubReads }),
    servers: forgeSignInServers({ ...forgeEndpoints, githubFetch: githubReads }),
    projectHosts: () =>
      repos
        .list()
        .flatMap((repo) =>
          repo.host?.name && repo.host.kind !== "git"
            ? [{ host: repo.host.name, kind: repo.host.kind }]
            : [],
        ),
    // A host now known: its projects stamped plain Git hosts are its kind's.
    onSignedIn: (known) => {
      repos.stampKnownHosts([known]);
      // Another account changes what a project's own account can be: every
      // project on that host the person has not chosen an account for is
      // read again, once (`docs/forge.md`, "The project's account").
      void evaluateAccountsOn(known.host);
    },
    projectsOn: (forgeHost, login) => projectsOnForge(forgeHost, login),
    push: (view) => {
      options.push(view);
      integrationsChanged();
    },
    onHealthChange: (change) => onForgeHealth(change),
    onRenewed: (forgeHost, login) => onForgeRenewed(forgeHost, login),
    // A GitHub host may sign in through the person's own GitHub CLI instead (docs/forge.md).
    cli: githubCliFor(forgeEndpoints),
    log: (message) => console.info(message),
  });
  // A host known by a sign-in on file, or a `.ghe.com` host by its name,
  // whose projects an earlier run stamped plain Git hosts.
  repos.stampKnownHosts(forgeSignIns.knownHosts());
  /**
   * What git answers for each project's address (`docs/forge.md`, "The
   * project's account"): the host's `projects.json`, naming each project's
   * account, which `resources/git-askpass` reads. Rebuilt from the registry
   * alone - at every start, and whenever a project's account, its address or
   * the fork its changes go through changes - so one writer, `projectsFile`,
   * holds what the rows say.
   */
  const syncProjectAccounts = () => {
    const known = forgeSignIns.knownHosts();
    const byHost = new Map<string, Record<string, string>>();
    for (const repo of repos.list()) {
      const login = repo.forgeAccount?.login.trim().toLowerCase();
      if (!login || repo.kind === "personal") continue;
      for (const at of projectAddresses(repo, known)) {
        const projects = byHost.get(at.host) ?? {};
        projects[at.address] = login;
        byHost.set(at.host, projects);
      }
    }
    // A host a project left keeps no address of its own.
    for (const forgeHost of signInStore.hosts())
      if (!byHost.has(forgeHost)) byHost.set(forgeHost, {});
    for (const [forgeHost, projects] of byHost) {
      const saved = projectsOf(signInStore.root, forgeHost);
      const keys = Object.keys(projects).sort();
      if (
        keys.join("\n") === Object.keys(saved).sort().join("\n") &&
        keys.every((address) => saved[address] === projects[address])
      )
        continue;
      writeProjects(signInStore.root, forgeHost, projects);
    }
  };
  syncProjectAccounts();
  repos.onGitRouting(() => syncProjectAccounts());
  repos.onAddressChange(() => syncProjectAccounts());
  // The account a project's location names answers for it; none is the
  // host's default, as every request read it before accounts existed.
  /**
   * The project card stack hears when a project's own account was refused on
   * its repository (`docs/forge.md`, "The project's account"); the crew sets
   * it once the stack is here.
   */
  let onProjectRefused: (
    location: ForgeLocation,
    forgeHost: string,
    account: string | null,
    status: number,
  ) => void = () => {};
  const githubForge = (location: ForgeLocation) => {
    const forgeHost = location.host ?? GITHUB_COM;
    const account = location.account ?? null;
    return new GitHubForge(location, {
      fetch: githubReads,
      namingRule,
      token: () => forgeSignIns.token(forgeHost, account),
      apiBaseUrl: githubApiBaseFor(forgeHost, forgeEndpoints),
      onSignInRejected: () => forgeSignIns.rejected(forgeHost, account),
      onProjectRefused: (status) => onProjectRefused(location, forgeHost, account, status),
    });
  };
  const gitlabForge = (location: ForgeLocation) => {
    const forgeHost = location.host ?? "gitlab.com";
    const account = location.account ?? null;
    return new GitLabForge(location, {
      namingRule,
      token: () => forgeSignIns.token(forgeHost, account),
      apiBaseUrl: gitlabApiBaseFor(forgeHost, forgeEndpoints),
      onSignInRejected: () => forgeSignIns.rejected(forgeHost, account),
    });
  };
  const bitbucketForge = (location: ForgeLocation): Forge => {
    const forgeHost = location.host ?? "bitbucket.org";
    const account = location.account ?? null;
    // Any address but bitbucket.org is a Bitbucket Data Center server.
    if (forgeHost !== "bitbucket.org")
      return new DataCenterForge(location, {
        namingRule,
        token: () => forgeSignIns.token(forgeHost, account),
        serverUrl: bitbucketDataCenterBaseFor(forgeHost, forgeEndpoints),
        onSignInRejected: () => forgeSignIns.rejected(forgeHost, account),
      });
    return new BitbucketForge(location, {
      namingRule,
      token: () => forgeSignIns.token(forgeHost, account),
      apiBaseUrl: bitbucketApiBaseFor(forgeHost, forgeEndpoints),
      onSignInRejected: () => forgeSignIns.rejected(forgeHost, account),
    });
  };
  // Which forge serves each kind of host: GitHub's and GitLab's, each on its
  // public host and on the person's own server, and Bitbucket's, Cloud's at
  // bitbucket.org and Data Center's on a server. A kind with none here is a
  // plain Git host.
  const kindForges: Record<ChangeRequestKind, (location: ForgeLocation) => Forge> = {
    github: githubForge,
    gitlab: gitlabForge,
    bitbucket: bitbucketForge,
  };
  const forgeBindings: ForgeBindings = kindForges;
  const resolve = createForgeResolver(forgeBindings);
  const beforeAct = options.beforeAct;
  const forgeFor: ReturnType<typeof createForgeResolver> = beforeAct
    ? (repo, fallbackDir) => settledFirst(resolve(repo, fallbackDir), beforeAct)
    : resolve;
  const forgeOnHost = (
    forgeHost: string,
    account?: string | null,
  ):
    | (Pick<Forge, "listProjects" | "listProjectsPaged" | "findProject"> & {
        nestedNamespace?: boolean;
      })
    | undefined => {
    const kind = kindOfHost(forgeHost, forgeSignIns.knownHosts());
    return forgeBindings[kind]?.({
      kind,
      host: forgeHost,
      dir: "",
      ...(account ? { account } : {}),
    });
  };
  const projectsListed = async (
    forgeHost: string,
    account?: string | null,
  ): Promise<ForgeProjectListing> => {
    const forge = forgeSignIns.view().hosts.some((entry) => entry.host === forgeHost)
      ? forgeOnHost(forgeHost, account)
      : undefined;
    if (!forge)
      throw new Error(
        "This app does not know that project host yet. Ask your first mate to add it.",
      );
    return forge.listProjectsPaged
      ? forge.listProjectsPaged()
      : { projects: await forge.listProjects(), complete: true };
  };
  /**
   * Which account a project's changes go through, from the facts the app
   * already holds (`docs/forge.md`, "The project's account"): the person's
   * own choice stays; else the account whose login is the address's owner;
   * else the one account that can read the repository, each account asked
   * once; on a tie the default. A read that failed proves nothing, so the
   * stored account stays rather than being replaced by a guess.
   */
  const evaluateProjectAccount = async (
    repo: RepoView,
    listedBy?: string | undefined,
  ): Promise<void> => {
    const forgeHost = repo.host?.name;
    if (!forgeHost || repo.kind === "personal") return;
    const at = forgeOf(repo.origin, forgeSignIns.knownHosts());
    const ownerName = at.owner;
    const projectName = at.name;
    if (!ownerName || !projectName) return;
    const rows = forgeSignIns.view().signIns.filter((row) => row.host === forgeHost);
    const accounts = rows.flatMap((row) => (row.login ? [row.login] : []));
    if (accounts.length === 0) return;
    const defaultLogin = rows.find((row) => row.default)?.login ?? null;
    const readable = new Map<string, boolean | undefined>();
    let unknown = false;
    // The owner answers without a read, and no other account is asked once it
    // has: a project the account owns is that account's.
    const owner = accounts.find((login) => login.toLowerCase() === ownerName.toLowerCase());
    for (const login of accounts) {
      if (owner) {
        readable.set(login, login === owner);
        continue;
      }
      if (login.toLowerCase() === listedBy?.toLowerCase()) {
        readable.set(login, true);
        continue;
      }
      const forge = forgeOnHost(forgeHost, login);
      let answer: boolean | undefined;
      if (forge?.findProject) {
        try {
          answer = (await forge.findProject(`${ownerName}/${projectName}`)) !== null;
        } catch {
          answer = undefined;
        }
      }
      if (answer === undefined) unknown = true;
      readable.set(login, answer);
    }
    const choice = pickProjectAccount({
      owner: ownerName,
      accounts,
      defaultLogin,
      readable: (login) => readable.get(login),
    });
    if (!choice) return;
    // The default answers a tie or a miss; a read that failed would make the
    // default look chosen by facts it never read.
    if (unknown && choice.because === "default") return;
    repos.setDetectedAccount(repo.id, { login: choice.login, because: choice.because });
  };

  // Each host's accounts as they were when its projects were last read: a
  // sign-in or a sign-out changes that, and only then are they read again.
  const accountsAsRead = new Map<string, string>();

  /**
   * Read again the account of every project on a host the person has not
   * chosen one for, once per set of accounts there: at the host's first
   * answer, when another account signs in, and when one signs out.
   */
  const evaluateAccountsOn = async (forgeHost: string): Promise<void> => {
    // The accounts and which of them answers when a request names none: a new
    // default moves every project the facts left on the old one.
    const signature = forgeSignIns
      .view()
      .signIns.filter((row) => row.host === forgeHost)
      .map((row) => `${row.account ?? row.login ?? ""}${row.default ? "=default" : ""}`)
      .sort()
      .join("|");
    if (accountsAsRead.get(forgeHost) === signature) return;
    accountsAsRead.set(forgeHost, signature);
    for (const repo of repos.list()) {
      if (repo.host?.name !== forgeHost || repo.forgeAccount?.how === "chosen") continue;
      try {
        await evaluateProjectAccount(repo);
      } catch (caught) {
        console.warn("[forge] could not read a project's account:", caught);
      }
    }
    syncProjectAccounts();
  };

  const assignProjectAccount = async (repoId: string, listedBy?: string | undefined) => {
    const repo = repos.get(repoId);
    if (!repo) return;
    try {
      await evaluateProjectAccount(repo, listedBy);
    } catch (caught) {
      console.warn("[forge] could not read a project's account:", caught);
    }
    syncProjectAccounts();
  };

  /**
   * Git children that clone a project answer as its account: the helper
   * reads `INFINITARY_GIT_ACCOUNT`, the login it answers with, which it finds
   * in that host's store (`docs/forge.md`, "The project's account"). A
   * project's other git children find the same answer in `projects.json`,
   * written just above, so only the clone, which runs before the project is
   * registered, needs the name.
   *
   * A clone never falls back to another account: one this host holds no
   * sign-in for stops before git starts, naming the account to sign in again
   * (the captain's "never switch accounts alone").
   */
  repos.setGitAccount((forgeHost, login): Record<string, string> => {
    if (!isForgeHostName(forgeHost)) return {};
    if (!signInStore.present(forgeHost, login))
      throw new Error(
        `The ${login} account is not signed in on ${forgeHost}, so a project cannot be cloned with it. Sign in again in Settings → Integrations, then add the project again.`,
      );
    return { INFINITARY_GIT_ACCOUNT: login.trim().toLowerCase() };
  });

  const access: HomeForges["access"] = {
    // Each account lists what it can see, so a person meets the projects of
    // the account they mean, and the account answers for adding one from its
    // own list (`docs/forge.md`, "The project's account").
    remoteProjects: (name: string, foundLocally: boolean) =>
      remoteProjectsText({
        name,
        foundLocally,
        hosts: forgeSignIns.view().signIns.flatMap((row) => {
          const forge = forgeOnHost(row.host, row.account);
          if (!forge) return [];
          return [
            {
              host: row.host,
              name: row.name,
              account: row.account ?? row.login,
              signedIn: true,
              login: row.login,
              list: async () =>
                forge.listProjectsPaged
                  ? forge.listProjectsPaged()
                  : { projects: await forge.listProjects(), complete: true },
              ...(forge.findProject ? { find: forge.findProject.bind(forge) } : {}),
              ...(forge.nestedNamespace ? { nestedNamespace: true } : {}),
            },
          ];
        }),
      }),
    signInOn: (forgeHost: string) => forgeSignIns.signInOn(forgeHost),
  };
  // The `forge.changes` panel read: every host with a sign-in, read with it
  // - github.com, each GitHub Enterprise host, gitlab.com, each GitLab
  // server and Bitbucket Cloud (a Bitbucket Data Center server is not read
  // here yet) - newest first across them. A host
  // that cannot be read this time answers nothing, never a guess.
  const changes = async (): Promise<ForgeChangesView> => {
    // One row per account: each sign-in reads the changes it can see, so two
    // accounts on one host list both their pull requests.
    const hosts = forgeSignIns.view().signIns.flatMap((row) => {
      const kind = changeRequestKind(kindOfHost(row.host, forgeSignIns.knownHosts()));
      return kind ? [{ host: row.host, kind, account: row.account ?? row.login }] : [];
    });
    const openChanges: Record<
      ChangeRequestKind,
      (forgeHost: string, token: string, account: string | null) => Promise<ForgeChangeRow[]>
    > = {
      github: async (forgeHost, token, account) => {
        try {
          return await readOpenChanges({
            host: forgeHost,
            token,
            apiBaseUrl: githubApiBaseFor(forgeHost, forgeEndpoints),
          });
        } catch (caught) {
          if (isSignInForgeFailure(caught)) forgeSignIns.rejected(forgeHost, account);
          throw caught;
        }
      },
      gitlab: (forgeHost, token, account) =>
        readGitLabOpenChanges({
          host: forgeHost,
          token: async () => token,
          apiBaseUrl: gitlabApiBaseFor(forgeHost, forgeEndpoints),
          onSignInRejected: () => forgeSignIns.rejected(forgeHost, account),
        }),
      // Any address but bitbucket.org is a Bitbucket Data Center server.
      bitbucket: async (forgeHost, token) =>
        forgeHost !== "bitbucket.org"
          ? readDataCenterOpenChanges({
              host: forgeHost,
              token: async () => token,
              serverUrl: bitbucketDataCenterBaseFor(forgeHost, forgeEndpoints),
              onSignInRejected: () => forgeSignIns.rejected(forgeHost),
            })
          : readBitbucketOpenChanges({
              host: forgeHost,
              token: async () => token,
              apiBaseUrl: bitbucketApiBaseFor(forgeHost, forgeEndpoints),
              onSignInRejected: () => forgeSignIns.rejected(forgeHost),
            }),
    };
    if (hosts.length === 0) return { signedIn: false, reachable: true, changes: [] };
    let reachable = true;
    const rows: ForgeChangeRow[] = [];
    for (const { host: forgeHost, kind, account } of hosts) {
      const read = openChanges[kind];
      const token = await forgeSignIns.token(forgeHost, account);
      if (!token) continue;
      try {
        rows.push(...(await read(forgeHost, token, account)));
      } catch {
        reachable = false;
      }
    }
    rows.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
    return { signedIn: true, reachable, changes: rows };
  };
  // Git that never prompts, and answers GitHub only with that sign-in:
  // every child the core starts carries the app's helper (hostEnv.ts). The
  // hosts are read at each spawn, so a GitHub Enterprise sign-in made since
  // is answered by the app's alone too.
  configureGitSignIn({
    askpass: host.app.packaged
      ? join(host.app.resourcesDir, "git-askpass")
      : join(host.app.appDir, "resources", "git-askpass"),
    signInDir: paths.forgesDir,
    hosts: () => forgeSignIns.gitHosts(),
  });
  return {
    signIns: forgeSignIns,
    forgeFor,
    // `account` names another signed-in account of that host; none is the default, as every request names it.
    accountForge: (forgeHost = GITHUB_COM, account = null) => {
      const kind =
        changeRequestHostAt(forgeHost)?.kind ??
        changeRequestKind(
          forgeSignIns.knownHosts().find((entry) => entry.host === forgeHost)?.kind,
        ) ??
        "github";
      return kindForges[kind]({ kind, host: forgeHost, dir: "", ...(account ? { account } : {}) });
    },
    access,
    changes,
    assignProjectAccount,
    // The account that answers unnamed requests changed (`docs/forge.md`, "The
    // project's account").
    refreshProjectAccounts: evaluateAccountsOn,
    projects: async (forgeHost) => (await projectsListed(forgeHost)).projects,
    projectsListed,
    attachIntegrations: (changed) => {
      integrationsChanged = changed;
    },
    attachCrew: ({ supervisor, tasks, broadcastEvent, settings, resumeProjectSetups }) => {
      // The release note's star ask (docs/release-notes.md "The star ask"):
      // read whenever the github.com sign-in reads ok, so the next note,
      // built offline at startup, knows the answer.
      const starRead = new StarRead({
        store: settings,
        signedIn: () => forgeSignIns.stateOf(GITHUB_COM) === "ok",
        get: (path) => {
          const api = githubForge({ kind: "github", host: GITHUB_COM, dir: "" }).api;
          if (!api) return Promise.reject(new Error("GitHub's API is not reachable here"));
          return api.call("GET", path);
        },
        now: Date.now,
      });
      const waitingChangesOn = (forgeHost: string): number => {
        const onHost = new Set(
          repos
            .list()
            .filter((repo) => repo.host?.name === forgeHost)
            .map((repo) => repo.id),
        );
        return tasks
          .listLive()
          .filter(
            (task) =>
              task.status === "active" &&
              task.repoId !== null &&
              onHost.has(task.repoId) &&
              (task.delivery?.changeLabel !== undefined || task.delivery?.prNumber !== undefined),
          ).length;
      };
      const onSignInReady = (
        forgeHost: string,
        forgeName?: string,
        login: string | null = null,
      ) => {
        supervisor.cards.hostCards.clearAuthDecisionCard(
          forgeSignInCardId(forgeHost, undefined, login),
        );
        // The account that answers again clears the card that named it on a
        // project (`docs/forge.md`, "The project's account").
        supervisor.cards.hostCards.clearProjectAccountCards(forgeHost, login);
        void supervisor.resumeForgeSignInTasks(forgeHost, login);
        void (async () => {
          const resumedSetups =
            login === null ? ((await resumeProjectSetups?.(forgeHost)) ?? 0) : 0;
          supervisor.finishCardForgeSignIn(forgeHost, forgeName, {
            login,
            suppressWake: resumedSetups > 0,
          });
        })().catch((caught: unknown) => {
          console.warn("[forge] sign-in resume failed:", caught);
        });
      };
      // The one card per account when the host refused it - "sign in again",
      // gone the moment the host answers again - and a feed line when the
      // host cannot be reached, when a project lives there, or when a sign-in
      // succeeds. Nothing at all while nothing is signed in.
      onForgeHealth = (change) => {
        const cardId = forgeSignInCardId(change.host, undefined, change.login);
        if (change.to === "needs_reauth") {
          supervisor.cards.hostCards.addForgeSignInCard(
            cardId,
            change.host,
            change.name,
            waitingChangesOn(change.host),
            {
              cli: forgeSignIns.wayOf(change.host, change.login) === "cli",
              ...(change.login ? { account: change.login } : {}),
              otherAccounts: forgeSignIns.accountCount(change.host) > 1,
            },
          );
        } else if (change.to === "ok") {
          onSignInReady(change.host, change.name, change.login);
        } else if (change.to === "none") {
          supervisor.cards.hostCards.clearAuthDecisionCard(cardId);
        }
        // An account signed in or out - by the device code, by a key, through
        // the CLI or a sign-out - changes what a project's own account can be:
        // every project on that host the person has not chosen an account for
        // is read again (`docs/forge.md`, "The project's account").
        if (change.to === "ok" || change.to === "none") void evaluateAccountsOn(change.host);
        if (change.host === GITHUB_COM && change.to === "ok") void starRead.read();
        const note = forgeHealthNoteLine(change, accountsOnForge(change.host));
        if (note) broadcastEvent({ type: "firstmate_note", ...note });
      };
      // A project's own account was refused on its repository: one card names
      // the project and the account, with the two ways out, and nothing is
      // tried with another account (`docs/forge.md`, "The project's account").
      onProjectRefused = (location, forgeHost, account, status) => {
        const owner = location.owner?.toLowerCase();
        const name = location.name?.toLowerCase();
        const repo = repos.list().find((candidate) => {
          if (candidate.host?.name !== forgeHost) return false;
          const at = forgeOf(candidate.origin);
          return at.owner?.toLowerCase() === owner && at.name?.toLowerCase() === name;
        });
        if (!repo) return;
        const named = account ?? forgeSignIns.loginOf(forgeHost);
        supervisor.cards.hostCards.addProjectAccountCard({
          repoId: repo.id,
          project: repo.name,
          host: forgeHost,
          name: forgeSignIns.nameOf(forgeHost) ?? forgeHost,
          account: named,
          status,
          otherAccounts: forgeSignIns.accountCount(forgeHost) > 1,
        });
      };
      // A short-lived sign-in renewed itself (health stays ok, so no change
      // above fires): a card a git refusal raised for the ended one comes
      // down, and the work it held goes again.
      onForgeRenewed = (forgeHost: string, login: string | null) => {
        onSignInReady(forgeHost, forgeSignIns.nameOf(forgeHost), login);
      };
      // The first read of every sign-in, at boot, below the UI - after the
      // health log dates this start and the sign-in on file. Each account's
      // first answer is what reads the projects its host holds.
      forgeSignIns.recordApp("start");
      void forgeSignIns.checkHealth();
    },
  };
}

/**
 * The forge with its acts that cannot be taken back - opening a change,
 * merging one, and merging past the rules - each waiting on `beforeAct`
 * first. Every read stays as it was.
 */
function settledFirst(forge: Forge, beforeAct: () => Promise<void>): Forge {
  const openChange = forge.openChange.bind(forge);
  const putIn = forge.putIn.bind(forge);
  forge.openChange = async (...args) => {
    await beforeAct();
    return openChange(...args);
  };
  forge.putIn = async (...args) => {
    await beforeAct();
    return putIn(...args);
  };
  const skipping = forge.putInSkippingRules?.bind(forge);
  if (skipping)
    forge.putInSkippingRules = async (...args) => {
      await beforeAct();
      return skipping(...args);
    };
  return forge;
}
