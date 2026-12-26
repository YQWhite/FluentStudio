# Third-party components

The project license applies to Fluent Studio code. Third-party libraries, game assets, models, fonts and logos retain their own licenses. It does not grant rights to Counter-Strike or third-party trademarks.

- shadcn/ui Input, Input Group, Textarea and Field: MIT. Adaptations are in `src/components/ui`.
- coss Number Field and Base UI: MIT. The adapter is in `src/design/NumericInput.tsx`.
- Radix UI, Motion, Sonner, Lucide and React: retain their package license notices.
- Electron and Chromium: packaged license notices remain in the application directory.
- EasyTier and Wintun: distributed with their license and source notices in `resources/easytier`.
- Replay FFmpeg: LGPL build and corresponding source/recipe notices prepared by `scripts/prepare-replay-ffmpeg.mjs`; DistroAV keeps its separate license and source links.
- Radar assets: see individual `public/assets/logos/radars/*/LICENSE` files.
- Observer models and OOPZ/voice integrations: keep upstream notices in the corresponding resource and vendor directories. They are not relicensed under MIT.

The offline translation models are development tools installed outside the repository. They are not included in the client.
