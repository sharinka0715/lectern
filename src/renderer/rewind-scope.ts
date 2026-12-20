import { createContext } from 'react';

/** Rewind availability split from MessageDisplay's props so toggling rewind (on resume, open, or turn start/end)
 * updates only the small rewind button on user messages without re-rendering every memoized message in the transcript. */
export const RewindEnabledContext = createContext(false);
export const RewindHandlerRefContext = createContext<{ current: ((uuid: string) => void) | undefined }>({ current: undefined });
