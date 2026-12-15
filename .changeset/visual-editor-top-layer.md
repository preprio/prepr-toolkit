---
'@preprio/toolkit': patch
---

The visual editor's hover and selection outlines now show on fields inside a modal `<dialog>` (opened with `showModal()`), a popover or a fullscreen element. Those are drawn in the browser's top layer, above every z-index, and covered the outlines before. In browsers without the Popover API the outlines keep their previous stacking.
