import test from "node:test";
import assert from "node:assert/strict";
import { decodeFontUpload } from "../server/font-upload.mjs";

test("font uploads receive content-derived paths without trusting a supplied filename", () => {
  for (const [magic, ext] of [["wOF2", "woff2"], ["wOFF", "woff"], ["OTTO", "otf"], ["\x00\x01\x00\x00", "ttf"]]) {
    const bytes = Buffer.alloc(64); bytes.write(magic, 0, "latin1");
    const font = decodeFontUpload(`data:application/octet-stream;base64,${bytes.toString("base64")}`);
    assert.match(font.name, new RegExp(`^[a-f0-9]{24}\\.${ext}$`));
    assert.deepEqual(font.bytes, bytes);
  }
});
test("font upload rejects disguised HTML, invalid headers and oversized files", () => {
  assert.throws(() => decodeFontUpload("data:text/html;base64,PHNjcmlwdD4="));
  assert.throws(() => decodeFontUpload(`data:font/woff2;base64,${Buffer.alloc(64, 65).toString("base64")}`));
  const bytes = Buffer.alloc(1024 * 1024 + 1); bytes.write("wOF2");
  assert.throws(() => decodeFontUpload(`data:font/woff2;base64,${bytes.toString("base64")}`));
});
