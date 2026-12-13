# Listen-in optional local recognition

The optional Windows recognition component uses whisper.cpp 1.8.3 from
https://github.com/ggml-org/whisper.cpp and the multilingual Whisper tiny Q5_1
model from https://huggingface.co/ggerganov/whisper.cpp.

The binary and model are downloaded only after the user enables recognition.
Their pinned sizes and SHA-256 digests are in `server/voice-transcriber.mjs`.
No recordings are sent to these download services.

whisper.cpp is MIT licensed; its release license is included in this folder.
Whisper models are distributed under the MIT license.
