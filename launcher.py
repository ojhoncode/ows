# -*- coding: utf-8 -*-
# launcher.py
"""Native Windows desktop launcher for OWS using pywebview.

Key Architecture:
- Reuses existing backend on port 7000 if already running (zero collision, zero interruption).
- Starts background server silently if not yet running.
- Single-instance Named Mutex: double-clicking restores existing window.
- Edge WebView2 native window with taskbar grouping and crisp app icon.
- System-tray integration (close minimizes to tray, right-click to exit).
- High-performance WebView2 tuning: direct loopback bypass, zero COM request interception overhead,
  and anti-throttling flags to match native browser speed.
"""
import os
import sys
import time
import socket
import logging
import tempfile
import threading
import subprocess
import webbrowser
import urllib.request
import urllib.error

_base_dir = os.path.dirname(os.path.abspath(__file__))
try:
    os.chdir(_base_dir)
except Exception:
    pass
if _base_dir not in sys.path:
    sys.path.insert(0, _base_dir)

# ── 1. Windows Taskbar & Shell AppUserModelID ────────────────────────────────────
APP_ID = "OWS.App.2.0"
APP_TITLE = "OWS"
APP_BG = "#1a1c23"
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 7000

if sys.platform == "win32":
    try:
        import ctypes
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(APP_ID)
    except Exception:
        pass


# ── 2. Console Stream Safety for pythonw.exe ─────────────────────────────────
class NullWriter:
    def write(self, s): pass
    def flush(self): pass
    def isatty(self): return False

if sys.stdout is None:
    sys.stdout = NullWriter()
if sys.stderr is None:
    sys.stderr = NullWriter()


# ── 3. Immediate-Flush Logging ────────────────────────────────────────────────
class FlushingFileHandler(logging.FileHandler):
    def emit(self, record):
        super().emit(record)
        self.flush()

_logger = logging.getLogger("launcher")
_logger.setLevel(logging.INFO)
try:
    _log_path = os.path.join(tempfile.gettempdir(), "ows_launcher.log")
    _fh = FlushingFileHandler(_log_path, encoding="utf-8")
    _fh.setFormatter(logging.Formatter("%(asctime)s %(levelname)s: %(message)s"))
    _logger.addHandler(_fh)
except Exception:
    pass


# ── 4. Single-Instance Named Mutex ───────────────────────────────────────────
_app_mutex = None

def _check_single_instance() -> bool:
    """Ensure only one desktop window instance runs.
    
    If an existing instance is found, bring its window to front and return False.
    """
    global _app_mutex
    if sys.platform != "win32":
        try:
            import fcntl
            lock_dir = os.environ.get("XDG_RUNTIME_DIR") or tempfile.gettempdir()
            uid = os.getuid() if hasattr(os, "getuid") else 0
            lock_path = os.path.join(lock_dir, f"ows_launcher_{uid}.lock")
            fh = open(lock_path, "w")
            fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            fh.write(str(os.getpid()))
            fh.flush()
            _app_mutex = fh
            return True
        except BlockingIOError:
            _logger.info("Existing OWS desktop instance detected.")
            return False
        except Exception as exc:
            _logger.warning("POSIX single instance lock note: %s", exc)
            return True
    try:
        import ctypes
        kernel32 = ctypes.windll.kernel32
        user32 = ctypes.windll.user32
        _app_mutex = kernel32.CreateMutexW(None, True, "OWS_SingleInstance_Mutex")
        if kernel32.GetLastError() == 183:  # ERROR_ALREADY_EXISTS
            _logger.info("Existing OWS window detected; bringing to front.")
            hwnd = user32.FindWindowW(None, APP_TITLE)
            if hwnd:
                if user32.IsIconic(hwnd):
                    user32.ShowWindow(hwnd, 9)  # SW_RESTORE from minimized
                else:
                    user32.ShowWindow(hwnd, 5)  # SW_SHOW
                user32.SetForegroundWindow(hwnd)
            return False
    except Exception as exc:
        _logger.warning("Single instance check error: %s", exc)
    return True


# ── 5. Health Check & Server Management ──────────────────────────────────────
_server_proc = None
_we_started_server = False

