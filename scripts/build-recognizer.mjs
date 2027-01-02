import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
export function windowsBuildEnvironment() {
  const env = { ...process.env };
  if (!env.VCToolsInstallDir || env.VSCMD_ARG_TGT_ARCH !== 'x64') {
    const vswhere = path.join(env['ProgramFiles(x86)'], 'Microsoft Visual Studio/Installer/vswhere.exe');
    const vcvars = execFileSync(vswhere, ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
      '-find', 'VC/Auxiliary/Build/vcvars64.bat'], { encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/)[0];
    if (!vcvars) throw new Error('Install Visual Studio C++ x64 build tools.');
    const vars = execFileSync('cmd.exe', ['/d', '/u', '/c', 'call "' + vcvars + '" >nul && set'],
      { encoding: 'utf16le', windowsHide: true, windowsVerbatimArguments: true });
    for (const line of vars.split(/\r?\n/)) {
      const idx = line.indexOf('=');
      if (idx > 0) {
        const key = line.slice(0, idx);
        if (key.toLowerCase() === 'path') delete env.Path;
        env[key] = line.slice(idx + 1);
      }
    }
  }
  return env;
}

export function buildRecognizer() {
  const output = path.join(root, 'build-open-source', 'voice-recognizer');
  fs.mkdirSync(output, { recursive: true });
  const binary = path.join(output, 'Fluent.Recognizer.exe');
  const env = windowsBuildEnvironment();
  execFileSync('cl.exe', ['/nologo', '/utf-8', '/std:c++17', '/MT', '/O2', '/EHsc', '/W3',
    '/I' + path.join(root, 'vendor/whisper.cpp/1.8.3'), path.join(root, 'native/VoiceRecognizer/main.cpp'),
    '/Fe:' + binary], { env, cwd: output, windowsHide: true, stdio: 'inherit' });
  return output;
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) buildRecognizer();
