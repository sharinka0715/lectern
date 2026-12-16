import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Loader2 } from "lucide-react";
import { CLI_INFO, SHOWN_CLIS, type CliKind } from "../shared/cli-kinds";
import { sameMachine } from "../shared/cli-paths";
import { settingsFilePathProblem, type DefaultSettingsFiles, type LaunchMode } from "../shared/launch-defaults";
import { sshOnly } from "../shared/supported-targets";
import type { Workspace, WorkspaceEndpoint } from "../shared/types";
import { t } from "../shared/i18n";
import { settingsText } from "./ConversationSettingsDialog";
import { loadDefaultSettingsFiles, saveDefaultSettingsFiles, useDefaultSettingsFiles } from "./default-settings-files";
import { setDesktop, useDesktopState, type ConnectionProfile } from "./desktop-state";
import { sshMachines } from "./ssh-machines";
import { machineKey } from "./workspace-machines";
import "./cli-paths.css";
import "./default-settings-files.css";

interface Machine { key: string; name: string; endpoint: WorkspaceEndpoint }

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))
  .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");

/** Settings → Session: default launch mode (normal vs full access) for new chats, per CLI. */
export function DefaultLaunchModeSection() {
  const settings = useDesktopState();
  return <>
    <h3>{t('prefs.defaultLaunchModeTitle')}</h3>
    {SHOWN_CLIS.map(kind => (
      <label key={kind} data-default-launch-mode={kind}>
        {CLI_INFO[kind].cli}
        <select
          className="picker"
          aria-label={t('prefs.defaultLaunchModeFor', { cli: CLI_INFO[kind].cli })}
          value={settings.defaultLaunchMode[kind]}
          onChange={event => {
            const mode: LaunchMode = event.target.value === "bypass" ? "bypass" : "normal";
            setDesktop({ defaultLaunchMode: { ...settings.defaultLaunchMode, [kind]: mode } });
          }}
        >
          <option value="normal">{t('app.startNormally')}</option>
          <option value="bypass">{t('app.startBypass')}</option>
        </select>
      </label>
    ))}
    <p>{t('prefs.defaultLaunchModeHelp')}</p>
  </>;
}

/** Settings → Session: default settings file for new chats, per machine and CLI (similar to Settings → CLI locations). */
export function DefaultSettingsFilesSection({ platform, connections, workspaces }: {
  platform: string;
  connections: ConnectionProfile[];
  workspaces: Workspace[];
}) {
  const entries = useDefaultSettingsFiles();
  useEffect(() => { void loadDefaultSettingsFiles(); }, []);
  const machines: Machine[] = [
    ...sshOnly(platform) ? [] : [{ key: "local", name: t('cliPaths.local'), endpoint: { kind: "local" as const } }],
    ...sshMachines(connections, workspaces).map(machine => {
      const endpoint: WorkspaceEndpoint = { kind: "ssh", host: machine.host, ...(machine.port && { port: machine.port }) };
      return { key: machineKey(endpoint), name: machine.name, endpoint };
    }),
  ];
  return <>
    <h3>{t('prefs.defaultSettingsFilesTitle')}</h3>
    <p>{t('prefs.defaultSettingsFilesHelp')}</p>
    {machines.map(machine => (
      <MachineDefaultFiles
        key={machine.key}
        machine={machine}
        saved={entries.find(entry => sameMachine(entry, machine.endpoint))?.files ?? {}}
      />
    ))}
  </>;
}

