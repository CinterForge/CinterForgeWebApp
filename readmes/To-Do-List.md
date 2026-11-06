# To-Do List

## Helper Closer

### Closer Issue

The template still renders the closer `<span>` (helper.html (line 4)), but the runtime overlay logic wipes it. During each step change `applyStepContent` assigns textContent to the entire `<h3>` (HelperOverlay.js (line 437)), which replaces the element’s inner tree with just the title string. This strips out `<span class="closer" …>` before the UI is shown, leaving no markup for the “X”.

To keep the closer visible, adjust the script so it only updates the text node (e.g. wrap the title copy in its own `<span data-helper-title-text>` and set that span’s `textContent`, or move the close button outside the heading) rather than rewriting the whole heading.
