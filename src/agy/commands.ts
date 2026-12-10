import { t } from '../shared/i18n';
import { agyCommandPolicy } from '../shared/agy-commands';

/** The main process's check of what goes to agy as typed text (the chat box applies the same policy first). Returns
 * the name of a slash command that must still be one of the machine's skills (agy runs an unknown name as a similar one). */
export function assertAgySendable(text: string): string | undefined {
  const policy = agyCommandPolicy(text);
  if (policy.kind === 'block') throw new Error(policy.message);
  if (policy.kind === 'route') throw new Error(t('controller.routedCommand', { name: policy.name, target: policy.target }));
  return policy.kind === 'installed' ? policy.name : undefined;
}
