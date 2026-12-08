---
'@preprio/toolkit': patch
---

Visual editing and live preview now accept the editor of a Prepr pull-request environment (`https://<tenant>.pr-<number>.prepr.dev`) by default, next to `https://<tenant>.prepr.io`. Before, the preview ignored its handshake, so nothing in the preview was editable there unless `allowedEditorOrigins` listed the exact origin.
