// The conversation area while a conversation's first read is under way or has failed (transcript-load.ts): a spinner
// once the read takes a moment, or the error with 「重试」 (and the machine's login when that is what it needs).
import { useEffect, useState } from "react";
import { CircleAlert, LogIn, RefreshCw } from "lucide-react";
import { t } from "../shared/i18n";
import { LOAD_SPINNER_DELAY_MS, type TranscriptLoad } from "./transcript-load";
import "./transcript-load.css";

export function TranscriptLoadView({ load, onRetry, login }: {
  load: TranscriptLoad;
  onRetry(): void;
  /** The machine asks for a login first (the error banner's login, which this view stands for). */
  login?: { label: string; run(): void };
}) {
  if (load.state === "loading") return <TranscriptLoading />;
  return (
    <div className="transcript-load" data-state="failed" role="alert">
      <CircleAlert className="transcript-load-icon" size={24} aria-hidden="true" />
      <h2>{t('app.loadFailed')}</h2>
      <p className="transcript-load-message">{load.message}</p>
      <div className="transcript-load-actions">
        {login && <button type="button" className="secondary-button" onClick={login.run}><LogIn size={15} aria-hidden="true" />{login.label}</button>}
        <button type="button" className="primary-button" onClick={onRetry}><RefreshCw size={15} aria-hidden="true" />{t('app.retry')}</button>
      </div>
    </div>
  );
}

/** Empty at first, so a quick read shows its messages without a flash; then a spinner and what it waits for. */
function TranscriptLoading() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), LOAD_SPINNER_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="transcript-load" data-state="loading" data-shown={shown || undefined} role="status" aria-busy="true">
      {shown && <>
        <span className="transcript-load-spinner" aria-hidden="true" />
        <p>{t('app.loadingChat')}</p>
      </>}
    </div>
  );
}
