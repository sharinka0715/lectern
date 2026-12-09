import { useEffect, useState } from "react";
import { Loader2, Monitor, Server } from "lucide-react";
import { t, type MessageKey } from "../shared/i18n";
import type { HistoryTarget } from "../shared/types";
import { checkSshMachines, connectSshMachine, useMachineConnections, type MachineConnection, type SshMachine } from "./ssh-machines";

export interface DiscoverMachine { target: HistoryTarget; name: string }

const STATES: Record<MachineConnection["state"], MessageKey> = {
  ok: "dialogs.machineReady", checking: "dialogs.machineChecking", disconnected: "dialogs.machineOffline",
  login: "dialogs.machineLogin", unreachable: "dialogs.machineUnreachable", unsupported: "dialogs.machineUnsupported",
};

/** The first step of "Discover conversations": this computer (not where Lectern works over SSH only) or an
 * SSH machine Lectern knows. A connected one (its check passed) is chosen at once; one not connected, or
 * needing a sign-in, can be connected from here and is then chosen. */
export function DiscoverMachinePicker({ local, machines, onPick }: { local: boolean; machines: SshMachine[]; onPick(machine: DiscoverMachine): void }) {
  const status = useMachineConnections();
  const [connecting, setConnecting] = useState<string>();
  // Machines not checked yet in this window (a status already known is kept).
  useEffect(() => { void checkSshMachines(machines); }, []);
  const connect = async (machine: SshMachine, target: HistoryTarget) => {
    setConnecting(machine.key);
    try { if (await connectSshMachine({ host: machine.host, ...(machine.port && { port: machine.port }) }, machine.name)) onPick({ target, name: machine.name }); }
    finally { setConnecting(undefined); }
  };
  return <div className="discover-machines" role="list" aria-label={t("dialogs.machines")}>
    {local && <div role="listitem" className="discover-machine-row">
      <button type="button" className="discover-machine" data-machine="local" onClick={() => onPick({ target: { kind: "local" }, name: t("dialogs.thisComputer") })}>
        <Monitor size={18} aria-hidden="true" />
        <span className="discover-machine-text"><strong>{t("dialogs.thisComputer")}</strong></span>
      </button>
    </div>}
    {machines.map(machine => {
      const state = status(machine.key)?.state, ready = state === "ok", target: HistoryTarget = { kind: "ssh", host: machine.host, ...(machine.port && { port: machine.port }) };
      const address = `${machine.host}${machine.port ? `:${machine.port}` : ""}`;
      return <div role="listitem" className="discover-machine-row" key={machine.key}>
        <button type="button" className="discover-machine" data-machine={machine.key} data-state={state ?? "checking"} disabled={!ready || !!connecting}
          onClick={() => onPick({ target, name: machine.name })}>
          <Server size={18} aria-hidden="true" />
          <span className="discover-machine-text">
            <strong>{machine.name}</strong>
            {machine.name !== address && <small>{address}</small>}
          </span>
          <span className="discover-machine-state">{(!state || state === "checking") && <Loader2 size={13} className="rotating" aria-hidden="true" />}
            {t(STATES[state ?? "checking"])}</span>
        </button>
        {state && !ready && state !== "checking" && state !== "unsupported" && <button type="button" className="secondary-button"
          disabled={!!connecting} onClick={() => void connect(machine, target)}>
          {connecting === machine.key ? <Loader2 size={14} className="rotating" aria-hidden="true" /> : null}{t("dialogs.connectMachine")}
        </button>}
      </div>;
    })}
    {!machines.length && <p className="field-hint discover-machines-empty">{t("dialogs.noRemoteMachines")}</p>}
  </div>;
}
