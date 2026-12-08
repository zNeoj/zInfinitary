import { createHash } from "node:crypto";
import type { SignInKind } from "@shared/forgeKinds";
import type { ForgeSignInState, ForgesView } from "@shared/forges";
import { INTEGRATION_KIND_NAMES, INTEGRATIONS_SIGN_IN_HOST } from "@shared/integrations";
import { z } from "zod";
import type { GithubReadInput, GithubWriteInput } from "../../forge";
import { type ApiDialect, apiDialectAt } from "../../forge/api";
import type { IntegrationActionSpec, IntegrationBinding } from "../binding";
import { forgeScope } from "../scopes";
import { GITHUB_RELEASE_EVENTS, lookForReleases, RELEASE_PUBLISHED } from "./githubReleases";
import { GITHUB_RUN_EVENTS, lookForRuns, type MovedRepositories } from "./githubRuns";

/**
 * GitHub as an integration (docs/integrations.md, "GitHub"): the app's own
 * github.com sign-in, made and kept by the forge (`ForgeSignIns`,
 * `docs/forge.md`), seen through the integrations seam. Its actions are
 * the gateway's two calls through that sign-in, behind the integration's
 * per-action approval owner. Project delivery keeps the forge's rules.
 */

const GITHUB_ID = "github";

/** The gateway's calls through the github.com sign-in, whoever asks. */
export type GithubIntegrationGateway = {
  /** A task's read or write, through the github.com sign-in whatever its project is. */
  read: (
    taskId: string,
    input: GithubReadInput,
    through: { account?: string | null },
  ) => Promise<string>;
  write: (
    taskId: string,
    input: GithubWriteInput,
    through: { account?: string | null },
  ) => Promise<string>;
  /**
   * The first mate's read: it has no task, so its calls count as the seat's
   * own. `account` is the row that asked, so a row other than the default
   * reads as its own account.
   */
  readAsSeat: (input: GithubReadInput, account?: string | null) => Promise<string>;
  /**
   * The first mate's change, once the integration's approval let it run
   * (INF-1108): its calls count as the seat's own, under the same guards.
   */
  writeAsSeat: (input: GithubWriteInput, account?: string | null) => Promise<string>;
  /**
   * A panel's read and change (docs/integrations.md, "Panels"): a panel is
   * no task and no seat, so its calls spend no allowance. Without them a
   * panel's call is refused.
   */
  readAsPanel?: (panel: string, input: GithubReadInput, account?: string | null) => Promise<string>;
  writeAsPanel?: (
    panel: string,
    input: GithubWriteInput,
    account?: string | null,
  ) => Promise<string>;
  /**
   * An Automation rule's look at GitHub's events (`readForLook`), which
   * throws when it cannot read; without it the binding tells no events.
   */
  readForLook?: (input: GithubReadInput, account?: string | null) => Promise<string>;
};

export type GithubIntegrationOptions = {
  signIns: {
    stateOf: (host: string, account?: string | null) => ForgeSignInState | undefined;
    loginOf: (host: string, account?: string | null) => string | null;
    checkNow: (host: string, account?: string | null) => Promise<void>;
    signOut: (host: string, account?: string | null) => void;
    /** Whether a sign-in file is here, without reading its token. */
    present?: (host: string, account?: string | null) => boolean;
  };
  gateway: GithubIntegrationGateway;
  now?: () => number;
};

const pathSchema = z.string().min(1).max(2048);

const ACTIONS: readonly IntegrationActionSpec[] = [
  {
    name: "read",
    label: "Read from GitHub",
    effect: "reads",
    description:
      "GET or HEAD one path of GitHub's REST API through the captain's GitHub sign-in, such as /user/repos?sort=updated&per_page=100 or /search/issues?q=...; it reaches whatever that sign-in may read. JSON only, no GraphQL; the answer's nextPath reads the next page.",
    input: z.strictObject({ path: pathSchema, method: z.enum(["GET", "HEAD"]).optional() }),
  },
  {
    name: "write",
    label: "Change something on GitHub",
    effect: "changes",
    description:
      "POST, PATCH, PUT or DELETE one path through the captain's GitHub sign-in; body is JSON text. The integration approval rule decides when it runs. Merges and default-branch moves are refused; they use the merge card.",
    input: z.strictObject({
      method: z.enum(["POST", "PATCH", "PUT", "DELETE"]),
      path: pathSchema,
      body: z
        .string()
        .max(256 * 1024)
        .optional(),
    }),
  },
];

