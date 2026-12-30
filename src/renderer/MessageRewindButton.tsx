import { useContext } from "react";
import { CornerDownLeft } from "lucide-react";
import { t } from "../shared/i18n";
import { RewindEnabledContext, RewindHandlerRefContext } from "./rewind-scope";

export function MessageRewindButton({ uuid, steer, onRewind }: { uuid: string; steer?: boolean; onRewind?: (uuid: string) => void }) {
  const enabled = useContext(RewindEnabledContext);
  const handlerRef = useContext(RewindHandlerRefContext);
  const trigger = onRewind ?? (enabled ? handlerRef.current : undefined);
  if (!trigger) return null;
  return <button type="button" className="message-rewind" disabled={steer}
    title={t(steer ? 'codexCommands.rewindSteerReason' : 'chat.rewindHereTitle')}
    onClick={() => trigger(uuid)}><CornerDownLeft size={13}/>{t('chat.rewindHere')}</button>;
}
