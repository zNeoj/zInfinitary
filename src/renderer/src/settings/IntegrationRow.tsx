import { changeRequestHostAt } from "@shared/forgeKinds";
import { FORGE_CLI_WORDS, FORGE_SECTION_WORDS } from "@shared/forges";
import * as m from "@shared/i18n/messages.generated";
import {
  INTEGRATION_KIND_NAMES,
  INTEGRATIONS_MCP_WORDS,
  INTEGRATIONS_SIGN_IN_HOST,
  type IntegrationView,
} from "@shared/integrations";
import { useRef } from "react";
import { Badge, Button, RowMenu, StatusDot, type StatusDotTone } from "../design";
import { forgeRowView } from "./ForgeSection";
import { type GoogleClientState, googleNextWords } from "./GoogleClientSetup";

/**
 * "as octo · 2 actions", or what an MCP server runs: "npx -y @scope/notes ·
 * 3 actions"; a paused one says so first, and a sign-in through GitHub CLI
 * says so after who it is: "as octo · through GitHub CLI · 2 actions".
 */
export function integrationRowSub(integration: IntegrationView, way?: "cli"): string {
  const on = integration.actions.filter((action) => action.enabled).length;
  const actions = m.settingsIntegrationsActionCount({ count: on });
  const who = integration.account
    ? m.settingsIntegrationsAs({ account: integration.account })
    : null;
  return [
    integration.paused ? m.settingsIntegrationsPaused() : null,
    // A server's row names its kind; a kind's public host listed among its servers (gitlab.com) needs none.
    integration.host && !changeRequestHostAt(integration.host)?.publicHostIsServerRow
      ? INTEGRATION_KIND_NAMES[integration.kind]
      : null,
    who,
    way === "cli" ? FORGE_CLI_WORDS.through : null,
    integration.runs,
    actions,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** A row's dot and its words: a sign-in's for a kind that signs in, a connection's for an MCP server. */
function integrationRowView(
  integration: IntegrationView,
  way?: "cli",
): {
  tone: StatusDotTone;
  label: string;
  reauth: boolean;
  badge: string;
  problem: string | null;
} {
  if (integration.kind !== "mcp") {
    const row = forgeRowView({ name: integration.name, state: integration.health });
    return {
      ...row,
      badge: m.settingsIntegrationsSignedIn(),
      problem: row.reauth
        ? way === "cli"
          ? FORGE_CLI_WORDS.reauth
          : FORGE_SECTION_WORDS.reauth
        : null,
    };
  }
  // Held by the administrator's policy: it does not start, whatever its health says.
  if (integration.held) {
    const held = m.integrationsMcpHeld();
    return { tone: "danger", label: held, reauth: false, badge: held, problem: held };
  }
  // A server whose sign-in ended signs in again from its row.
  if (integration.signIn && integration.health === "needs_reauth") {
    const signedOut = m.integrationsMcpNeedsSignIn();
    return {
      tone: "danger",
      label: signedOut,
      reauth: true,
      badge: INTEGRATIONS_MCP_WORDS.connected,
      problem: signedOut,
    };
  }
  const problem = integration.health === "unavailable" ? m.settingsIntegrationsUnreachable() : null;
  return {
    tone:
      integration.health === "ok" ? "ok" : integration.health === "unavailable" ? "danger" : "ring",
    label: problem ?? INTEGRATIONS_MCP_WORDS.connected,
    reauth: false,
    badge: INTEGRATIONS_MCP_WORDS.connected,
    problem,
  };
}

export function IntegrationRow({
  integration,
  client,
  onClient,
  clientChecking = false,
  way,
  isDefault,
  defaultBadge = false,
  onUseAsDefault,
  onIdentity,
  open,
  busy,
  onToggle,
  onSignIn,
  onCheck,
  onPause,
  onRemove,
  onEditCommand,
}: {
  integration: IntegrationView;
  /** A GitHub account row: whether this account is the one the app uses when none is named. */
  isDefault?: boolean | undefined;
  /** Mark this row as the default account, once there is more than one to tell apart. */
  defaultBadge?: boolean;
  onUseAsDefault?: (() => void) | undefined;
  /** Opens this row's commit identity form. */
  onIdentity?: (() => void) | undefined;
  /** Google's client state, which outranks the row's health, and its one next step. */
  client?: GoogleClientState | undefined;
  onClient?: () => void;
  /** The row's return check asks Google again after its Google Cloud step. */
  clientChecking?: boolean;
  /** The sign-in is GitHub CLI's: signed in again there, so the row offers Check now. */
  way?: "cli" | undefined;
  open: boolean;
  busy: boolean;
  onToggle: () => void;
  onSignIn: () => void;
  onCheck: () => void;
  onPause: (paused: boolean) => void;
  onRemove: () => void;
  onEditCommand?: ((trigger: HTMLButtonElement) => void) | undefined;
}) {
  const row = integrationRowView(integration, way);
  const menu = useRef<HTMLSpanElement>(null);
  return (
    <div
      className="fm-forges-row"
      data-integration-row={integration.id}
      data-integration-state={integration.health}
      // GitHub's row is the github.com sign-in's own row, marked as the forge rows are.
      {...(integration.kind === "github" || integration.host
        ? {
            "data-forge-row": integration.host ?? INTEGRATIONS_SIGN_IN_HOST,
            "data-forge-state": integration.health,
          }
        : {})}
    >
      <span className="fm-forges-dot">
        <StatusDot
          tone={
            integration.paused ? "idle" : client && client.tone !== "quiet" ? client.tone : row.tone
          }
          label={
            integration.paused
              ? m.settingsIntegrationsPaused()
              : client && client.tone !== "quiet"
                ? client.words
                : row.label
          }
          nativeTitle={
            (!client || client.tone === "quiet") &&
            row.label !== row.badge &&
            !row.reauth &&
            row.problem === null
          }
          focusable
        />
      </span>
      <button
        type="button"
        className="fm-integrations-toggle"
        data-integration-toggle={integration.id}
        aria-expanded={open}
        aria-label={
          open
            ? m.settingsIntegrationsRowExpanded({ name: integration.name })
            : m.settingsIntegrationsRowCollapsed({ name: integration.name })
        }
        onClick={onToggle}
      >
        <span className="fm-forges-name">{integration.name}</span>
        {defaultBadge && <Badge tone="outline">{m.settingsForgeDefaultAccount()}</Badge>}
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          style={{ transform: open ? "rotate(180deg)" : "none" }}
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      <span className="fm-forges-who">
        {client ? (
          <span className="fm-forges-state" data-tone={client.tone} data-integration-client="">
            {client.words}
          </span>
        ) : row.problem ? (
          <span className="fm-forges-state" data-tone="danger">
            {row.problem}
          </span>
        ) : integration.paused ? (
          <Badge tone="outline">{m.settingsIntegrationsPaused()}</Badge>
        ) : (
          <Badge tone="ok">{row.badge}</Badge>
        )}
        <span className="fm-forges-sub">{integrationRowSub(integration, way)}</span>
      </span>
      <span className="fm-forges-action">
        {client && (
          <Button
            // A sign-in that left Drive out still works, so its step waits quietly.
            variant={client.tone === "quiet" ? "secondary" : "primary"}
            size="sm"
            pending={busy || clientChecking}
            pendingLabel={
              clientChecking ? m.integrationsGoogleChecking() : m.settingsIntegrationsStarting()
            }
            data-integration-client-next={client.next}
            onClick={onClient}
          >
            {googleNextWords(client.next)}
          </Button>
        )}
        {!client && row.reauth && way === "cli" && (
          <Button variant="primary" size="sm" onClick={onCheck}>
            {m.settingsIntegrationsCheckNow()}
          </Button>
        )}
        {!client && row.reauth && way !== "cli" && (
          <Button
            variant="primary"
            size="sm"
            pending={busy}
            pendingLabel={m.settingsIntegrationsStarting()}
            onClick={onSignIn}
          >
            {m.settingsIntegrationsSignInAgain()}
          </Button>
        )}
      </span>
      <span className="fm-forges-menu" ref={menu}>
        <RowMenu
          label={m.settingsIntegrationsActionsLabel({ name: integration.name })}
          items={[
            // Its on/off setting first, as a switch, then its action (design skill RowMenu, "Settings").
            {
              id: "pause",
              label: m.settingsMenuPaused(),
              checked: integration.paused === true,
              detail: m.settingsIntegrationsPauseDetail(),
              onSelect: () => onPause(!integration.paused),
            },
            ...(isDefault === false && onUseAsDefault
              ? [
                  {
                    id: "use-as-default",
                    label: m.settingsForgeUseAsDefault(),
                    onSelect: onUseAsDefault,
                  },
                ]
              : []),
            ...(onIdentity
              ? [
                  {
                    id: "commit-identity",
                    label: m.settingsForgeCommitIdentityMenu(),
                    onSelect: onIdentity,
                  },
                ]
              : []),
            { separator: true },
            ...(integration.kind === "mcp" && integration.signIn
              ? [{ id: "sign-in", label: m.settingsIntegrationsSignInAgain(), onSelect: onSignIn }]
              : []),
            { id: "check", label: m.settingsIntegrationsCheckNow(), onSelect: onCheck },
            ...(onEditCommand
              ? [
                  {
                    id: "edit-command",
                    label: m.integrationsMcpEditCommand(),
                    onSelect: () => {
                      const trigger = menu.current?.querySelector<HTMLButtonElement>(
                        'button[aria-haspopup="menu"]',
                      );
                      if (trigger) onEditCommand(trigger);
                    },
                  },
                ]
              : []),
            { separator: true },
            {
              id: "remove",
              label:
                integration.kind === "mcp"
                  ? INTEGRATIONS_MCP_WORDS.remove
                  : m.settingsIntegrationsSignOutRemove(),
              tone: "danger",
              onSelect: onRemove,
            },
          ]}
        />
      </span>
    </div>
  );
}
