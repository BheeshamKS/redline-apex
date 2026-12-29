# Credits and licenses

No real motorcycle brands, team names or logos are used. Rider names are fictional.

## Third-party assets (all CC0)

| Asset | File | Source | Author | License | Changes |
| --- | --- | --- | --- | --- | --- |
| Kloofendal 48d Partly Cloudy (Pure Sky) HDRI, 1k | `public/assets/sky/kloofendal_48d_partly_cloudy_puresky_1k.hdr` | https://polyhaven.com/a/kloofendal_48d_partly_cloudy_puresky | Greg Zaal (Poly Haven) | CC0 1.0 | None. Used as sky background and PBR environment map. |
| Asphalt 02, 1k JPG (diffuse, normal GL, ARM) | `public/assets/textures/asphalt_02_*_1k.jpg` | https://polyhaven.com/a/asphalt_02 | Poly Haven | CC0 1.0 | None. Road surface maps. |
| Aerial Grass Rock, 1k JPG (diffuse, normal GL, ARM) | `public/assets/textures/aerial_grass_rock_*_1k.jpg` | https://polyhaven.com/a/aerial_grass_rock | Poly Haven | CC0 1.0 | None. Grass run-off maps. |

CC0 1.0 Universal: https://creativecommons.org/publicdomain/zero/1.0/

The road and grass materials use a procedural placeholder texture from
`src/scene/procedural.ts` until the JPG set loads. If a file is missing, the
placeholder stays on screen. No third-party 3D models are used: every bike, rider
and scenery object is built in code.

## Original work (generated in code)

- Sky shader fallback (used before the HDRI loads) and PMREM lighting: `src/scene/CircuitView.ts`
- Canvas textures: sponsor boards, banners, grandstand crowd, pit facade, gravel, contact shadow: `src/scene/procedural.ts`
- Sport bike and rider (bodywork, wheels, fork, exhaust, helmet, leathers): `src/scene/BikeModel.ts`
- Track geometry, terrain, mountains, kerbs, gravel traps, racing line, barriers, tire walls, sponsor boards, grandstand, pit building, gantry, start lamps, grid marks, trees: `src/scene/CircuitView.ts`
- Particle effects (tire smoke, dust, crash burst, boost): `src/scene/Effects.ts`
- Circuit layout and elevation: `src/game/circuitTrack.ts`
- Audio (engine, wind, tyres, crash, beeps) is synthesised in `src/audio/GameAudio.ts`. No sample files.
- Fonts: system fonts only (no font files shipped).

## Software dependencies

| Package | Version | License | Use |
| --- | --- | --- | --- |
| three | 0.188.0 | MIT | 3D renderer, RGBE loader, geometry merge utility |
| @dimforge/rapier3d-compat | 0.21.0 | Apache-2.0 | Barrier collisions (WASM) |
| vite | 8.4.6 | MIT | Dev server and static build |
| typescript | 7.1.2 | Apache-2.0 | Type checking |

Exact installed versions are in `package-lock.json`.
