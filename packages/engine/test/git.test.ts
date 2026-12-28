import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffPath } from '../src/git.ts';

// KNT-215. The paths of the headers of `git diff`, as git prints them.
test('a path of a diff header: its prefix, the tab after a space, and the quotes of git', () => {
  assert.equal(diffPath('b/app/(group)/actions.ts', 'b/'), 'app/(group)/actions.ts');
  assert.equal(diffPath('b/app/my folder/file name.ts\t', 'b/'), 'app/my folder/file name.ts');
  assert.equal(diffPath('"b/app/caf\\303\\251.ts"', 'b/'), 'app/café.ts');
  assert.equal(diffPath('"app/a \\"quoted\\" \\\\ name\\t.ts"'), 'app/a "quoted" \\ name\t.ts');
  assert.equal(diffPath('/dev/null', 'b/'), null);
  assert.equal(diffPath('app/x.ts', 'a/'), null, 'no prefix');
  assert.equal(diffPath('app/moved.ts'), 'app/moved.ts', 'a rename line has no prefix');
});
