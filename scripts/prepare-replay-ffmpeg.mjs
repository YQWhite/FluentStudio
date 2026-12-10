import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { copyFile, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const scripts = path.dirname(fileURLToPath(import.meta.url));
const release = "autobuild-2026-11-30-12-45";
const cache = path.join(scripts, "..", ".local", "replay-ffmpeg", release);
const buildName = "ffmpeg-n8.1.3-1018-g945159fc5b-win64-lgpl-shared-8.1";
const repository = "https://github.com/FFmpeg-Builds/FFmpeg-Builds";
const ffmpegCommit = "945159fc5ba05803b630b64bfe62ace6d50b85ad";
const recipeCommit = "c749f2e6531ef8ff4b83c5babe7af739d5243aa6";
const binary = {
  name: buildName + ".zip",
  url: repository + "/releases/download/" + release + "/" + buildName + ".zip",
  // GitHub release asset 812654102, also listed in the release's checksums.sha256.
  sha256: "ee25bbe9f737686b2184ff119cada3f3db3371e73d9a5839c63feaee84537d4e",
};
const ffmpegSource = {
  name: "FFmpeg-" + ffmpegCommit + ".tar.gz",
  url: "https://codeload.github.com/FFmpeg/FFmpeg/tar.gz/" + ffmpegCommit,
  sha256: "5c7e577c1b820fb0f7f22354878e540cd08a025125b893e55bfc8d4dc200647a",
};
const buildRecipe = {
  name: "FFmpeg-Builds-" + recipeCommit + ".tar.gz",
  url: "https://codeload.github.com/FFmpeg-Builds/FFmpeg-Builds/tar.gz/" + recipeCommit,
  sha256: "ab069bc6e1e6929c1693620ce5c1d183994b3695ddfecb2709af214833486f17",
};
const runtimeFiles = [
  "ffmpeg.exe", "ffprobe.exe",
  "avcodec-62.dll", "avdevice-62.dll", "avfilter-11.dll", "avformat-62.dll",
  "avutil-60.dll", "swresample-6.dll", "swscale-9.dll",
];

async function sha256(filename) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest("hex");
}

async function verify(filename, asset) {
  if (await sha256(filename) !== asset.sha256) {
    throw new Error("Replay FFmpeg SHA-256 mismatch for " + filename + " (expected " + asset.sha256 + ")");
  }
}

// 缓存命中时照常复验，摘要不匹配则终止。新下载先写入临时目录，校验完成后才移入缓存。
async function prepareArchive(asset, downloadDirectory) {
  const filename = path.join(cache, asset.name);
  try {
    await verify(filename, asset);
    return filename;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const download = path.join(downloadDirectory, asset.name);
  try {
    console.log("Downloading replay FFmpeg asset: " + asset.name);
    const response = await fetch(asset.url, { signal: AbortSignal.timeout(15 * 60 * 1000) });
    if (!response.ok || !response.body) throw new Error("HTTP " + response.status);
    await pipeline(response.body, createWriteStream(download, { flags: "wx" }));
    await verify(download, asset);
    await rename(download, filename);
  } catch (cause) {
    throw new Error("Could not cache " + asset.url + ". You can preseed the verified archive at " + filename, { cause });
  }
  return filename;
}

// 只解压清单指定的 Windows x64 运行文件和许可证，另附对应源码及构建配方。
export async function prepareReplayFfmpeg(destination = path.join(cache, "runtime")) {
  if (process.platform !== "win32" || process.arch !== "x64") {
    throw new Error("Replay FFmpeg preparation requires Windows x64");
  }
  await mkdir(cache, { recursive: true });
  const temporary = await mkdtemp(path.join(cache, "prepare-"));
  try {
    const archive = await prepareArchive(binary, temporary);
    const source = await prepareArchive(ffmpegSource, temporary);
    const recipe = await prepareArchive(buildRecipe, temporary);
    const tar = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
    const extract = (file, strip, members) => run(tar, [
      "-xf", file, "-C", temporary, "--strip-components", String(strip), ...members,
    ], { windowsHide: true });
    await extract(archive, 2, runtimeFiles.map(name => buildName + "/bin/" + name));
    await extract(archive, 1, [buildName + "/LICENSE.txt"]);
    await extract(source, 1, ["COPYING.LGPLv3", "COPYING.GPLv3"].map(name => "FFmpeg-" + ffmpegCommit + "/" + name));

    const sourceDirectory = path.join(destination, "ffmpeg-source");
    await mkdir(sourceDirectory, { recursive: true });
    for (const name of [...runtimeFiles, "COPYING.LGPLv3", "COPYING.GPLv3"]) {
      await copyFile(path.join(temporary, name), path.join(destination, name));
    }
    await copyFile(path.join(temporary, "LICENSE.txt"), path.join(destination, "FFmpeg-LICENSE.txt"));
    for (const name of ["NOTICE", "CODEC-LICENSES"]) {
      await copyFile(path.join(scripts, "replay-ffmpeg-" + name + ".txt"), path.join(destination, "FFmpeg-" + name + ".txt"));
    }
    await copyFile(source, path.join(sourceDirectory, ffmpegSource.name));
    await copyFile(recipe, path.join(sourceDirectory, buildRecipe.name));
    return destination;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(await prepareReplayFfmpeg());
}
