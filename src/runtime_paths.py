"""Helpers for resolving runtime paths in source and frozen builds."""

import os
import sys


def get_app_root() -> str:
    """Return the app root directory.

    In normal source runs, this is the repository root. In a frozen Windows
    build, it is the bundle content root (PyInstaller's internal directory)
    so bundled runtime folders like `static/`, `scripts/`, and `data/` stay
    together with the executable payload.
    """
    if getattr(sys, "frozen", False):
        return getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(sys.executable)))
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def get_default_data_dir() -> str:
    """Return the default path to the data directory.

    In normal writable source runs, this is a 'data' subdirectory under the
    app root. In frozen builds or read-only system installs (e.g. /opt/ows
    installed from a .deb package), it falls back to a writable persistent user
    directory so SQLite databases and runtime files never hit PermissionError.
    """
    if getattr(sys, "frozen", False):
        return os.path.join(os.path.expanduser("~"), ".odysseus", "data")
    app_root = get_app_root()
    if os.name != "nt" and not os.access(app_root, os.W_OK):
        xdg_data = os.environ.get("XDG_DATA_HOME", "").strip()
        if xdg_data:
            return os.path.join(xdg_data, "ows", "data")
        return os.path.join(os.path.expanduser("~"), ".local", "share", "ows", "data")
    return os.path.join(app_root, "data")