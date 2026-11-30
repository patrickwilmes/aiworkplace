import { useEffect } from 'react';

const typing = (el: EventTarget | null) => {
  const e = el as HTMLElement | null;
  return !!e && (e.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.tagName));
};

/**
 * Global keyboard navigation. `j`/`k` move focus between elements marked `data-nav-item`;
 * `n` activates the element marked `data-shortcut-new`. Ignored while typing or with modifiers.
 */
export function useKeyboardShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      if (e.key === 'j' || e.key === 'k') {
        const items = [...document.querySelectorAll<HTMLElement>('[data-nav-item]')].filter((n) => n.offsetParent !== null);
        if (!items.length) return;
        const i = items.indexOf(document.activeElement as HTMLElement);
        const next = e.key === 'j' ? (i < 0 ? 0 : Math.min(items.length - 1, i + 1)) : (i < 0 ? items.length - 1 : Math.max(0, i - 1));
        items[next]!.focus();
        items[next]!.scrollIntoView({ block: 'nearest' });
        e.preventDefault();
      } else if (e.key === 'n') {
        const btn = document.querySelector<HTMLElement>('[data-shortcut-new]');
        if (btn) { btn.click(); e.preventDefault(); }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
}
