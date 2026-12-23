# The studio cast

The actor (`Female_Adult_07`), the director (`Male_Adult_07`), the 2nd AC who works the slate (`Male_Adult_10`)
and their animation clips
(`rocketbox-anims-female.glb`, `rocketbox-anims-male.glb`) are from the **Microsoft Rocketbox** avatar library
(<https://github.com/microsoft/Microsoft-Rocketbox>), MIT License, Copyright (c) 2020 Microsoft. The licence is
kept unchanged in [LICENSE-ROCKETBOX.md](LICENSE-ROCKETBOX.md).

The files are the `mid` level of the glTF conversion published by rocketbox-threejs
(<https://github.com/ch-bas/rocketbox-threejs>, release v0.2.1, MIT), checked against its published sha256 hashes.
They need three.js's `MeshoptDecoder` (EXT_meshopt_compression) and WebP texture support.

To recast: any other avatar from that release drops in by name (see `CAST` in `../index.html`); use the clip file
that matches the avatar's skeleton (female or male).
