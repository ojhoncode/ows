# OWS

A self-hosted workspace and AI productivity system for **Windows** and **Linux**. All data, chats, files, and databases stay locally on your machine.

---

## Installation

Download the latest installer from **[GitHub Releases](https://github.com/ojhoncode/ows/releases/latest)**.

### Windows
1. Download and run **`OWS-Installer-V*.exe`**.
2. Launch **OWS** from the Desktop shortcut or open `http://localhost:7000`.

### Linux (Ubuntu / Debian)
1. Download **`ows_*_all.deb`** (`amd64` / `arm64`).
2. Install it:
   ```bash
   sudo apt update && sudo apt install -y ./ows_*_all.deb
   ```
3. Open `http://127.0.0.1:7000` (or launch **OWS** from your app menu).

---

## Updating

- **Windows:** Go to **Settings → Update** inside the app (or download the latest `.exe` from Releases).
- **Linux:** Run `sudo ows --update` (preserves data, `/etc/ows/ows.env`, `venv`, and `bin`).

---

## Features

- **AI Chat** — Local models (Ollama, LM Studio), Antigravity CLI, and cloud providers (Gemini, OpenAI, Claude, Groq, DeepSeek).
- **Cinema** — Movie & series streaming with genre filters and subtitles.
- **Music** — YouTube audio streaming, synced lyrics, and genre auto-radio.
- **Hotdrop** — Fast local Wi-Fi file and clipboard sharing across devices.
- **Productivity** — Document Studio, Calendar, Notes, Email, Telegram Hub (Drive & Chat), Gallery Editor, Deep Research, Career-Ops, Anyget Downloader, and customizable Home Widgets.

---

## License

Distributed under the [LICENSE](LICENSE).
