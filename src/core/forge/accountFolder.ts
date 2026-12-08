import { createHash } from "node:crypto";

/**
 * A login as its folder is named: GitHub's and GitLab's own letters, in lower
 * case. A login no folder can hold - an email a host answers with, such as
 * Bitbucket Data Center's - keeps its readable part and a digest of the whole,
 * the way an integration id folds a host, so the account is kept rather than
 * refused.
 */
export function accountFolder(login: string): string {
  const lower = login.trim().toLowerCase();
  if (isAccountFolder(lower)) return lower;
  const readable = lower
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  const digest = createHash("sha256").update(lower).digest("hex").slice(0, 8);
  return `${readable || "account"}-${digest}`;
}

export function isAccountFolder(name: string): boolean {
  return /^[a-z0-9][a-z0-9_.-]{0,99}$/.test(name);
}
