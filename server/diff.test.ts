import { describe, expect, it } from 'vitest';
import { buildPatch, parseDiff, toDiffFile, unquotePath } from './diff.ts';

const MODIFIED = `diff --git a/src/a.ts b/src/a.ts
index 111..222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,4 @@ function one() {
 line1
-line2
+line2 changed
+line2b
 line3
@@ -10,2 +11,2 @@
 ctx
-old
\\ No newline at end of file
+new
\\ No newline at end of file
`;

describe('parseDiff', () => {
  it('parses hunks with line numbers, counts and the no-newline marker', () => {
    const [f] = parseDiff(MODIFIED);
    expect(f).toMatchObject({ path: 'src/a.ts', oldPath: 'src/a.ts', status: 'modified', binary: false, additions: 3, deletions: 2 });
    expect(f!.hunks).toHaveLength(2);
    expect(f!.hunks[0]).toMatchObject({ oldStart: 1, oldLines: 3, newStart: 1, newLines: 4 });
    expect(f!.hunks[0]!.lines.map((l) => [l.type, l.oldNo, l.newNo])).toEqual([
      ['ctx', 1, 1], ['del', 2, null], ['add', null, 2], ['add', null, 3], ['ctx', 3, 4],
    ]);
    expect(f!.hunks[1]!.lines.filter((l) => l.type === 'meta')).toHaveLength(2);
  });

  it('round-trips hunks byte-for-byte through buildPatch', () => {
    const [f] = parseDiff(MODIFIED);
    const both = buildPatch(f!, f!.hunks.map((h) => h.id))!;
    expect(both).toBe(MODIFIED);
    const second = buildPatch(f!, [f!.hunks[1]!.id])!;
    expect(second.startsWith('diff --git a/src/a.ts b/src/a.ts\nindex 111..222 100644\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -10,2')).toBe(true);
    expect(second).not.toContain('line2 changed');
    expect(second.endsWith('\\ No newline at end of file\n')).toBe(true);
  });

  it('refuses unknown or empty hunk selections', () => {
    const [f] = parseDiff(MODIFIED);
    expect(buildPatch(f!, ['nope'])).toBeNull();
    expect(buildPatch(f!, [])).toBeNull();
    expect(buildPatch(f!, [f!.hunks[0]!.id, 'nope'])).toBeNull();
  });

  it('gives identical hunks different ids only when their text differs', () => {
    const [f] = parseDiff(MODIFIED);
    expect(new Set(f!.hunks.map((h) => h.id)).size).toBe(2);
  });

  it('handles added, deleted and /dev/null sides', () => {
    const added = parseDiff('diff --git a/n.txt b/n.txt\nnew file mode 100644\nindex 0000000..e69de29\n--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1 @@\n+hi\n');
    expect(added[0]).toMatchObject({ path: 'n.txt', oldPath: null, status: 'added', additions: 1 });
    const del = parseDiff('diff --git a/d.txt b/d.txt\ndeleted file mode 100644\nindex e69de29..0000000\n--- a/d.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-bye\n');
    expect(del[0]).toMatchObject({ path: 'd.txt', status: 'deleted', deletions: 1 });
  });

  it('handles renames (with and without edits), binaries, and mode-only changes', () => {
    const rn = parseDiff('diff --git a/old name.txt b/new name.txt\nsimilarity index 100%\nrename from old name.txt\nrename to new name.txt\n');
    expect(rn[0]).toMatchObject({ path: 'new name.txt', oldPath: 'old name.txt', status: 'renamed', hunks: [] });
    const bin = parseDiff('diff --git a/img.png b/img.png\nindex 1..2 100644\nBinary files a/img.png and b/img.png differ\n');
    expect(bin[0]).toMatchObject({ path: 'img.png', binary: true, hunks: [] });
    const mode = parseDiff('diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\n');
    expect(mode[0]).toMatchObject({ path: 'run.sh', hunks: [] });
  });

  it('parses several files and paths with spaces', () => {
    const files = parseDiff(MODIFIED + 'diff --git a/with space.txt b/with space.txt\nindex 1..2 100644\n--- a/with space.txt\t\n+++ b/with space.txt\t\n@@ -1 +1 @@\n-a\n+b\n');
    expect(files.map((f) => f.path)).toEqual(['src/a.ts', 'with space.txt']);
  });

  it('keeps CRLF content and lines that merely look like headers', () => {
    const [f] = parseDiff('diff --git a/w.txt b/w.txt\nindex 1..2 100644\n--- a/w.txt\n+++ b/w.txt\n@@ -1,2 +1,2 @@\n-a\r\n+b\r\n --- not a header\n');
    expect(f!.hunks[0]!.lines[0]!.text).toBe('a\r');
    expect(f!.hunks[0]!.lines[2]).toMatchObject({ type: 'ctx', text: '--- not a header' });
    expect(buildPatch(f!, [f!.hunks[0]!.id])).toContain('-a\r\n+b\r\n');
  });

  it('returns nothing for empty output and hides server-only fields in toDiffFile', () => {
    expect(parseDiff('')).toEqual([]);
    const out = toDiffFile(parseDiff(MODIFIED)[0]!);
    expect(out).not.toHaveProperty('header');
    expect(out).not.toHaveProperty('raw');
  });
});

describe('unquotePath', () => {
  it('decodes git C-style quoting', () => {
    expect(unquotePath('plain')).toBe('plain');
    expect(unquotePath('"a\\303\\251.txt"')).toBe('aé.txt');
    expect(unquotePath('"tab\\there \\"q\\" back\\\\"')).toBe('tab\there "q" back\\');
  });
});
