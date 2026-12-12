/** src/codex/settings-file.ts: a Codex CLI conversation's own settings file (a TOML profile). Shown text says Codex CLI or
 * Codex, never codex. */
export const codexSettings = {
  title: ['自定义 Codex CLI 配置文件路径（TOML 格式）', 'Custom Codex CLI config file path (TOML)'],
  placeholder: ['留空则只用 ~/.codex/config.toml', 'Leave empty to use ~/.codex/config.toml only'],
  help: ['填写目标机器上的绝对路径或 ~/ 路径。文件里写 config.toml 的键，启动时作为 Codex CLI 的 profile 叠加在 config.toml 上，只用于这段对话：Lectern 用它的私有副本，原文件和 config.toml 都不会被写入；文件里的相对路径按 CODEX_HOME 解析。CODEX_HOME 里已有的 <名字>.config.toml 直接按名字使用。修改文件后下次启动或续接时生效。',
    "Enter an absolute path or a ~/ path on the target machine. The file holds config.toml keys; at launch they layer over config.toml as a Codex CLI profile for this conversation only. Lectern uses a private copy, so neither the file nor config.toml is written to; relative paths in it are resolved against CODEX_HOME. A <name>.config.toml already in CODEX_HOME is used by its name. Changes take effect the next time it starts or resumes."],
  authorization: ['应用时 Lectern 会用这个文件以 --strict-config 运行一次 Codex CLI 来校验（未知的键、写错的值都会报出，不开始对话、不联网），并读取模型列表。',
    "When you apply this file, Lectern runs Codex CLI once with it and --strict-config to check it (unknown keys and bad values are reported; no conversation starts and nothing goes online), then reads the model list."],
  checking: ['正在使用 Codex CLI 校验配置文件并读取模型列表…', 'Checking the config file with Codex CLI and reading the model list…'],
  home: ['CODEX_HOME 不存在或不可写，无法为这个文件建立 Codex CLI 的 profile。', "CODEX_HOME doesn't exist or isn't writable, so the file can't be set up as a Codex CLI profile."],
  stage: ['无法在目标机器上建立这个文件的私有副本。', "Couldn't make a private copy of the file on the target machine."],
  link: ['无法在 CODEX_HOME 里建立指向私有副本的 profile。', "Couldn't add a profile pointing to the private copy in CODEX_HOME."],
  unchecked: ['Codex CLI 没有给出校验结果：{output}', "Codex CLI didn't report a check result: {output}"],
  notStarted: ['Codex CLI 启动时找不到这段对话的 profile（目标机上 tmux 与 Lectern 的 CODEX_HOME 不同？）。',
    "Codex CLI couldn't find this conversation's profile when it started (do tmux and Lectern see a different CODEX_HOME on the target?)."],
};
