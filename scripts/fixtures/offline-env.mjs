import path from 'node:path';

// Inherit the tool search path and desktop session, never an account, login
// socket, proxy, shell startup file, model endpoint or native-test opt-in.
// The private directory belongs to one attempt, including on a retry.
const allowed = new Set([
  'PATH', 'PATHEXT', 'SHELL', 'USER', 'LOGNAME', 'USERNAME', 'SYSTEMROOT', 'WINDIR', 'COMSPEC',
  'LANG', 'LANGUAGE', 'TZ', 'TERM', 'TMP', 'TEMP', 'TMPDIR', 'TMPPREFIX',
  'DISPLAY', 'XAUTHORITY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS',
  'ELECTRON_DISABLE_SANDBOX', 'ELECTRON_OVERRIDE_DIST_PATH', 'ELECTRON_CACHE',
  'CI', 'GITHUB_ACTIONS', 'RUNNER_OS', 'GOMAXPROCS', 'OMP_NUM_THREADS',
  'LECTERN_E2E_HEADLESS', 'LECTERN_NODE_BINARY',
]);

export function offlineEnv(parent, home) {
  const env = Object.fromEntries(Object.entries(parent).filter(([key]) =>
    allowed.has(key.toUpperCase()) || /^LC_[A-Z_]+$/.test(key)));
  return {
    ...env, HOME: home, USERPROFILE: home, LECTERN_LOCALE: 'zh-CN', FORCE_COLOR: '0',
    ...(process.platform === 'win32' && {
      APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    }),
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true', DISABLE_AUTOUPDATER: '1', npm_config_offline: 'true',
  };
}
