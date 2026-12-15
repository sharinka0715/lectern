// What the screens say about how a machine's CLI is signed in when there is no account to switch, or why Lectern
// cannot switch it (shared/accounts.ts AccountRoute, AccountUnsupported).
import { t, type MessageKey } from "../shared/i18n";
import type { AccountCli, AccountRoute, AccountUnsupported, MachineCliAccounts } from "../shared/accounts";
import { cliName } from "./account-parts";

const REASONS: Record<AccountUnsupported, MessageKey> = {
  "keyring-linux": "accounts.reasonKeyringLinux", "keyring-remote-mac": "accounts.reasonKeyringRemoteMac", "agy-remote-mac": "accounts.reasonAgyRemoteMac",
  "secrets-backend": "accounts.reasonKeyringLinux", symlink: "accounts.reasonSymlink", elsewhere: "accounts.reasonElsewhere",
};
const ROUTES: Partial<Record<AccountRoute, MessageKey>> = {
  apikey: "accounts.routeApikey", custom: "accounts.routeCustom", gateway: "accounts.routeGateway", adc: "accounts.routeAdc", other: "accounts.routeOther",
  "signed-out": "accounts.routeSignedOut", missing: "accounts.routeMissing", unknown: "accounts.routeUnknown", unverified: "accounts.routeUnverified",
  unsupported: "accounts.routeOther",
};

export const reasonText = (reason: AccountUnsupported | string, cli: AccountCli) =>
  reason in REASONS ? t(REASONS[reason as AccountUnsupported], { cli: cliName(cli) }) : t(ROUTES[reason as AccountRoute] ?? "accounts.routeOther", { cli: cliName(cli) });

/** The machine's CLI: why it cannot be switched, else how it is signed in (when that is no account). */
export function routeText(entry: Pick<MachineCliAccounts, "route" | "reason">, cli: AccountCli): string {
  return entry.reason ? reasonText(entry.reason, cli) : t(ROUTES[entry.route] ?? "accounts.routeOther", { cli: cliName(cli) });
}
