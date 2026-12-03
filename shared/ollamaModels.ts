export interface ModelOption {
  value: string;
  label: string;
}

/** Value of the dropdown entry that reveals the install-by-name field. */
export const INSTALL_OTHER = '__install_other__';

/** Dropdown options for the Ollama model: installed models, then the saved model labelled "(not installed)" when missing, then "Install another model…". */
export function modelOptions(installed: readonly string[], saved: string): ModelOption[] {
  const options = [...new Set(installed)].map((m) => ({ value: m, label: m }));
  if (saved && !installed.includes(saved)) options.push({ value: saved, label: `${saved} (not installed)` });
  options.push({ value: INSTALL_OTHER, label: 'Install another model…' });
  return options;
}

export interface FinishedPullResult {
  id: string;
  model: string;
  ok: boolean;
  error?: string;
}

/** Whether a finished pull result still needs a toast: only when its id has not been toasted yet. */
export function needsToast<T extends { id: string }>(finished: T | null | undefined, toasted: ReadonlySet<string>): finished is T {
  return !!finished && !toasted.has(finished.id);
}

/** Options for a page-local model pick: installed models plus the Settings default labelled "(not installed)" when missing, no install entry. */
export function pickerOptions(installed: readonly string[], saved: string): ModelOption[] {
  return modelOptions(installed, saved).filter((o) => o.value !== INSTALL_OTHER);
}
