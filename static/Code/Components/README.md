# CinterForge Components

Shared component managers and UI behavior live in this directory. Motion uses
the central AnimationManager vocabulary from `Assets/SASS/core/_animation.sass`.

## Motion vocabulary

- `placeIn` / `placeOut`: foreground-to-working-plane transitions.
- `surfaceIn` / `surfaceOut`: behind-the-plane transitions.
- `cardFanOpen` / `cardFanClose`: shared card-stack composition transitions.

Components may override animation custom properties locally, but should not
duplicate shared keyframes. Brewery uses `cardFanOpen` with its own stagger and
fan-offset values.

## Sound vocabulary

Components should call the canonical SoundManager through semantic sound IDs.
WorkspaceSwitcher uses `workspace-hover-in`, `workspace-hover-out`, and
`workspace-select`.
