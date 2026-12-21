export const replayCompatibilityPolicy = Object.freeze({
  format: 'fluent-replay-compatibility', version: 1,
  protocols: [1], settingsSchemas: [2], legacy: { protocol: 1, settingsSchema: 2 },
});

export function replayClient(input, policy = replayCompatibilityPolicy) {
  if (input === undefined) return { version: null, ...policy.legacy, legacy: true };
  if (!input || typeof input !== 'object' || typeof input.version !== 'string' ||
      !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(input.version) ||
      !Number.isSafeInteger(input.protocol) || input.protocol < 1 || input.protocol > 1000 ||
      !Number.isSafeInteger(input.settingsSchema) || input.settingsSchema < 1 || input.settingsSchema > 1000)
    throw Object.assign(new Error('回放客户端兼容信息无效'), { status: 400 });
  return { version: input.version, protocol: input.protocol, settingsSchema: input.settingsSchema, legacy: false };
}

export function replayCompatibility(main, replay, policy = replayCompatibilityPolicy) {
  const common = { policyVersion: policy.version, mainVersion: main?.version || null, replayVersion: replay?.version || null };
  if (!main || !replay) return { ...common, compatible: null, reason: 'waiting_for_peer' };
  const protocol = main.protocol === replay.protocol && policy.protocols.includes(main.protocol);
  const schema = main.settingsSchema === replay.settingsSchema && policy.settingsSchemas.includes(main.settingsSchema);
  return { ...common, compatible: !!(protocol && schema), protocol: protocol ? main.protocol : null,
    settingsSchema: schema ? main.settingsSchema : null, reason: !protocol ? 'protocol_mismatch' : !schema ? 'settings_schema_mismatch' : 'compatible' };
}

export function replayCompatibilityRoutes(app) {
  app.get('/v1/client/replay-compatibility', (_req, res) => res.set('Cache-Control', 'no-store').json(replayCompatibilityPolicy));
  app.post('/v1/client/replay-compatibility', (req, res) => {
    if (!req.body?.main || !req.body?.replay) throw Object.assign(new Error('请提供主端和回放端兼容信息'), { status: 400 });
    res.set('Cache-Control', 'no-store').json(replayCompatibility(replayClient(req.body.main), replayClient(req.body.replay)));
  });
}
