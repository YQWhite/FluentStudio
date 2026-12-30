# Listen-in optional local recognition

The optional Windows recognition component uses whisper.cpp 1.8.3 from
https://github.com/ggml-org/whisper.cpp and the multilingual Whisper Tiny and
Small Q5_1 models from https://huggingface.co/ggerganov/whisper.cpp.

The binary and Tiny model are mirrored from those upstream projects to Fluent Studio's
S3 dependency storage. Clients request a short-lived S3 download link from the
Fluent API and download the artifact directly from S3, only after the user enables
recognition. The optional Small model can be provided alongside the native
worker or downloaded directly from the upstream Hugging Face repository.
Their pinned sizes and SHA-256 digests are in `server/voice-transcriber.mjs`.
No recordings are sent to the download service or S3.

whisper.cpp is MIT licensed; its release license is included in this folder.
The 1.8.3 directory contains the corresponding upstream whisper.cpp and ggml
C headers used to compile the Windows helper against this specific DLL ABI.
Whisper models are distributed under the MIT license in LICENSE-Whisper.txt.
