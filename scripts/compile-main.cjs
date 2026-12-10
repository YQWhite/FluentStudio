// Run this helper with the development Electron binary, never ELECTRON_RUN_AS_NODE.
// Electron >=42 has a different V8 snapshot in its browser process.
const { app } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const bytenode = require("bytenode");

app.disableHardwareAcceleration();
app.whenReady().then(async function () {
  const [input, output] = process.argv.slice(2);
  try {
    if (!input || !output) throw new Error("Expected input and output filename");
    await bytenode.compileFile({
      filename: path.resolve(input),
      output: path.resolve(output),
      compileAsModule: true,
    });
    const bytes = fs.statSync(output).size;
    if (bytes < 1000) throw new Error("Bytecode output is unexpectedly small");
    process.stdout.write(JSON.stringify({
      ok: true,
      bytes,
      electron: process.versions.electron,
      v8: process.versions.v8,
      architecture: process.arch,
    }) + "\n");
    app.exit(0);
  } catch (error) {
    process.stderr.write(String(error.stack || error) + "\n");
    app.exit(1);
  }
});
