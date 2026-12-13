# Oopz SDK · Fluent

Pinned local SDK: `0.17.1+fluent.1`, supplied from `D:\[1A]OOPZSDK`.
Wheel SHA-256: `3bd25070a04675649ae754521b07c0658b285dc0f0d5e7a1d1971cab6723558a`.

The MIT license is included. The worker uses `VoiceBridge`, SDK authentication,
area/channel discovery, and PCM voice activity detection. It does not enable
speaker output or microphone capture. Voice runtime v2 adds independent, aligned
speech recordings for each bound player/coach, consumed by Studio Listen-in.

Build the Windows voice runtime with `node scripts/build-voice-runtime.mjs`.
Set `FLUENT_VOICE_BUILD_PYTHON` to a Python environment with this wheel,
its `voice` extras, and PyInstaller. The build environment is pinned in
`native/VoiceWorker/requirements-build.txt`. Chromium and Agora assets are supplied via
`FLUENT_VOICE_BUILD_ASSETS`. The versioned archive is distributed separately.
