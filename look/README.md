# look: Constellation

`constellation.json` is the one look that `story/` (WebGL) and `render-native/` (CPU) both read. Units are pixels on the 1080 × 1920 stage; scale by `min(width / 1080, height / 1920)` for other frames.

| Key | Meaning |
|---|---|
| `color` | Flat tokens for type and lines. `warm` is the person, `cool` the agents, `red` trust. |
| `roles` | Which `color` each thing takes, on every surface (the story, its Copy card, render-native's clip and cards, the link page). `name`: the archetype's name. `you`: the person's star in the mark and the "you" point. `numbers`: a number takes the colour of what it counts, by its share key (`share-link/shared/lead.mjs`, `share-link/server/copy.mjs`); `projects`, a count of both, is ink; any key not listed takes `otherNumbers`, so agent time, time alone, agents at once and what the agents shipped are cool. |
| `points.warm/cool/red` | Point colour is `from` mixed toward `to` by a seeded value per point; `size` is the diameter range. |
| `points.alone` | Agent work with the person away: multiply size and alpha by these. |
| `points.accent/body/hero/burst` | Fixed diameters for a marked point, a fleet body, a constellation star and the archetype burst. |
| `points.sparse` | With `n` points drawn, boost = `clamp(sqrt(reference / n), 1, maxBoost)`; size × boost^`sizePower`, alpha × boost^`alphaPower`. |
| `glow` | A point of diameter `s` at distance `d` from its centre, with `r² = (2d / s)²` and `r² ≤ 1`, adds `colour × alpha × (exp(-core·r²) + haloGain·exp(-halo·r²)·(1 − r²))`. Points add. |
| `bloom` | Each level downsamples the point layer by `downscale` (2 × 2 box), blurs it with a 9-tap Gaussian at `radius` texels, and adds `weight × strength`. Then `c = 1 − exp(−c × exposure)`. `peak` is the archetype reveal. |
| `bloom.vignette` | `v = 1 − smoothstep(inner, outer, length((uv − center) × scale))` with `uv` from the top left; the background is `bg × (floor + (1 − floor) × v)`, and light is composited as `bg + c × (1 − bg)`. |
| `type` | Jost, variable weight. Every headline number is at least `size.headlineMin` tall. |
| `motion` | Point travel time between scenes, text fade, and the per-word stagger. |
