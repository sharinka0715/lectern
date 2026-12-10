import { createContext } from 'react';

/**
 * Keep an element where it is through the layout change about to happen (ConversationTranscript keeps it in place on
 * the resize that follows): a fold the reader opens or closes (ProcessFold) unfolds downwards from its row, whether or
 * not the conversation follows the latest message. Outside a conversation, nothing.
 */
export const ScrollHold = createContext<(element: Element) => void>(() => {});