def _check_http_health(host: str, port: int, timeout: float = 2.0) -> bool:
    """Verify backend health endpoint without causing connection issues."""
    try:
        check_host = "127.0.0.1" if host in ("0.0.0.0", "", None) else host
        url = f"http://{check_host}:{port}/api/health"
        req = urllib.request.Request(url, headers={"User-Agent": "OWSLauncher/1.0"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status in (200, 301, 302, 307, 308)
    except Exception:
        return False

def _is_port_open_local(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.4):
            return True
    except Exception:
        return False


def _cleanup_hung_ows_on_port(port: int) -> None:
    """Terminate an unresponsive OWS/uvicorn listener holding *port* so startup doesn't deadlock."""
    if not _is_port_open_local(port):
        return
    try:
        import psutil
        killed = []
        for conn in psutil.net_connections(kind="inet"):
            if getattr(conn, "status", "") != "LISTEN":
                continue
            laddr = getattr(conn, "laddr", None)
            if not laddr or getattr(laddr, "port", None) != port:
                continue
            pid = conn.pid
            if not pid or pid == os.getpid():
                continue
            try:
                proc = psutil.Process(pid)
                cmdline = " ".join(proc.cmdline() or []).lower()
                pname = (proc.name() or "").lower()
                is_ows_srv = ("uvicorn" in cmdline and "app:app" in cmdline) or (
                    "ows.exe" in pname and "--server" in cmdline
                )
                if is_ows_srv:
                    _logger.warning("Terminating unresponsive OWS server PID %s stuck on port %s...", pid, port)
                    proc.terminate()
                    killed.append(proc)
            except Exception:
                pass
        if killed:
            _, alive = psutil.wait_procs(killed, timeout=2.0)
            for p in alive:
                try:
                    p.kill()
                except Exception:
                    pass
    except Exception as exc:
        _logger.debug("Hung-port cleanup note: %s", exc)


def _wait_for_server(host: str, port: int, timeout: float = 40.0, proc=None) -> bool:
    """Poll health check until server responds or spawned process exits."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        if _check_http_health(host, port, timeout=1.5):
            return True
        if proc is not None and proc.poll() is not None:
            _logger.error("Server process exited early with code %s.", proc.returncode)
            return False
        time.sleep(0.5)
    return False

def _ensure_server_running(host: str, port: int) -> bool:
    """Reuse running service if healthy; clean hung OWS listeners and start uvicorn."""
    global _server_proc, _we_started_server
    if _check_http_health(host, port):
        _logger.info("Backend service is already running and healthy at %s:%s. Reusing directly.", host, port)
        _we_started_server = False
        return True

    _cleanup_hung_ows_on_port(port)
    if _check_http_health(host, port, timeout=1.0):
        _logger.info("Backend recovered on %s:%s.", host, port)
        _we_started_server = False
        return True

    _logger.info("Backend not running. Launching background server on %s:%s...", host, port)
    if getattr(sys, "frozen", False):
        cmd = [sys.executable, "--server", "--host", host, "--port", str(port)]
        server_cwd = os.path.dirname(os.path.abspath(sys.executable))
    else:
        if sys.platform == "win32":
            venv_py = os.path.join(_base_dir, "venv", "Scripts", "python.exe")
        else:
            venv_py = os.path.join(_base_dir, "venv", "bin", "python")
        if not os.path.exists(venv_py):
            venv_py = sys.executable
        cmd = [venv_py, "-m", "uvicorn", "app:app", "--host", host, "--port", str(port)]
        server_cwd = _base_dir
    env = os.environ.copy()
    env["APP_BIND"] = host
    env["APP_PORT"] = str(port)

    flags = 0x08000000 if sys.platform == "win32" else 0  # CREATE_NO_WINDOW
    try:
        log_fp = open(os.path.join(tempfile.gettempdir(), "ows_server.log"), "a", encoding="utf-8")
    except Exception:
        log_fp = subprocess.DEVNULL

    try:
        _server_proc = subprocess.Popen(
            cmd,
            cwd=server_cwd,
            env=env,
            creationflags=flags,
            stdout=log_fp,
            stderr=log_fp,
        )
        _we_started_server = True
        _logger.info("Server process spawned with PID %s. Waiting for readiness...", _server_proc.pid)
        return _wait_for_server(host, port, timeout=45.0, proc=_server_proc)
    except Exception as exc:
        _logger.error("Failed to start server: %s", exc)
        return False


# ── 6. Native Window Icon & Taskbar Pinning Properties ───────────────────────
def _ensure_start_menu_shortcut():
    """Register shortcut in Start Menu so Windows Taskbar pins OWS.exe instead of python."""
    if sys.platform != "win32":
        return
    try:
        import win32com.client
        import win32com.propsys.propsys as ps

        exe_path = sys.executable if getattr(sys, "frozen", False) else os.path.join(_base_dir, "OWS.exe")
        icon_path = os.path.join(_base_dir, "static", "icon.ico")
        if not os.path.exists(exe_path) or not os.path.exists(icon_path):
            return
        if getattr(sys, "frozen", False):
            # Inno Setup already manages Start Menu and Desktop shortcuts in installed builds.
            return

        wsh = win32com.client.Dispatch("WScript.Shell")
        appdata = os.environ.get("APPDATA", "")
        if not appdata:
            return

        start_menu = os.path.join(appdata, r"Microsoft\Windows\Start Menu\Programs")
        lnk_path = os.path.join(start_menu, "OWS.lnk")

        sc = wsh.CreateShortcut(lnk_path)
        sc.TargetPath = exe_path
        sc.WorkingDirectory = _base_dir
        sc.IconLocation = f"{icon_path},0"
        sc.Description = "OWS"
        sc.Save()

        store = ps.SHGetPropertyStoreFromParsingName(lnk_path, None, 2)
        k_aumid = ps.PSGetPropertyKeyFromName("System.AppUserModel.ID")
        store.SetValue(k_aumid, ps.PROPVARIANTType(APP_ID, 31))
        store.Commit()
    except Exception as exc:
        _logger.debug("Start menu shortcut sync note: %s", exc)


_icon_applied = False

def _apply_native_window_icon(window=None):
    """Apply native taskbar and title bar icon on Windows and configure Taskbar Relaunch properties.
    Uses robust 64-bit Win32 API calls and executes cleanly without freezing the Shell.
    """
    if sys.platform != "win32":
        return
    icon_path = os.path.join(_base_dir, "static", "icon.ico")
    exe_path = sys.executable if getattr(sys, "frozen", False) else os.path.join(_base_dir, "OWS.exe")
    if not os.path.exists(icon_path):
        return

    try:
        import ctypes
        import ctypes.wintypes as wt
        user32 = ctypes.windll.user32
        current_pid = os.getpid()

        # Set 64-bit argument and return types for Win32 functions
        user32.LoadImageW.restype = wt.HANDLE
        user32.LoadImageW.argtypes = [wt.HINSTANCE, wt.LPCWSTR, wt.UINT, ctypes.c_int, ctypes.c_int, wt.UINT]

        WM_SETICON = 0x0080
        ICON_SMALL = 0
        ICON_BIG = 1
        ICON_SMALL2 = 2
        IMAGE_ICON = 1
        LR_LOADFROMFILE = 0x00000010

        cx_icon = user32.GetSystemMetrics(11)
        cy_icon = user32.GetSystemMetrics(12)
        hicon_big = user32.LoadImageW(None, icon_path, IMAGE_ICON, cx_icon, cy_icon, LR_LOADFROMFILE)
        cx_sm = user32.GetSystemMetrics(49)
        cy_sm = user32.GetSystemMetrics(50)
        hicon_small = user32.LoadImageW(None, icon_path, IMAGE_ICON, cx_sm, cy_sm, LR_LOADFROMFILE)

        GCLP_HICON = -14
        GCLP_HICONSM = -34
        set_class = getattr(user32, "SetClassLongPtrW", None) or getattr(user32, "SetClassLongW", None)
        if set_class:
            set_class.restype = wt.HANDLE
            set_class.argtypes = [wt.HWND, ctypes.c_int, wt.HANDLE]

        target_hwnds = set()
        if window:
            try:
                import webview.platforms.winforms as winforms
                form = winforms.BrowserView.instances.get(getattr(window, "uid", ""))
                if form and hasattr(form, "Handle"):
                    target_hwnds.add(int(form.Handle.ToInt64()))
            except Exception:
                pass

        def _enum_proc(hwnd, _lparam):
            pid = wt.DWORD()
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if pid.value == current_pid and user32.IsWindowVisible(hwnd):
                target_hwnds.add(hwnd)
            return True

        EnumWindowsProc = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
        user32.EnumWindows(EnumWindowsProc(_enum_proc), 0)

        SMTO_ABORTIFHUNG = 0x0002
        res = wt.LPARAM()

        for hwnd in target_hwnds:
            if hicon_big:
                user32.SendMessageTimeoutW(hwnd, WM_SETICON, ICON_BIG, hicon_big, SMTO_ABORTIFHUNG, 500, ctypes.byref(res))
            if hicon_small:
                user32.SendMessageTimeoutW(hwnd, WM_SETICON, ICON_SMALL, hicon_small, SMTO_ABORTIFHUNG, 500, ctypes.byref(res))
                user32.SendMessageTimeoutW(hwnd, WM_SETICON, ICON_SMALL2, hicon_small, SMTO_ABORTIFHUNG, 500, ctypes.byref(res))
            if set_class:
                if hicon_big:
                    try: set_class(hwnd, GCLP_HICON, hicon_big)
                    except Exception: pass
                if hicon_small:
                    try: set_class(hwnd, GCLP_HICONSM, hicon_small)
                    except Exception: pass

            # Set Shell Property Store on window HWND so Pin to Taskbar pins OWS.exe with icon.ico
            try:
                import win32com.propsys.propsys as ps
                store = ps.SHGetPropertyStoreForWindow(hwnd, ps.IID_IPropertyStore)
                k_aumid = ps.PSGetPropertyKeyFromName("System.AppUserModel.ID")
                k_relaunch = ps.PSGetPropertyKeyFromName("System.AppUserModel.RelaunchCommand")
                k_icon = ps.PSGetPropertyKeyFromName("System.AppUserModel.RelaunchIconResource")
                k_name = ps.PSGetPropertyKeyFromName("System.AppUserModel.RelaunchDisplayNameResource")

                store.SetValue(k_aumid, ps.PROPVARIANTType(APP_ID, 31))
                if os.path.exists(exe_path):
                    store.SetValue(k_relaunch, ps.PROPVARIANTType(exe_path, 31))
                store.SetValue(k_icon, ps.PROPVARIANTType(f"{icon_path},0", 31))
                store.SetValue(k_name, ps.PROPVARIANTType(APP_TITLE, 31))
                store.Commit()
            except Exception as pe:
                _logger.debug("Property store set note: %s", pe)

        if target_hwnds:
            global _icon_applied
            _icon_applied = True
    except Exception as exc:
        _logger.debug("Icon application skipped: %s", exc)


def _enable_frameless_resize(window):
    """Enable native Windows taskbar minimize/restore, maximize, and edge sizing for frameless window."""
    if sys.platform != "win32":
        return
    # Never re-apply WS_THICKFRAME when window is in fullscreen
    if getattr(window, "fullscreen", False):
        return
    try:
        import ctypes
        user32 = ctypes.windll.user32
        current_pid = os.getpid()
        GWL_STYLE = -16
        # WS_THICKFRAME (0x40000) allows border resize
        # WS_MINIMIZEBOX (0x20000) enables Windows taskbar click to minimize!
        # WS_MAXIMIZEBOX (0x10000) enables maximize snap
        # WS_SYSMENU (0x80000) enables system menu & taskbar right-click menu
        FRAMELESS_STYLES = 0x00040000 | 0x00020000 | 0x00010000 | 0x00080000

        def _enum_proc(hwnd, _lparam):
            pid = ctypes.c_ulong()
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if pid.value == current_pid and user32.IsWindowVisible(hwnd):
                style = user32.GetWindowLongW(hwnd, GWL_STYLE)
                if (style & FRAMELESS_STYLES) != FRAMELESS_STYLES:
                    user32.SetWindowLongW(hwnd, GWL_STYLE, style | FRAMELESS_STYLES)
                    user32.SetWindowPos(hwnd, 0, 0, 0, 0, 0, 0x0027)  # SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_FRAMECHANGED
            return True

        EnumWindowsProc = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
        user32.EnumWindows(EnumWindowsProc(_enum_proc), 0)
    except Exception as exc:
        _logger.debug("Frameless resize style note: %s", exc)


# ── 7. System Tray Integration ───────────────────────────────────────────────
_tray_icon = None
_is_exiting = False

def _build_tray_image():
    from PIL import Image
    icon_candidate_png = os.path.join(_base_dir, "static", "icons", "icon-192.png")
    if os.path.exists(icon_candidate_png):
        try:
            return Image.open(icon_candidate_png)
        except Exception:
            pass
    icon_candidate_ico = os.path.join(_base_dir, "static", "icon.ico")
    if os.path.exists(icon_candidate_ico):
        try:
            return Image.open(icon_candidate_ico)
        except Exception:
            pass
    # Fallback solid 64x64 icon
    from PIL import ImageDraw
    img = Image.new("RGBA", (64, 64), color=(26, 28, 35, 255))
    draw = ImageDraw.Draw(img)
    draw.ellipse((8, 8, 56, 56), fill=(224, 108, 117, 255))
    return img

def _run_tray(window, url: str):
    global _tray_icon
    try:
        import pystray

        def on_open(icon, item):
            window.show()
            window.restore()

        def on_open_browser(icon, item):
            webbrowser.open(url)

        def on_exit(icon, item):
            global _is_exiting
            _is_exiting = True
            icon.stop()
            window.destroy()
            if _we_started_server and _server_proc:
                try:
                    _server_proc.terminate()
                except Exception:
                    pass
            os._exit(0)

        menu = pystray.Menu(
            pystray.MenuItem("Buka OWS", on_open, default=True),
            pystray.MenuItem("Buka di Browser", on_open_browser),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("Keluar", on_exit),
        )

        image = _build_tray_image()
        _tray_icon = pystray.Icon("ows", image, APP_TITLE, menu)
        _tray_icon.run()
    except Exception as exc:
        _logger.warning("System tray failed to initialize: %s", exc)


# ── 8. Desktop Window JS API & WebView2 Performance Optimization ────────────
class DesktopApi:
    """Native window control API exposed to JavaScript via window.pywebview.api."""
    def __init__(self):
        self._window = None
        self._cached_hwnd = None

    def set_window(self, window):
        self._window = window

    def _get_hwnd(self):
        """Locate and cache main Win32 window HWND for the current process."""
        if sys.platform != "win32":
            return None
        import ctypes
        user32 = ctypes.windll.user32
        if self._cached_hwnd and user32.IsWindow(self._cached_hwnd):
            return self._cached_hwnd

        current_pid = os.getpid()
        target_hwnd = None

        def _enum(hwnd, extra):
            nonlocal target_hwnd
            pid = ctypes.c_ulong()
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if pid.value == current_pid and user32.IsWindowVisible(hwnd):
                target_hwnd = hwnd
                return False
            return True

        EnumWindowsProc = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
        user32.EnumWindows(EnumWindowsProc(_enum), 0)
        if target_hwnd:
            try:
                style = user32.GetWindowLongW(target_hwnd, -16)
                # Preserve WS_MINIMIZEBOX | WS_SYSMENU while stripping WS_THICKFRAME so fullscreen cannot resize
                FS_LOCK_KEEP = 0x00020000 | 0x00080000
                WS_THICKFRAME = 0x00040000
                desired = (style & ~WS_THICKFRAME) | FS_LOCK_KEEP
                if style != desired:
                    user32.SetWindowLongW(target_hwnd, -16, desired)
                    user32.SetWindowPos(target_hwnd, 0, 0, 0, 0, 0, 0x0027)
            except Exception:
                pass
        self._cached_hwnd = target_hwnd
        return target_hwnd

    def toggle_fullscreen(self) -> bool:
        """Fullscreen lock is mandatory: always enforce native fullscreen mode."""
        return self.set_fullscreen(True)

    def is_fullscreen(self) -> bool:
        """Query if window is currently fullscreen."""
        try:
            if self._window:
                if sys.platform == "win32":
                    import webview.platforms.winforms as winforms
                    form = winforms.BrowserView.instances.get(self._window.uid)
                    if form:
                        return bool(getattr(form, "is_fullscreen", True))
                return bool(getattr(self._window, "fullscreen", False))
        except Exception:
            pass
        return sys.platform == "win32"

    def set_fullscreen(self, value: bool = True) -> bool:
        """Enforce native fullscreen on Windows; toggle normally on Linux/POSIX."""
        try:
            if not self._window:
                return False
            if sys.platform != "win32":
                self._window.fullscreen = bool(value)
                return True
            import webview.platforms.winforms as winforms
            form = winforms.BrowserView.instances.get(self._window.uid)
            if not form:
                self._window.fullscreen = True
                return True

            if sys.platform == "win32":
                import ctypes
                from ctypes import wintypes
                user32 = ctypes.windll.user32
                hwnd = self._get_hwnd()

                user32.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
                user32.GetWindowLongW.restype = ctypes.c_int
                user32.SetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int, ctypes.c_int]
                user32.SetWindowLongW.restype = ctypes.c_int
                user32.SetWindowPos.argtypes = [wintypes.HWND, wintypes.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_uint]
                user32.SetWindowPos.restype = wintypes.BOOL

                GWL_STYLE = -16
                WS_THICKFRAME = 0x00040000
                HWND_TOPMOST = wintypes.HWND(-1)

                def _apply_fs():
                    try:
                        form.Text = APP_TITLE
                        form.TopMost = True
                        form.FormBorderStyle = getattr(winforms.WinForms.FormBorderStyle, 'None')
                        form.WindowState = winforms.WinForms.FormWindowState.Normal

                        screen = winforms.WinForms.Screen.FromControl(form)
                        form.Bounds = screen.Bounds
                        form.is_fullscreen = True
                        form.Show()
                        form.BringToFront()
                        form.Activate()
                        form.TopMost = False

                        if hwnd:
                            style = user32.GetWindowLongW(hwnd, GWL_STYLE)
                            user32.SetWindowLongW(hwnd, GWL_STYLE, (style & ~WS_THICKFRAME) | 0x00020000 | 0x00080000)
                            user32.SetWindowPos(
                                hwnd,
                                wintypes.HWND(0),
                                screen.Bounds.X,
                                screen.Bounds.Y,
                                screen.Bounds.Width,
                                screen.Bounds.Height,
                                0x0020 | 0x0040 | 0x0004
                            )
                    except Exception as e:
                        _logger.error("_apply_fs error: %s", e)

                if form.InvokeRequired:
                    form.Invoke(winforms.WinForms.MethodInvoker(_apply_fs))
                else:
                    _apply_fs()

            self._window.fullscreen = True
            return True
        except Exception as exc:
            _logger.error("API set_fullscreen error: %s", exc)
        return True

    def minimize_window(self) -> bool:
        """Minimize the desktop window."""
        try:
            if sys.platform == "win32":
                import ctypes
                user32 = ctypes.windll.user32
                hwnd = self._get_hwnd()
                if hwnd:
                    user32.ShowWindow(hwnd, 6)  # SW_MINIMIZE
                    return True
            if self._window:
                self._window.minimize()
                return True
        except Exception as exc:
            _logger.error("API minimize_window error: %s", exc)
        return False
        try:
            if self._window:
                self._window.minimize()
                return True
        except Exception as exc:
            _logger.error("API minimize_window error: %s", exc)
        return False

    def is_maximized(self) -> bool:
        """Check if desktop window is currently maximized."""
        try:
            if sys.platform == "win32":
                import ctypes
                user32 = ctypes.windll.user32
                hwnd = self._get_hwnd()
                if hwnd:
                    return bool(user32.IsZoomed(hwnd))
            if self._window:
                return bool(getattr(self._window, "maximized", False))
        except Exception:
            pass
        return False

    def restore_window(self) -> bool:
        """Restore window from minimized state straight back into locked fullscreen."""
        try:
            if sys.platform == "win32":
                import ctypes
                user32 = ctypes.windll.user32
                hwnd = self._get_hwnd()
                if hwnd and user32.IsIconic(hwnd):
                    user32.ShowWindow(hwnd, 9)  # SW_RESTORE
            return self.set_fullscreen(True)
        except Exception as exc:
            _logger.error("API restore_window error: %s", exc)
        return False

    def toggle_maximize_window(self) -> bool:
        """Locked fullscreen: keep window in fullscreen instead of toggling."""
        return self.set_fullscreen(True)

    def close_window(self) -> bool:
        """Close/hide desktop window to tray."""
        try:
            if self._window:
                self._window.hide()
                return True
        except Exception as exc:
            _logger.error("API close_window error: %s", exc)
        return False

    def drag_window(self) -> bool:
        """Disabled when window is permanently locked in fullscreen."""
        return False

    def move_window_by(self, dx: int, dy: int, cursor_x: int = -1, cursor_y: int = -1) -> bool:
        """Disabled when window is permanently locked in fullscreen."""
        return False

    def snap_maximize(self) -> bool:
        """Keep fullscreen."""
        return self.set_fullscreen(True)

    def resize_window(self, edge: str) -> bool:
        """Disabled when window is permanently locked in fullscreen."""
        return False

    def verify_turnstile(
        self,
        site_key: str,
        action: str = "play",
        origin_url: str = "",
        device_id: str = "",
    ) -> dict:
        """Opens a visible WebView2 verification dialog on the resolved origin for user completion."""
        clean_key = (site_key or "").strip()
        if not clean_key:
            return {"status": "error", "code": "missing_site_key"}
        try:
            import webview
            from urllib.parse import urlparse
            from services.movie.idlix_playback import build_turnstile_html

            norm_origin = ((origin_url or "https://z4.idlixku.com/").strip().rstrip("/")) + "/"
            parsed = urlparse(norm_origin)
            verify_url = f"{norm_origin}__idlix_verify"
            html_doc = build_turnstile_html(clean_key, (action or "play").strip() or "play")

            done_ev = threading.Event()
            outcome = {"status": "cancelled", "token": "", "code": ""}

            class _TurnstilePopupBridge:
                def on_token(self, token: str):
                    tok = (token or "").strip()
                    if tok and not done_ev.is_set():
                        outcome["status"] = "ok"
                        outcome["token"] = tok
                        done_ev.set()

                def on_error(self, code: str):
                    outcome["code"] = (code or "turnstile_error").strip()

                def on_cancel(self):
                    if not done_ev.is_set():
                        outcome["status"] = "cancelled"
                        done_ev.set()

            bridge = _TurnstilePopupBridge()
            _PENDING_TURNSTILE_INTERCEPTS[verify_url] = {
                "verify_url": verify_url,
                "html_bytes": html_doc.encode("utf-8"),
                "host": parsed.hostname or "z4.idlixku.com",
                "device_id": (device_id or "").strip(),
            }

            popup = webview.create_window(
                title="Verifikasi Keamanan Pemutaran",
                url=verify_url,
                js_api=bridge,
                width=430,
                height=370,
                resizable=False,
                on_top=True,
                background_color="#1e2227",
            )

            def _on_popup_closed():
                bridge.on_cancel()

            try:
                popup.events.closed += _on_popup_closed
            except Exception:
                pass

            done_ev.wait(timeout=180.0)
            _PENDING_TURNSTILE_INTERCEPTS.pop(verify_url, None)
            try:
                popup.destroy()
            except Exception:
                pass
            return outcome
        except Exception as exc:
            _logger.warning("Turnstile popup verification error: %s", exc)
            return {"status": "error", "code": str(exc)}


_PENDING_TURNSTILE_INTERCEPTS = {}


def _patch_edgechromium():
    """Optimize Edge WebView2 for native desktop application performance:
    1. Pass performance flags directly into CoreWebView2CreationProperties (proxy bypass for loopback,
       occlusion calculation fix, timer throttling fix, GPU stability, etc.)
    2. Eliminate pywebview's WebResourceRequested filter overhead so static files and API requests stream
       at native Chromium C++ speed without Python COM interception delays.
    3. Register accelerator keys and permission handlers directly on the UI thread during initialization.
    """
    if sys.platform != "win32":
        return
    try:
        import webview.platforms.edgechromium as ec

        # High-performance browser arguments for WebView2
        fast_flags = [
            "--autoplay-policy=no-user-gesture-required",
            "--enable-features=AutoplayIgnoreWebAudio,SharedArrayBuffer",
            "--disable-features=ElasticOverscroll,EdgeSidebarSearch,EdgeShoppingAssistant,msEdgeShoppingPageLevelData,msEdgeSidebar",
            "--proxy-bypass-list=<-loopback>;127.0.0.1;localhost;[::1]",
            "--disable-background-networking",
            "--disable-component-update",
            "--disable-sync",
            "--disable-domain-reliability",
        ]
        extra_env = os.environ.get("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "").strip()
        if extra_env:
            fast_flags.append(extra_env)
        browser_args_str = " ".join(fast_flags).strip()
        os.environ["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = browser_args_str

        def patched_init(self, form, window, cache_dir):
            self.pywebview_window = window
            self.webview = ec.WebView2()
            props = ec.CoreWebView2CreationProperties()

            runtime_path = ec.webview_settings['WEBVIEW2_RUNTIME_PATH']
            if runtime_path:
                if not os.path.isabs(runtime_path):
                    runtime_path = os.path.join(ec.get_app_root(), runtime_path)
                if os.path.exists(runtime_path):
                    props.BrowserExecutableFolder = runtime_path
                else:
                    ec.logger.warning(
                        f'Custom WebView2 runtime path does not exist: {runtime_path}. Using system WebView2.'
                    )

            props.UserDataFolder = cache_dir
            self.user_data_folder = props.UserDataFolder
            props.set_IsInPrivateModeEnabled(ec._state['private_mode'])

            # Inject optimized flags
            props.AdditionalBrowserArguments = browser_args_str
            if ec.webview_settings['ALLOW_FILE_URLS']:
                props.AdditionalBrowserArguments += ' --allow-file-access-from-files'
            if ec.webview_settings['REMOTE_DEBUGGING_PORT'] is not None:
                props.AdditionalBrowserArguments += (
                    f' --remote-debugging-port={ec.webview_settings["REMOTE_DEBUGGING_PORT"]}'
                )

            self.webview.CreationProperties = props

            self.form = form
            form.Controls.Add(self.webview)

            self.js_results = {}
            self.js_result_semaphore = ec.Semaphore(0)
            self.webview.Dock = ec.WinForms.DockStyle.Fill
            self.webview.BringToFront()
            self.webview.CoreWebView2InitializationCompleted += self.on_webview_ready
            self.webview.NavigationStarting += self.on_navigation_start
            self.webview.NavigationCompleted += self.on_navigation_completed
            self.webview.WebMessageReceived += self.on_script_notify
            self.syncContextTaskScheduler = ec.TaskScheduler.FromCurrentSynchronizationContext()
            self.webview.DefaultBackgroundColor = ec.Color.FromArgb(
                255,
                int(window.background_color.lstrip('#')[0:2], 16),
                int(window.background_color.lstrip('#')[2:4], 16),
                int(window.background_color.lstrip('#')[4:6], 16),
            )

            if window.transparent:
                self.webview.DefaultBackgroundColor = ec.Color.Transparent

            self.url = None
            self.ishtml = False
            self.html = ec.DEFAULT_HTML

            self.webview.EnsureCoreWebView2Async(None)

        def patched_on_webview_ready(self, sender, args):
            if not args.IsSuccess:
                _logger.error('WebView2 initialization failed: %s', str(args.InitializationException))
                ec.logger.error(
                    'WebView2 initialization failed with exception:\n '
                    + str(args.InitializationException)
                )
                try:
                    if self.pywebview_window.real_url:
                        webbrowser.open(self.pywebview_window.real_url)
                except Exception:
                    pass
                return

            self.webview.CoreWebView2.SourceChanged += self.on_source_changed
            sender.CoreWebView2.NewWindowRequested += self.on_new_window_request

            # ── PERFORMANCE FIX ──────────────────────────────────────────────
            # DO NOT call AddWebResourceRequestedFilter or attach
            # on_web_resource_request/on_web_resource_response.
            # Bypassing pywebview's resource interceptor allows requests to run directly
            # in Chromium's high-speed C++ networking stack without Python COM round-trips.

            if ec._state['ssl'] or ec.webview_settings['IGNORE_SSL_ERRORS']:
                sender.CoreWebView2.ServerCertificateErrorDetected += self.on_certificate_error

            sender.CoreWebView2.DownloadStarting += self.on_download_starting

            settings = sender.CoreWebView2.Settings
            settings.AreBrowserAcceleratorKeysEnabled = True
            settings.AreDefaultContextMenusEnabled = ec._state['debug']
            settings.AreDefaultScriptDialogsEnabled = True
            settings.AreDevToolsEnabled = ec._state['debug']
            settings.IsBuiltInErrorPageEnabled = True
            settings.IsScriptEnabled = True
            settings.IsWebMessageEnabled = True
            settings.IsStatusBarEnabled = ec._state['debug']
            settings.IsSwipeNavigationEnabled = False
            settings.IsZoomControlEnabled = True

            # Auto-allow desktop permissions (microphone, clipboard, notifications)
            def _on_permission_requested(s, a):
                try:
                    from Microsoft.Web.WebView2.Core import CoreWebView2PermissionState
                    a.State = CoreWebView2PermissionState.Allow
                    a.Handled = True
                except Exception:
                    pass
            try:
                sender.CoreWebView2.PermissionRequested += _on_permission_requested
            except Exception:
                pass

            if ec._state['user_agent']:
                settings.UserAgent = ec._state['user_agent']

            if ec._state['private_mode']:
                sender.CoreWebView2.CookieManager.DeleteAllCookies()

            intercept_cfg = _PENDING_TURNSTILE_INTERCEPTS.get(self.pywebview_window.real_url or '')
            if intercept_cfg:
                try:
                    from Microsoft.Web.WebView2.Core import CoreWebView2WebResourceContext
                    from System.IO import MemoryStream
                    from System import Array, Byte

                    did_val = intercept_cfg.get("device_id") or ""
                    host_val = intercept_cfg.get("host") or ""
                    if did_val and host_val:
                        ck = sender.CoreWebView2.CookieManager.CreateCookie("did", did_val, host_val, "/")
                        sender.CoreWebView2.CookieManager.AddOrUpdateCookie(ck)

                    v_url = intercept_cfg["verify_url"]
                    raw_bytes = intercept_cfg["html_bytes"]
                    sender.CoreWebView2.AddWebResourceRequestedFilter(v_url, CoreWebView2WebResourceContext.All)

                    def _on_verify_resource(s, a):
                        try:
                            if str(a.Request.Uri) == v_url:
                                net_bytes = Array[Byte](raw_bytes)
                                stream = MemoryStream(net_bytes)
                                a.Response = s.Environment.CreateWebResourceResponse(
                                    stream,
                                    200,
                                    "OK",
                                    "Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store",
                                )
                        except Exception as rex:
                            _logger.debug("Verify resource handler note: %s", rex)

                    sender.CoreWebView2.WebResourceRequested += _on_verify_resource
                except Exception as iex:
                    _logger.warning("Turnstile WebView2 intercept setup note: %s", iex)

            if self.pywebview_window.real_url:
                self.load_url(self.pywebview_window.real_url)
            elif self.pywebview_window.html:
                self.html = self.pywebview_window.html
                self.load_html(self.pywebview_window.html, '')
            else:
                self.load_html(ec.DEFAULT_HTML, '')

            if ec._state['debug'] and ec.webview_settings['OPEN_DEVTOOLS_IN_DEBUG']:
                sender.CoreWebView2.OpenDevToolsWindow()

        ec.EdgeChrome.__init__ = patched_init
        ec.EdgeChrome.on_webview_ready = patched_on_webview_ready
        _logger.info("Edge WebView2 performance engine patch applied successfully.")
    except Exception as exc:
        _logger.warning("Edge WebView2 performance patch skipped: %s", exc)


# ── 9. Main Entrypoint ───────────────────────────────────────────────────────
def _load_runtime_dotenv():
    """Load .env from writable user data dir, exe dir, and bundle root."""
    try:
        from dotenv import load_dotenv
        from src.runtime_paths import get_app_root, get_default_data_dir

        candidates = [
            os.environ.get("OWS_ENV_FILE", "").strip(),
            os.path.join(get_app_root(), ".env"),
            os.path.join(os.path.dirname(os.path.abspath(sys.executable)), ".env"),
            os.path.join(get_default_data_dir(), ".env"),
            os.path.join(os.path.dirname(get_default_data_dir()), ".env"),
        ]
        if sys.platform != "win32":
            xdg_cfg = os.environ.get("XDG_CONFIG_HOME", "").strip() or os.path.join(os.path.expanduser("~"), ".config")
            candidates.append(os.path.join(xdg_cfg, "ows", ".env"))
            candidates.append("/etc/ows/ows.env")
        seen = set()
        for env_path in candidates:
            if not env_path:
                continue
            norm = os.path.normcase(os.path.abspath(env_path))
            if norm in seen:
                continue
            seen.add(norm)
            if os.path.isfile(env_path) and os.access(env_path, os.R_OK):
                load_dotenv(env_path, encoding="utf-8-sig", override=False)
    except Exception:
        pass


def _run_backend_server(host: str, port: int):
    """Run FastAPI + Uvicorn directly (used by frozen OWS.exe --server)."""
    from src.runtime_paths import get_app_root

    app_root = get_app_root()
    if app_root not in sys.path:
        sys.path.insert(0, app_root)
    os.chdir(app_root)
    _load_runtime_dotenv()
    os.environ["APP_BIND"] = host
    os.environ["APP_PORT"] = str(port)

    import uvicorn
    import app as app_mod

    uvicorn.run(app_mod.app, host=host, port=port, log_config=None)


def _run_builtin_mcp_server(server_id: str):
    """Run one of the bundled stdio MCP servers (used by frozen OWS.exe --mcp-server)."""
    import asyncio
    from src.runtime_paths import get_app_root

    app_root = get_app_root()
    if app_root not in sys.path:
        sys.path.insert(0, app_root)
    _load_runtime_dotenv()

    if server_id == "image_gen":
        from mcp_servers.image_gen_server import run
    elif server_id == "memory":
        from mcp_servers.memory_server import run
    elif server_id == "rag":
        from mcp_servers.rag_server import run
    elif server_id == "email":
        from mcp_servers.email_server import run
    else:
        raise ValueError(f"Unknown built-in MCP server: {server_id}")

    asyncio.run(run())


def _parse_server_cli_args(argv):
    host = os.getenv("APP_BIND", "0.0.0.0")
    port = int(os.getenv("APP_PORT", str(DEFAULT_PORT)))
    i = 0
    while i < len(argv):
        if argv[i] == "--host" and i + 1 < len(argv):
            host = argv[i + 1]
            i += 2
        elif argv[i] == "--port" and i + 1 < len(argv):
            port = int(argv[i + 1])
            i += 2
        else:
            i += 1
    return host, port


def main():
    args = sys.argv[1:]
    if "--server" in args:
        host, port = _parse_server_cli_args(args)
        _run_backend_server(host, port)
        return
    if "--mcp-server" in args:
        idx = args.index("--mcp-server")
        if idx + 1 >= len(args):
            sys.exit(2)
        _run_builtin_mcp_server(args[idx + 1])
        return
    if "--exec-python" in args:
        idx = args.index("--exec-python")
        code = args[idx + 1] if idx + 1 < len(args) else ""
        exec(compile(code, "<ows-python-tool>", "exec"), {"__name__": "__main__"})
        return

    if not _check_single_instance():
        sys.exit(0)

    _load_runtime_dotenv()

    host = os.getenv("APP_BIND", "0.0.0.0")
    port = int(os.getenv("APP_PORT", str(DEFAULT_PORT)))
    url = f"http://127.0.0.1:{port}"

    server_ready = _ensure_server_running(host, port)

    try:
        import webview
    except ImportError:
        _logger.info("pywebview not installed; opening OWS in default browser: %s", url)
        if os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"):
            webbrowser.open(url)
        else:
            print(f"OWS berjalan di {url}")
        if _we_started_server and _server_proc is not None:
            print(f"OWS server berjalan di {url} (PID {_server_proc.pid}). Tekan Ctrl+C untuk berhenti.")
            try:
                _server_proc.wait()
            except KeyboardInterrupt:
                _server_proc.terminate()
        sys.exit(0)

    # Apply our high-performance WebView2 patch before creating window
    _patch_edgechromium()

    webview.settings["ALLOW_DOWNLOADS"] = True
    webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = True
    webview.settings["OPEN_DEVTOOLS_IN_DEBUG"] = False
    webview.settings["ALLOW_FILE_URLS"] = True

    from src.runtime_paths import get_app_root, get_default_data_dir

    icon_rel = os.path.join("static", "icon.ico") if sys.platform == "win32" else os.path.join("static", "icons", "icon-192.png")
    icon_path = os.path.join(get_app_root(), icon_rel)
    if not os.path.exists(icon_path):
        icon_path = os.path.join(get_app_root(), "icon.png")
    icon_to_use = icon_path if os.path.exists(icon_path) else None

    # Calculate proportional centered window dimensions based on Windows work area
    target_w = 1100
    target_h = 700
    target_x = None
    target_y = None

    if sys.platform == "win32":
        try:
            import ctypes
            from ctypes import wintypes
            rect = wintypes.RECT()
            SPI_GETWORKAREA = 48  # Excludes taskbars docked at bottom, top, left, or right
            if ctypes.windll.user32.SystemParametersInfoW(SPI_GETWORKAREA, 0, ctypes.byref(rect), 0):
                work_w = rect.right - rect.left
                work_h = rect.bottom - rect.top
                # Proportional geometry: ~84% work area width, ~86% work area height
                # Fits comfortably centered without being completely fullscreen
                calc_w = int(work_w * 0.84)
                calc_h = int(work_h * 0.86)
                target_w = max(min(calc_w, 1600), min(920, work_w))
                target_h = max(min(calc_h, 1000), min(600, work_h))
                if work_w > 120:
                    target_w = min(target_w, work_w - 48)
                if work_h > 120:
                    target_h = min(target_h, work_h - 48)
                target_x = rect.left + max(0, (work_w - target_w) // 2)
                target_y = rect.top + max(0, (work_h - target_h) // 2)
                _logger.info("Window initial geometry: %dx%d at (%d, %d)", target_w, target_h, target_x, target_y)
        except Exception as exc:
            _logger.warning("Workarea geometry calculation note: %s", exc)

    desktop_api = DesktopApi()
    log_hint = r"%TEMP%\ows_server.log" if sys.platform == "win32" else os.path.join(tempfile.gettempdir(), "ows_server.log")
    fallback_html = None
    if not server_ready:
        fallback_html = f"""<!doctype html><html><body style="background:#1a1c23;color:#e5e7eb;font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">
<div style="max-width:520px;text-align:center;padding:24px">
<h2 style="margin:0 0 8px">OWS server belum merespons</h2>
<p style="opacity:.8;line-height:1.5">Port {port} gagal merespons tepat waktu. Coba muat ulang atau periksa log server di {log_hint}.</p>
<button onclick="location.href='{url}'" style="margin-top:12px;padding:10px 18px;border:0;border-radius:8px;background:#e06c75;color:#fff;cursor:pointer;font-size:14px">Coba Lagi</button>
</div></body></html>"""
    is_win = sys.platform == "win32"
    want_fs = is_win or os.environ.get("OWS_FULLSCREEN", "").strip() == "1"
    window = webview.create_window(
        title=APP_TITLE,
        url=None if fallback_html else url,
        html=fallback_html,
        js_api=desktop_api,
        width=target_w,
        height=target_h,
        x=target_x,
        y=target_y,
        fullscreen=want_fs,
        maximized=is_win,
        min_size=(800, 500),
        resizable=not is_win,
        frameless=is_win,
        background_color=APP_BG,
        text_select=True,
        easy_drag=False,
    )
    desktop_api.set_window(window)

    def _on_closing():
        if not is_win or _is_exiting:
            return True
        # Close button minimizes to tray instead of killing the app
        window.hide()
        return False

    window.events.closing += _on_closing

    _ensure_start_menu_shortcut()

    def _on_gui_ready():
        if is_win:
            desktop_api.set_fullscreen(True)
            _apply_native_window_icon(window)
            # Clean retries to enforce fullscreen & taskbar icon across startup timing
            for delay in (0.3, 0.8, 1.5, 3.0):
                threading.Timer(delay, lambda: _apply_native_window_icon(window)).start()
            threading.Timer(0.4, lambda: desktop_api.set_fullscreen(True)).start()
            threading.Thread(target=_run_tray, args=(window, url), daemon=True).start()
        elif os.environ.get("OWS_ENABLE_TRAY", "").strip() == "1":
            threading.Thread(target=_run_tray, args=(window, url), daemon=True).start()

    profile_dir = os.path.join(get_default_data_dir(), "webview_profile")
    os.makedirs(profile_dir, exist_ok=True)

    try:
        webview.start(
            func=_on_gui_ready,
            debug=False,
            icon=icon_to_use,
            private_mode=False,
            storage_path=profile_dir,
        )
    except Exception as exc:
        _logger.error("pywebview error: %s", exc)
        webbrowser.open(url)
        sys.exit(1)
    finally:
        if _is_exiting and _we_started_server and _server_proc:
            try:
                _server_proc.terminate()
            except Exception:
                pass
        os._exit(0)

if __name__ == "__main__":
    main()
