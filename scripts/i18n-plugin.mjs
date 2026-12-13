import fs from 'node:fs';
import path from 'node:path';
import { projectRoot, transformUiSource } from './i18n-source.mjs';
import { readCatalogs, extractCatalog } from './i18n.mjs';
export function fluentI18n({ getCatalogs = readCatalogs } = {}) {
  const virtual = '\0fluent-locales';
  const version = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')).version;
  return {
    name: 'fluent-i18n', enforce: 'pre',
    buildStart() { extractCatalog({ check: true }); },
    resolveId(id) { if (id === 'virtual:fluent-locales') return virtual; },
    load(id) { if (id === virtual) return 'export const version = ' + JSON.stringify(version) + '; export default ' + JSON.stringify(getCatalogs()) + ';'; },
    transform(code, id) {
      const filename = id.split('?')[0].replaceAll('\\', '/');
      if (!filename.startsWith(projectRoot.replaceAll('\\', '/') + '/') || !/\.[cm]?[jt]sx?$/.test(filename)) return;
      const transformed = transformUiSource(code, filename);
      if (transformed) return { code: transformed, map: null };
    },
    handleHotUpdate(context) {
      if (context.file.replaceAll('\\', '/').startsWith(projectRoot.replaceAll('\\', '/') + '/public/locales/')) {
        const module = context.server.moduleGraph.getModuleById(virtual); if (module) context.server.moduleGraph.invalidateModule(module);
        context.server.ws.send({ type: 'full-reload' }); return [];
      }
    },
    generateBundle() {
      // The LAN console has no publicDir, so explicitly include the same language files.
      for (const [locale, catalog] of Object.entries(getCatalogs())) this.emitFile({ type: 'asset', fileName: `locales/${locale}.json`, source: JSON.stringify(catalog, null, 2) + '\n' });
    },
  };
}
export function nativeI18nPlugin() {
  return { name: 'fluent-native-i18n', setup(build) {
    build.onResolve({ filter: /^virtual:fluent-locales$/ }, () => ({ path: 'catalogs', namespace: 'fluent-locales' }));
    build.onLoad({ filter: /.*/, namespace: 'fluent-locales' }, () => ({ contents: 'module.exports = ' + JSON.stringify(readCatalogs()), loader: 'js' }));
    build.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, async args => {
      if (!args.path.startsWith(projectRoot + path.sep)) return;
      const contents = transformUiSource(await fs.promises.readFile(args.path, 'utf8'), args.path, { native: true });
      if (contents) return { contents, loader: /\.tsx?$/.test(args.path) ? 'ts' : 'js', resolveDir: path.dirname(args.path) };
    });
  } };
}