/**
 * Each kind's own REST API in the actions' words, and whether its runs are
 * the events an Automation rule looks at: GitHub's runs API, which GitLab's
 * pipelines are not, nor Bitbucket's (`docs/integrations.md`, "Bitbucket").
 * A Bitbucket Data Center server speaks its own API, whose paths start with
 * `/rest/` after the server's address.
 */
const KIND_API: Record<
  ApiDialect,
  {
    description: (action: IntegrationActionSpec, label: string) => string;
    runEvents: boolean;
  } | null
> = {
  github: {
    description: (action, label) => action.description.replaceAll("GitHub", label),
    runEvents: true,
  },
  gitlab: {
    description: (action) =>
      restDescription(action, "GitLab", "/api/v4", "/projects?membership=true"),
    runEvents: false,
  },
  bitbucket: {
    description: (action) =>
      // i18n-exempt: the product's name
      restDescription(action, "Bitbucket Cloud", "/2.0", "/repositories/{workspace}?role=member"),
    runEvents: false,
  },
  "bitbucket-data-center": {
    description: (action) =>
      restDescription(
        action,
        // i18n-exempt: the product's name
        "Bitbucket Data Center",
        // i18n-exempt: served to the model in the action's description
        "the server's address, starting with /rest/",
        "/rest/api/latest/repos?permission=REPO_WRITE",
        "/rest/api/latest/dashboard/pull-requests",
      ),
    runEvents: false,
  },
};

function restDescription(
  action: IntegrationActionSpec,
  name: string,
  after: string,
  example: string,
  another = "/user",
): string {
  return action.name === "read"
    ? `GET or HEAD one relative ${name} REST API path (the part after ${after}), such as ${example} or ${another}. JSON only; nextPath reads the next page.`
    : `POST, PATCH, PUT or DELETE one relative ${name} REST API path, with body as JSON text. The integration approval rule decides when it runs. Merges and default-branch moves require the merge card.`;
}

export function githubIntegration(
  options: GithubIntegrationOptions,
  target: {
    host: string;
    id: string;
    name: string;
    label: string;
    kind: SignInKind;
    /** The account this row is; absent for the default one, and for every kind but github.com. */
    account?: string | null;
  } = {
    host: INTEGRATIONS_SIGN_IN_HOST,
    id: GITHUB_ID,
    name: INTEGRATION_KIND_NAMES.github,
    label: "GitHub",
    kind: "github",
  },
): IntegrationBinding {
  const { host, id, name, label, kind } = target;
  const account = target.account ?? null;
  // A server running another product than the kind's public host (Bitbucket
  // Data Center) speaks its own REST API.
  const dialect = apiDialectAt(kind, host) ?? kind;
  const api = KIND_API[dialect];
  // Allow for this task covers adds and changes in one repository or project; removals and the project itself ask apart.
  const scope = api ? forgeScope(dialect) : undefined;
  const actions =
    api && scope
      ? ACTIONS.map((action) => ({
          ...action,
          scope,
          label: action.label.replaceAll("GitHub", label),
          description: api.description(action, label),
        }))
      : [];
  const lookRead = api?.runEvents ? options.gateway.readForLook : undefined;
  // The row's own account, so a second account's row reads and writes as it.
  const readForLook = lookRead ? (input: GithubReadInput) => lookRead(input, account) : undefined;
  const moved: MovedRepositories = new Map();
  return {
    kind: "github",
    identity: { id, name },
    connections: () => {
      const health = options.signIns.stateOf(host, account);
      if (health === undefined) return [];
      return [
        {
          id,
          account: options.signIns.loginOf(host, account),
          health,
          actions,
          ...(readForLook ? { events: [...GITHUB_RUN_EVENTS, ...GITHUB_RELEASE_EVENTS] } : {}),
        },
      ];
    },
    ...(readForLook
      ? {
          look: (
            _id: string,
            event: string,
            cursor: string | null,
            filter?: Record<string, string>,
          ) =>
            event === RELEASE_PUBLISHED
              ? lookForReleases(readForLook, cursor, filter, (options.now ?? Date.now)(), moved)
              : lookForRuns(readForLook, event, cursor, filter, (options.now ?? Date.now)(), moved),
        }
      : {}),
    ...(options.signIns.present
      ? { saved: () => options.signIns.present?.(host, account) ?? false }
      : {}),
    check: () => options.signIns.checkNow(host, account),
    remove: () => options.signIns.signOut(host, account),
    call: async (_id, action, input, caller) => {
      if (!api) throw new Error(`${label} offers no actions yet.`);
      if (caller.kind === "panel") {
        const { readAsPanel, writeAsPanel } = options.gateway;
        if (!readAsPanel || !writeAsPanel) throw new Error("panels cannot reach GitHub here.");
        return {
          text:
            action === "read"
              ? await readAsPanel(caller.panel.key, input as GithubReadInput, account)
              : await writeAsPanel(caller.panel.key, input as GithubWriteInput, account),
        };
      }
      if (action === "read") {
        const read = input as GithubReadInput;
        return {
          text:
            caller.kind === "task"
              ? await options.gateway.read(caller.taskId, read, { account })
              : await options.gateway.readAsSeat(read, account),
        };
      }
      return {
        text:
          caller.kind === "task"
            ? await options.gateway.write(caller.taskId, input as GithubWriteInput, { account })
            : await options.gateway.writeAsSeat(input as GithubWriteInput, account),
      };
    },
  };
}

