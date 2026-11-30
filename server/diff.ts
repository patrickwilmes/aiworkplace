import { createHash } from 'node:crypto';
import type { DiffFile, DiffHunk, DiffLine } from '../shared/schemas.ts';

/** A parsed file plus the exact text needed to rebuild patches from a subset of its hunks. */
export interface ParsedFile extends DiffFile {
  /** Lines from `diff --git` up to (not including) the first hunk, each with a trailing newline. */
  header: string;
  /** Exact text of each hunk (header line, body, any `\ No newline` marker), parallel to `hunks`. */
  raw: string[];
}

const hunkId = (raw: string) => createHash('sha1').update(raw).digest('hex').slice(0, 12);

/** Unquotes git's C-style quoted paths ("a/\303\251.txt"). */
export function unquotePath(p: string): string {
  if (!(p.startsWith('"') && p.endsWith('"'))) return p;
  const bytes: number[] = [];
  const s = p.slice(1, -1);
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c !== '\\') { bytes.push(...Buffer.from(c)); continue; }
    const n = s[++i]!;
    if (/[0-7]/.test(n)) {
      let oct = n;
      while (oct.length < 3 && /[0-7]/.test(s[i + 1] ?? '')) oct += s[++i];
      bytes.push(parseInt(oct, 8));
    } else bytes.push(...Buffer.from(({ n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\' } as Record<string, string>)[n] ?? n));
  }
  return Buffer.from(bytes).toString('utf8');
}

const stripPrefix = (p: string) => unquotePath(p.replace(/\t.*$/, '')).replace(/^[ab]\//, '');

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function parseSection(lines: string[]): ParsedFile {
  const firstHunk = lines.findIndex((l) => l.startsWith('@@'));
  const headerLines = firstHunk === -1 ? lines : lines.slice(0, firstHunk);
  const header = headerLines.map((l) => l + '\n').join('');

  let oldPath: string | null = null;
  let newPath: string | null = null;
  let status: DiffFile['status'] = 'modified';
  let binary = false;
  let renameFrom: string | null = null;
  let renameTo: string | null = null;
  for (const l of headerLines) {
    if (l.startsWith('--- ')) oldPath = l.slice(4) === '/dev/null' ? null : stripPrefix(l.slice(4));
    else if (l.startsWith('+++ ')) newPath = l.slice(4) === '/dev/null' ? null : stripPrefix(l.slice(4));
    else if (l.startsWith('new file mode')) status = 'added';
    else if (l.startsWith('deleted file mode')) status = 'deleted';
    else if (l.startsWith('rename from ')) renameFrom = unquotePath(l.slice(12));
    else if (l.startsWith('rename to ')) renameTo = unquotePath(l.slice(10));
    else if (l.startsWith('Binary files ') || l === 'GIT binary patch') binary = true;
  }
  if (renameFrom !== null && renameTo !== null) status = 'renamed';

  // Fall back to the `diff --git` line when no ---/+++ lines exist (binary, mode-only, pure rename).
  let fallback: string | null = null;
  const m = /^diff --git a\/(.+) b\/\1$/.exec(lines[0] ?? '');
  if (m) fallback = unquotePath(m[1]!);
  const path = renameTo ?? newPath ?? oldPath ?? fallback ?? '(unknown)';
  const old = status === 'renamed' ? renameFrom : status === 'added' ? null : (oldPath ?? fallback);

  const hunks: DiffHunk[] = [];
  const raw: string[] = [];
  let additions = 0;
  let deletions = 0;
  if (firstHunk !== -1) {
    let cur: { start: number; end: number } | null = null;
    const spans: Array<{ start: number; end: number }> = [];
    for (let i = firstHunk; i < lines.length; i++) {
      if (lines[i]!.startsWith('@@') && HUNK.test(lines[i]!)) {
        if (cur) spans.push(cur);
        cur = { start: i, end: i + 1 };
      } else if (cur) cur.end = i + 1;
    }
    if (cur) spans.push(cur);
    for (const sp of spans) {
      const hl = lines.slice(sp.start, sp.end);
      const hm = HUNK.exec(hl[0]!)!;
      const oldStart = Number(hm[1]);
      const newStart = Number(hm[3]);
      let o = oldStart;
      let n = newStart;
      const parsed: DiffLine[] = [];
      for (const l of hl.slice(1)) {
        const c = l[0];
        if (c === '+') { parsed.push({ type: 'add', text: l.slice(1), oldNo: null, newNo: n++ }); additions++; }
        else if (c === '-') { parsed.push({ type: 'del', text: l.slice(1), oldNo: o++, newNo: null }); deletions++; }
        else if (c === '\\') parsed.push({ type: 'meta', text: l.slice(1).trim(), oldNo: null, newNo: null });
        else parsed.push({ type: 'ctx', text: l.slice(1), oldNo: o++, newNo: n++ });
      }
      const text = hl.map((l) => l + '\n').join('');
      raw.push(text);
      hunks.push({
        id: hunkId(text), header: hl[0]!, oldStart, oldLines: hm[2] === undefined ? 1 : Number(hm[2]),
        newStart, newLines: hm[4] === undefined ? 1 : Number(hm[4]), lines: parsed,
      });
    }
  }
  return { path, oldPath: old, status, binary, additions, deletions, hunks, header, raw };
}

/** Parses `git diff` / `git show` output (single-parent, no color). */
export function parseDiff(text: string): ParsedFile[] {
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const sections: string[][] = [];
  for (const l of lines) {
    if (l.startsWith('diff --git ')) sections.push([l]);
    else sections.at(-1)?.push(l);
  }
  return sections.map(parseSection);
}

/** Rebuilds a patch containing only the chosen hunks. Returns null if any id is not in the file. */
export function buildPatch(file: ParsedFile, hunkIds: readonly string[]): string | null {
  const wanted = new Set(hunkIds);
  const picked: string[] = [];
  file.hunks.forEach((h, i) => {
    if (wanted.delete(h.id)) picked.push(file.raw[i]!);
  });
  if (wanted.size > 0 || picked.length === 0) return null;
  return file.header + picked.join('');
}

/** Strips the server-only fields. */
export const toDiffFile = (f: ParsedFile): DiffFile => ({
  path: f.path, oldPath: f.oldPath, status: f.status, binary: f.binary,
  additions: f.additions, deletions: f.deletions, hunks: f.hunks,
});
