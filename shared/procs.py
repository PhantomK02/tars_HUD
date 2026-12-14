"""Is a process still alive? Standard library only, used by delegate.py (when it launches) and by the HUD server
(when it shows a task's state).

A pid alone is not enough: the system may give the same number to another process later. So each check compares
the process's start time with the one recorded at launch. On Windows `os.kill(pid, 0)` is not a harmless probe (it
sends a console Ctrl+C), so the Win32 API is used through ctypes instead.
"""

from __future__ import annotations

import os
import subprocess
import sys


if os.name == "nt":
    import ctypes
    from ctypes import wintypes

    _k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _k32.OpenProcess.restype = wintypes.HANDLE
    _k32.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    _k32.GetExitCodeProcess.argtypes = (wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD))
    _k32.GetProcessTimes.argtypes = (wintypes.HANDLE,) + (ctypes.POINTER(wintypes.FILETIME),) * 4
    _k32.CloseHandle.argtypes = (wintypes.HANDLE,)
    _QUERY = 0x1000  # PROCESS_QUERY_LIMITED_INFORMATION
    _STILL_ACTIVE = 259
    _ACCESS_DENIED = 5

    def _probe(pid: int) -> tuple[bool | None, int | None]:
        """(alive, start time in 100 ns units). alive is None when the process exists but cannot be inspected."""
        h = _k32.OpenProcess(_QUERY, False, pid)
        if not h:
            return (None, None) if ctypes.get_last_error() == _ACCESS_DENIED else (False, None)
        try:
            code = wintypes.DWORD()
            if not _k32.GetExitCodeProcess(h, ctypes.byref(code)):
                return None, None
            times = [wintypes.FILETIME() for _ in range(4)]
            started = None
            if _k32.GetProcessTimes(h, *(ctypes.byref(t) for t in times)):
                started = (times[0].dwHighDateTime << 32) | times[0].dwLowDateTime
            return code.value == _STILL_ACTIVE, started
        finally:
            _k32.CloseHandle(h)

else:

    def _probe(pid: int) -> tuple[bool | None, int | None]:
        try:
            os.kill(pid, 0)  # signal 0: existence check only (POSIX)
        except ProcessLookupError:
            return False, None
        except PermissionError:
            return None, None
        started = None
        try:  # Linux: field 22 of /proc/<pid>/stat is the start time in clock ticks since boot
            with open(f"/proc/{pid}/stat", "rb") as fh:
                started = int(fh.read().rsplit(b")", 1)[1].split()[19])
        except (OSError, IndexError, ValueError):
            pass
        return True, started


def start_time(pid: int | None) -> int | None:
    """Start time of a running process, to store next to its pid (None when unknown)."""
    if not pid:
        return None
    alive, started = _probe(int(pid))
    return started if alive else None


def alive(pid: int | None, started: int | None = None) -> bool | None:
    """True if the process with this pid (and, when known, this start time) still runs; False if it is gone; None if
    there is no pid or it cannot be inspected."""
    if not pid:
        return None
    is_alive, now_started = _probe(int(pid))
    if is_alive and started and now_started and now_started != started:
        return False  # the pid now belongs to another process
    return is_alive


def kill_tree(proc: subprocess.Popen) -> None:
    """Stop a process and its children (on Windows `claude` may be a .cmd that starts node)."""
    if os.name == "nt":
        subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True,
                       creationflags=subprocess.CREATE_NO_WINDOW)
    else:
        try:
            os.killpg(os.getpgid(proc.pid), 9)
        except OSError:
            proc.kill()


if __name__ == "__main__":  # python shared/procs.py <pid>
    pid = int(sys.argv[1])
    print(alive(pid, start_time(pid)))
