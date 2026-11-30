import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';

type Theme = 'system' | 'light' | 'dark';
const NEXT: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };
const LABEL: Record<Theme, string> = { system: 'Theme: system', light: 'Theme: light', dark: 'Theme: dark' };

const stored = (): Theme => {
  const t = localStorage.getItem('theme');
  return t === 'light' || t === 'dark' ? t : 'system';
};

function apply(t: Theme) {
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
}

/** Cycles system → light → dark. "system" follows the OS, including live changes. */
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(stored);
  useEffect(() => {
    apply(theme);
    if (theme === 'system') localStorage.removeItem('theme');
    else localStorage.setItem('theme', theme);
    if (theme !== 'system') return;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const on = () => apply('system');
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [theme]);
  return (
    <Button variant="ghost" aria-label={`${LABEL[theme]}. Click to change.`} title="Change theme" onClick={() => setTheme(NEXT[theme])}>
      {theme === 'dark' ? '☾' : theme === 'light' ? '☀' : '◐'} <span className="ml-1 hidden sm:inline">{theme}</span>
    </Button>
  );
}
