"""Build the optional Windows voice runtime without machine-specific paths."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import zipfile

root = Path(__file__).resolve().parents[2]
parser = argparse.ArgumentParser()
parser.add_argument("--assets", required=True)
opts = parser.parse_args()
assets = Path(opts.assets).resolve()
work = root / ".local" / "voice-runtime-build-v3"
work.mkdir(parents=True, exist_ok=True)
wheel = root / "vendor/oopz-sdk/oopz_sdk-0.17.1+fluent.1-py3-none-any.whl"
assert hashlib.sha256(wheel.read_bytes()).hexdigest() == "3bd25070a04675649ae754521b07c0658b285dc0f0d5e7a1d1971cab6723558a"
sdk = work / "sdk"
with zipfile.ZipFile(wheel) as archive:
    archive.extractall(sdk)
agora = assets / "AgoraRTC_N.js"
assert hashlib.sha256(agora.read_bytes()).hexdigest() == "31eef1a11301aea58e4df3e584ff16b285f3dc2585c21fca75b75d6583ca0f0b"
browser = next((assets / "browsers").glob("chromium-*/chrome-win64"))
subprocess.run([sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean", "--onedir", "--console",
    "--name", "Fluent.VoiceWorker", "--paths", str(sdk), "--collect-all", "oopz_sdk",
    "--collect-all", "webrtcvad", "--collect-all", "numpy", "--hidden-import", "_cffi_backend", "--collect-data", "playwright", "--collect-submodules", "playwright",
    "--distpath", str(work / "dist"), "--workpath", str(work / "pyinstaller"),
    "--specpath", str(work), str(root / "native/VoiceWorker/worker.py")], check=True)
runtime = work / "dist/Fluent.VoiceWorker"
shutil.copytree(browser, runtime / "chromium", dirs_exist_ok=True)
shutil.copyfile(agora, runtime / "AgoraRTC_N.js")
shutil.copyfile(root / "vendor/oopz-sdk/LICENSE", runtime / "Oopz-SDK-LICENSE.txt")
files = []
for file in sorted(runtime.rglob("*")):
    if file.is_file() and file.name != "runtime-manifest.json":
        files.append({"path": file.relative_to(runtime).as_posix(), "size": file.stat().st_size,
                      "sha256": hashlib.sha256(file.read_bytes()).hexdigest()})
(runtime / "runtime-manifest.json").write_text(json.dumps({"version": 3, "files": files}), encoding="utf-8")
dest = work / "fluent-voice-runtime-v3-win32-x64.zip"
with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
    for file in sorted(runtime.rglob("*")):
        if file.is_file():
            archive.write(file, file.relative_to(runtime).as_posix())
metadata = {"version": 3, "filename": dest.name, "size": dest.stat().st_size,
            "sha256": hashlib.sha256(dest.read_bytes()).hexdigest(),
            "entry": "Fluent.VoiceWorker.exe", "files": len(files)}
(work / "artifact.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
print(json.dumps(metadata))
