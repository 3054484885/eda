"""Prove alternate desktop placement with an inert child; never launches EDA."""
import ctypes as c
from ctypes import wintypes as w
from pathlib import Path
import os
import subprocess
import sys
import tempfile
import uuid


class StartupInfo(c.Structure):
    _fields_ = [('cb', w.DWORD), ('reserved', w.LPWSTR), ('desktop', w.LPWSTR), ('title', w.LPWSTR),
                *[(name, w.DWORD) for name in ('x', 'y', 'width', 'height', 'cols', 'rows', 'fill', 'flags')],
                ('show', w.WORD), ('reserved_size', w.WORD), ('reserved_bytes', c.c_void_p),
                *[(name, w.HANDLE) for name in ('stdin', 'stdout', 'stderr')]]


class ProcessInfo(c.Structure):
    _fields_ = [('process', w.HANDLE), ('thread', w.HANDLE), ('pid', w.DWORD), ('tid', w.DWORD)]


def api():
    user, kernel = (c.WinDLL(dll, use_last_error=True) for dll in ('user32', 'kernel32'))
    for library, name, result, arguments in (
        (user, 'CreateDesktopW', w.HANDLE, [w.LPCWSTR, w.LPCWSTR, c.c_void_p, w.DWORD, w.DWORD, c.c_void_p]),
        (user, 'CloseDesktop', w.BOOL, [w.HANDLE]),
        (user, 'GetThreadDesktop', w.HANDLE, [w.DWORD]),
        (user, 'OpenInputDesktop', w.HANDLE, [w.DWORD, w.BOOL, w.DWORD]),
        (user, 'GetUserObjectInformationW', w.BOOL, [w.HANDLE, c.c_int, c.c_void_p, w.DWORD, c.POINTER(w.DWORD)]),
        (kernel, 'GetCurrentThreadId', w.DWORD, []),
        (kernel, 'CreateProcessW', w.BOOL, [w.LPCWSTR, w.LPWSTR, c.c_void_p, c.c_void_p, w.BOOL, w.DWORD,
                                            c.c_void_p, w.LPCWSTR, c.POINTER(StartupInfo), c.POINTER(ProcessInfo)]),
        (kernel, 'WaitForSingleObject', w.DWORD, [w.HANDLE, w.DWORD]),
        (kernel, 'GetExitCodeProcess', w.BOOL, [w.HANDLE, c.POINTER(w.DWORD)]),
        (kernel, 'TerminateProcess', w.BOOL, [w.HANDLE, w.UINT]),
        (kernel, 'CloseHandle', w.BOOL, [w.HANDLE]),
    ):
        fn = getattr(library, name)
        fn.restype, fn.argtypes = result, arguments
    return user, kernel


def checked(value):
    if not value:
        raise c.WinError(c.get_last_error())
    return value


def desktop_name(user, desktop):
    buf, needed = c.create_unicode_buffer(260), w.DWORD()
    checked(user.GetUserObjectInformationW(checked(desktop), 2, buf, c.sizeof(buf), c.byref(needed)))
    return buf.value


def input_desktop_name(user):
    desktop = checked(user.OpenInputDesktop(0, False, 0x0001))
    try:
        return desktop_name(user, desktop)
    finally:
        checked(user.CloseDesktop(desktop))


def project_temp():
    base = (Path(__file__).resolve().parents[1] / '.runtime' / 'tmp').resolve()
    if base.drive.upper() != 'D:' or Path(os.environ['TEMP']).resolve() != base:
        raise RuntimeError('Load the worktree project-env.ps1 first')
    return base


def child(result):
    root = Path.cwd().resolve()
    if root.parent != project_temp() or not root.name.startswith('m41-desktop-') or result != root / 'desktop.txt':
        raise RuntimeError('Child output must be inside its D: probe directory')
    user, kernel = api()
    with result.open('x', encoding='utf-8') as handle:
        handle.write(desktop_name(user, user.GetThreadDesktop(kernel.GetCurrentThreadId())))


def probe():
    base = project_temp()
    user, kernel = api()
    before = input_desktop_name(user)
    name = 'EDASmoke-' + uuid.uuid4().hex
    desktop = checked(user.CreateDesktopW(name, None, None, 0, 0x0083, None))
    try:
        with tempfile.TemporaryDirectory(prefix='m41-desktop-', dir=base) as root:
            result = Path(root) / 'desktop.txt'
            cmd = c.create_unicode_buffer(subprocess.list2cmdline([sys.executable, '-I', '-B', __file__, '--child', str(result)]))
            info = StartupInfo(cb=c.sizeof(StartupInfo), desktop=name)
            process = ProcessInfo()
            checked(kernel.CreateProcessW(sys.executable, cmd, None, None, False, 0x08000000, None, root, c.byref(info), c.byref(process)))
            try:
                wait = kernel.WaitForSingleObject(process.process, 20000)
                if wait != 0:
                    checked(kernel.TerminateProcess(process.process, 1))
                    if kernel.WaitForSingleObject(process.process, 5000) != 0:
                        raise RuntimeError('Probe child termination could not be confirmed')
                    raise RuntimeError(f'Probe child wait failed: {wait:#x}')
                status = w.DWORD()
                checked(kernel.GetExitCodeProcess(process.process, c.byref(status)))
                if status.value != 0 or result.read_text(encoding='utf-8') != name:
                    raise RuntimeError('Child desktop placement not verified')
                if input_desktop_name(user) != before or before == name:
                    raise RuntimeError('Input desktop was not preserved')
            finally:
                kernel.CloseHandle(process.thread)
                kernel.CloseHandle(process.process)
    finally:
        checked(user.CloseDesktop(desktop))
    print('alternate desktop placement verified; input desktop unchanged at endpoints; inert child exited 0')


if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == '--child':
        child(Path(sys.argv[2]))
    elif len(sys.argv) == 1:
        probe()
    else:
        raise SystemExit('Unexpected arguments')
