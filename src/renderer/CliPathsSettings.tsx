import { useEffect, useState } from "react";
import { Check, Loader2 } from "lucide-react";
import { CLI_INFO, type CliKind } from "../shared/cli-kinds";
import { PROBED_CLIS, problemText, type HostTools } from "../shared/host-tools";
import { cliPathProblem, sameMachine, type CliPaths, type CliPathsEntry } from "../shared/cli-paths";
import { sshOnly } from "../shared/supported-targets";
import type { Workspace, WorkspaceEndpoint } from "../shared/types";
import { t } from "../shared/i18n";
import { checkHostTools, useHostTools } from "./host-tools";
import { machineConnection, sshMachines } from "./ssh-machines";
import { machineKey } from "./workspace-machines";
import type { ConnectionProfile } from "./desktop-state";
import "./cli-paths.css";

interface Machine { key: string; name: string; endpoint: WorkspaceEndpoint }

/** Settings → CLI locations: for this computer (none on Windows) and every SSH machine, saved or in use, where each
 * CLI is when the user says so (shared/cli-paths.ts). A field shows what was detected; a path entered wins over it,
 * an empty one goes back to it. Saving checks the machine again (the Recheck flow), which verifies the paths. */
export function CliPathsSettings({ platform, demo, connections, workspaces }: { platform: string; demo?: boolean; connections: ConnectionProfile[]; workspaces: Workspace[] }) {
  const [saved, setSaved] = useState<CliPathsEntry[]>();
  useEffect(() => {
    if (demo) return;
    let live = true;
    void window.desktop.cliPaths().then(entries => { if (live) setSaved(entries); }, () => { if (live) setSaved([]); });
    return () => { live = false; };
  }, [demo]);
  const machines: Machine[] = [
    ...sshOnly(platform) ? [] : [{ key: "local", name: t('cliPaths.local'), endpoint: { kind: "local" as const } }],
    ...sshMachines(connections, workspaces).map(machine => {
      const endpoint: WorkspaceEndpoint = { kind: "ssh", host: machine.host, ...(machine.port && { port: machine.port }) };
      return { key: machineKey(endpoint), name: machine.name, endpoint };
    }),
  ];
  return <>
    <h3>{t('cliPaths.tab')}</h3>
    <p>{t(demo ? 'cliPaths.demo' : 'cliPaths.intro')}</p>
    {!demo && saved && machines.map(machine => <MachinePaths key={machine.key} machine={machine}
      saved={saved.find(entry => sameMachine(entry, machine.endpoint))?.paths ?? {}}
      onSaved={paths => setSaved(entries => [...(entries ?? []).filter(entry => !sameMachine(entry, machine.endpoint)),
        { kind: machine.endpoint.kind, host: machine.endpoint.host, port: machine.endpoint.port, paths }])}/>)}
  </>;
}

/** What the machine's last check says of a CLI, beside its field: why it cannot be used, or that it runs. */
function checkResult(tools: HostTools | undefined, kind: CliKind): { state: "ok" | "problem" | "missing"; text: string } | undefined {
  const tool = tools?.[kind];
  if (!tools) return undefined;
  if (tool?.problem) return { state: "problem", text: problemText(tool.problem) };
  if (!tool?.path) return { state: "missing", text: t('cliPaths.notFound') };
  return { state: "ok", text: tool.version ? t('cliPaths.runsVersion', { version: tool.version }) : t('cliPaths.found') };
}
/** The machine's default shell as the check used it. */
function shellNote(tools: HostTools | undefined): string | undefined {
  const shell = tools?.shell, name = shell?.path ?? "";
  switch (shell?.state) {
    case "ran": return t('cliPaths.shellUsed', { shell: name });
    case "unsupported": return t('cliPaths.shellUnsupported', { shell: name });
    case "timeout": return t('cliPaths.shellTimeout', { shell: name });
    case "failed": return t('cliPaths.shellFailed', { shell: name });
    default: return undefined;
  }
}

