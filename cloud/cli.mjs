import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.mjs';
import { openDb, tx, audit } from './db.mjs';
import { publishUi } from './ui-bundle.mjs';
import { createMailer } from './mail.mjs';
import { initClientContent, publishRelease } from './client-content.mjs';
import { releaseStorage } from './release-storage.mjs';
import { publishPromoVideo } from './promo-media.mjs';
const command = process.argv[2] || 'help';
const cfg = config();
const db = openDb(cfg.dataDir);
initClientContent(db);
try {
  if (command === 'init') {
    console.log(`Initialized data directory: ${cfg.dataDir}`);
    console.log(`Public signing key: ${cfg.publicPath}`);
    console.log('Next: node cli.mjs setup-token');
  } else if (command === 'public-key') console.log(fs.readFileSync(cfg.publicPath, 'utf8').trim());
  else if (command === 'setup-token') {
    if (db.prepare('SELECT id FROM admins LIMIT 1').get()) throw new Error('Admin already initialized; setup token no longer available.');
    console.log(fs.readFileSync(cfg.setupPath, 'utf8').trim());
  } else if (command === 'publish') {
    const filename = path.resolve(process.argv[3] || 'ui.bundle.gz');
    console.log(JSON.stringify(publishUi(cfg, filename)));
    if (process.argv.includes('--remove-source')) fs.unlinkSync(filename);
  } else if (command === 'smtp-check') {
    const mail = createMailer(db);
    try { await mail.verify(); console.log('SMTP TLS certificate, SSL connection, and credentials verified.'); } finally { mail.close(); }
  } else if (command === 's3-check') {
    const storage = releaseStorage();
    try {
      if (!storage.configured) throw new Error('S3_NOT_CONFIGURED');
      console.log(JSON.stringify(await storage.probe()));
    } catch (error) {
      console.error('S3 storage check failed: ' + String(error.name || 'Error').replace(/[^A-Za-z0-9_]/g, '').slice(0, 80));
      process.exitCode = 1;
    } finally { storage.close?.(); }
  } else if (command === 'publish-release') {
    const args = process.argv.slice(3);
    const filename = path.resolve(args[0] || 'FluentStudio-Setup.exe');
    const option = (name) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
    const notesFile = option('--notes-file');
    const channel = option('--channel');
    const channelFlags = args.filter(arg => arg === '--channel' || arg.startsWith('--channel='));
    if (channelFlags.length && (channelFlags.length !== 1 || !channel))
      throw new Error('Usage: --channel <lts|replay>');
    if (args.includes('--policy') && !option('--policy')) throw new Error('Missing --policy value');
    const deltas = args.flatMap((arg, index) => {
      if (arg !== '--delta') return [];
      if (!args[index + 1] || !args[index + 2]) throw new Error('Usage: --delta <from> <file>');
      return [{ from: args[index + 1], filename: path.resolve(args[index + 2]) }];
    });
    const storage = releaseStorage();
    try {
      const result = await publishRelease({ db, cfg, filename, version: option('--version'), channel, notes: notesFile ? fs.readFileSync(path.resolve(notesFile), 'utf8') : '', updatePolicy: option('--policy'), deltas, bundledUi: args.includes('--bundled-ui'), activate: !args.includes('--no-activate'), storage });
      console.log(JSON.stringify(result));
    } finally { storage.close?.(); }
  } else if(command === 'publish-promo-video') {
    const args=process.argv.slice(3),filename=path.resolve(args[0]||'promo.mp4');
    const option=name=>{const index=args.indexOf(name);return index>=0?Number(args[index+1]):undefined;};
    const storage=releaseStorage();
    try{console.log(JSON.stringify(await publishPromoVideo({cfg,filename,duration:option('--duration'),width:option('--width'),height:option('--height'),storage})));}
    finally{storage.close?.();}
  } else if (command === 'revoke-admin-sessions') {
    tx(db, () => { db.prepare('DELETE FROM admin_sessions').run(); audit(db, 'server-cli', 'admin.revoke_all', null); });
    console.log('All administrator sessions revoked.');
  } else console.log('Commands: init | public-key | setup-token | publish <ui.bundle.gz> [--remove-source] | publish-release <setup.exe|legacy.zip> --version <version> [--channel <lts|replay>] [--notes-file <text>] [--policy <optional|silent|required>] [--delta <from> <file>] [--bundled-ui] [--no-activate] | publish-promo-video <file.mp4> [--duration <seconds>] [--width <pixels> --height <pixels>] | s3-check | smtp-check | revoke-admin-sessions');
} finally { db.close(); }
