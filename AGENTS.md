Fluent Studio is the integrated open source desktop application.

- Studio ships from studio/ with Rust, Tauri and WebView2. The root Electron source remains for Replay and legacy compatibility. Keep real desktop services connected. Browser-only previews do not qualify.
- Local tools, HUD output, canvas, director and voice features do not require a Fluent Studio account, a paid plan or a usage budget. Cloud sessions, device pairing identity and workspace data access still require their normal identity checks.
- The renderer owns the complete frameless window titlebar. Keep drag regions separate from buttons, and retain minimize, maximize/restore and close-to-tray behavior.
- Shared controls and theme rules live in src/design and src/components/ui. Keep page subnavigation on SectionTabs/SubpageLayout.
- Main and Replay are device roles, not account tiers. Replay keeps its dedicated recording/setup pages.
- npm run package builds Studio from studio/src and studio/frontend. npm run package:replay builds the separate Electron client. Do not reintroduce UI encryption, bytecode compilation, obfuscation or automatic publication.
- Validate functional changes with type/build checks, relevant business tests, real IPC integration and language/theme behavior. A page-opening smoke check is not a completion criterion.
- Use isolated profiles and ports for desktop tests. Do not start games, sign in to production accounts or publish client updates as part of tests.
- Backend rolling deployment is documented in docs/ROLLING_DEPLOYMENT.md. Never replace a running instance before its candidate passes readiness checks.
