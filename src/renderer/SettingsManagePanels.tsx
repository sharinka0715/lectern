import { useEffect, useState, type FormEvent } from "react";
import { onDisplayTick } from "./display-clock";
import { ArchiveRestore, ArrowDown, ArrowUp, Check, FileInput, LogIn, Pencil, Plus, Trash2 } from "lucide-react";
import { SHOWN_CLIS } from "../shared/cli-kinds";
import { dateTimeText, t } from "../shared/i18n";
import type { SshMasterState } from "../shared/ssh-connections";
import type { Workspace } from "../shared/types";
import { agentConnections, agentField, agentLabel, agentWorkspaces, profileAgent } from "./agents";
import { CliSwitch } from "./CliSwitch";
import { showToast } from "./ContextMenu";
import {
  archiveKey,
  moveProject,
  orderProjects,
  restoreSessions,
  setDesktop,
  sidebarMerged,
  useDesktopState,
  validHost,
  type AgentKind,
  type ConnectionProfile,
} from "./desktop-state";
import { reportActionError } from "./diagnostics";
import { SshConfigImportDialog } from "./SshConfigImportDialog";
import { SshConnectionSetting } from "./SshConnectionSetting";
import { openSshLogin } from "./ssh-login";
import {
  connectSshMachine,
  disconnectSshMachine,
  setMachineConnection,
  sshDisconnectHint,
  sshMachines,
  useMachineConnections,
  type SshMachine,
} from "./ssh-machines";
import { workspaceMachines } from "./workspace-machines";

