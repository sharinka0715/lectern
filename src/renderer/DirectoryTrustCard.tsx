import { useEffect, useRef, useState } from "react";
import { Loader2, ShieldAlert, ShieldQuestion, Terminal } from "lucide-react";
import type {
  DirectoryTrustDecision,
  DirectoryTrustSnapshot,
} from "../shared/types";
import { reportActionError } from "./diagnostics";
import { confirmedDirectoryTrustResult } from "./directory-trust-state";
import { t } from '../shared/i18n';

export function DirectoryTrustCard({
  workspaceId,
  prompt,
  busy,
  onViewTerminal,
  onExited,
  starting,
  onAnswer,
}: {
  workspaceId: string;
  prompt: DirectoryTrustSnapshot;
  busy?: boolean;
  onViewTerminal(): void;
  /** Parent guards the current selection; exit can unmount this card first. */
  onExited(): void;
  /** A new chat's start (its first message waiting), not a resume: what declining full access leaves. */
  starting?: boolean;
  /** An answer is on its way (its conversation's tab then stays: T02). */
  onAnswer?(): void;
}) {
  const alive = useRef(true);
  const submitting = useRef(false);
  const [pending, setPending] = useState<DirectoryTrustDecision>();
  const [completed, setCompleted] = useState<DirectoryTrustDecision>();
  const [error, setError] = useState("");
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const decline = prompt.cancelDecision ?? "exit";
  // Claude Code's consent to full access (--dangerously-skip-permissions), answered the same way.
  const bypass = prompt.kind === "bypass";
  // 2.1.345+: Yes trusts the folder's whole git repository; a window too short for the prompt offers no trust here.
  const reach = bypass ? undefined : prompt.reach;
  const blocked = !bypass && !!prompt.blocked;
  const title = bypass ? 'cards.bypassTitle' : blocked ? 'cards.trustTitleBlocked'
    : reach ? (reach.kind === "home-repository" ? 'cards.trustTitleHomeRepository' : 'cards.trustTitleRepository') : 'cards.trustTitle';
  const disabled = !!busy || !!pending || !!completed;

  async function respond(decision: DirectoryTrustDecision) {
    if (disabled || submitting.current) return;
    submitting.current = true;
    onAnswer?.();
    setPending(decision);
    setError("");
    try {
      const result = await window.desktop.respondDirectoryTrust(
        workspaceId,
        prompt.sessionId,
        prompt.token,
        decision,
      );
      if (
        !confirmedDirectoryTrustResult(result, {
          sessionId: prompt.sessionId,
          paneId: prompt.paneId,
          decision,
        })
      )
        throw new Error(t('cards.trustMismatch'));
      if (decision === "exit") {
        onExited();
        return;
      }
      if (!alive.current) return;
      setCompleted(decision);
    } catch (failure) {
      reportActionError(failure, bypass ? "完全放行确认失败" : "目录信任确认失败");
      if (alive.current)
        setError(
          failure instanceof Error
            ? failure.message.replace(
                /^Error invoking remote method '[^']+': (?:Error: )?/,
                "",
              )
            : String(failure),
        );
    } finally {
      submitting.current = false;
      if (alive.current) setPending(undefined);
    }
  }

  return (
    <section
      className="directory-trust-card"
      aria-label={t(bypass ? 'cards.bypassLabel' : 'cards.trustLabel')}
      data-directory-trust-kind={prompt.kind ?? "folder"}
      data-directory-trust-cwd={prompt.cwd}
      data-directory-trust-scope={prompt.scope}
      data-directory-trust-busy={disabled}
      data-directory-trust-reach={reach?.kind}
      data-directory-trust-blocked={prompt.blocked}
    >
      <div className="directory-trust-heading">
        {bypass ? <ShieldAlert size={18} aria-hidden="true" /> : <ShieldQuestion size={18} aria-hidden="true" />}
        <strong>{t(title)}</strong>
        {prompt.scope === "session" && <span>{t('cards.sessionOnly')}</span>}
      </div>
      <div className="directory-trust-body">
        {bypass ? <>
          <p>{t('cards.bypassExplain')}</p>
          <p className="directory-trust-scope">{t(starting ? 'cards.bypassRememberedNew' : 'cards.bypassRemembered')}</p>
        </> : <>
        <code className="directory-trust-path">{prompt.cwd}</code>
        <p>
          {t(blocked ? 'cards.trustBlockedExplain' : 'cards.trustExplain')}
        </p>
        {reach && (
          <div className="directory-trust-reach" data-directory-trust-root={reach.root}>
            <p>{t(reach.kind === "home-repository" ? 'cards.trustReachHomeRepository' : 'cards.trustReachRepository')}</p>
            <code className="directory-trust-path">{reach.root}</code>
            {reach.note && <p>{t(reach.kind === "home-repository" ? 'cards.trustReachHomeRepositoryNote' : 'cards.trustReachRepositoryNote')}</p>}
          </div>
        )}
        </>}
        {prompt.scope === "session" && (
          <p className="directory-trust-scope">
            {t('cards.sessionScopeNote')}
          </p>
        )}
        {prompt.warnings?.length ? <div className="setting-menu-warning">{prompt.warnings.map((warning, index) => <p key={index}>{warning}</p>)}</div> : null}
        {prompt.disclosure && <p className="directory-trust-disclosure" data-directory-trust-disclosure>{prompt.disclosure}</p>}
        <details className="directory-trust-native-labels">
          <summary>{t('cards.nativeOptions')}</summary>
          {reach?.note && <span>{reach.note}</span>}
          {prompt.acceptLabel && <span>{prompt.acceptLabel}</span>}
          <span>{prompt.cancelLabel}</span>
        </details>
        {error && (
          <div className="directory-trust-error" role="alert">
            {error}
          </div>
        )}
        {completed && (
          <p className="directory-trust-result" role="status">
            {completed === "trust"
              ? t(bypass ? 'cards.bypassAccepted' : 'cards.trusted')
              : t('cards.declined')}
          </p>
        )}
      </div>
      <div className="directory-trust-actions">
        <button
          className="directory-trust-view"
          type="button"
          onClick={onViewTerminal}
        >
          <Terminal size={13} />
          {t('cards.viewNativePrompt')}
        </button>
        <div>
          <button
            className="secondary-button"
            type="button"
            data-trust-decision={decline}
            disabled={disabled}
            onClick={() => void respond(decline)}
          >
            {pending === decline && <Loader2 size={13} className="rotating" />}
            {t(bypass ? 'cards.bypassDecline' : decline === "continue" ? 'cards.declineContinue' : 'cards.cancelExit')}
          </button>
          {!blocked && <button
            className="primary-button"
            type="button"
            data-trust-decision="trust"
            disabled={disabled}
            onClick={() => void respond("trust")}
          >
            {pending === "trust" && <Loader2 size={13} className="rotating" />}
            {t(bypass ? 'cards.bypassAccept' : reach ? 'cards.trustContinueRepository' : 'cards.trustContinue')}
          </button>}
        </div>
      </div>
    </section>
  );
}
