# Generate Workspace Data Flow

## Prompt Dispatch
- The Generate workspace form posts to `/cinterimage` (`CinterWebApp/layouts/workspace/generate.html:340`, `CinterWebApp/layouts/workspace/generate.html:341-416`). Hidden fields such as `prompt_text`, `uci`, model info, etc., are populated just before submit (`CinterWebApp/static/Code/Workspaces/Generate/Generate.js:520-559`).
- Submission is proxied through `Cinter.GenerateImage` into `GenerateWorkspace.GenerateImage`, which streams the form to the server and starts polling the viewer service for progress (`CinterWebApp/static/Code/CinterForge.js:770-775`, `CinterWebApp/static/Code/Workspaces/Generate/Generate.js:697-745`). Progress polling hits `http://<host>:8080/dlprogress…` and `…/aistep…` (`CinterWebApp/static/Code/Workspaces/Generate/Generate.js:625-663`, `CinterWebApp/static/Code/Workspaces/Generate/Generate.js:563-604`).

## Server Routing
- The HTTP handler spots posted forms that include `prompt_text` and rewrites them into an `image?…` command for Cinter’s dispatcher (`CinterServer/python/libs/cf/io/CinterHTTP.py:35-48`).  
- That command is routed inside `CinterCore` to the Stable Diffusion flow, while the same dispatcher exposes `aistep` and `dlprogress` for the front-end polls (`CinterServer/python/libs/CinterCore.py:359-371`).  
- `handleImageWebCommand` unwraps the prompt and hands it to `generate_image`, responding with the produced filename when the run finishes (`CinterServer/python/libs/cf/ai/stablediffusion.py:88-111`).

## Artifact & Output Storage
- Generated download progress is written to `~/Library/Application Support/CinterForge/Progress/dl_progress.txt`, which is what the `/dlprogress` endpoint streams back (`CinterServer/python/libs/cf/ai/stablediffusion.py:529-599`, `CinterServer/python/libs/cf/io/CinterFileIO.py:124-170`).  
- Each diffusion step image is saved as `~/Library/Application Support/CinterForge/Progress/step_####.jpg`; those files are returned via `/aistep` and rendered in the workspace (`CinterServer/python/libs/cf/ai/stablediffusion.py:201-219`, `CinterServer/python/libs/cf/io/CinterFileIO.py:147-219`).  
- The final artifacts land under `~/Library/Application Support/CinterForge/Creations/<date>/`, where the code writes `<uci>.jpg`, `<uci>_original.jpg`, and a metadata dump `<uci>.json` containing all submitted fields, including the prompt (`CinterServer/python/libs/cf/ai/stablediffusion.py:500-668`). After saving, the upscaler overwrites the main `.jpg` in place to produce the final output on disk (`CinterServer/python/libs/cf/ai/stablediffusion.py:320-365`).
