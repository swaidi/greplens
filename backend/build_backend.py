"""Freeze the Python back end into a program folder that the Tauri shell bundles and starts.

Run from the backend folder after building the interface (frontend: npm run build):
    python build_backend.py
Output: ../src-tauri/resources/backend/ (greplens-backend[.exe] and its _internal folder)

The back end is built as a folder (PyInstaller --onedir), not one self-extracting file: a one-file build
unpacks itself into a temporary folder at every start, which is slower and is a pattern security tools
often flag. UPX compression is never used, and on Windows the program carries its name, publisher and version.
"""
import json
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
TAURI = HERE.parent / "src-tauri"
OUT = TAURI / "resources" / "backend"


def app_version() -> str:
    return json.loads((TAURI / "tauri.conf.json").read_text(encoding="utf-8"))["version"]


def version_file(version: str) -> Path:
    """Windows file details (Properties > Details): product, description, publisher, version."""
    nums = tuple((int(p) if p.isdigit() else 0) for p in (version.split(".") + ["0", "0", "0"])[:4])
    strings = {
        "CompanyName": "A.T.Grep", "FileDescription": "GrepLens back end (local document review service)",
        "FileVersion": version, "InternalName": "greplens-backend", "LegalCopyright": "AGPL-3.0",
        "OriginalFilename": "greplens-backend.exe", "ProductName": "GrepLens", "ProductVersion": version,
    }
    table = ", ".join(f"StringStruct({k!r}, {v!r})" for k, v in strings.items())
    text = (f"VSVersionInfo(ffi=FixedFileInfo(filevers={nums}, prodvers={nums}, mask=0x3f, flags=0x0, OS=0x40004, "
            f"fileType=0x1, subtype=0x0, date=(0, 0)), kids=[StringFileInfo([StringTable('040904B0', [{table}])]), "
            f"VarFileInfo([VarStruct('Translation', [1033, 1200])])])\n")
    path = HERE / "build" / "version_info.txt"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def main() -> None:
    if not (HERE / "greplens" / "static" / "index.html").exists():
        sys.exit("Build the interface first: cd ../frontend && npm ci && npm run build")
    sep = ";" if sys.platform == "win32" else ":"
    import docx
    # python-docx opens templates via docx/parts/../templates; the folder must exist in the bundle
    docx_parts = Path(docx.__file__).parent / "parts" / "__init__.py"
    args = [
        sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean", "--onedir", "--noupx", "--name", "greplens-backend",
        "--add-data", f"greplens/static{sep}greplens/static",
        "--add-data", f"greplens/profiles/builtin.json{sep}greplens/profiles",
        "--add-data", f"greplens/profiles/checklists.json{sep}greplens/profiles",
        "--collect-all", "chromadb", "--collect-all", "llama_index.core", "--collect-all", "llama_index.vector_stores.chroma",
        "--collect-all", "langgraph", "--collect-submodules", "uvicorn", "--collect-data", "docx", "--add-data", f"{docx_parts}{sep}docx/parts", "--collect-data", "pptx",
        "--copy-metadata", "chromadb", "--copy-metadata", "llama-index-core", "--copy-metadata", "opentelemetry-sdk",
        "--hidden-import", "tiktoken_ext.openai_public", "--hidden-import", "tiktoken_ext", "--collect-data", "tiktoken",
        "--hidden-import", "pymupdf", "--hidden-import", "openpyxl",
        "--hidden-import", "docx", "--collect-submodules", "docx",  # loaded on first use (greplens.lazy)
        # Only the three giants are excluded. GrepLens never imports them, and each would add hundreds of MB.
        # Smaller libraries are left in the bundle: trimming them saved little and risked a startup failure on
        # Windows, where a library can be pulled in on a path that does not run on Linux.
        "--exclude-module", "torch", "--exclude-module", "tensorflow", "--exclude-module", "matplotlib",
    ]
    if sys.platform == "win32":
        args += ["--noconsole", "--collect-all", "winrt"]  # Windows handwriting recognizer bindings
        args += ["--version-file", str(version_file(app_version())), "--icon", str(TAURI / "icons" / "icon.ico")]
    args.append("run_backend.py")
    subprocess.check_call(args, cwd=HERE)
    # replace the previous build, keeping the placeholder that keeps the folder in git
    if OUT.exists():
        for item in OUT.iterdir():
            if item.name != ".gitkeep":
                shutil.rmtree(item) if item.is_dir() else item.unlink()
    shutil.copytree(HERE / "dist" / "greplens-backend", OUT, dirs_exist_ok=True)
    exe = ".exe" if sys.platform == "win32" else ""
    print(f"Back end ready: {OUT / ('greplens-backend' + exe)}")

if __name__ == "__main__":
    main()
