# Listen-in optional local recognition

The optional Windows recognition component uses whisper.cpp 1.8.3 from
https://github.com/ggml-org/whisper.cpp and the multilingual Whisper tiny Q5_1
model from https://huggingface.co/ggerganov/whisper.cpp.

The binary and model are mirrored from those upstream projects to Fluent Studio's
S3 dependency storage. Clients request a short-lived S3 download link from the
Fluent API and download the artifact directly from S3, only after the user enables
recognition; they do not download from GitHub or Hugging Face.
Their pinned sizes and SHA-256 digests are in `server/voice-transcriber.mjs`.
No recordings are sent to the download service or S3.

whisper.cpp is MIT licensed; its release license is included in this folder.
Whisper models are distributed under the MIT license.
