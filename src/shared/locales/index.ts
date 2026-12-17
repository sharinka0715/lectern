// Every message namespace. `t('menu.copy')` reads `menu.copy` below.
import { accounts } from './accounts';
import { activity } from './activity';
import { agy } from './agy';
import { app } from './app';
import { artifacts } from './artifacts';
import { backend } from './backend';
import { cards } from './cards';
import { chat } from './chat';
import { cliPaths } from './cli-paths';
import { codex } from './codex';
import { codexCommands } from './codex-commands';
import { codexComposer } from './codex-composer';
import { codexDialogs } from './codex-dialogs';
import { codexModels } from './codex-models';
import { codexSettings } from './codex-settings';
import { codexTranscript } from './codex-transcript';
import { codexActivity } from './codex-activity';
import { codexAsync } from './codex-async';
import { composer } from './composer';
import { conversationSettings } from './conversation-settings';
import { controller } from './controller';
import { core } from './core';
import { demo } from './demo';
import { dialogs } from './dialogs';
import { files } from './files';
import { help } from './help';
import { hostTools } from './host-tools';
import { main } from './main';
import { menu } from './menu';
import { merged } from './merged';
import { misc } from './misc';
import { native } from './native';
import { pet } from './pet';
import { prefs } from './prefs';
import { quit } from './quit';
import { settings } from './settings';
import { shared } from './shared';
import { sidebar } from './sidebar';
import { telemetry } from './telemetry';
import { theme } from './theme';
import { update } from './update';
import { usage } from './usage';
import { workbench } from './workbench';

export const dictionaries = {
  accounts,
  activity,
  agy,
  app,
  artifacts,
  backend,
  cards,
  chat,
  cliPaths,
  codex,
  codexCommands,
  codexComposer,
  codexDialogs,
  codexModels,
  codexSettings,
  codexTranscript,
  codexActivity,
  codexAsync,
  composer,
  conversationSettings,
  controller,
  core,
  demo,
  dialogs,
  files,
  help,
  hostTools,
  main,
  menu,
  merged,
  misc,
  native,
  pet,
  prefs,
  quit,
  settings,
  shared,
  sidebar,
  telemetry,
  theme,
  update,
  usage,
  workbench,
} as const;
