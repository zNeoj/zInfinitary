import { commitIdentitySchema, type ForgeSignInView } from "@shared/forges";
import * as m from "@shared/i18n/messages.generated";
import { useId, useState } from "react";
import { Button, Input } from "../design";

/** The element a row's Commit identity item opens: one per host and account. */
export function identityAnchor(host: string, account?: string | null): string {
  return `commit-identity-${host}${account ? `:${account}` : ""}`;
}

export function CommitIdentity({
  connection,
  deviceId,
  account,
}: {
  connection: Pick<
    ForgeSignInView,
    "host" | "commitIdentity" | "identityRevision" | "suggestedIdentity"
  >;
  deviceId?: string;
  /** The account this identity is saved for; absent for the default account. */
  account?: string | null;
}) {
  const id = useId();
  const saved = connection.commitIdentity;
  const pair = saved && saved !== "unreadable" ? saved : null;
  // An account with no identity yet offers GitHub's private address, which no
  // commit can use to expose the person's real one; one Save keeps it.
  const suggested = pair ? null : (connection.suggestedIdentity ?? null);
  const [name, setName] = useState(pair?.name ?? suggested?.name ?? "");
  const [email, setEmail] = useState(pair?.email ?? suggested?.email ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const revision = connection.identityRevision;
  if (saved === undefined || !revision) return null;
  const parsed = commitIdentitySchema.safeParse({ name, email });
  const save = async (value: typeof pair) => {
    setBusy(true);
    setError(false);
    try {
      await window.infinitary.forges.setCommitIdentity(
        connection.host,
        value,
        revision,
        deviceId,
        account ?? undefined,
      );
      setName(value?.name ?? "");
      setEmail(value?.email ?? "");
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <details
      className="fm-connect-aside fm-forges-aside"
      id={identityAnchor(connection.host, account)}
      data-commit-identity={`${connection.host}${account ? `:${account}` : ""}`}
    >
      <summary data-commit-identity-summary="">
        {m.settingsForgeCommitIdentitySummary({
          identity:
            saved === "unreadable"
              ? m.settingsForgeCommitUnreadable()
              : pair
                ? `${pair.name} <${pair.email}>`
                : m.settingsForgeCommitDefault(),
        })}
      </summary>
      <form
        className="fm-forges-identity-fields"
        onSubmit={(event) => {
          event.preventDefault();
          if (parsed.success && !busy) void save(parsed.data);
        }}
      >
        <label htmlFor={`${id}-name`}>
          {m.settingsAddProjectName()}
          <Input
            id={`${id}-name`}
            value={name}
            required
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label htmlFor={`${id}-email`}>
          {m.settingsForgeCommitEmail()}
          <Input
            mono
            id={`${id}-email`}
            type="email"
            value={email}
            required
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>
        <div className="fm-forges-aside-actions">
          <Button type="submit" size="sm" disabled={busy || !parsed.success}>
            {m.settingsAutomationSave()}
          </Button>
          {saved !== null && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => void save(null)}
            >
              {m.settingsForgeCommitDefault()}
            </Button>
          )}
        </div>
        {suggested && (
          <p style={{ fontSize: "var(--text-sm)", color: "var(--fg-3)" }}>
            {m.settingsForgeSuggestedIdentity()}
          </p>
        )}
        {error && <p role="alert">{m.settingsForgeCommitSaveFailed()}</p>}
      </form>
    </details>
  );
}
