import ts from "typescript";
import fs from "node:fs";
import path from "node:path";
const config = ts.readConfigFile("tsconfig.json", ts.sys.readFile).config;
const parsed = ts.parseJsonConfigFileContent(config, ts.sys, process.cwd());
const host = {
  getScriptFileNames: () => parsed.fileNames,
  getScriptVersion: () => "0",
  getScriptSnapshot: (file) => {
    try {
      return ts.ScriptSnapshot.fromString(fs.readFileSync(file, "utf8"));
    } catch {
      return undefined;
    }
  },
  getCurrentDirectory: () => process.cwd(),
  getCompilationSettings: () => parsed.options,
  getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
  fileExists: ts.sys.fileExists,
  readFile: ts.sys.readFile,
  readDirectory: ts.sys.readDirectory,
};
const service = ts.createLanguageService(host);
for (const file of parsed.fileNames.filter((f) =>
  /src[\\/].*\.tsx?$/.test(f),
)) {
  const edits = service.organizeImports(
    { type: "file", fileName: path.resolve(file) },
    {},
    {},
  );
  for (const edit of edits) {
    let text = fs.readFileSync(edit.fileName, "utf8");
    for (const c of edit.textChanges.sort(
      (a, b) => b.span.start - a.span.start,
    ))
      text =
        text.slice(0, c.span.start) +
        c.newText +
        text.slice(c.span.start + c.span.length);
    fs.writeFileSync(edit.fileName, text);
  }
}
service.dispose();
