# Credits and licenses

No real motorcycle brands, team names or logos are used. Rider names are fictional.

## Third-party assets (all CC0)

| Asset | File | Source | Author | License | Changes |
| --- | --- | --- | --- | --- | --- |
| Kloofendal 48d Partly Cloudy (Pure Sky) HDRI, 1k | `public/assets/sky/kloofendal_48d_partly_cloudy_puresky_1k.hdr` | https://polyhaven.com/a/kloofendal_48d_partly_cloudy_puresky | Greg Zaal (Poly Haven) | CC0 1.0 | None. Used as sky background and PBR environment map. |
| Asphalt 02, 1k JPG (diffuse, normal GL, ARM) | `public/assets/textures/asphalt_02_*_1k.jpg` | https://polyhaven.com/a/asphalt_02 | Poly Haven | CC0 1.0 | None. Road surface maps. |
| Aerial Grass Rock, 1k JPG (diffuse, normal GL, ARM) | `public/assets/textures/aerial_grass_rock_*_1k.jpg` | https://polyhaven.com/a/aerial_grass_rock | Poly Haven | CC0 1.0 | None. Grass run-off maps. |
| Leather 037, 1k JPG (normal GL, roughness) | `public/assets/textures/leather/leather_*.jpg` | https://ambientcg.com/a/Leather037 | Lennart Demes (ambientCG) | CC0 1.0 | Scaled to 512 px. Rider leathers and seat normal / roughness maps. |
| Tree renders used as billboard cut-outs: Fir Tree 01, Pine Tree 01, Tree Small 02, Jacaranda Tree, Island Tree 01 / 02 / 03, Fir Sapling, Shrub 02 | `public/assets/textures/trees/*.webp` | https://polyhaven.com/a/fir_tree_01, /pine_tree_01, /tree_small_02, /jacaranda_tree, /island_tree_01, /island_tree_02, /island_tree_03, /fir_sapling, /shrub_02 | Rob Tuytel, Rico Cilliers (Poly Haven) | CC0 1.0 | Preview renders cropped to single trees, resized and saved as WebP. Used as alpha-tested crossed-plane billboards. |

CC0 1.0 Universal: https://creativecommons.org/publicdomain/zero/1.0/

The road, grass and leather materials use a procedural placeholder texture from
`src/scene/procedural.ts` until the JPG set loads. If a file is missing, the
placeholder stays on screen. No third-party 3D mesh files are used: the bike,
the rider and the scenery are built in code from smooth lofted meshes, and the
trees are billboards made from the CC0 Poly Haven renders listed above.

## Original work (generated in code)

- Sky shader fallback (used before the HDRI loads) and PMREM lighting: `src/scene/CircuitView.ts`
- Canvas textures: sponsor boards, banners, grandstand crowd, pit facade, gravel, contact shadow, carbon-fibre weave, drilled brake rotor: `src/scene/procedural.ts`
- Sport bike and rider (lofted bodywork, per-rider livery and number plates, slick tires on forged wheels, drilled brake rotors, anodised forks, exhaust, helmet, leathers): `src/scene/BikeModel.ts`
- Track geometry, textured terrain, smooth mountain ring, kerbs, gravel traps, racing line, barriers, tire walls, sponsor boards, grandstand, pit building, gantry, start lamps, grid marks: `src/scene/CircuitView.ts`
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
