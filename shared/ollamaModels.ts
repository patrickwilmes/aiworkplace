export interface ModelOption {
  value: string;
  label: string;
}

/** Dropdown options for the Ollama model: installed models, then the saved model labelled "(not installed)" when missing. */
export function modelOptions(installed: readonly string[], saved: string): ModelOption[] {
  const options = [...new Set(installed)].map((m) => ({ value: m, label: m }));
  if (saved && !installed.includes(saved)) options.push({ value: saved, label: `${saved} (not installed)` });
  return options;
}
