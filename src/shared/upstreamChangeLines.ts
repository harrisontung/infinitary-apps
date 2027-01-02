import { z } from "zod";
import {
  type ContributionRoute,
  contributesUpstream,
  contributionOriginMatches,
} from "./contributions";
import { type ForgeKind, forgeOf, sameRequestLink } from "./forge";
import type { RepoHost } from "./repos";

const commit = z.string().regex(/^[a-f0-9]{40}$/i);

export const pullDiffSchema = z.object({
  /** The target tip returned as base.sha, not the comparison merge base. */
  target: commit,
  added: z.number().int().nonnegative(),
  deleted: z.number().int().nonnegative(),
  files: z.number().int().nonnegative(),
});
export type PullDiff = z.infer<typeof pullDiffSchema>;

/** GitHub's numbered pull reading, kept separately from local Git measurements. */
export const upstreamChangeLinesSchema = pullDiffSchema.extend({
  source: z.literal("github"),
  origin: z.string(),
  number: z.number().int().positive(),
  baseRepoId: z.number().int().positive().optional(),
  requestUrl: z.string().url().optional(),
  head: commit,
  baseBranch: z.string().min(1),
  at: z.number(),
});
export type UpstreamChangeLines = z.infer<typeof upstreamChangeLinesSchema>;

type ContributionDelivery = {
  contribution?: ContributionRoute;
  prNumber?: number;
  prUrl?: string;
  prBase?: string;
  upstreamLines?: UpstreamChangeLines;
  contributionRead?: { id: string; kind: ForgeKind };
  checkTarget?: { host: string; owner: string; name: string; number: number; branch: string };
};

export function displaysPinnedContribution(
  delivery: ContributionDelivery | null | undefined,
  branch?: string,
): boolean {
  const route = delivery?.contribution;
  if (!route || !contributesUpstream(route)) return false;
  const upstream = forgeOf(route.upstream.origin);
  const selected = delivery?.checkTarget;
  if (
    selected &&
    (selected.branch !== branch ||
      selected.host !== upstream.host ||
      `${selected.owner}/${selected.name}`.toLowerCase() !==
        route.upstream.fullName.toLowerCase() ||
      selected.number !== delivery?.prNumber)
  )
    return false;
  return true;
}

export function pinnedContributionKind(
  delivery: ContributionDelivery | null | undefined,
  projectHost?: RepoHost,
): ForgeKind {
  const upstream = forgeOf(delivery?.contribution?.upstream.origin);
  return projectHost?.name && projectHost.kind !== "git" && projectHost.name === upstream.host
    ? projectHost.kind
    : (delivery?.contributionRead?.kind ?? upstream.kind);
}

export function usesGitHubContributionLines(
  delivery: ContributionDelivery | null | undefined,
  branch?: string,
  projectHost?: RepoHost,
): boolean {
  return (
    displaysPinnedContribution(delivery, branch) &&
    pinnedContributionKind(delivery, projectHost) === "github"
  );
}

export function contributionRequestMatches(
  delivery: ContributionDelivery | null | undefined,
  number: number,
  url: string | null | undefined,
  baseRepoId?: number,
): boolean {
  const route = delivery?.contribution;
  if (!contributesUpstream(route) || !route || delivery?.prNumber !== number) return false;
  const target = forgeOf(route.upstream.origin);
  if (baseRepoId !== undefined) {
    const project = url?.replace(/\/pull\/\d+\/?(?:[?#].*)?$/i, "");
    return (
      baseRepoId === route.upstream.id &&
      forgeOf(project).host === target.host &&
      sameRequestLink(url, `${project}/pull/${number}`)
    );
  }
  return (
    sameRequestLink(url, `https://${target.host}/${route.upstream.fullName}/pull/${number}`) &&
    sameRequestLink(url, delivery.prUrl)
  );
}

/** A head match alone cannot distinguish another request or a retargeted comparison. */
export function contributionLinesAt(
  delivery: ContributionDelivery | null | undefined,
  head: string | undefined,
): UpstreamChangeLines | undefined {
  const reading = upstreamChangeLinesSchema.safeParse(delivery?.upstreamLines);
  if (!reading.success || !head || !delivery?.contribution) return undefined;
  const lines = reading.data;
  return lines.head === head &&
    lines.baseBranch === delivery.prBase &&
    contributionRequestMatches(delivery, lines.number, delivery.prUrl, lines.baseRepoId) &&
    (lines.baseRepoId === undefined || sameRequestLink(lines.requestUrl, delivery.prUrl)) &&
    contributionOriginMatches(delivery.contribution.upstream, lines.origin, "github")
    ? lines
    : undefined;
}
