import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../..', import.meta.url));

test('E1 refuses busy, mismatched and unpinned captures before tracing', t => {
  if (process.platform !== 'win32' || !/^D:/i.test(root)) return t.skip('Windows D: required');
  // No real launcher or project-env in this isolated directory. Falling through
  // either guard cannot start a trace or touch the EDA installation.
  const dir = mkdtempSync(resolve(root, '.e1-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(resolve(root, 'scripts/run-e1-trace.ps1'), resolve(dir, 'run-e1-trace.ps1'));
  writeFileSync(resolve(dir, 'run-scoped-host-export.ps1'), `
    param($RunName,[switch]$CaptureEnet,[switch]$ArchiveOnly,[switch]$CapturePageSource,
          $ExpectedCaptureProjectUuid,[switch]$PreflightOnly)
    if(!$PreflightOnly){throw 'unexpected launch'}
    @{status='offline-page-preflight-only';concurrent_host_count=[int]($RunName -eq 'busy')
      expected_project_uuid=('a'*64)} | ConvertTo-Json
  `);
  const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference='Stop'
    foreach($mode in 'busy','mismatch','no-pin','preflight-only'){
      $params=@{RunName=$mode;CaptureEnet=$true;ArchiveOnly=$true;CapturePageSource=$true
                ExpectedCaptureProjectUuid=('a'*64)}
      if($mode -eq 'mismatch'){$params.ExpectedCaptureProjectUuid='b'*64}
      if($mode -eq 'no-pin'){$params.Remove('ExpectedCaptureProjectUuid')}
      if($mode -eq 'preflight-only'){$params.PreflightOnly=$true}
      try { & ./run-e1-trace.ps1 -ScopedParameters $params; throw 'guard accepted' }
      catch {
        $expected=if($mode -in 'busy','mismatch'){'Scoped preflight failed or EDA already active'}
                  else{'Requires pinned scoped archive capture'}
        if($_.Exception.Message -cne $expected){throw}
      }
    }
  `], { cwd: dir, windowsHide: true, encoding: 'utf8', timeout: 10000 });
  if (result.error?.code === 'ENOENT') return t.skip('PowerShell unavailable');
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
