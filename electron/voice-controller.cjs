const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createVoiceRuntime } = require('./voice-runtime.cjs');
const { createVoiceWorker } = require('./voice-worker.cjs');

const steam = value => typeof value === 'string' && /^7656119\d{10}$/.test(value);
const identifier = value => typeof value === 'string' && /^[\w-]{1,100}$/.test(value);
const text = (value, max = 100) => typeof value === 'string' ? value.slice(0, max) : '';
const fresh = id => ({ id, account: null, teamId: '', area: null, channel: null, bindings: [],
  phase: 'offline', error: '', loginMessage: '', members: [], loggedIn: false, busy: false, updatedAt: 0, saved: false });

function createVoiceController({ directory, safeStorage, identity = () => 'development', settings, onActivity,
  notify = () => {}, runtime: injectedRuntime, workerFactory = createVoiceWorker, loginWithCode, runtimeRecordings, onRecording, onCaptureError }) {
  fs.mkdirSync(directory, { recursive: true });
  let owner, generation = 0, worker, starting, closing = false, signature = '', lastSnapshot = 0, closePromise;
  const deliveries = new Set();
  let bots = [fresh('A'), fresh('B')];
  const tokens = new Map();
  const logins = new Map();
  const pendingRecordings = new Map();
  const pendingRecordingLimit = 64, pendingRecordingTtl = 2 * 60 * 1000;
  function discardPendingRecording(entry) {
    if (!entry?.directory || !/^[a-f0-9-]{36}$/.test(entry?.recording?.id || '')) return;
    fs.rmSync(path.join(entry.directory, entry.recording.id + '.wav'), { force: true });
    fs.rmSync(path.join(entry.directory, 'pending-recordings', entry.recording.id + '.json'), { force: true });
  }
  const runtime = injectedRuntime || createVoiceRuntime({ directory: path.join(directory, 'engine'), onChange: notify });
  const filename = () => path.join(directory, crypto.createHash('sha256').update(String(owner)).digest('hex').slice(0, 32) + '.json');
  function recordingContext() {
    const account = owner, target = runtimeRecordings?.();
    if (identity() !== account) throw new Error('账号已切换，请重新连接。');
    return { owner: account, bots, settings: { library: { players: structuredClone(settings().library.players) } }, directory: target, accepting: true };
  }
  function deliverRecording(recording, binding, context = recordingContext()) {
    const profile = context.settings.library.players.find(player => player.steamId === binding.steamId);
    const enriched = { ...recording, steamId: binding.steamId, teamId: binding.teamId,
      name: profile?.name || recording.name, isCoach: profile?.isCoach === true };
    if (context.directory && /^[a-f0-9-]{36}$/.test(recording.id || '')) {
      const folder = path.join(context.directory, 'pending-recordings');
      fs.mkdirSync(folder, { recursive: true });
      const target = path.join(folder, recording.id + '.json'), temporary = target + '.tmp';
      fs.writeFileSync(temporary, JSON.stringify({ version: 1, recording: enriched }));
      fs.renameSync(temporary, target);
    }
    let delivery;
    try { delivery = Promise.resolve(onRecording?.(enriched, context.owner)); }
    catch (issue) { delivery = Promise.reject(issue); }
    deliveries.add(delivery);
    void delivery.catch(() => { /* The durable sidecar is retried on restart. */ }).finally(() => deliveries.delete(delivery));
    return delivery;
  }
  function prunePendingRecordings(now = Date.now()) {
    for (const [key, recordings] of pendingRecordings) {
      const fresh = recordings.filter(entry => now - entry.savedAt < pendingRecordingTtl);
      for (const entry of recordings) if (now - entry.savedAt >= pendingRecordingTtl) discardPendingRecording(entry);
      if (fresh.length) pendingRecordings.set(key, fresh); else pendingRecordings.delete(key);
    }
    let count = [...pendingRecordings.values()].reduce((sum, recordings) => sum + recordings.length, 0);
    while (count > pendingRecordingLimit) {
      let oldestKey, oldestTime = Infinity;
      for (const [key, recordings] of pendingRecordings) if (recordings[0]?.savedAt < oldestTime) {
        oldestKey = key; oldestTime = recordings[0].savedAt;
      }
      if (!oldestKey) break;
      const recordings = pendingRecordings.get(oldestKey), dropped = recordings.shift();
      discardPendingRecording(dropped); count--;
      if (!recordings.length) pendingRecordings.delete(oldestKey);
    }
  }
  function receiveRecording(recording, context) {
    if (!context.accepting || !recording || typeof recording !== 'object') return;
    const bot = context.bots.find(item => item.id === recording.bot);
    if (!bot || !identifier(recording.uid)) return;
    const channel = identifier(recording.channel) ? recording.channel : bot.channel?.id;
    if (!identifier(channel)) return;
    const binding = bot.bindings.find(entry => entry.uid === recording.uid && entry.channel === channel);
    if (binding) { deliverRecording(recording, binding, context); return; }
    if (context.owner !== owner || closing) return;
    prunePendingRecordings();
    const key = JSON.stringify([bot.id, channel, recording.uid]);
    const recordings = pendingRecordings.get(key) || [];
    recordings.push({ recording, directory: context.directory, context, savedAt: Date.now() });
    pendingRecordings.set(key, recordings);
    prunePendingRecordings();
  }
  function flushPendingRecordings(bot, binding) {
    const key = JSON.stringify([bot.id, binding.channel, binding.uid]);
    const recordings = pendingRecordings.get(key) || [];
    pendingRecordings.delete(key);
    for (const entry of recordings) deliverRecording(entry.recording, binding, entry.context);
  }
  function clearPendingRecordings() {
    for (const recordings of pendingRecordings.values()) for (const entry of recordings) discardPendingRecording(entry);
    pendingRecordings.clear();
  }
  function persist() {
    if (!owner) return;
    const value = { version: 1, bots: bots.map(({ id, account, teamId, area, channel, bindings }) => ({ id, account, teamId, area, channel, bindings,
      ...(tokens.get(id) && safeStorage?.isEncryptionAvailable() && { session: safeStorage.encryptString(JSON.stringify(tokens.get(id))).toString('base64') }) })) };
    const target = filename(), temporary = target + '.' + crypto.randomUUID() + '.tmp';
    try { fs.writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' }); fs.renameSync(temporary, target); }
    finally { fs.rmSync(temporary, { force: true }); }
    for (const bot of bots) bot.saved = !!value.bots.find(item => item.id === bot.id)?.session;
  }
  function publish() {
    // Mixer levels and heartbeats feed the HUD. The binding form only needs
    // visible changes, and must not be rebuilt on each audio snapshot.
    const value = bots.map(({ updatedAt, members, ...bot }) => ({ ...bot,
      members: members.map(({ uid, name, speaking, micMuted, identityConflict }) => [uid, name, speaking, micMuted, identityConflict]) }));
    const next = JSON.stringify(value);
    if (next !== signature) { signature = next; notify(); }
    onActivity?.(bots);
  }
  async function switchOwner() {
    if (closing) return;
    const next = identity();
    if (next === owner) return;
    owner = next; generation++; lastSnapshot = 0;
    for (const login of logins.values()) login.abort();
    logins.clear();
    const previous = worker; worker = undefined; starting = undefined;
    tokens.clear(); clearPendingRecordings(); bots = [fresh('A'), fresh('B')];
    if (owner) {
      try {
        const saved = JSON.parse(fs.readFileSync(filename(), 'utf8'));
        if (saved.version === 1 && Array.isArray(saved.bots)) for (const bot of bots) {
          const item = saved.bots.find(item => item.id === bot.id);
          if (!item) continue;
          bot.account = item.account && identifier(item.account.uid) ? { uid: item.account.uid, name: text(item.account.name) } : null;
          bot.teamId = identifier(item.teamId) ? item.teamId : '';
          for (const key of ['area', 'channel']) if (identifier(item[key]?.id)) bot[key] = { id: item[key].id, name: text(item[key].name, 150) };
          bot.bindings = Array.isArray(item.bindings) ? item.bindings.slice(0, 1500).filter(entry => identifier(entry.uid) && identifier(entry.channel) && identifier(entry.teamId) && steam(entry.steamId)) : [];
          if (item.session && safeStorage?.isEncryptionAvailable()) {
            try { tokens.set(bot.id, JSON.parse(safeStorage.decryptString(Buffer.from(item.session, 'base64')))); bot.saved = true; } catch {}
          }
        }
      } catch {}
    }
    const context = recordingContext();
    if (context.directory) {
      try {
        for (const name of fs.readdirSync(path.join(context.directory, 'pending-recordings'))) {
          if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
          try { receiveRecording(JSON.parse(fs.readFileSync(path.join(context.directory, 'pending-recordings', name), 'utf8')).recording, context); } catch {}
        }
      } catch (issue) { if (issue.code !== 'ENOENT') throw issue; }
    }
    publish(); await previous?.close(); await Promise.allSettled([...deliveries]);
  }
  function receive(teams, epoch) {
    if (epoch !== generation || closing || !teams || typeof teams !== 'object') return;
    lastSnapshot = Date.now();
    for (const bot of bots) {
      const source = teams[bot.id];
      if (!source || !bot.loggedIn || !bot.channel || bot.phase === 'selecting' || bot.phase === 'logging-in' || bot.phase === 'awaiting-code' || bot.busy && bot.phase === 'joining') continue;
      bot.phase = ['connected', 'connecting', 'starting_browser', 'joining', 'reconnecting', 'disconnected', 'stopped'].includes(source.state) ? source.state : 'joining';
      bot.error = source.error ? (bot.phase === 'stopped' ? 'OOPZ 已离开频道或授权失效，请重新选择频道或登录。' : '连接或成员信息暂不可用，正在重试…') : '';
      bot.updatedAt = Date.now();
      const candidates = Array.isArray(source.tracks) ? source.tracks.filter(entry => {
        const conflict = entry?.identityConflict === true || entry?.identitySource === 'conflict';
        return entry?.inChannel === true && !conflict && identifier(entry?.uid);
      }) : [];
      const uidCounts = new Map();
      for (const entry of candidates) uidCounts.set(entry.uid, (uidCounts.get(entry.uid) || 0) + 1);
      const roster = Array.isArray(source.members) ? [...new Map(source.members.filter(entry => identifier(entry?.uid) && entry.inChannel === true)
        .map(entry => [entry.uid, entry])).values()] : candidates.filter(entry => uidCounts.get(entry.uid) === 1);
      const order = new Map(bot.members.map((member, index) => [member.uid, index]));
      bot.members = roster.slice(0, 500).sort((a, b) => (order.get(a.uid) ?? 500) - (order.get(b.uid) ?? 500)).map(person => {
        const tracks = candidates.filter(track => track.uid === person.uid);
        const confirmed = tracks.filter(track => track.identitySource === 'profile+stream');
        const live = tracks.filter(track => track.connected === true && track.published === true);
        const matches = confirmed.length ? confirmed : live.length ? live : tracks;
        const entry = matches.length === 1 ? matches[0] : {};
        return { uid: person.uid, rtc: text(entry.rtc, 16), name: text(person.name || entry.name),
          identityConflict: false, inChannel: true, connected: entry.connected === true, published: entry.published === true,
          micMuted: typeof entry.micMuted === 'boolean' ? entry.micMuted : null,
          speaking: bot.phase === 'connected' && entry.speaking === true, volume: Math.round(Math.min(1, Math.max(0, Number(entry.volume) || 0)) * 100) / 100 };
      });
    }
    publish();
  }
  async function ensureWorker() {
    if (worker) return worker;
    if (starting) return starting;
    const epoch = generation;
    starting = (async () => {
      await runtime.install();
      if (closing || generation !== epoch || identity() !== owner) throw new Error('账号已切换，请重新连接。');
      const context = recordingContext();
      const instance = workerFactory({ binary: runtime.binary(), env: { FLUENT_VOICE_ASSETS: runtime.assets(), ...(context.directory && { FLUENT_VOICE_RECORDINGS: context.directory }) },
        onSnapshot: teams => receive(teams, epoch), onExit: () => {
          context.accepting = false;
          if (worker !== instance) return;
          worker = undefined; lastSnapshot = 0;
          for (const bot of bots) { bot.loggedIn = false; bot.members = []; bot.phase = 'offline'; }
          publish();
        }, onRecording: recording => {
          receiveRecording(recording, context);
        }, onCaptureError });
      const close = instance.close.bind(instance);
      instance.close = async () => { try { await close(); } finally { context.accepting = false; } };
      worker = instance;
      await instance.call('ping');
      return instance;
    })();
    try { return await starting; } finally { starting = undefined; }
  }
  function teams() {
    const current = settings(), result = [];
    for (const key of ['A', 'B']) result.push(current.teams[key].poolId || key);
    return new Set([...result, ...current.library.teams.map(team => team.id)]);
  }
  async function invoke(action, input = {}) {
    await switchOwner();
    if (action === 'status') return state();
    if (closing) throw new Error('语音组件正在退出');
    if (!owner) throw new Error('请先登录 Fluent Studio。');
    if (action === 'install') { await runtime.install(); return state(); }
    if (action === 'cancel-install') { runtime.cancel(); return state(); }
    const bot = bots.find(bot => bot.id === input.id);
    if (!bot) throw new Error('最多配置两个 OOPZ BOT。');
    if (action === 'cancel-login') { logins.get(bot.id)?.abort(); return {}; }
    if (bot.busy) throw new Error('请等待此 BOT 当前操作完成。');
    const epoch = generation;
    if (action === 'binding') {
      if (!bot.channel || !identifier(input.uid) || !bot.members.some(member => member.uid === input.uid && !member.identityConflict)) throw new Error('请等待 OOPZ 确认此频道成员。');
      if (!teams().has(input.teamId)) throw new Error('请选择有效的队伍。');
      if (input.steamId && !steam(input.steamId)) throw new Error('请输入有效的 17 位 SteamID64。');
      if (input.steamId && bots.some(other => other.bindings.some(entry => entry.channel === other.channel?.id && entry.steamId === input.steamId && (other.id !== bot.id || entry.uid !== input.uid))))
        throw new Error('此 SteamID 已绑定另一位频道成员，请先解除原绑定。');
      bot.bindings = bot.bindings.filter(entry => !(entry.uid === input.uid && entry.channel === bot.channel.id));
      if (input.steamId) {
        const binding = { uid: input.uid, channel: bot.channel.id, steamId: input.steamId, teamId: input.teamId };
        bot.bindings.push(binding);
        flushPendingRecordings(bot, binding);
      }
      if (bot.bindings.length > 1500) bot.bindings.splice(0, bot.bindings.length - 1500);
      persist(); publish(); return state();
    }
    bot.busy = true; bot.error = ''; bot.loginMessage = ''; publish();
    try {
      const service = await ensureWorker();
      let result;
      if (action === 'login-sms' || action === 'resume') {
        let auth = action === 'resume' && tokens.get(bot.id);
        if (action === 'resume' && !auth) throw new Error('保存的登录已过期，请重新使用短信验证码登录。');
        if (!auth) {
          if (!loginWithCode) throw new Error('请更新桌面客户端以使用 OOPZ 验证码登录。');
          bot.phase = 'awaiting-code'; bot.members = []; bot.loggedIn = false; publish();
          const pending = new AbortController(); logins.set(bot.id, pending);
          try {
            auth = await loginWithCode({ botId: bot.id, signal: pending.signal, onMessage: message => {
              if (epoch === generation) { bot.loginMessage = text(message, 250); publish(); }
            } });
          } finally { if (logins.get(bot.id) === pending) logins.delete(bot.id); }
          if (epoch !== generation) throw new Error('Fluent Studio 账号已切换。');
          if (bots.some(other => other.id !== bot.id && other.account?.uid === auth.person_uid && other.loggedIn))
            throw new Error('此 OOPZ 账号已由另一个 BOT 使用，请登录不同的账号。');
        }
        bot.phase = 'logging-in'; bot.members = []; bot.loggedIn = false; publish();
        try { result = await service.call('login', bot.id, { credentials: auth }); }
        catch (error) {
          throw new Error(action === 'login-sms' ? `OOPZ 验证码已验证，但语音组件读取账号资料失败：${error.message}`
            : `保存的 OOPZ 会话恢复失败，请重新使用验证码登录。${error.message}`);
        }
        if (epoch !== generation) throw new Error('Fluent Studio 账号已切换。');
        tokens.set(bot.id, result.credentials);
        bot.account = { uid: text(result.account.uid), name: text(result.account.name) };
        bot.loggedIn = true; bot.phase = 'selecting'; bot.members = []; bot.loginMessage = '';
        persist(); return { account: bot.account };
      }
      if (action === 'logout') {
        await service.call('logout', bot.id);
        tokens.delete(bot.id);
        Object.assign(bot, fresh(bot.id)); persist(); return {};
      }
      if (!bot.loggedIn) throw new Error('请先登录此 OOPZ BOT。');
      if (action === 'areas') return await service.call('areas', bot.id);
      if (action === 'channels') {
        if (!identifier(input.area)) throw new Error('请选择域。');
        return await service.call('channels', bot.id, { area: input.area });
      }
      if (action === 'leave') {
        bot.phase = 'selecting'; bot.members = []; publish();
        await service.call('leave', bot.id); return {};
      }
      if (action === 'join') {
        if (!teams().has(input.teamId) || !identifier(input.area?.id) || !identifier(input.channel?.id)) throw new Error('请先选择队伍、域和语音频道。');
        if (bots.some(other => other.id !== bot.id && other.loggedIn && other.channel?.id === input.channel.id && other.area?.id === input.area.id)) throw new Error('两个 BOT 需要选择不同的语音频道。');
        bot.phase = 'joining'; bot.members = []; publish();
        await service.call('join', bot.id, { area: input.area.id, channel: input.channel.id });
        if (epoch !== generation) throw new Error('Fluent Studio 账号已切换。');
        bot.teamId = input.teamId;
        bot.area = { id: input.area.id, name: text(input.area.name, 150) };
        bot.channel = { id: input.channel.id, name: text(input.channel.name, 150) };
        bot.phase = 'joining'; persist(); return {};
      }
      throw new Error('未知的语音捕获操作。');
    } catch (error) {
      if (epoch === generation) {
        bot.error = error.message;
        if (['login-sms', 'resume'].includes(action)) { bot.phase = 'offline'; bot.loginMessage = ''; tokens.delete(bot.id); bot.saved = false; persist(); }
      }
      throw error;
    } finally { bot.busy = false; publish(); }
  }
  const timer = setInterval(() => {
    void switchOwner().catch(() => {});
    if (lastSnapshot && Date.now() - lastSnapshot > 1800) {
      lastSnapshot = 0;
      for (const bot of bots) { bot.members = []; if (bot.loggedIn && bot.channel) { bot.phase = 'disconnected'; bot.error = '未收到语音状态，正在等待重新连接。'; } }
    }
    publish();
  }, 500);
  timer.unref();
  const state = () => ({ runtime: runtime.state(), bots: bots.map(bot => ({ ...bot, bindings: bot.bindings.filter(entry => entry.channel === bot.channel?.id) })) });
  void switchOwner();
  return { state, invoke, idle: () => !bots.some(bot => bot.loggedIn || bot.busy) && !['downloading', 'installing'].includes(runtime.state().phase),
    close: () => closePromise ||= (async () => { closing = true; generation++; for (const login of logins.values()) login.abort(); logins.clear(); clearInterval(timer); runtime.cancel(); onActivity?.([]); await worker?.close(); await Promise.allSettled([...deliveries]); pendingRecordings.clear(); })() };
}
module.exports = { createVoiceController };
