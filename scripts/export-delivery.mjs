// Export the two independently installable server programs, never secrets/data.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const delivery = path.resolve(root, '..');
const cloud = path.join(root, 'cloud');
const pkg = JSON.parse(fs.readFileSync(path.join(cloud, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(cloud, 'package-lock.json'), 'utf8'));
const shared = ['config.mjs', 'crypto.mjs', 'db.mjs', 'entitlements.mjs', 'auth.mjs', 'http.mjs', 'mail.mjs', 'ui-bundle.mjs', 'client-content.mjs', 'client-gifts.mjs', 'release-storage.mjs', 'promo-media.mjs', 'sync.mjs', 'sync-storage.mjs', 'site.mjs', 'signin.mjs', 'email-template.mjs', 'cli.mjs', '.env.example'];
for (const item of [
  { folder: '后端API', name: 'fluentstudio-api', entry: 'api.mjs', files: ['api.mjs', 'workspaces.mjs', 'replay-network.mjs'], service: 'fluentstudio-api.service', proxy: 'nginx-api.conf' },
  { folder: '管理员后台', name: 'fluentstudio-admin', entry: 'admin.mjs', files: ['admin.mjs', 'admin-auth.mjs'], service: 'fluentstudio-admin.service', proxy: 'nginx-admin.conf' },
]) {
  const target = path.join(delivery, item.folder);
  fs.mkdirSync(target, { recursive: true });
  for (const file of [...shared, ...item.files]) fs.copyFileSync(path.join(cloud, file), path.join(target, file));
  if (item.entry === 'admin.mjs') fs.cpSync(path.join(cloud, 'admin-ui'), path.join(target, 'admin-ui'), { recursive: true });
  const config = { ...pkg, name: item.name, scripts: { start: `node ${item.entry}`, init: 'node cli.mjs init', 'smtp-check': 'node cli.mjs smtp-check', ...(item.entry === 'api.mjs' ? { publish: 'node cli.mjs publish' } : { 'setup-token': 'node cli.mjs setup-token' }) } };
  fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify(config, null, 2) + '\n');
  const frozen = structuredClone(lock); frozen.name = item.name; frozen.packages[''].name = item.name;
  fs.writeFileSync(path.join(target, 'package-lock.json'), JSON.stringify(frozen, null, 2) + '\n');
  fs.copyFileSync(path.join(cloud, 'README.md'), path.join(target, '服务说明.md'));
  fs.copyFileSync(path.join(root, 'deploy', item.service), path.join(target, item.service));
  fs.copyFileSync(path.join(root, 'deploy', item.proxy), path.join(target, item.proxy));
  fs.writeFileSync(path.join(target, '.gitignore'), 'node_modules/\n.data/\n.env\n*.log\n');
  console.log(`Exported ${item.folder} (${item.entry})`);
}
const ops = path.join(delivery, '部署资料'); fs.mkdirSync(ops, { recursive: true });
for (const file of ['nginx-api.conf', 'nginx-admin.conf', 'fluentstudio-api.service', 'fluentstudio-admin.service']) fs.copyFileSync(path.join(root, 'deploy', file), path.join(ops, file));
fs.copyFileSync(path.join(root, '.local', 'cloud-public-key.pem'), path.join(ops, '界面签名公钥.pem'));
const website = path.join(delivery, '宣传网站');
fs.mkdirSync(website, { recursive: true });
for (const file of shared.filter(file=>file!=='.env.example')) fs.copyFileSync(path.join(cloud,file), path.join(website,file));
fs.cpSync(path.join(root,'site/public'),path.join(website,'public'),{recursive:true});
fs.copyFileSync(path.join(root,'site/README.md'),path.join(website,'部署说明.md'));
fs.copyFileSync(path.join(root,'deploy/nginx-site.conf'),path.join(website,'nginx-site.conf'));
fs.copyFileSync(path.join(root,'deploy/nginx-site.conf'),path.join(ops,'nginx-site.conf'));
fs.copyFileSync(path.join(cloud,'deploy/fluent-site.service'),path.join(website,'fluentstudio-site.service'));
const websitePackage = {...pkg,name:'fluentstudio-website',scripts:{start:'node site.mjs'}};
fs.writeFileSync(path.join(website,'package.json'),JSON.stringify(websitePackage,null,2)+'\n');
const websiteLock=structuredClone(lock);websiteLock.name=websitePackage.name;websiteLock.packages[''].name=websitePackage.name;
fs.writeFileSync(path.join(website,'package-lock.json'),JSON.stringify(websiteLock,null,2)+'\n');
console.log('Exported website account service, static files and proxy template.');
console.log('Exported proxy/service templates and PUBLIC signing key; no passwords, database or private keys copied.');