function MachinePaths({ machine, saved, onSaved }: { machine: Machine; saved: CliPaths; onSaved(paths: CliPaths): void }) {
  const status = useHostTools()(machine.endpoint);
  const disconnected = machine.endpoint.kind === "ssh" && machineConnection(machine.key)?.state === "disconnected";
  const [values, setValues] = useState<Record<CliKind, string>>(() => ({ claude: saved.claude ?? "", agy: saved.agy ?? "", codex: saved.codex ?? "" }));
  const [errors, setErrors] = useState<Partial<Record<CliKind, string>>>({});
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  // The placeholders show what was detected: a machine not checked yet (in this window) is checked now.
  useEffect(() => { if (!status && !disconnected) void checkHostTools(machine.endpoint); }, []);
  const tools = status && "tools" in status ? status.tools : undefined, checking = status?.state === "checking";
  const placeholder = (kind: CliKind) => {
    if (!tools) return t(checking ? 'cliPaths.checking' : 'cliPaths.notChecked');
    const found = saved[kind] ? tools[kind]?.shellPath : tools[kind]?.path;
    return found ?? t('cliPaths.notFound');
  };
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const paths: CliPaths = {}, problems: Partial<Record<CliKind, string>> = {};
    for (const kind of PROBED_CLIS) {
      const value = values[kind].trim(), problem = value ? cliPathProblem(kind, value) : undefined;
      if (problem) problems[kind] = t(problem, { name: kind });
      else if (value) paths[kind] = value;
    }
    setErrors(problems);
    setFailure("");
    if (Object.keys(problems).length) return;
    setSaving(true);
    try {
      onSaved(await window.desktop.setCliPaths(machine.endpoint, paths));
      setValues({ claude: paths.claude ?? "", agy: paths.agy ?? "", codex: paths.codex ?? "" });
      // The Recheck flow: the window's notices follow it, and the results show beside the fields.
      if (!disconnected) await checkHostTools(machine.endpoint, { force: true });
    } catch (error) {
      setFailure(t('cliPaths.saveFailed', { message: (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "") }));
    } finally { setSaving(false); }
  }
  const note = disconnected ? t('cliPaths.disconnected') : status?.state === "failed" ? t('cliPaths.checkFailed', { message: status.message }) : shellNote(tools);
  return <form className="pref-cli-paths" data-cli-paths-machine={machine.key} onSubmit={save} noValidate>
    <h3>{machine.name}</h3>
    {note && <p className="pref-cli-note">{note}</p>}
    {PROBED_CLIS.map(kind => {
      const result = errors[kind] ? { state: "invalid", text: errors[kind]! } : saving || checking ? undefined : checkResult(tools, kind);
      return <label key={kind} data-cli={kind}>
        <span className="pref-cli-name">{CLI_INFO[kind].cli}</span>
        <span className="pref-cli-field">
          <input value={values[kind]} placeholder={placeholder(kind)} aria-label={t('cliPaths.inputLabel', { cli: CLI_INFO[kind].cli, machine: machine.name })}
            aria-invalid={errors[kind] ? true : undefined} spellCheck={false} autoCapitalize="off" autoComplete="off"
            onChange={event => { const value = event.currentTarget.value; setValues(current => ({ ...current, [kind]: value })); }}/>
          {result && <small className="pref-cli-result" data-state={result.state} role={result.state === "invalid" ? "alert" : undefined}>{result.text}</small>}
        </span>
      </label>;
    })}
    {failure && <p role="alert" className="pref-cli-failure">{failure}</p>}
    <div className="pref-actions">
      <button className="pref-action primary" type="submit" disabled={saving}>
        {saving || checking ? <Loader2 size={15} className="rotating"/> : <Check size={15}/>}{t('cliPaths.save')}
      </button>
    </div>
  </form>;
}
