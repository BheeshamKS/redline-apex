# Credits and licenses

No real motorcycle brands, team names or logos are used. Rider names are fictional.

## Third-party assets (all CC0)

| Asset | File | Source | Author | License | Changes |
| --- | --- | --- | --- | --- | --- |
| Kloofendal 48d Partly Cloudy (Pure Sky) HDRI, 1k | `public/assets/sky/kloofendal_48d_partly_cloudy_puresky_1k.hdr` | https://polyhaven.com/a/kloofendal_48d_partly_cloudy_puresky | Greg Zaal (Poly Haven) | CC0 1.0 | None. Used as sky background and PBR environment map. |
| Asphalt 02, 1k JPG (diffuse, normal GL, ARM) | `public/assets/textures/asphalt_02_*_1k.jpg` | https://polyhaven.com/a/asphalt_02 | Poly Haven | CC0 1.0 | None. Road surface maps. |
| Aerial Grass Rock, 1k JPG (diffuse, normal GL, ARM) | `public/assets/textures/aerial_grass_rock_*_1k.jpg` | https://polyhaven.com/a/aerial_grass_rock | Poly Haven | CC0 1.0 | None. Grass run-off maps. |
| Race motorcycle (Starter Kit Racing) | `public/assets/models/vehicle-motorcycle.glb` | https://github.com/KenneyNL/Starter-Kit-Racing/blob/main/models/vehicle-motorcycle.glb | Kenney (kenney.nl) | CC0 1.0 | None. Wheel and fork nodes are re-parented at runtime for steering. The palette texture is recoloured per racer in code. |
| Kenney colour map for the motorcycle | `public/assets/models/Textures/colormap.png` | https://github.com/KenneyNL/Starter-Kit-Racing/blob/main/models/Textures/colormap.png | Kenney (kenney.nl) | CC0 1.0 | None. Recoloured in memory per racer. |
| Male LongSleeve character (Animated Men Pack) | `public/assets/models/rider.glb` | https://quaternius.com/packs/animatedmen.html (GLB mirror: https://huggingface.co/datasets/codepawl/quaternius-glb) | Quaternius (quaternius.com) | CC0 1.0 | Loaded in the "Man_Sitting" clip, then posed in code as a rider. Shirt and trousers are recoloured per racer. |

CC0 1.0 Universal: https://creativecommons.org/publicdomain/zero/1.0/

The road and grass materials use a procedural placeholder texture from
`src/scene/procedural.ts` until the JPG set loads. If a file is missing, the
placeholder stays on screen. If a bike or rider GLB fails to load, the game uses
the procedural placeholder bike from `src/scene/PlaceholderBike.ts`.

## Original work (generated in code)

- Sky shader fallback (used before the HDRI loads) and PMREM lighting: `src/scene/CircuitView.ts`
- Placeholder textures (asphalt, grass, start-line checker, gantry banner): `src/scene/procedural.ts`
- Helmet on the GLB rider (shell, stripe, visor): `src/scene/BikeModel.ts`
- Fallback placeholder bike and rider (used if a GLB fails to load): `src/scene/PlaceholderBike.ts` (Three.js primitives)
- Track geometry, kerbs, barriers, gantry, start lamps, grid marks, trees: `src/scene/CircuitView.ts`
- Circuit layout and elevation: `src/game/circuitTrack.ts`
- Audio (engine, wind, tyres, crash, beeps) is synthesised in `src/audio/GameAudio.ts`. No sample files.
- Fonts: system fonts only (no font files shipped).

## Software dependencies

| Package | Version | License | Use |
| --- | --- | --- | --- |
| three | 0.188.0 | MIT | 3D renderer, post-processing (bloom), RGBE loader |
| @dimforge/rapier3d-compat | 0.21.0 | Apache-2.0 | Barrier collisions (WASM) |
| vite | 8.4.6 | MIT | Dev server and static build |
| typescript | 7.1.2 | Apache-2.0 | Type checking |

Exact installed versions are in `package-lock.json`.
