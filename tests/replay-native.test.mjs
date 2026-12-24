import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { WebSocketServer } from 'ws';

const binary = process.env.FLUENT_REPLAY_TEST_WORKER;
test('native Replay Worker authenticates OBS and coordinates capture, NDI playback and capture restore', {
  skip: !binary && 'Set FLUENT_REPLAY_TEST_WORKER to the built ReplayWorker.exe',
  timeout: 18000,
}, async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'fluent-replay-obs-'));
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  let proc;
  const calls = [], scenes = [], events = [];
  const inputs = new Map(), inputTracks = new Map(), monitorOnly = new Set(), muted = new Set();
  const overrides = new Map();
  let transitionFinished = false, videoFinished = false;
  let active = 'Match live', buffering = false, announced = false;
  let bufferAvailable = false, mode = 'Simple', recordingType = 'Stream';
  const parameters = new Map([['SimpleOutput/RecRB', 'false'], ['SimpleOutput/RecRBTime', '10']]);
  const capture = 'Fluent Replay · Capture', receive = 'Fluent Replay · NDI';
  const media = 'Fluent · Replay Clip', camera = 'Fluent · CS2 Capture';
  const receiver = 'Fluent · Replay Receiver', ndi = 'TEST-PC (FluentReplay-TEST-PC)';
  inputs.set(camera, { kind: 'game_capture', settings: { capture_audio: false, capture_cursor: false } });
  muted.add(camera); monitorOnly.add(camera);
  inputTracks.set(camera, { 1: true, 2: false, 3: false, 4: true });
  const auth = text => createHash('sha256').update(text).digest('base64');
  await once(server, 'listening');
  const config = path.join(tmp, 'obs-studio/plugin_config/obs-websocket');
  const recording = path.join(tmp, 'fixture.mkv');
  try {
    await fs.mkdir(config, { recursive: true });
    await fs.writeFile(path.join(config, 'config.json'), JSON.stringify({ server_port: server.address().port, server_password: 'fixture' }));
    await fs.writeFile(recording, 'fixture');
    const collection = path.join(tmp, 'obs-studio/basic/scenes');
    await fs.mkdir(collection, { recursive: true });
    await fs.writeFile(path.join(tmp, 'obs-studio/user.ini'), '[Basic]\nSceneCollectionFile=fixture.json\n');
    const sceneFile = path.join(collection, 'fixture.json');
    const original = { name: 'Fixture', current_scene: 'Match live', transitions: [{ name: 'Custom fade', id: 'fade_transition', settings: {} }] };
    await fs.writeFile(sceneFile, JSON.stringify(original));
    let identified = false, connections = 0;
    server.on('connection', socket => {
      const attempt = ++connections;
      if (attempt === 1) return; // A connected transport can stall before OBS sends Hello.
      const send = (op, d) => socket.send(JSON.stringify({op,d}));
      const event = (eventType, eventData) => send(5, {eventType,eventData});
      send(0, { authentication: { challenge: 'challenge', salt: 'salt' } });
      socket.on('message', raw => {
        const { op, d } = JSON.parse(raw);
        if (op === 1) {
          identified = d.authentication === auth(auth('fixturesalt') + 'challenge') && d.eventSubscriptions === 336;
          send(identified ? 2 : 0, {});
          return;
        }
        calls.push(d);
        if (d.requestType === 'GetVersion') {
          if (attempt === 2) return; // Identified, but OBS RPC is still starting.
          if (attempt === 3) { socket.close(1001); return; } // OBS closes as its first request arrives.
          if (attempt === 4) {
            send(7, { requestId: d.requestId, requestStatus: { result: false, code: 207 } });
            return;
          }
        }
        const data = d.requestData || {};
        let responseData;
        if (d.requestType === 'GetReplayBufferStatus' && !bufferAvailable) {
          send(7, { requestId: d.requestId, requestStatus: { result: false, code: 604, comment: 'Replay buffer is not available.' } });
          return;
        }
        switch(d.requestType) {
          case 'GetSceneList': responseData = { scenes: scenes.map(sceneName => ({sceneName})) }; break;
          case 'CreateScene': scenes.push(data.sceneName); break;
          case 'GetInputKindList': responseData = { inputKinds: ['ndi_source'] }; break;
          case 'GetSourceFilterKindList': responseData = { sourceFilterKinds: ['ndi_filter'] }; break;
          case 'GetInputList': responseData = { inputs: [...inputs].map(([inputName, input]) => ({ inputName, unversionedInputKind: input.kind })) }; break;
          case 'GetSceneItemList': responseData = { sceneItems: [{ sourceName: camera }] }; break;
          case 'CreateInput':
            inputs.set(data.inputName, { kind: data.inputKind, settings: data.inputSettings });
            break;
          case 'SetInputSettings':
            Object.assign(inputs.get(data.inputName).settings, data.inputSettings);
            break;
          case 'GetInputMute': responseData = { inputMuted: muted.has(data.inputName) }; break;
          case 'SetInputMute':
            if (data.inputMuted) muted.add(data.inputName); else muted.delete(data.inputName);
            break;
          case 'GetInputAudioMonitorType':
            responseData = { monitorType: monitorOnly.has(data.inputName) ? 'OBS_MONITORING_TYPE_MONITOR_ONLY' : 'OBS_MONITORING_TYPE_NONE' };
            break;
          case 'SetInputAudioMonitorType':
            if (data.monitorType === 'OBS_MONITORING_TYPE_NONE') monitorOnly.delete(data.inputName);
            break;
          case 'GetInputAudioTracks': responseData = { inputAudioTracks: inputTracks.get(data.inputName) }; break;
          case 'SetInputAudioTracks':
            Object.assign(inputTracks.get(data.inputName), data.inputAudioTracks);
            break;
          case 'GetSceneItemId': responseData = { sceneItemId: 1 }; break;
          case 'GetSourceFilterList': responseData = { filters: [] }; break;
          case 'GetVideoSettings': responseData = { baseWidth: 1920, baseHeight: 1080 }; break;
          case 'GetSceneSceneTransitionOverride':
            responseData = overrides.get(data.sceneName) || { transitionName: null, transitionDuration: null };
            break;
          case 'SetSceneSceneTransitionOverride':
            overrides.set(data.sceneName, { transitionName: data.transitionName, transitionDuration: data.transitionDuration });
            break;
          case 'SetCurrentProgramScene': {
            active = data.sceneName;
            const transition = overrides.get(active)?.transitionName;
            if (transition) {
              transitionFinished = videoFinished = false;
              event('SceneTransitionVideoEnded', { transitionName: 'Unrelated transition' });
              event('SceneTransitionEnded', { transitionName: transition });
              transitionFinished = true;
              setTimeout(() => {
                videoFinished = true;
                if (socket.readyState === 1) event('SceneTransitionVideoEnded', { transitionName: transition });
              }, 120);
            }
            break;
          }
          case 'GetCurrentProgramScene': responseData = { sceneName: active }; break;
          case 'GetReplayBufferStatus': responseData = { outputActive: buffering }; break;
          case 'GetProfileParameter':
            responseData = { parameterValue: data.parameterCategory === 'Output' ? mode
              : ['RecQuality', 'RecType'].includes(data.parameterName) ? recordingType
              : parameters.get(data.parameterCategory + '/' + data.parameterName) ?? null };
            break;
          case 'SetProfileParameter':
            parameters.set(data.parameterCategory + '/' + data.parameterName, data.parameterValue);
            break;
          case 'StartReplayBuffer': buffering = true; break;
          case 'StopReplayBuffer': buffering = false; break;
          case 'GetMediaInputStatus': responseData = { mediaDuration: 20000, mediaCursor: 650 }; break;
          case 'SaveReplayBuffer': event('ReplayBufferSaved', { savedReplayPath: recording }); break;
          case 'GetInputPropertiesListPropertyItems':
            responseData = { propertyItems: announced && data.propertyName === 'ndi_source_name'
              ? [{ itemValue: ndi.toUpperCase(), itemEnabled: true }] : [] }; break;
          case 'TriggerMediaInputAction':
            if (data.mediaAction.endsWith('_PLAY')) event('MediaInputPlaybackEnded', { inputName: media });
            break;
        }
        send(7, { requestId: d.requestId, requestStatus: { result: true }, responseData });
      });
    });
    proc = spawn(binary, { env: { ...process.env, APPDATA: tmp }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    const pending = new Map(), reading = createInterface({ input: proc.stdout });
    reading.on('line', line => {
      const result = JSON.parse(line);
      if (result.event) events.push(result.event);
      else pending.get(result.id)?.(result);
    });
    function task(action, data = {}) {
      return new Promise((resolve, reject) => {
        const id = randomUUID();
        pending.set(id, response => { pending.delete(id); if (response.ok) resolve(response.data); else reject(new Error(response.error)); });
        proc.stdin.write(JSON.stringify({ id, action, data }) + '\n');
      });
    }
    await task('connect');
    assert.ok(identified);
    assert.equal(connections, 5);
    assert.ok(!events.includes('disconnected'), 'Incomplete connection attempts must not affect the client state');
    await task('install-transitions', { file: recording });
    const installed = JSON.parse(await fs.readFile(sceneFile, 'utf8'));
    assert.deepEqual(installed.transitions[0], original.transitions[0]);
    assert.equal(installed.transitions.length, 3);
    assert.equal(installed.transitions[1].settings.transition_point, 750);
    assert.equal(installed.transitions[1].settings.preload, true);
    assert.equal(installed.transitions[2].settings.switch_point, 23);
    assert.equal(installed.transitions[2].settings.color, 4291940817);
    assert.deepEqual(JSON.parse(await fs.readFile(sceneFile + '.fluent-replay.bak', 'utf8')), original);
    await task('install-transitions', { file: recording });
    assert.deepEqual(JSON.parse(await fs.readFile(sceneFile, 'utf8')), installed);
    await task('setup-main', { ndiName: ndi });
    assert.equal(inputs.get(receiver).settings.ndi_audio, true);
    assert.equal(inputs.get(receiver).settings.ndi_behavior, 0);
    assert.equal(inputs.get(receiver).settings.ndi_bw_mode, 1);
    assert.equal(inputs.get(receiver).settings.latency, 2);
    assert.equal(inputs.get(receiver).settings.ndi_framesync, false);
    await assert.rejects(task('switch', { ndiName: ndi }), /已保持直播场景/);
    assert.equal(active, 'Match live');
    announced = true;
    await task('switch', { ndiName: ndi });
    assert.equal(active, receive);
    assert.equal(calls.findLast(x => x.requestType === 'SetInputSettings').requestData.inputSettings.ndi_source_name, ndi.toUpperCase());
    await task('return');
    assert.equal(active, 'Match live');
    const custom = { transitionName: 'Custom fade', transitionDuration: 900 };
    overrides.set('Match live', custom);
    assert.deepEqual(await task('switch', { ndiName: ndi, transitions: true }), { transition: true, returnScene: 'Match live' });
    assert.equal(transitionFinished, true);
    assert.equal(videoFinished, true, 'The stinger cut point must not complete playback preparation');
    assert.deepEqual(overrides.get(receive), { transitionName: null, transitionDuration: null });
    await task('return', { transitions: true });
    assert.equal(videoFinished, true);
    assert.equal(active, 'Match live');
    assert.deepEqual(overrides.get('Match live'), custom);
    const remembered = await task('switch', { ndiName: ndi });
    assert.equal(remembered.returnScene, 'Match live');
    assert.equal((await task('inspect-main')).replay, true);
    await task('connect'); // An OBS reconnect keeps the original live scene.
    await task('return', { returnScene: remembered.returnScene });
    assert.equal(active, 'Match live');
    active = receive; // A restarted worker has no internal returnScene.
    await assert.rejects(task('return'), /原直播场景未知/);
    assert.equal(active, receive);
    await task('return', { returnScene: remembered.returnScene });
    assert.equal(active, 'Match live', 'The controller remembered the live scene before the native worker restarted.');
    await task('switch', { ndiName: ndi });
    active = 'Manual live scene';
    await task('connect');
    assert.equal((await task('inspect-main')).replay, false);
    const beforeManualReturn = calls.filter(x => x.requestType === 'SetCurrentProgramScene').length;
    await task('return');
    assert.equal(active, 'Manual live scene');
    assert.equal(calls.filter(x => x.requestType === 'SetCurrentProgramScene').length, beforeManualReturn);
    active = 'Match live';
    await task('setup-replay', { ndiName: 'FluentReplay-TEST-PC', url: 'http://127.0.0.1:3209/overlay?layer=replay' });
    assert.equal(inputs.get(camera).settings.capture_audio, true);
    assert.equal(inputs.get(camera).settings.capture_cursor, false);
    assert.equal(muted.has(camera), false);
    assert.equal(monitorOnly.has(camera), false);
    assert.equal(calls.find(x => x.requestType === 'CreateSourceFilter').requestData.sourceName, media);
    assert.equal(calls.filter(x => x.requestType === 'SetSceneItemTransform').length, 3);
    mode = 'Advanced'; recordingType = 'FFmpeg';
    await assert.rejects(task('arm'), /自定义 FFmpeg 录像/);
    assert.equal(calls.some(call => call.requestType === 'SetProfileParameter'), false);
    mode = 'Simple'; recordingType = 'Stream';
    assert.deepEqual(await task('arm'), { restartRequired: true });
    assert.equal(active, 'Match live');
    assert.equal(parameters.get('SimpleOutput/RecRB'), 'true');
    assert.equal(parameters.get('SimpleOutput/RecRBTime'), '20');
    const writes = calls.filter(call => call.requestType === 'SetProfileParameter').length;
    assert.deepEqual(await task('arm'), { restartRequired: true });
    assert.equal(calls.filter(call => call.requestType === 'SetProfileParameter').length, writes);
    assert.equal(calls.some(call => call.requestType === 'StartReplayBuffer'), false);
    bufferAvailable = true;
    mode = 'Advanced'; recordingType = 'Standard';
    parameters.set('AdvOut/RecTracks', '6'); // OBS records only tracks 2 and 3 in this profile.
    assert.deepEqual(await task('arm'), { restartRequired: false });
    assert.deepEqual(calls.find(x => x.requestType === 'SetInputAudioTracks').requestData, { inputName: camera, inputAudioTracks: { 2: true, 3: true } });
    assert.deepEqual(inputTracks.get(camera), { 1: true, 2: true, 3: true, 4: true });
    assert.equal(parameters.get('AdvOut/RecTracks'), '6');
    assert.equal(active, capture);
    assert.equal((await task('capture-status')).ready, true);
    const { clip } = await task('save');
    assert.equal((await task('prepare', { clip, tailMs: 18000 })).durationMs, 18000);
    assert.ok(calls.findIndex(x => x.requestType === 'StopReplayBuffer') < calls.findIndex(x => x.requestType === 'SetMediaInputCursor'));
    assert.equal(buffering, false);
    assert.deepEqual(await task('play'), { durationMs: 19350 });
    assert.ok(events.includes('ended'));
    await task('restore');
    assert.equal(active, capture);
    assert.equal(buffering, true);
    await task('pause-capture');
    assert.equal(buffering, false);
  } finally {
    proc?.kill();
    for (const socket of server.clients) socket.terminate();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
