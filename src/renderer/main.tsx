import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./ErrorBoundary";
import { installRendererDiagnostics } from "./diagnostics";
import { applyLocale, useLocale } from "./i18n";
import { systemLocale } from "../shared/i18n";
import "katex/dist/katex.min.css";
import { installFormulaCopy } from "./markdown-math";
import "./fonts/fonts.css";
import "./styles.css";
import "./flowchart.css";
import { bundledFontsReady, installThemeRuntime } from "./theme/runtime";
import { checkSavedFonts } from "./theme/local-fonts";

installRendererDiagnostics();
installThemeRuntime();
// A custom font uninstalled since the last run goes back to the default (shown meanwhile: it falls back to it anyway).
void checkSavedFonts();
// Copying a selection with a formula gives its TeX source as text.
installFormulaCopy();

/** Re-renders the whole workbench in place (state kept) when the language changes. */
function Root() {
  useLocale();
  return <App />;
}

async function start() {
  const fonts = bundledFontsReady();
  // The main process owns the language (Settings, LECTERN_LOCALE, the OS); take
  // it before the first render so nothing flashes in the other language.
  try {
    applyLocale(window.desktop ? (await window.desktop.localeState()).locale : systemLocale(navigator.languages));
    window.desktop?.onLocaleChange(state => applyLocale(state.locale));
  } catch { /* Keep the default language. */ }
  await fonts;
  createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <ErrorBoundary>
        <Root />
      </ErrorBoundary>
    </React.StrictMode>,
  );
}
void start();