/** The id of a GitHub account other than the default: its login, inside the published id shape. */
export function githubAccountIntegrationId(login: string): string {
  const lower = login.trim().toLowerCase();
  const digest = createHash("sha256").update(lower).digest("hex").slice(0, 12);
  return `${GITHUB_ID}-${lower.replace(/[^a-z0-9]/g, "-").slice(0, 26)}-${digest}`;
}

/**
 * github.com's sign-ins, one integration row per account
 * (`docs/integrations.md`, "GitHub"): the default account keeps the `github`
 * id every earlier build and every kept rule knows, and another account's id
 * comes from its login, as a host of its own does. Each row speaks with its
 * own account, so signing one out or checking one touches no other.
 */
export function githubAccountsIntegration(options: {
  signIns: GithubIntegrationOptions["signIns"] & {
    view: () => ForgesView;
    /** The hosts with a sign-in file, read without any file's contents; null where unknown. */
    presentHosts: () => string[] | null;
  };
  gateway: GithubIntegrationOptions["gateway"];
  now?: () => number;
}): IntegrationBinding {
  const HOST = INTEGRATIONS_SIGN_IN_HOST;
  const rows = () => options.signIns.view().signIns.filter((row) => row.host === HOST);
  const idOf = (row: { default?: boolean; account?: string | null }) =>
    row.default !== false ? GITHUB_ID : githubAccountIntegrationId(row.account ?? "");
  const bindingFor = (id: string) => {
    const row = rows().find((entry) => idOf(entry) === id);
    if (!row) throw new Error("That GitHub account is no longer signed in.");
    return githubIntegration(
      {
        signIns: options.signIns,
        gateway: options.gateway,
        ...(options.now ? { now: options.now } : {}),
      },
      {
        host: HOST,
        id,
        name:
          row.default !== false
            ? INTEGRATION_KIND_NAMES.github
            : `${INTEGRATION_KIND_NAMES.github} · ${row.login ?? row.account}`,
        label: "GitHub",
        kind: "github",
        account: row.account,
      },
    );
  };
  return {
    kind: "github",
    // The default account's id exists even while nothing is signed in, as it always has.
    identity: { id: GITHUB_ID, name: INTEGRATION_KIND_NAMES.github },
    many: true,
    connections: () =>
      rows().flatMap((row) => {
        const id = idOf(row);
        return bindingFor(id)
          .connections()
          .map((connection) => ({
            ...connection,
            name:
              row.default !== false
                ? INTEGRATION_KIND_NAMES.github
                : `${INTEGRATION_KIND_NAMES.github} · ${row.login ?? row.account}`,
          }));
      }),
    // From the store's own listing, never a view: no sign-in file is read to
    // tell whether one is here.
    saved: () => {
      const present = options.signIns.presentHosts();
      return present === null || present.includes(HOST);
    },
    check: async (id) => {
      await bindingFor(id).check?.(id);
    },
    remove: async (id) => {
      await bindingFor(id).remove?.(id);
    },
    call: (id, action, input, caller) => bindingFor(id).call(id, action, input, caller),
    look: async (id, event, cursor, filter) => {
      const look = bindingFor(id).look;
      if (!look) throw new Error("GitHub tells no events.");
      return look(id, event, cursor, filter);
    },
  };
}
