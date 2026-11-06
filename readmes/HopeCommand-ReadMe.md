# Cinter Command Dispatch Overview

This refactor centralises control handling so the UI simply calls a single entry point and the active workspace decides what to do. Use this pattern for all new interactions to stay aligned with the Cinter framework.

## 1. Call `Cinter.HandleCommand`

UI code no longer calls workspace methods directly. Every interactive element—buttons, links, forms, selects—should simply do:
```HTML
onclick="return Cinter.HandleCommand(this)"
onchange="return Cinter.HandleCommand(this)"
onsubmit="return Cinter.HandleCommand(this)"
```


So, every interactive element (button, link, form, select, etc.) should call the dispatcher and pass `this`:

```html
<button
  name="generate-image"
  value="control-card"
  onclick="return Cinter.HandleCommand(this)">
  Generate
</button>

<form onsubmit="return Cinter.HandleCommand(this)">
  …
</form>
```


- The dispatcher expects a DOM element; no custom object is needed.
- The parameter is the element itself `(this)`. You don’t pass custom objects.
- Return value of the workspace handler determines whether the default action (e.g., form submit) proceeds. Return `false` to cancel it.



## 2. Dispatcher stays simple (and tiny)

`Cinter.HandleCommand` lives in `CinterForge.js`:

```js
Cinter.HandleCommand = function (commandDict) {
  if (Cinter.gWorkspaces[Cinter.gCurrentWorkspace].HandleCommand !== undefined) {
    return Cinter.gWorkspaces[Cinter.gCurrentWorkspace].HandleCommand(commandDict);
  }
  return false;
};
```

- It forwards the element (`commandDict`) to the current workspace’s `HandleCommand`.
- If the workspace doesn’t implement `HandleCommand`, the call is ignored and returns `false`.

## 3. Workspace routes commands

Each workspace inspects the element and branches accordingly. Example (`Generate/Generate.js`):

```js
HandleCommand: function (commandDict) {
  if (commandDict.name === "style") {
    return this.UpdateStylePrompt(commandDict);
  } else if (commandDict.name === "generate-image") {
    return this.GenerateImage(commandDict);
  } else if (commandDict.title === "Generate Prompt") {
    return this.GenerateRandomPrompt(commandDict);
  } else if (commandDict.title === "Clear Prompt") {
    return this.ClearPrompt(commandDict);
  } else {
    console.log("GenerateWorkspace HandleCommand", commandDict.value);
  }
  return false;
},
```

- The DOM node carries everything you need: `commandDict.name`, `commandDict.value`, `commandDict.title`, `commandDict.dataset`, `commandDict.form`, etc.
- Use element attributes (`name`, `value`, `title`, `dataset`) or relationships (`commandDict.form`, `commandDict.closest(...)`) to determine the action.
- Return `false` to prevent default behaviour (e.g., avoid a form submission when handling it manually).

## 4. Wiring the UI

- Give controls meaningful identifiers (e.g., `name="generate-image"`, `data-action="clear"`).
- Ensure `Cinter.HandleCommand` is attached via inline attributes or via `element.addEventListener("click", () => Cinter.HandleCommand(element));`.
- Hidden inputs and other state fields stay as-is; the workspace can read them later using `document.getElementById` or `commandDict.form`.

## 5. Components & dynamic elements

- Components that create buttons/links must attach the dispatcher call and set attributes before inserting the node.
- For dynamically generated controls, set attributes (`name`, `title`, `dataset`) immediately so the workspace handler can identify them.
  - Buttons define `name`, `value`, `title`, or `data-*` attributes so the workspace can identify them.
  - Forms just keep existing hidden fields and call `Cinter.HandleCommand(this)` in onsubmit.
  - The HTML doesn’t manually call workspace functions anymore.
- If a non-workspace module (e.g., helper overlay) must trigger an action, prefer calling `Cinter.HandleCommand` with a synthetic element-like object:

  ```js
  Cinter.HandleCommand({
    name: "generate-image",
    value: "control-card",
    title: "Generate Prompt",
    dataset: { source: "helper-overlay" }
  });
  ```

  Alternatively, modules that already have a reference to the workspace can call `Cinter.gWorkspaces[Cinter.gCurrentWorkspace].SomeMethod()`, but using the dispatcher keeps behaviour consistent.  
<br>
  > Note: **The dispatcher is the rule** whenever the code you need lives inside a workspace—always route it through `HandleCommand` and **do not reach over the controller wall.** That boundary lets us put any view on top of the document models. `CinterForge.js` is the backbone of the front end and should stay tiny; adding new methods there should be extremely rare. If you think something belongs in `CinterForge.js`, talk to Pete first so we can decide whether it should live there or if a manager should own it (even temporarily).

## 6. Summary

- **UI:** Always call `Cinter.HandleCommand(this)` and supply identifying attributes.
- **CinterForge.js:** Forwards the element to the current workspace’s `HandleCommand`.
- **Workspace:** Implements `HandleCommand` to branch on the control and perform the action; returns `false` to cancel default behaviour.
- **Respect the controller wall:** Workspace logic runs through `HandleCommand`; keep `CinterForge.js` minimal and coordinate with Pete before expanding it.

Following this pattern keeps new features aligned with the Cinter architecture and avoids editing the core dispatcher again.

----

# How to adapt or add components

## 1. Markup

- Add `onclick="return Cinter.HandleCommand(this)"` to buttons/links or onsubmit to forms.
- Give the element a `name` or `data-action` so your workspace can distinguish it.
- Return `false` from the workspace handler when you want to cancel the default UX (e.g., prevent actual form submission).

## 2. Workspace Logic

- Implement or extend the workspace’s `HandleCommand`. Keep a simple switch/if check on `commandDict`.
- Pull any additional data from `commandDict.dataset` or `commandDict.form` if you need more context.
- For shared behavior, add helper methods inside the workspace (e.g., `UpdateStylePrompt`, `GenerateImage`).

## 3. Components that create DOM nodes

- Make sure they set `onclick="Cinter.HandleCommand(this)"` (or programmatically call `Cinter.HandleCommand(node)` in an event listener).
- For dynamically created controls, set the identifying attributes before inserting them.

## 4. Non-workspace modules

If your helper overlay, card browser, etc., needs to trigger a workspace action, it can either:
- Dispatch through Cinter.HandleCommand by creating an element-like `object ({ name: "...", value: "...", dataset: {...} })`.
- Or call the workspace method directly if that module already has a workspace reference `(Cinter.gWorkspaces[Cinter.gCurrentWorkspace].SomeMethod())`, which is still valid—the refactor didn’t forbid it—but following the new pipeline keeps behavior consistent.

----

# Key takeaways

- You **no longer wire buttons** directly to workspace methods; **the dispatcher handles it.**
- **Each workspace decides what actions exist** via its `HandleCommand`.
- UI authors **just give controls names and call `Cinter.HandleCommand(this)`.**
- Returning `false` from the workspace handler remains the way to block default behavior.

**To add a new component** in this system: (**A**) wire its controls to `Cinter.HandleCommand`, (**B**) make sure the current workspace knows about the controls’ `names`/`data`, and (**C**) implement the corresponding branch in `HandleCommand`. That keeps everything in line with the refactor and avoids touching core CinterForge.js again.
[See above](#how-to-adapt-or-add-components)
