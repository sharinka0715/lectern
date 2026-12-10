// Antigravity CLI's Orchestrator in Lectern's menus: one row for its variants. Its Planner and Executor (each a model
// at an effort) are only shown, as saved on the machine; they are set in the terminal's /model panel.
import { t } from './i18n';
import type { AgyOrchestrator } from './model-catalog';

const saved = (roles: AgyOrchestrator | undefined) => !!(roles?.planner || roles?.executor);
const named = (roles: AgyOrchestrator) => {
  const unsaved = t('agy.orchestratorRoleUnsaved');
  return t('agy.orchestratorRoles', { planner: roles.planner ?? unsaved, executor: roles.executor ?? unsaved });
};

/** A menu row's description: "Planner: Claude Opus 5.5 (High); Executor: Gemini 4 Neon (High)", or that neither is saved. */
export const orchestratorRoles = (roles: AgyOrchestrator | undefined): string => saved(roles) ? named(roles!) : t('agy.orchestratorUnsavedShort');

/** The same in a sentence for a tip: where the roles come from (the machine's saved settings). */
export const orchestratorSaved = (roles: AgyOrchestrator | undefined): string => saved(roles) ? t('agy.orchestratorSaved', { roles: named(roles!) }) : t('agy.orchestratorUnsaved');