function MachineDefaultFiles({ machine, saved }: { machine: Machine; saved: DefaultSettingsFiles }) {
  const [values, setValues] = useState<Record<CliKind, string>>(() => ({
    claude: saved.claude ?? "", agy: saved.agy ?? "", codex: saved.codex ?? "",
  }));
  const [dirty, setDirty] = useState(false);
  const [recent, setRecent] = useState<Partial<Record<CliKind, string[]>>>({});
  const [openRecent, setOpenRecent] = useState<CliKind>();
  const [errors, setErrors] = useState<Partial<Record<CliKind, string>>>({});
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [failure, setFailure] = useState("");
  const listRefs = useRef<Partial<Record<CliKind, HTMLDivElement | null>>>({});

  useEffect(() => {
    if (dirty) return;
    setValues({ claude: saved.claude ?? "", agy: saved.agy ?? "", codex: saved.codex ?? "" });
  }, [saved.claude, saved.agy, saved.codex, dirty]);

  useEffect(() => {
    let live = true;
    window.desktop.recentSettingsFilesForMachine?.(machine.endpoint)
      .then(list => { if (live) setRecent(list ?? {}); }, () => {});
    return () => { live = false; };
  }, [machine.key]);

  function updateField(kind: CliKind, value: string) {
    setDirty(true);
    setSavedNotice(false);
    setFailure("");
    setErrors(current => current[kind] ? { ...current, [kind]: undefined } : current);
    setValues(current => ({ ...current, [kind]: value }));
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next: DefaultSettingsFiles = {}, problems: Partial<Record<CliKind, string>> = {};
    for (const kind of SHOWN_CLIS) {
      const trimmed = values[kind].trim();
      const problem = trimmed ? settingsFilePathProblem(trimmed) : undefined;
      if (problem) problems[kind] = t(problem);
      else if (trimmed) next[kind] = trimmed;
    }
    setErrors(problems);
    setFailure("");
    setSavedNotice(false);
    if (Object.keys(problems).length) return;
    setSaving(true);
    try {
      const persisted = await saveDefaultSettingsFiles(machine.endpoint, next);
      setValues({ claude: persisted.claude ?? "", agy: persisted.agy ?? "", codex: persisted.codex ?? "" });
      setDirty(false);
      setOpenRecent(undefined);
      setSavedNotice(true);
    } catch (error) {
      setFailure(t('prefs.defaultSettingsFilesSaveFailed', { message: errorText(error) }));
    } finally {
      setSaving(false);
    }
  }

  return <form className="pref-cli-paths pref-default-files" data-default-files-machine={machine.key} onSubmit={save} noValidate>
    <h4 className="pref-default-files-machine">{machine.name}</h4>
    {SHOWN_CLIS.map(kind => {
      const list = recent[kind] ?? [];
      const expanded = openRecent === kind && list.length > 0;
      const listId = `default-settings-recent-${machine.key}-${kind}`;
      return <label key={kind} data-default-file-cli={kind}>
        <span className="pref-cli-name">{CLI_INFO[kind].cli}</span>
        <span className="pref-cli-field">
          <span className="settings-file-combo">
            <input
              value={values[kind]}
              placeholder={settingsText('conversationSettings.placeholder', kind)}
              aria-label={t('prefs.defaultSettingsFileLabel', { cli: CLI_INFO[kind].cli, machine: machine.name })}
              aria-invalid={errors[kind] ? true : undefined}
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              onChange={event => updateField(kind, event.currentTarget.value)}
              onKeyDown={event => {
                if (event.key === "ArrowDown" && list.length && !saving) {
                  event.preventDefault();
                  setOpenRecent(kind);
                  requestAnimationFrame(() => listRefs.current[kind]?.querySelector<HTMLButtonElement>('.settings-file-recent-pick')?.focus());
                } else if (event.key === "Escape" && expanded) {
                  event.preventDefault();
                  event.stopPropagation();
                  setOpenRecent(undefined);
                }
              }}
            />
            {list.length > 0 && (
              <button
                type="button"
                className="icon-button settings-file-recent-toggle"
                disabled={saving}
                aria-label={t('conversationSettings.recentToggle')}
                title={t('conversationSettings.recentToggle')}
                aria-expanded={expanded}
                aria-controls={listId}
                onClick={() => setOpenRecent(current => current === kind ? undefined : kind)}
              >
                <ChevronDown size={15} />
              </button>
            )}
          </span>
          {expanded && (
            <div
              ref={el => { listRefs.current[kind] = el; }}
              id={listId}
              className="settings-file-recent"
              role="listbox"
              aria-label={t('conversationSettings.recentList')}
              onKeyDown={event => {
                const picks = [...listRefs.current[kind]?.querySelectorAll<HTMLButtonElement>('.settings-file-recent-pick') ?? []];
                const at = picks.indexOf(document.activeElement as HTMLButtonElement);
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault();
                  picks[Math.max(0, Math.min(picks.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  setOpenRecent(undefined);
                }
              }}
            >
              {list.map(file => (
                <div key={file} className="settings-file-recent-item" role="option" aria-selected={file === values[kind].trim()} data-recent-file={file}>
                  <button
                    type="button"
                    className="settings-file-recent-pick"
                    title={file}
                    onClick={() => { updateField(kind, file); setOpenRecent(undefined); }}
                  >
                    <code className="settings-file-recent-name">{file.slice(file.lastIndexOf('/') + 1)}</code>
                    <code className="settings-file-recent-dir">{file.slice(0, file.lastIndexOf('/') + 1)}</code>
                  </button>
                </div>
              ))}
            </div>
          )}
          {errors[kind] && <small className="pref-cli-result" data-state="invalid" role="alert">{errors[kind]}</small>}
        </span>
      </label>;
    })}
    {failure && <p role="alert" className="pref-cli-failure">{failure}</p>}
    <div className="pref-actions">
      {savedNotice && <span className="pref-default-files-saved" role="status">{t('prefs.defaultSettingsFilesSaved')}</span>}
      <button className="pref-action primary" type="submit" disabled={saving}>
        {saving ? <Loader2 size={15} className="rotating" /> : <Check size={15} />}
        {t('dialogs.save')}
      </button>
    </div>
  </form>;
}
