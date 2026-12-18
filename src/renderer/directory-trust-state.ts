import type { DirectoryTrustDecision, DirectoryTrustResult, SessionSnapshot } from "../shared/types";

/** Only a current backend-identified folder prompt (or consent to full access, `kind: "bypass"`, with
 * its exact choices) can expose trust actions. */
export function activeDirectoryTrust(snapshot?: SessionSnapshot) {
  const prompt = snapshot?.directoryTrust;
  if (
    !snapshot ||
    snapshot.status !== "waiting" ||
    !snapshot.paneId ||
    !prompt ||
    prompt.sessionId !== snapshot.sessionId ||
    prompt.paneId !== snapshot.paneId ||
    !prompt.token
  )
    return undefined;
  if (prompt.kind === "bypass")
    return prompt.acceptLabel === "Yes, I accept" && prompt.cancelLabel === "No, exit" && prompt.cancelDecision === "exit" ? prompt : undefined;
  // A prompt too tall for its window: only its No, never a trust action.
  if (prompt.blocked !== undefined)
    return prompt.blocked === "window-too-short" && prompt.cwd && !prompt.acceptLabel && !prompt.reach && prompt.cancelLabel === "No, exit"
      && (prompt.cancelDecision ?? "exit") === "exit" && prompt.scope === "unspecified" ? prompt : undefined;
  if (
    !prompt.cwd ||
    !prompt.acceptLabel ||
    !(prompt.cancelLabel === "No, exit" && (prompt.cancelDecision ?? "exit") === "exit"
      || prompt.cancelLabel === "No, continue without these permissions" && prompt.cancelDecision === "continue") ||
    !["session", "unspecified"].includes(prompt.scope)
  )
    return undefined;
  // Yes is the folder's, or (2.1.345+ / 2.1.353+) its whole repository's, named on the card.
  const reach = prompt.reach;
  const repositoryAccept = prompt.acceptLabel === "Yes, I trust this folder and its repository"
    || prompt.acceptLabel === "Yes, I trust this repository";
  if (repositoryAccept !== !!reach
    || reach && (!["repository", "home-repository"].includes(reach.kind) || !reach.root))
    return undefined;
  return prompt;
}

export function confirmedDirectoryTrustResult(
  result: DirectoryTrustResult,
  expected: { sessionId: string; paneId: string; decision: DirectoryTrustDecision },
) {
  return (
    result.closed === true &&
    result.sessionId === expected.sessionId &&
    result.paneId === expected.paneId &&
    result.decision === expected.decision
  );
}
