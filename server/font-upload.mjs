import crypto from "node:crypto";

export function decodeFontUpload(dataUrl) {
  if (typeof dataUrl !== "string") throw new Error("请选择字体文件");
  const match = /^data:(?:font\/(?:ttf|otf|woff2?)|application\/(?:octet-stream|x-font-ttf|x-font-otf|font-woff|vnd.ms-opentype));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match) throw new Error("仅支持 TTF、OTF、WOFF、WOFF2 字体");
  const bytes = Buffer.from(match[1], "base64");
  if (bytes.length < 32 || bytes.length > 1024 * 1024) throw new Error("字体文件应小于 1 MB");
  const signature = bytes.toString("ascii", 0, 4);
  const extension = signature === "wOF2" ? "woff2" : signature === "wOFF" ? "woff" : signature === "OTTO" ? "otf" : bytes.readUInt32BE(0) === 0x10000 ? "ttf" : null;
  if (!extension) throw new Error("字体文件内容无效");
  const hash = crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 24);
  return { bytes, name: `${hash}.${extension}`, family: `FluentCustom_${hash}` };
}
