import type {ChildProcess} from 'node:child_process';

/** Attach ownership synchronously after spawn, before any fallible logging. */
export async function runOwnedChild(
  start: () => ChildProcess,
  afterStart: (child: ChildProcess) => void,
  terminate: (child: ChildProcess) => unknown,
  report: Record<string, any>,
  timeoutMs: number,
  graceMs = 10000,
) {
  const child = start();
  let closed = false, stopping = false;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let grace: ReturnType<typeof setTimeout> | undefined;
  let finish!: () => void;
  const terminal = new Promise<void>(resolve => {finish = resolve;});
  child.once('error', error => {
    report.process_error = error.message;
    // A failed spawn has no process to terminate. A live process error is not exit evidence.
    if (!child.pid) {closed = true;report.process_spawn_failed = true;finish();}
  });
  child.once('close', (code, signal) => {
    closed = true;report.process_exit = {code, signal};finish();
  });
  const stop = () => {
    if (closed || stopping) return;
    stopping = true;
    // exit precedes close when inherited stdio is still open. Never target a dead PID.
    if (child.exitCode != null || child.signalCode != null) {
      report.teardown = {status: 'parent-exited-awaiting-close'};return;
    }
    try {report.teardown = terminate(child);}
    catch (error) {report.teardown_error = error instanceof Error ? error.message : String(error);}
  };
  const waitBounded = async () => {
    await Promise.race([terminal, new Promise<void>(resolve => {grace = setTimeout(resolve, graceMs);})]);
    if (grace) clearTimeout(grace);
    report.process_exit_confirmed = closed;
    if (!closed) throw Error('Owned teardown not confirmed; process identity preserved, do not replay');
  };
  try {
    report.process_started = Boolean(child.pid);report.pid = child.pid;
    report.mutation_state = child.pid ? 'unknown' : 'not-started';
    const expired = new Promise<void>(resolve => {
      deadline = setTimeout(() => {report.owner_deadline_exceeded = true;stop();resolve();}, timeoutMs);
    });
    afterStart(child);
    await Promise.race([terminal, expired]);
    if (report.process_error) throw Error(report.process_error);
    if (report.owner_deadline_exceeded) throw Error('Owned process exceeded deadline; no replay');
    return report.process_exit as {code: number | null; signal: string | null};
  } finally {
    if (deadline) clearTimeout(deadline);
    stop();
    await waitBounded();
  }
}
