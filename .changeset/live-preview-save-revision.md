---
'@preprio/toolkit': patch
---

Fix: `livePreviewFetch` no longer shows content from before the editor's last save. On a deployment with more than one server instance (Vercel, serverless), an instance that missed the refresh after a save could keep serving its earlier response to the next unsaved change, so a removed section came back. `PreprRefresh` now sends a content revision with the unsaved changes and starts a new one on every save; `livePreviewFetch` reuses a response only within one revision, and renders without unsaved changes no longer store anything. Each instance fetches once after a save. Update `@preprio/toolkit` and nothing else changes; apps that worked around this with their own save cookie in the key can drop it.
