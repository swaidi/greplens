# GrepLens

Offline document review, Q&A and annotation with local AI models. Arabic and English.

GrepLens reads PDF, Word, Excel, PowerPoint and text files; answers questions with exact citations;
reviews them with skills (General, Student Researcher, Legal, Engineering, Technical, or your own);
and lets you highlight, underline and add margin notes. By default everything runs on your own computer
and no document leaves it; you can choose an online AI (such as Claude, ChatGPT or Gemini) with your own key instead.

## Features

- **Import:** PDF, DOCX, XLSX, PPTX, TXT/MD/CSV, up to about 1,000 pages. Scanned PDF pages are read by the
  built-in GrepAll OCR (English and Arabic) only when a page has no text layer.
- **Exact locations:** volume, article, clause, paragraph and page for every citation and finding
  (Word files show an approximate page, because Word has no fixed pages).
- **Ask:** Skill mode (document facts plus separately labelled general knowledge) or Doc Only mode
  (strictly from the document, or "Not found in the document"). Follow-up questions keep context.
- **Review (LangGraph):** open-ended with up to three skills, a fixed checklist, or a specific
  instruction. Each finding is verified against the real text before it is shown; rule checks flag
  placeholders left blank, cross-references to missing clauses, and amounts stated more than once.
  Reviews run in the background and can be paused and resumed. More modes: **one check at a time**
  (each checklist item is searched across the whole document), and **compare with a reference** (another
  document in the workspace, section by section, plus articles missing from the draft). Ready checklists:
  Works Contract Review and Research Paper Check. Word files also get **formatting checks**: typed numbers
  instead of automatic numbering, empty lines used for spacing, uneven indentation, tables past the margin.
- **Create (across documents):** summary and briefing, study guide with FAQ and glossary, flashcards and quiz,
  comparison table, timeline, mind map, literature review draft, and slide outline. Every point links back
  to its source; each output exports to Word.
- **Workspace instructions:** attach rules or reference files (.txt, .md, .docx, .pdf); Ask, Review and Create
  follow them. With the local AI only the most relevant parts are used; a cloud AI receives the whole file.
- **Online AI (optional):** Claude, ChatGPT, Gemini, OpenRouter, DeepSeek, Groq, Grok or Mistral, with your own key, or a
  custom address: another service, or your own AI server (`https`, or `http` inside your own network).
  Several can be connected; you choose the one in use, and it never changes by itself. On Windows, keys are kept in Credential Manager; on Linux, in
  the system keyring, or, without one, in a file that only your account can open (not encrypted; GrepLens says so). Keys are never put in packages. Search always stays local, and a
  workspace marked "Keep on this computer" never goes online.
- **Mark up:** highlight or underline in five colors, margin notes with categories (Risk, Query,
  Clarification, Action, Info), Open/Resolved status and tags. Notes carry over to a revised version.
- **Translate:** select a word or phrase, then right-click or use the toolbar. Arabic ↔ English with the
  surrounding clause as context, plus a fixed-term glossary.
- **Export and share:** Word (.docx) with comments; Workspace packages (.greplens) that colleagues import
  and merge, with each note keeping its author.
- **Setup wizard:** device summary (processor, RAM, GPU, drives), model recommendations, reuse of models
  already installed by Ollama or LM Studio, choice of drive, resumable verified downloads.
- **Interface:** English by default, Arabic with full right-to-left layout. Daily update check.

## Architecture

Names used in the code are in `GLOSSARY.md`; the reasons behind lasting decisions are in `docs/adr`.

| Part | Technology |
|---|---|
| Desktop shell | Tauri 2 (`src-tauri`), starts the back end from its bundled folder (`resources/backend`) |
| Interface | React + TypeScript + Vite, pdf.js viewer (`frontend`) |
| Back end | Python FastAPI on 127.0.0.1:8710 (`backend/greplens`) |
| Retrieval | LlamaIndex nodes with location metadata, stored in Chroma |
| Review workflow | LangGraph (`backend/greplens/review`) |
| AI engine | llama.cpp `llama-server` (bundled), or an existing Ollama installation |
| Models | Qwen3 8B (Q&A, translation), Qwen3 14B (review), BGE-M3 (search); list in `models.json` |
| Online AI (optional) | Eight providers and a custom address, with the user's own key (`providers.py`, `address.py`, `online.py`) |
| OCR | GrepAll engine (PyMuPDF + Tesseract language data) |
| Storage | SQLite and Chroma in the user data folder; models in a folder the user chooses |

Data folder: `%LOCALAPPDATA%\GrepLens` on Windows, `~/.local/share/greplens` on Linux.
Install folder (from 0.2.0): on Windows the installer asks "only for me" (`%LOCALAPPDATA%\GrepLens`, no administrator
rights needed) or "for all users" (`Program Files\GrepLens`, administrator rights needed); `/usr/lib/GrepLens` for the .deb.

Behavior that security tools can check: the back end is a normal program folder (PyInstaller `--onedir`,
no UPX, file details on Windows) that listens on 127.0.0.1 only; updates are saved to Downloads and run
visibly by the user; no PowerShell or hidden script is started; the pen log (Settings > Pen test) is off by
default and holds numbers only.

## Build the Windows installer

The simplest route is GitHub Actions: push a tag such as `v0.1.0`, or run the
**Build Windows installer** workflow by hand. It tests the back end, bundles llama.cpp and the OCR
language data, and produces `GrepLens_<version>_x64-setup.exe` (a draft release for tags).

## Run in development

Requirements: Python 3.12, Node 22, and for the desktop shell Rust (stable) with the Tauri prerequisites.

```bash
# 1. Interface
cd frontend
npm ci
npm run build            # outputs to backend/greplens/static

# 2. Back end (opens the interface in your browser)
cd ../backend
python -m venv .venv
.venv\Scripts\activate   # Linux: source .venv/bin/activate
pip install -r requirements.txt
python -m greplens --browser
```

Without models, set `GREPLENS_FAKE_AI=1` to use a deterministic stand-in AI for interface work.
For real answers, put `llama-server` on the PATH (or in `src-tauri/resources/engine`) and run the setup wizard.

Checks (GitHub runs the same ones on every pull request, see `.github/workflows/checks.yml`):

- Back end: `cd backend && pip install -r requirements.txt -r requirements-dev.txt && ruff check . && python -m pytest -q tests`
- Interface: `cd frontend && npm ci && npm run lint && npm run build` (the build includes the type check)

Python packages: `backend/requirements.txt` pins every version (Windows and Linux) so builds are repeatable.
Edit `backend/requirements.in`, then regenerate the pins:
`uv pip compile --universal --python-version 3.12 requirements.in -o requirements.txt` (in `backend`).

Desktop shell: `cd backend && pip install pyinstaller && python build_backend.py` (writes `src-tauri/resources/backend`), then
`cd ../src-tauri && npx @tauri-apps/cli@2 build`.

## License

AGPL-3.0. OCR code ported from GrepAll by the same author. Third-party components keep their own
licenses: llama.cpp (MIT), Qwen3 models (Apache-2.0), BGE-M3 (MIT), Tesseract data (Apache-2.0),
pdf.js (Apache-2.0), PyMuPDF (AGPL-3.0), LlamaIndex (MIT), LangGraph (MIT), Chroma (Apache-2.0).
