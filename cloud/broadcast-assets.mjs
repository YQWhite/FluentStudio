const prefix = '/v1/client/broadcast-assets';
const hlaePath = `${prefix}/hlae`;
const sourcePath = `${hlaePath}/source`;
const licensePath = `${hlaePath}/license`;
const sourceUrl = 'https://github.com/advancedfx/advancedfx/archive/d732556bb62d8e6b594cec23dcb3f5ebe2f43fbe.zip';

export const broadcastAssets = [
  {
    route: `${prefix}/christmas-gift-2026`,
    directory: 'christmas-gift-2026',
    filename: 'padoru-gift.mp3',
    contentType: 'audio/mpeg',
    disposition: 'inline',
    size: 1414217,
    sha256: '9d4814659e42d2ac56740df1599d0c0f7eb47bcdb7b06a6f2dfcf073b5c210bc',
  },
  {
    route: `${prefix}/voice-runtime-v3`,
    directory: 'voice-runtime-v3',
    filename: 'fluent-voice-runtime-v3-win32-x64.zip',
    contentType: 'application/zip',
    size: 412489658,
    sha256: '12eeeb3fa2863c90c8b816ad858283aa404d48ee3e5ef8a3a3cb163ad48efcc1',
  },
  {
    route: `${prefix}/whisper-cpp-1.8.3-win32-x64`,
    directory: 'voice-recognition/whisper.cpp/1.8.3',
    filename: 'whisper-bin-x64.zip',
    contentType: 'application/zip',
    size: 3968674,
    sha256: 'd824b1e37599f882b396e73f1ee0bfd5d0529f700314c48311dcbd00b803321d',
  },
  {
    route: `${prefix}/whisper-small-q5-1`,
    directory: 'voice-recognition/models/whisper-small-q5_1',
    filename: 'ggml-small-q5_1.bin',
    contentType: 'application/octet-stream',
    size: 190085487,
    sha256: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb',
  },
  {
    route: `${prefix}/whisper-tiny-q5-1`,
    directory: 'voice-recognition/models/whisper-tiny-q5_1',
    filename: 'ggml-tiny-q5_1.bin',
    contentType: 'application/octet-stream',
    size: 32152673,
    sha256: '818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7',
  },
  {
    route: `${prefix}/voice-runtime-v2`,
    directory: 'voice-runtime-v2',
    filename: 'fluent-voice-runtime-v2-win32-x64.zip',
    contentType: 'application/zip',
    size: 412484582,
    sha256: '6eaddf85f301b3dd556b501f81de9d27fa11f728a065839e7dc18cb49e5ddee3',
  },
  {
    route: `${prefix}/voice-runtime-v1`,
    directory: 'voice-runtime-v1',
    filename: 'fluent-voice-runtime-v1-win32-x64.zip',
    contentType: 'application/zip',
    size: 412479130,
    sha256: '4d2a68bea11adbcc0ca5980dafc940e9f97d4d4e0aee92ff9a75fefed8b16b6f',
  },
  {
    route: `${prefix}/replay-stinger`,
    directory: 'replay-stinger',
    filename: 'fluent-replay-stinger.webm',
    contentType: 'video/webm',
    size: 878593,
    sha256: 'cb2b0cba5bcdf25bc378712481308c810c598c6140776e292a9f5b799b92aecf',
  },
  {
    route: hlaePath,
    directory: 'hlae/2.193.2',
    filename: 'hlae_2_193_2.zip',
    contentType: 'application/zip',
    size: 9137061,
    sha256: '44eec643c4abbe2965b17a0b5e0a9afce5cb77f437b1907a5dd359c021e0dd86',
  },
  {
    route: `${prefix}/cinematic-cfg`,
    directory: 'cinematic-cfg',
    filename: 'cinematic.cfg',
    contentType: 'text/plain',
    size: 470,
    sha256: '8a345265545d00747088163612f0c07dc2d2364f90ed4ba1c7cb9a1a6f0f16c4',
  },
  {
    route: licensePath,
    directory: 'hlae/2.193.2',
    filename: 'hlae_2_193_2_LICENSE.txt',
    contentType: 'text/plain',
    size: 1071,
    sha256: 'f6e4fe4d5f7cad8bd8210b0025019f8d799bcba988305987e0e60e81922e4f91',
  },
].map(({ directory, ...asset }) => ({
  ...asset,
  key: `dependencies/broadcast-assets/${directory}/${asset.sha256}/${asset.filename}`,
}));

// HEAD 使用清单中的文件元数据，GET 将客户端重定向至对象存储，HLAE 下载同时提供源码和许可链接。
export function broadcastAssetRoutes(app, storage) {
  for (const { route, key, filename, contentType, disposition, size } of broadcastAssets) {
    app.get(route, async (req, res) => {
      if (!storage.configured || !storage.presignedGet) return res.status(503).end();
      // Audio elements use no-cors media requests. Helmet's default same-origin CORP
      // otherwise blocks the redirect before Chromium can follow it to the signed S3 URL.
      if (disposition === 'inline') res.set('Cross-Origin-Resource-Policy', 'cross-origin');
      if (route === hlaePath) res.links({ license: licensePath, source: sourcePath });
      if (req.method === 'HEAD') {
        return res.set({
          'Content-Type': contentType,
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Content-Length': String(size),
        }).status(200).end();
      }
      const url = await storage.presignedGet(key, { filename, contentType, expiresIn: 300, ...(disposition && { disposition }) });
      res.redirect(302, url);
    });
  }
  app.get(sourcePath, (_req, res) => res.redirect(302, sourceUrl));
}
