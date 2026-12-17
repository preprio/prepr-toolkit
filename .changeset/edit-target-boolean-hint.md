---
'@preprio/toolkit': patch
---

Visual editing: a bare `data-prepr-edit-target` written in React (rendered as `data-prepr-edit-target="true"`) no longer becomes the field path. Clicks on such elements sent `field: "true"` to the editor and the hover label read "True"; `true` and `false` values are now treated as no field hint.
