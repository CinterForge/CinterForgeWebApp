## Notes - Collection/Generate CardFile Update

Detail panel population was failing because the card data attributes use the mixed-case pattern (data-cardInfo-*) that doesn’t populate dataset.*. I added a _readCardDataAttr helper that reads both the nonstandard camel attributes and standard lowercase variants, so the workspace can always pull file/folder/json info without touching the component markup (Collection.js:232-270, 300-331).



```zsh
[Error] Failed to load resource: (stackblur.min.js.map, line 0)
[Error] Failed to load resource: (tesseract.min.js.map, line 0)
[Error] Failed to load resource: (babylon.js.map, line 0)
[Error] Failed to load resource: (babylonjs.materials.min.js.map, line 0)
[Error] Failed to load resource: (babylonjs.proceduralTextures.min.js.map, line 0)
[Error] Failed to load resource: (babylonjs.postProcess.min.js.map, line 0)
[Error] Failed to load resource: (babylonjs.loaders.min.js.map, line 0)
[Error] Failed to load resource: (babylonjs.serializers.min.js.map, line 0)
[Error] Failed to load resource: (babylon.gui.min.js.map, line 0)
[Error] Failed to load resource: (babylon.inspector.bundle.js.map, line 0)
[Error] Failed to load resource: (axios.min.js.map, line 0)
[Error] Failed to load resource: (tesseract.min.js.map, line 0)
```


Those errors mean the browser found `//# sourceMappingURL=…` references inside the minified vendor files, but the corresponding `.map` assets aren’t on disk. There are two options:

Remove the references. If you don’t need debugging in those third-party libs, strip or comment out the final `//# sourceMappingURL=...` line in each minified file (or configure your bundler to drop them). Browsers will stop requesting the maps, so the 404s go away.

Provide real source maps. You’d need to build each library from source with source-map generation enabled. For example:

- Download the matching version of *Babylon*, *Tesseract*, *StackBlur*, *Axios*, etc.
Run their official build scripts (`npm install && npm run build` or the equivalent) with the `--source-map` flag.
- Copy the generated `.map` files into the same directory as your minified scripts so the URLs resolve.

Generating maps requires the original sources plus their build toolchains; you can’t reconstruct valid maps just from the minified bundles. So unless you actively debug into those libraries, ***the easier route is removing the `sourceMappingURL` directives***.

