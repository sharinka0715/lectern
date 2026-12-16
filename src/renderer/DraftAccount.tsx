// A new Codex or Antigravity chat's account row: the account the folder's machine uses for the CLI now, its usage,
// and the switch dialog (AccountSwitchDialog.tsx) — one of the two places accounts are switched (Settings is the other).
import { t } from "../shared/i18n";
import type { Workspace } from "../shared/types";
import { fullAccountName } from "../shared/accounts";
import { machineReachable, useMachineAccount, type AccountMachine } from "./accounts-state";
import { Avatar, CliMark, SourceLine, UsageBlock, cliName } from "./account-parts";
import { routeText } from "./account-routes";
import { openAccountDialog, switchBlock } from "./AccountSwitchDialog";
import { machineNameOf } from "./accounts-state";

export function DraftAccount({ workspace, machineName, disabled }: { workspace: Workspace; machineName: string; disabled?: boolean }) {
  const found = useMachineAccount(workspace, true);
  if (!found) return null;
  const { cli, entry, record, key, endpoint } = found;
  const machine: AccountMachine = { key, name: endpoint.kind === "local" ? t("accounts.local") : machineName, endpoint, local: endpoint.kind === "local" };
  const blocked = switchBlock(entry, cli);
  const canOpen = !!entry && !blocked && entry.route !== "missing" && machineReachable(machine);
  return <div className="draft-account" data-cli={cli} data-account={record?.email ?? ""}>
    <div className="draft-account-head">
      <span className="draft-account-label"><CliMark cli={cli} size={13} />{t("accounts.draftLabel", { cli: cliName(cli) })}</span>
      {record ? <span className="draft-account-who"><Avatar account={record} size="s" /><strong>{fullAccountName(record)}</strong></span>
        : <span className="draft-account-note">{!entry ? t("accounts.draftReading") : blocked ?? routeText(entry, cli)}</span>}
      {canOpen && <button type="button" className="secondary-button acct-small-button draft-account-action" disabled={disabled}
        onClick={() => openAccountDialog({ machine, cli, mode: record || entry?.saved.length ? "switch" : "login" })}>
        {record || entry?.saved.length ? t("accounts.draftSwitch") : t("accounts.draftSignIn")}</button>}
    </div>
    {record && !blocked && <div className="draft-account-usage">
      <UsageBlock usage={record.usage} bare />
      <SourceLine usage={record.usage} machineName={machineNameOf} short />
    </div>}
  </div>;
}