export function MachinesAndProjectsPanel({
  workspaces,
  agent,
  platform,
  demo,
  newMachineSeq,
  onNewMachineDone,
}: {
  workspaces: Workspace[];
  agent: AgentKind;
  platform: string;
  demo?: boolean;
  /** Increments whenever the caller explicitly asked to open the "add SSH machine" form. */
  newMachineSeq: number;
  onNewMachineDone?(): void;
}) {
  const settings = useDesktopState();
  const merged = sidebarMerged(settings);
  const [listAgent, setListAgent] = useState<AgentKind>(agent);
  const shownAgent = merged ? listAgent : agent;
  const connectionOf = useMachineConnections();
  const [editing, setEditing] = useState<ConnectionProfile | undefined>(newMachineSeq > 0 ? { id: "", name: "", host: "" } : undefined);
  const [autoCloseOnSave, setAutoCloseOnSave] = useState(newMachineSeq > 0);
  const [connectionError, setConnectionError] = useState("");
  const [importingSsh, setImportingSsh] = useState(false);

  useEffect(() => {
    if (newMachineSeq > 0) {
      setEditing({ id: "", name: "", host: "" });
      setAutoCloseOnSave(true);
      setConnectionError("");
    }
  }, [newMachineSeq]);

  const sorted = orderProjects(agentWorkspaces(workspaces, shownAgent), settings.projectOrder);
  const tabConnections = agentConnections(settings.connections, shownAgent);

  function submitConnection(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fields = new FormData(e.currentTarget);
    const name = String(fields.get("name")).trim();
    const host = String(fields.get("host")).trim();
    const portText = String(fields.get("port")).trim();
    const port = portText ? Number(portText) : undefined;
    if (!validHost(host) || (port !== undefined && (!/^\d+$/.test(portText) || port < 1 || port > 65535))) {
      setConnectionError(t("prefs.invalidHost"));
      return;
    }
    const value: ConnectionProfile = {
      id: editing?.id || crypto.randomUUID(),
      name: name || host,
      host,
      port,
      ...agentField(editing?.id ? profileAgent(editing) : shownAgent),
    };
    const saved = (cli: AgentKind) => settings.connections.some(c => c.id !== value.id && c.host === host && c.port === port && profileAgent(c) === cli);
    const others = merged && !editing?.id ? SHOWN_CLIS.filter(cli => cli !== profileAgent(value) && !saved(cli)) : [];
    if (saved(profileAgent(value)) && !others.length) {
      setConnectionError(t("prefs.machineSaved"));
      return;
    }
    const exists = settings.connections.some(c => c.id === value.id);
    const { agent: _, ...plain } = value;
    const added = [...(saved(profileAgent(value)) ? [] : [value]), ...others.map(cli => ({ ...plain, id: crypto.randomUUID(), ...agentField(cli) }))];
    setDesktop({
      connections: exists
        ? settings.connections.map(c => (c.id === value.id ? value : c))
        : [...settings.connections, ...added],
    });
    setEditing(undefined);
    setConnectionError("");
    if (autoCloseOnSave) {
      setAutoCloseOnSave(false);
      onNewMachineDone?.();
    }
  }

  return (
    <div className="settings-manage-page pref-section">
      <h3>{t("prefs.tabConnections")} · {agentLabel(shownAgent)}</h3>
      {merged && <CliSwitch className="pref-cli-switch" value={listAgent} label={t("merged.listCli")} onChange={setListAgent} />}
      <p>{t("prefs.sshHelp")}</p>
      {sshMachines(tabConnections, agentWorkspaces(workspaces, shownAgent)).map(machine => {
        const c = machine.profile;
        const status = connectionOf(machine.key);
        const disconnected = status?.state === "disconnected";
        const problem = disconnected ? t("prefs.sshDisconnected")
          : status?.state === "login" ? t("prefs.stateLogin")
          : status?.state === "unreachable" ? t("prefs.stateOffline")
          : status?.state === "unsupported" ? t("prefs.stateUnsupported") : "";
        return (
          <div key={machine.key} className="pref-project" data-ssh-machine={machine.host}>
            <div>
              <strong>
                {machine.name}
                {problem && <span className={`machine-connection state-${status!.state}`} title={"message" in status! ? status.message : undefined}>{problem}</span>}
              </strong>
              <small>
                {machine.host}
                {machine.port ? ` · ${machine.port}` : ""}
                {machine.folders ? t("prefs.folderCount", { count: machine.folders }) : ""}
                {!c && t("prefs.addedByFolder")}
              </small>
            </div>
            <SshMachineButton machine={machine} disconnected={disconnected} available={!demo && platform !== "win32"} />
            {!disconnected && (
              <button
                type="button"
                className="icon-button"
                aria-label={t("prefs.loginMachine", { name: machine.name })}
                title={t("prefs.loginThisMachine")}
                onClick={() => openSshLogin({ host: machine.host, port: machine.port }, {
                  label: machine.name,
                  onDone: () => setMachineConnection(machine.key, { state: "ok" }),
                })}
              >
                <LogIn size={14} />
              </button>
            )}
            <button
              type="button"
              className="icon-button"
              aria-label={t("prefs.editConnectionOf", { name: machine.name })}
              title={c ? t("prefs.editConnection") : t("prefs.saveAsConnection")}
              onClick={() => {
                setEditing(c ?? { id: "", name: machine.name, host: machine.host, port: machine.port });
                setConnectionError("");
              }}
            >
              <Pencil size={14} />
            </button>
            {c ? (
              <button
                type="button"
                className="icon-button"
                aria-label={t("prefs.removeConnectionOf", { name: machine.name })}
                title={machine.folders ? t("prefs.removeKeepsFolders") : t("prefs.removeConnection")}
                onClick={() => {
                  setDesktop({ connections: settings.connections.filter(x => x.id !== c.id) });
                  if (editing?.id === c.id) setEditing(undefined);
                }}
              >
                <Trash2 size={14} />
              </button>
            ) : <span className="pref-icon-spacer" aria-hidden="true" />}
          </div>
        );
      })}
      {editing ? (
        <form key={editing.id} className="pref-connection-form" onSubmit={submitConnection}>
          <label>
            {t("prefs.connectionName")}
            <input name="name" placeholder={t("prefs.connectionNameExample")} defaultValue={editing.name} maxLength={100} />
          </label>
          <label>
            {t("prefs.sshHost")}
            <input required name="host" placeholder={t("prefs.sshHostExample")} defaultValue={editing.host} maxLength={255} autoCapitalize="off" spellCheck={false} />
          </label>
          <label>
            {t("prefs.port")}
            <input name="port" placeholder={t("prefs.portDefault")} defaultValue={editing.port} inputMode="numeric" />
          </label>
          {connectionError && <p role="alert">{connectionError}</p>}
          <div className="pref-actions">
            {!editing.id && (
              <button type="button" className="pref-action pref-import-link" onClick={() => setImportingSsh(true)}>
                <FileInput size={15} />
                {t("prefs.importSshConfig")}
              </button>
            )}
            <button type="button" className="pref-action" onClick={() => { setEditing(undefined); setAutoCloseOnSave(false); }}>
              {t("prefs.cancel")}
            </button>
            <button className="pref-action primary" type="submit">
              <Check size={15} />
              {t("prefs.saveConnection")}
            </button>
          </div>
        </form>
      ) : (
        <div className="pref-actions pref-connection-actions">
          <button type="button" className="pref-action" onClick={() => { setEditing({ id: "", name: "", host: "" }); setConnectionError(""); }}>
            <Plus size={15} />
            {t("prefs.addConnection")}
          </button>
          <button type="button" className="pref-action" onClick={() => setImportingSsh(true)}>
            <FileInput size={15} />
            {t("prefs.importSshConfig")}
          </button>
        </div>
      )}
      <SshConnectionSetting platform={platform} />

      <h3>{t("prefs.tabProjects")} · {agentLabel(shownAgent)}</h3>
      <p>{t("prefs.projectsHelp")}</p>
      {workspaceMachines(platform, tabConnections, sorted).filter(m => m.folders.length > 0).map(machine => (
        <section key={machine.key}>
          <h4>{machine.name}</h4>
          {machine.folders.map((w, i, folders) => (
            <div key={w.id} className="pref-project">
              <div>
                <strong>{w.name}</strong>
                <small>{w.cwd}</small>
              </div>
              <button
                type="button"
                className="icon-button"
                disabled={!i}
                aria-label={t("prefs.moveUp", { name: w.name })}
                onClick={() => moveProject(sorted.map(item => item.id), w.id, folders[i - 1].id)}
              >
                <ArrowUp size={14} />
              </button>
              <button
                type="button"
                className="icon-button"
                disabled={i === folders.length - 1}
                aria-label={t("prefs.moveDown", { name: w.name })}
                onClick={() => moveProject(sorted.map(item => item.id), w.id, folders[i + 1].id)}
              >
                <ArrowDown size={14} />
              </button>
            </div>
          ))}
        </section>
      ))}
      {!sorted.length && <p>{t("prefs.noProjects")}</p>}

      {importingSsh && (
        <SshConfigImportDialog
          agent={shownAgent}
          also={merged ? SHOWN_CLIS.filter(cli => cli !== shownAgent) : undefined}
          onClose={() => setImportingSsh(false)}
          onImported={count => {
            if (!count) return;
            setEditing(undefined);
            setConnectionError("");
            if (autoCloseOnSave) {
              setAutoCloseOnSave(false);
              onNewMachineDone?.();
            }
          }}
        />
      )}
    </div>
  );
}

