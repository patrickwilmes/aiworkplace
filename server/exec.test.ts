import { describe, expect, it } from 'vitest';
import { createRunner, ExecError } from './exec.ts';

const node = process.execPath;

describe('exec runner', () => {
  it('runs a command with an argument array', async () => {
    const r = await createRunner().run(node, ['-e', 'process.stdout.write(process.argv[1])', 'hi']);
    expect(r).toEqual({ stdout: 'hi', stderr: '', exitCode: 0 });
  });

  it('never interprets arguments through a shell', async () => {
    const evil = '$(echo pwned); `echo pwned` && echo pwned | cat';
    const r = await createRunner().run(node, ['-e', 'process.stdout.write(process.argv[1])', evil]);
    expect(r.stdout).toBe(evil);
  });

  it('returns non-zero exit codes as results', async () => {
    const r = await createRunner().run(node, ['-e', 'process.stderr.write("bad"); process.exit(3)']);
    expect(r.exitCode).toBe(3);
    expect(r.stderr).toBe('bad');
  });

  it('throws on timeout', async () => {
    const p = createRunner().run(node, ['-e', 'setTimeout(()=>{}, 10000)'], { timeoutMs: 100 });
    await expect(p).rejects.toMatchObject({ kind: 'timeout' });
  });

  it('throws when the binary is missing', async () => {
    await expect(createRunner().run('definitely-not-a-binary', [])).rejects.toMatchObject({ kind: 'spawn' });
  });

  it('rejects a non-array args value', async () => {
    // @ts-expect-error deliberately wrong
    await expect(createRunner().run(node, 'a b')).rejects.toBeInstanceOf(ExecError);
  });

  it('bounds concurrency', async () => {
    const runner = createRunner({ concurrency: 2 });
    const script = `
      const fs = require('node:fs'); const dir = process.argv[1];
      fs.writeFileSync(dir + '/' + process.pid, '');
      const n = fs.readdirSync(dir).filter((f) => /^\\d+$/.test(f)).length;
      setTimeout(() => { fs.writeFileSync(dir + '/max-' + n + '-' + process.pid, ''); fs.unlinkSync(dir + '/' + process.pid); }, 150);`;
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exec-'));
    await Promise.all(Array.from({ length: 6 }, () => runner.run(node, ['-e', script, dir])));
    const peaks = fs.readdirSync(dir).filter((f) => f.startsWith('max-')).map((f) => Number(f.split('-')[1]));
    expect(Math.max(...peaks)).toBeLessThanOrEqual(2);
    fs.rmSync(dir, { recursive: true });
  });
});
