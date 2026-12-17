// Git, read only: the engine reads the checkout and never runs its code.
import { execFileSync } from 'node:child_process';

export function git(repo: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

// The escapes of a path that git quotes, other than the octal bytes.
const ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };

/**
 * KNT-215. The path of a header of `git diff` (`--- a/x`, `+++ b/x`, `rename from x`), without its
 * prefix `a/` or `b/`. Git quotes a path with a byte out of ASCII, a quote or a control character, as
 * in C (`"b/caf\303\251.ts"`), and ends a `---` or `+++` line with a tab when the path holds a space.
 * Null: `/dev/null`, or a path with no such prefix.
 */
export function diffPath(text: string, prefix: '' | 'a/' | 'b/' = ''): string | null {
  let path = text.replace(/\t$/, '');
  if (path.length > 1 && path.startsWith('"') && path.endsWith('"')) {
    const bytes: number[] = [];
    for (let i = 1; i < path.length - 1; i++) {
      const char = path[i]!;
      if (char !== '\\') {
        bytes.push(...Buffer.from(char, 'utf8'));
        continue;
      }
      const octal = /^[0-7]{3}/.exec(path.slice(i + 1))?.[0];
      if (octal) {
        bytes.push(parseInt(octal, 8));
        i += 3;
      } else {
        const next = path[i + 1] ?? '\\';
        bytes.push(ESCAPES[next] ?? next.charCodeAt(0));
        i += 1;
      }
    }
    path = Buffer.from(bytes).toString('utf8');
  }
  if (!path.startsWith(prefix)) return null;
  return path.slice(prefix.length);
}
