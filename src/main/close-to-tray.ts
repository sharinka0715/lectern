export type ShutdownState = 'running' | 'cleaning' | 'done';

export function closeAction({ shutdownState, systemEnding, hasQuitFlow, installerRecent }: {
  shutdownState: ShutdownState;
  systemEnding: boolean;
  hasQuitFlow: boolean;
  installerRecent: boolean;
}): 'allow' | 'installer' | 'hide' {
  if (shutdownState !== 'running' || systemEnding || !hasQuitFlow) return 'allow';
  return installerRecent ? 'installer' : 'hide';
}
