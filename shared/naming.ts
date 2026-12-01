export function slugify(s: string, max = 40): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '');
}

/** Key as it appears in names: keeps letters, digits, `_` and `-`; everything else becomes `-`. */
const keyPart = (key: string) => key.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');

export function worktreeName(key: string, title: string): string {
  const slug = slugify(title);
  return slug ? `${keyPart(key)}-${slug}` : keyPart(key);
}
