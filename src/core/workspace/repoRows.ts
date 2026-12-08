import { type BatchRecord, batchRecordSchema, normalizeBatchRecord } from "@shared/batches";
import { contributionRouteSchema } from "@shared/contributions";
import { decisionCardsOf } from "@shared/decisionCards";
import { type ForgeKind, forgeOf } from "@shared/forge";
import { placementRequirementsSchema } from "@shared/placement";
import {
  type NoChecksRecord,
  noChecksRecordSchema,
  type RepoDelivery,
  type RepoKind,
  type RepoSetupKind,
  type RepoView,
  type ReviewGateRecord,
  repoHostFrom,
  reviewGateRecordSchema,
} from "@shared/repos";
import type { Rigor } from "@shared/rigor";
import { forgeAccountOf } from "./repoForgeAccounts";

/**
 * A repository's row as the registry's queries read it (`RepoRegistry`): its
 * columns, and the one reader that turns a row into a project. Kept beside the
 * registry so the file that writes rows stays about writing them.
 */

/** The columns every read of a repository's row names, in the order the row type holds them. */
// i18n-exempt: SQL column names, never shown
export const ROW_COLUMNS =
  "id, name, path, setup_kind, kind, origin, forge_kind, forge_host, forge_account, delivery, autonomy, rigor, runs_on, placement_requirements_json, scope, contribution_json, batch_json, no_checks_json, batch_gap_minutes, contributor_disclosure, file_settings_json, review_gate_json, decision_cards, working_branch";

export type Row = {
  id: string;
  name: string;
  path: string;
  setup_kind: RepoSetupKind;
  kind: RepoKind;
  origin: string | null;
  forge_kind: ForgeKind | null;
  forge_host: string | null;
  forge_account?: string | null;
  delivery: RepoDelivery;
  autonomy: number;
  rigor: Rigor | null;
  scope: string | null;
  runs_on: string | null;
  placement_requirements_json?: string | null;
  contribution_json?: string | null;
  batch_json?: string | null;
  no_checks_json?: string | null;
  batch_gap_minutes?: number | null;
  contributor_disclosure?: string | null;
  decision_cards?: string | null;
  file_settings_json?: string | null;
  review_gate_json?: string | null;
  working_branch?: string | null;
};

export function fromRow(
  row: Row,
  readBatch: (json: string) => { batch?: BatchRecord } = batchOf,
): RepoView {
  const contribution = row.contribution_json ? JSON.parse(row.contribution_json) : null;
  return {
    id: row.id,
    name: row.name,
    scope: row.scope,
    ...(row.contribution_json != null ? { contributionChecked: true } : {}),
    ...(contribution ? { contribution: contributionRouteSchema.parse(contribution) } : {}),
    path: row.path,
    setupKind: row.setup_kind,
    kind: row.kind,
    origin: row.origin,
    // Where the project lives is stamped at insert or approved address change; a row
    // written without it reads its origin the same way the stamp would.
    host: repoHostFrom(
      row.forge_kind ? { kind: row.forge_kind, host: row.forge_host } : forgeOf(row.origin),
    ),
    ...(row.forge_account ? forgeAccountOf(row.forge_account) : {}),
    delivery: row.delivery,
    autonomy: row.autonomy === 1,
    rigor: row.rigor,
    runsOn: row.runs_on ?? null,
    ...(row.placement_requirements_json && row.placement_requirements_json !== "null"
      ? {
          placementRequirements: placementRequirementsSchema.parse(
            JSON.parse(row.placement_requirements_json),
          ),
        }
      : {}),
    ...(row.batch_json ? readBatch(row.batch_json) : {}),
    ...(row.no_checks_json ? noChecksOf(row.no_checks_json) : {}),
    ...(row.batch_gap_minutes ? { batchGap: row.batch_gap_minutes } : {}),
    ...(row.contributor_disclosure != null
      ? { contributorDisclosure: row.contributor_disclosure }
      : {}),
    ...(row.review_gate_json ? reviewGateOf(row.review_gate_json) : {}),
    decisionCards: decisionCardsOf(row.decision_cards),
    ...(row.working_branch ? { workingBranch: row.working_branch } : {}),
  };
}

/** Whether the project's merges need a review; a garbled value reads as nothing said, so pull requests open ready. */
function reviewGateOf(json: string): { reviewGate?: ReviewGateRecord } {
  try {
    const parsed = reviewGateRecordSchema.safeParse(JSON.parse(json));
    return parsed.success ? { reviewGate: parsed.data } : {};
  } catch {
    return {};
  }
}

/** The record that the project runs no checks; a garbled value reads as none, so checks hold. */
function noChecksOf(json: string): { noChecks?: NoChecksRecord } {
  try {
    const parsed = noChecksRecordSchema.safeParse(JSON.parse(json));
    return parsed.success ? { noChecks: parsed.data } : {};
  } catch {
    return {};
  }
}

/** The saved line and open batch; a garbled value reads as none. */
export function batchOf(json: string): { batch?: BatchRecord } {
  try {
    const parsed = batchRecordSchema.safeParse(JSON.parse(json));
    return parsed.success ? { batch: normalizeBatchRecord(parsed.data) } : {};
  } catch {
    return {};
  }
}
