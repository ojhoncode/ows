import os

APP_PORT = int(os.getenv("APP_PORT", "7000"))
APP_HOST = os.getenv("APP_HOST", "127.0.0.1")

# --- Sumber katalog & streaming anime (Tatap Engine) ---
HI_BASE = os.getenv("HI_BASE", "https://hianime.at")
OTAKU_BASE = os.getenv("OTAKU_BASE", "https://ww2.otakudesu.biz")
HI_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
XOR_KEY = b"otaku-embed-v1"

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
# Simpan database dan cache di direktori data aplikasi Odysseus
DATA_DIR = os.getenv("DATA_DIR", os.path.abspath(os.path.join(BASE_DIR, "..", "..", "data")))
DATABASE_PATH = os.getenv("TATAP_DATABASE_PATH", os.path.join(DATA_DIR, "anime.db"))
CACHE_DIR = os.getenv("TATAP_CACHE_DIR", os.path.join(DATA_DIR, "cache", "anime"))

try:
    if os.path.dirname(DATABASE_PATH):
        os.makedirs(os.path.dirname(DATABASE_PATH), exist_ok=True)
    if CACHE_DIR:
        os.makedirs(CACHE_DIR, exist_ok=True)
except Exception:
    pass
