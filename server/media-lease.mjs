export function createMediaLease({ now = Date.now, ttlMs = 5000 } = {}) {
  const leases = { program: null, system: null };
  const programPriority = { fallback: 0, main: 1, obs: 2 };
  const check = id => { if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) throw new Error('音频输出标识无效'); };
  return {
    // 系统提示音和节目音各自选一个输出端。同一客户端续约时刷新到期时间。
    claim(id, output = 'fallback') {
      check(id);
      if (output !== 'system' && !Object.hasOwn(programPriority, output)) throw new Error('音频输出类型无效');
      const channel = output === 'system' ? 'system' : 'program';
      const time = now();
      const current = leases[channel];
      // The full OBS source takes priority over a screen overlay or split HUD.
      if (!current || current.expiresAt <= time || current.id === id ||
          (channel === 'program' && programPriority[output] > programPriority[current.output])) {
        leases[channel] = { id, output, expiresAt: time + ttlMs };
      }
      return { owner: leases[channel].id === id, expiresAt: leases[channel].expiresAt };
    },
    release(id) {
      check(id);
      for (const channel of ['program', 'system']) {
        if (leases[channel]?.id === id) leases[channel] = null;
      }
      return { ok: true };
    },
    clear() { leases.program = null; leases.system = null; },
  };
}