function SshMachineButton({ machine, disconnected, available }: { machine: SshMachine; disconnected: boolean; available: boolean }) {
  const { host, port, name } = machine;
  const [master, setMaster] = useState<SshMasterState>("none");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setMaster("none");
    if (disconnected || !available) return;
    let live = true, pending = false;
    const check = () => {
      if (pending) return;
      pending = true;
      void window.desktop.sshMasterState({ host, port })
        .then(state => { if (live) setMaster(state); })
        .catch(() => {}).finally(() => { pending = false; });
    };
    check();
    const stop = onDisplayTick(3000, check);
    return () => { live = false; stop(); };
  }, [host, port, disconnected, available]);
  const connect = disconnected || master === "disconnected";
  return (
    <button
      className="secondary-button pref-ssh-machine-button"
      type="button"
      disabled={busy || !available || (!connect && master !== "private")}
      title={connect ? undefined : sshDisconnectHint(master)}
      aria-label={t(connect ? "prefs.sshConnectMachine" : "prefs.sshDisconnectMachine", { name })}
      onClick={async () => {
        setBusy(true);
        try {
          if (connect) await connectSshMachine({ host, port }, name);
          else {
            await disconnectSshMachine({ host, port }, name);
            setMaster(await window.desktop.sshMasterState({ host, port }));
          }
        } catch (error) {
          reportActionError(error, "SSH connection action");
          showToast(error instanceof Error ? error.message : String(error));
        } finally {
          setBusy(false);
        }
      }}
    >
      {t(connect ? "prefs.sshConnect" : "prefs.sshDisconnect")}
    </button>
  );
}

export function ArchivedSessionsPanel({ workspaces }: { workspaces: Workspace[] }) {
  const { archivedSessions } = useDesktopState();
  const groups = workspaces.map(w => ({ workspace: w, items: archivedSessions.filter(a => a.workspaceId === w.id) })).filter(g => g.items.length);
  const time = (value: string) => dateTimeText(value, { hour12: false });
  return (
    <div className="settings-manage-page pref-section">
      <h3>{t("prefs.tabTrash")}</h3>
      <p>{t("prefs.trashHelp")}</p>
      {!groups.length && <p className="pref-empty" data-trash-empty>{t("prefs.trashEmpty")}</p>}
      {groups.map(({ workspace, items }) => (
        <section key={workspace.id} className="pref-trash-group" aria-label={workspace.name}>
          <h4>{workspace.name}<small>{workspace.kind === "ssh" ? `${workspace.host}:` : ""}{workspace.cwd}</small></h4>
          {[...items].reverse().map(item => (
            <div key={item.sessionId} className="pref-project" data-archived-session={item.sessionId}>
              <div>
                <strong>{item.title}</strong>
                <small>{item.sessionId.slice(0, 8)} · {t("prefs.archivedAt", { time: time(item.archivedAt) })}</small>
              </div>
              <button type="button" className="pref-action" aria-label={t("prefs.restoreItem", { title: item.title })}
                onClick={() => restoreSessions([archiveKey(item.workspaceId, item.sessionId)])}>
                <ArchiveRestore size={14} />{t("prefs.restore")}
              </button>
            </div>
          ))}
        </section>
      ))}
      {groups.length > 0 && (
        <button type="button" className="pref-action" onClick={() => restoreSessions(archivedSessions.map(a => archiveKey(a.workspaceId, a.sessionId)))}>
          {t("prefs.restoreAll")}
        </button>
      )}
    </div>
  );
}
