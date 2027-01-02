import { type AccountView, standingCutOff } from "./accounts";
import { isNeedsReauthRow } from "./credentialHealth";
import { gatewayMayNeedSignIn } from "./gatewayRefusal";
import { BEDROCK_PROVIDER_ID } from "./providers";
import type { QuotaProviderView, QuotaSnapshotView } from "./quota";

/**
 * Whether an account still has its sign-in, apart from whether its allowance
 * could be read: Settings' rows and what the first mate reads of an account
 * both ask here, so a failed reading never passes for a lost sign-in.
 */
// i18n-exempt: read by the first mate's model, never shown as is.
export type SignInState = "signed in" | "signed out";

type Held = Pick<AccountView, "providerId" | "connected" | "needsReauth" | "cutOff">;
type Row = Pick<QuotaProviderView, "status">;

/** The provider, or local proof, says the sign-in itself needs redoing. */
export function signInRefused(account: Held, row: Row | undefined): boolean {
  return (
    (row !== undefined && isNeedsReauthRow(row)) ||
    account.needsReauth === true ||
    (account.providerId === BEDROCK_PROVIDER_ID && account.cutOff?.class === "signed_out")
  );
}

/** A standing hold a sign-in may end, which an address's own refusal is not. */
export function holdNeedsSignIn(hold: AccountView["cutOff"]): boolean {
  return hold?.class === "signed_out" && (!hold.gateway || gatewayMayNeedSignIn(hold.gateway));
}

export function signInStateOf(account: Held, row: Row | undefined, now: number): SignInState {
  const lost =
    signInRefused(account, row) ||
    !account.connected ||
    holdNeedsSignIn(standingCutOff(account, now));
  // i18n-exempt: read by the first mate's model, never shown as is.
  return lost ? "signed out" : "signed in";
}

/** Each account's sign-in by its id, over one computer's accounts and its newest reading. */
export function signInStates(
  accounts: readonly (Held & Pick<AccountView, "id">)[],
  rows: readonly QuotaProviderView[] | undefined,
  now: number,
): ReadonlyMap<string, SignInState> {
  return new Map(
    accounts.map((account) => [
      account.id,
      signInStateOf(
        account,
        rows?.find((row) => row.accountId === account.id),
        now,
      ),
    ]),
  );
}

/** An account's sign-in and, apart from it, when its allowance was last read. */
export function accountFacts(
  account: Held & Pick<AccountView, "id">,
  rows: readonly QuotaProviderView[] | undefined,
) {
  const row = rows?.find(({ accountId }) => accountId === account.id);
  return {
    signIn: signInStateOf(account, row, Date.now()),
    ...(row?.measuredAt !== undefined
      ? { allowanceReadAt: new Date(row.measuredAt).toISOString() }
      : {}),
  };
}

/** The allowance reading with each row's sign-in beside it, for the first mate. */
export function usageWithSignIns(
  usage: QuotaSnapshotView | null,
  accounts: readonly AccountView[],
) {
  return (
    usage && {
      ...usage,
      providers: usage.providers.map((row) => {
        const account = accounts.find(({ id }) => id === row.accountId);
        return account ? { ...row, ...accountFacts(account, usage.providers) } : row;
      }),
    }
  );
}
