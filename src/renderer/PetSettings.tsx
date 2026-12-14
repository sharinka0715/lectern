import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { t, type MessageKey } from '../shared/i18n';
import { defaultPetPreferences, petSizes, type PetInfo, type PetPreferences } from '../shared/pet';
import { confirmAction, showContextMenu } from './ContextMenu';
import { desktopState, setDesktop, useDesktopState } from './desktop-state';
import './pet-settings.css';

const sizes = Object.keys(petSizes) as (keyof typeof petSizes)[];
const sourceLabel = { builtin: 'pet.builtin', codex: 'pet.codex', imported: 'pet.imported' } as const;
type Toggle = Exclude<keyof PetPreferences, 'petKey' | 'size'>;

const update = (patch: Partial<PetPreferences>) => setDesktop({ pet: { ...desktopState().pet, ...patch } });
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
  .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');

export function PetSettings({ platform }: { platform: string }) {
  const { pet } = useDesktopState();
  const [library, setLibrary] = useState<PetInfo[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const loaded = useRef(false);
  const refresh = async () => setLibrary(await window.desktop.listPets());
  async function run(operation: () => Promise<unknown>) {
    setError('');
    setBusy(true);
    try { await operation(); }
    catch (error) { setError(messageOf(error)); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    void run(refresh);
  }, []);

  const checkbox = (key: Toggle, label: MessageKey) => <label>
    {t(label)}
    <input type="checkbox" className="switch" checked={pet[key]} onChange={event => update({ [key]: event.currentTarget.checked })} />
  </label>;

  function actions(event: MouseEvent<HTMLButtonElement>, info: PetInfo) {
    showContextMenu(event, [
      { label: t('pet.export'), onSelect: () => run(() => window.desktop.exportPet(info.key)) },
      info.source === 'imported' && {
        label: t('pet.delete'), danger: true, onSelect: async () => {
          if (!await confirmAction({
            title: t('pet.delete'), message: t('pet.deleteDescription', { name: info.displayName }),
            confirmLabel: t('pet.confirmDelete'), danger: true,
          })) return;
          await run(async () => {
            await window.desktop.removePet(info.key);
            if (desktopState().pet.petKey === info.key) update({ petKey: defaultPetPreferences.petKey });
            await refresh();
          });
        },
      },
    ], t('pet.options', { name: info.displayName }));
  }

  return <div className="pet-settings">
    <h3>{t('pet.tab')}</h3>
    {checkbox('enabled', 'pet.show')}
    <h4 id="pet-appearance-label">{t('pet.appearance')}</h4>
    <div className="pet-settings-grid" role="radiogroup" aria-labelledby="pet-appearance-label">
      {library.map(info => <div className="pet-settings-card" key={info.key}>
        <button className="pet-settings-choice" type="button" role="radio" aria-checked={info.key === pet.petKey}
          aria-label={info.displayName} title={info.description || info.displayName} onClick={() => update({ petKey: info.key })}>
          <span className="pet-settings-sprite" style={{ backgroundImage: `url("${info.url}")` }} />
          <span className="pet-settings-name">{info.displayName}</span>
          <span className="pet-settings-source">{t(sourceLabel[info.source])}</span>
        </button>
        <button type="button" className="icon-button pet-settings-options" aria-label={t('pet.options', { name: info.displayName })}
          aria-haspopup="menu" disabled={busy} onClick={event => actions(event, info)}>
          <MoreHorizontal size={16} />
        </button>
      </div>)}
    </div>
    <div className="pref-actions pet-settings-library-actions">
      <button className="pref-action" type="button" disabled={busy} onClick={() => void run(async () => {
        const imported = await window.desktop.importPet();
        if (imported) { await refresh(); update({ petKey: imported.key }); }
      })}>{t('pet.import')}</button>
      <button className="pref-action" type="button" disabled={busy} onClick={() => void run(refresh)}>{t('pet.refresh')}</button>
    </div>
    {error && <p className="pet-settings-error" role="alert">{error}</p>}
    <p>{t('pet.importHint')}</p>
    <div className="pet-settings-size">
      <span id="pet-size-label">{t('pet.size')}</span>
      <div className="segmented" role="group" aria-labelledby="pet-size-label">
        {sizes.map(size => <button key={size} type="button" className={pet.size === size ? 'selected' : undefined}
          aria-pressed={pet.size === size} onClick={() => update({ size })}>{t(`pet.${size}`)}</button>)}
      </div>
    </div>
    <h4>{t('pet.bubbles')}</h4>
    {checkbox('notifyWaiting', 'pet.notifyWaiting')}
    {checkbox('notifyDone', 'pet.notifyDone')}
    {checkbox('notifyError', 'pet.notifyError')}
    {checkbox('showTitles', 'pet.showTitles')}
    <p>{t('pet.showTitlesHint')}</p>
    {checkbox('quietWhenFocused', 'pet.quietWhenFocused')}
    {platform === 'darwin' && checkbox('overFullscreen', 'pet.overFullscreen')}
    <button className="pref-action" type="button" onClick={() => void window.desktop.resetPetPosition().catch(() => {})}>{t('pet.resetPosition')}</button>
    {platform === 'linux' && <p>{t('pet.waylandHint')}</p>}
  </div>;
}
