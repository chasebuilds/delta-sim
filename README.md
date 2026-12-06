# Delta

**Paint rain on a landscape and watch rivers carve valleys and build deltas, live in your browser.**

[![CI](https://github.com/chasebuilds/delta-sim/actions/workflows/ci.yml/badge.svg)](https://github.com/chasebuilds/delta-sim/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-e2583a.svg)](https://github.com/chasebuilds/delta-sim/blob/main/LICENSE)
[![No dependencies](https://img.shields.io/badge/dependencies-none-2f6f86.svg)](https://github.com/chasebuilds/delta-sim/blob/main/package.json)

![Rivers carving a terrain in Delta](docs/media/hero.gif)

**[Try it: chasebuilds.github.io/delta-sim](https://chasebuilds.github.io/delta-sim/)**

Delta is a terrain and water erosion sandbox. A heightmap is lit by a low sun, colored from sea floor to snow, and covered by a real shallow water simulation. Water runs downhill, picks up sediment where it runs fast and drops it where it slows, so streams join into rivers, cut valleys and push fans of new land into the sea. Everything is written from scratch in plain JavaScript: no frameworks, no libraries, no build step.

## Features

- **Real-time hydraulic erosion** on a 256 x 256 grid: an eight-direction virtual pipe water model, sediment capacity, erosion, deposition and evaporation.
- **Thermal erosion** that slumps slopes steeper than the angle of repose, so cliffs crumble into scree.
- **Hard rock** that resists both kinds of erosion. Paint it yourself, or watch the caprock of the Plateau preset and the layered strata of Canyon country, where soft red beds and hard pale caprock weather into stepped cliffs.
- **Brushes:** rain, raise, lower, hard rock, springs, plus an inverse for each (Invert button, right-drag or Alt).
- **Cross-section tool:** drag a line and see the ground and water profile update live.
- **Five presets** (mountain range, plateau, volcanic island, canyon country, random), each generated from a seed with fractal noise implemented in the repo.
- **Shareable links:** seed, preset and every slider live in the URL hash.
- **PNG snapshots** of the current landscape.
- **Live readout:** water on land, sediment moved, sediment in suspension, frame time, solver time, fps.
- **WebGL2 renderer** that shades every screen pixel from float textures, with an automatic **Canvas 2D fallback** that uses the same shading code on the CPU.
- **Works everywhere:** high-DPI aware, resizes live, pointer events for mouse, pen and touch, a phone layout where nothing covers the map, keyboard shortcuts, labelled controls with visible focus, light and dark themes, reduced motion respected.

## Controls

| Action | Mouse or touch | Key |
| --- | --- | --- |
| Play or pause | Play button | `Space` |
| Step one frame | Step button | `N` |
| Rain, raise, lower, rock, spring, cross-section | Brush buttons | `1` to `6` |
| Inverse brush (dry, lower, raise, soften, remove spring) | Invert button or right-drag | `I`, or hold `Alt` |
| Brush size | Brush size slider | `[` and `]` |
| Simulation speed | Speed slider | `-` and `=` |
| New random seed | Dice button | `R` |
| Drain all water | Drain water | `W` |
| Rebuild terrain from the seed | Reset terrain | `Backspace` |
| Save a PNG | Camera button | `S` |
| Copy a share link | Link button | `L` |
| Collapse the controls | Arrow button | `C` |
| Shortcut help | ? button | `?` |
| Clear the cross-section | | `Esc` |

## How it works

Each cell of the grid stores terrain height `b`, water depth `d`, suspended sediment `s`, a hardness value and eight outflow fluxes. One simulation step does this:

```
  1. sources      rain and springs add water; cells below sea level are held at the sea surface
  2. pipes        each cell pushes water through 8 virtual pipes toward lower water surfaces
  3. transport    water and sediment move along the pipes; velocity comes from the net flow
  4. erode        capacity C = K * slope * speed * depth factor
                  under capacity: dissolve the bed (slower on hard rock)
                  over capacity:  drop sediment (this is what builds deltas)
  5. thermal      slopes steeper than the talus angle slump into their downhill neighbors
  6. bed update   erosion, deposition and slumping are added to the terrain through
                  a filter that removes grid-scale checkerboards

        water surface  ~~~~~~~~~~~~~~~~~~~~~~~~
                       |  cell i  |->|  cell j  |      flux += dt * g * A * (h_i - h_j) / length
        terrain        ##########    |  ######  |      then scaled so a cell never sends
                       ##########    ############      more water than it holds
```

**The pipe model.** Every cell is a column of water connected to its eight neighbors by virtual pipes. The water in a pipe accelerates with the difference in water surface height (terrain plus water) between the two cells, keeps part of its flow from the last step (momentum), and is limited by a bed friction term that lets deep channels run faster than thin sheets. If the pipes would drain more than a cell holds, all of its outflows are scaled down together, which keeps depths non-negative and conserves water exactly. The classic version of this model uses four pipes; four pipes make rivers snap to the grid axes, so Delta uses eight, with diagonal pipes weighted by their longer length.

**Sediment transport.** Sediment travels with the water in the same pipes: a cell sends out the same fraction of its sediment as of its water. That makes transport conservative by construction (the test suite checks that terrain plus sediment stays constant in a closed box). Fast, deep water on a slope can carry a lot, so it dissolves the bed; when a river reaches the flat coast or the sea it slows, the capacity collapses and it drops its load. Those deposits are the deltas and alluvial fans, and they are tinted sandy so you can see where new land formed.

**Thermal erosion.** Water alone would carve slot canyons with vertical walls. Wherever the slope to a neighbor exceeds the talus angle, part of the excess slides to all over-steep neighbors in proportion to how far each is over the limit, which widens valleys into natural V shapes. The rate is capped so that a pit fed by all eight neighbors at once fills up but never overshoots into a spike. Hard rock resists this too, so caprock forms cliffs and mesas. In Canyon country the hardness comes in bands by elevation, and the terrain starts out stepped to match: gentle benches in the soft beds, short risers in the hard ones.

**Keeping the grid honest.** Capacity is computed per cell and slumping is a per-cell update, so the two checkerboard halves of the grid can drift apart and leave a woven texture on deltas that no pipe can feel. Each step's bed change therefore goes through the filter `dz - c * lap(lap(dz))` with `c = 1/64`, which deletes the 2-cell checkerboard exactly, passes a 4-cell wave at 94% and leaves wider features practically untouched. It uses symmetric neighbor pairs, so it moves no volume, and ground more than two cells from any erosion is never touched.

**Rendering.** The WebGL2 renderer packs the fields into two RGBA32F textures and shades each screen pixel with manual bilinear sampling (so it works without float texture filtering), central-difference normals, a hillshade from a low north-west sun with cool shadows, an elevation and slope color ramp, depth-based water color, muddy tint from sediment, a specular glint on the water surface and a sheen on fast water. Shorelines are drawn by extending the water surface of the wet cells and cutting it with the smooth interpolated ground, instead of interpolating depth, which would smear each wet-to-dry step into grid-aligned stairs. Strata are tinted by the same bands the solver hardens. The Canvas 2D fallback runs the same shading on the CPU (`docs/js/shade.js`), and the GLSL is generated from the same color constants so the two never drift apart.

## Performance

Measured on a desktop with a Ryzen 5 7600X and an RTX 5070.

| Where | Grid | Result |
| --- | --- | --- |
| Node 24, solver only (`npm run bench`) | 128 x 128 | 1.15 ms per substep |
| Node 24, solver only | 256 x 256 | 4.6 ms per substep |
| Node 24, solver only | 384 x 384 | 10.1 ms per substep |
| Edge (Chromium), WebGL2 | 256 x 256 | 60 fps, 2 substeps per frame, 16 to 18 ms of work per frame |
| Edge (Chromium), Canvas 2D fallback | 256 x 256 | about 38 fps, 2 substeps per frame |

Notes:

- The solver allocates nothing per step. All fields are `Float32Array`s, the eight pipe fluxes are interleaved in one array, and the hot loops have an interior fast path with no bounds checks.
- Water transport, sediment transport, velocity, erosion, deposition and evaporation share a single pass over the grid, so a step is six sweeps: sources, pipes, the fused pass, thermal erosion and the two halves of the bed filter.
- Thin water films and the last trace of settling sediment are flushed to zero. Without that, values decay into subnormal floats, which are many times slower on x86.
- In the browser the solver runs about 1.7 times slower than in Node, so two substeps fill a 60 Hz frame. The app gives the solver a 12 ms budget per frame: if the speed slider asks for more substeps than fit, it stops early and the readout shows how many it managed, so a slow machine runs the simulation slower instead of freezing the page.
- First paint locally is well under a second: the page is about 100 KB of uncompressed source and generates the terrain in a few tens of milliseconds.

## Project structure

```
docs/                 the site GitHub Pages serves
  index.html          markup, controls and shortcut dialog
  css/app.css         frosted glass layout, responsive and themed
  js/noise.js         seeded PRNG, gradient noise, fbm, ridged noise
  js/sim.js           the solver: pipes, transport, erosion, thermal (pure, runs in Node)
  js/terrain.js       presets from seeded noise, spring placement
  js/brush.js         painting tools (pure)
  js/state.js         URL hash encode and decode (pure)
  js/shade.js         CPU shading and the shared color constants
  js/gl.js            WebGL2 renderer
  js/render2d.js      Canvas 2D fallback renderer
  js/app.js           UI, input, loop, readouts
  og.png              social preview
  media/hero.gif      the animation above
test/                 node:test suites
tools/                bench, PNG preview and headless capture scripts (Node built-ins only)
```

## Run it locally

ES modules need a web server (browsers block them on `file://`). Any static server works, for example:

```
python -m http.server -d docs 8000
```

then open port 8000 on localhost in your browser.

Add `?renderer=2d` to force the Canvas 2D fallback. Add `?demo=1&preset=volcano&seed=7&frames=300` for a scripted, deterministic scene (used to make the media in this README).

## Tests

```
node --test
```

The suite needs Node 20 or newer and nothing else. It covers the simulation core (water conservation in a closed box, terrain plus sediment conservation, flow goes downhill including diagonally, lakes stay level, open edges account for every drop, thermal erosion flattens slopes above the talus angle and leaves gentle ones alone, a one-cell pit fills without overshooting, hard rock resists, the bed filter removes checkerboards without moving volume, determinism, no NaN after hundreds of steps with extreme inputs), the noise functions, terrain presets and canyon terraces, brushes, URL hash round trips, shading (including shorelines that follow the ground), the generated shaders and repository hygiene. CI runs it on Ubuntu and Windows with Node 20 and 22.

## License

[MIT](https://github.com/chasebuilds/delta-sim/blob/main/LICENSE)
