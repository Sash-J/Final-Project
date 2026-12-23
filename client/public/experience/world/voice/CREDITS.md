# Crew voices

Every spoken crew line in the studio was synthesised with **Kokoro-82M** (<https://huggingface.co/hexgrad/Kokoro-82M>),
an open-weight text-to-speech model released under the Apache License 2.0
(<https://www.apache.org/licenses/LICENSE-2.0>), run locally through kokoro-onnx (MIT,
<https://github.com/thewh1teagle/kokoro-onnx>). No real person's voice was recorded or cloned.

| Role | Kokoro voice | Accent | Speed |
| --- | --- | --- | --- |
| Director | `am_michael` | American | 0.95 |
| 1st AD | `af_heart` | American | 1.08 |
| Camera operator | `bm_george` | British | 1.0 |
| Playback | `bf_emma` | British | 1.05 |
| 2nd AC (slate) | `am_puck` | American | 1.1 |

Each clip was trimmed of silence, high-passed at 70 Hz and loudness-normalised to -16 LUFS, then encoded as
mono Opus in WebM (`.webm`, 40 kb/s). Where a line can't be played the studio falls back to the browser's speech voice.

`lines.json` maps `"Role|caption text"` (exactly as the page captions it) to a clip name. The 2nd AC's slate is recorded
for scenes 1, 4, 9 and 12, takes 1 to 9; any line without a recording falls back to the browser's speech voice.

To change a line, edit it in `index.html`, then re-render its clip and update `lines.json` with the same key.
