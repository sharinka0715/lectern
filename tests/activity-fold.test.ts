import assert from "node:assert/strict";
import test from "node:test";
import { shouldAutoFoldActivity } from "../src/renderer/activity-fold";

const overflow = {
  terminalOpen: true, cardOpen: true, fullHeight: 240, availableHeight: 200,
  spaceReduced: true, manuallyExpanded: false,
};

test("an open card folds on terminal open or loss of space when it exceeds the available height", () => {
  assert.equal(shouldAutoFoldActivity(overflow), true);
  assert.equal(shouldAutoFoldActivity({ ...overflow, availableHeight: 240 }), false);
  assert.equal(shouldAutoFoldActivity({ ...overflow, availableHeight: 241 }), false);
});

test("a closed terminal or a closed activity card leaves the visibility alone", () => {
  assert.equal(shouldAutoFoldActivity({ ...overflow, terminalOpen: false }), false);
  assert.equal(shouldAutoFoldActivity({ ...overflow, cardOpen: false }), false);
});

test("content growth or a manual expansion keeps an overflowing card open", () => {
  assert.equal(shouldAutoFoldActivity({ ...overflow, spaceReduced: false }), false);
  assert.equal(shouldAutoFoldActivity({ ...overflow, manuallyExpanded: true }), false);
});
