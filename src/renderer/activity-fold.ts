interface ActivityFit {
  terminalOpen: boolean;
  cardOpen: boolean;
  fullHeight: number;
  availableHeight: number;
  /** The opening check or a decrease in the space above the input area. */
  spaceReduced: boolean;
  manuallyExpanded: boolean;
}

export function shouldAutoFoldActivity(fit: ActivityFit): boolean {
  return fit.terminalOpen && fit.cardOpen && fit.spaceReduced && !fit.manuallyExpanded
    && fit.fullHeight > fit.availableHeight;
}
