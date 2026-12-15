# Music Video Launcher

A browser app that turns a section of a song into a short, beat-synced 3D music video for social media.
Load a track, pick the 10–30 second section you want, and a vaporwave highway scene drives, pulses,
glitches and crumbles in time with the music. Export an MP4 sized for TikTok, Reels, Shorts, Instagram feed,
YouTube or Spotify Canvas.

## Using it

1. Open the site in **Chrome or Edge on a computer**. Video export uses the browser's built-in encoder (WebCodecs).
2. Click **Choose audio file** (or drag a song onto the page). The app finds the tempo, beats, kick and snare hits, and the drop.
3. Drag the pink section on the waveform to choose your clip. **Start clip before drop** puts the drop one bar in.
4. Press **Space** to play. Turn on **Click track** to check the beat grid. If the clicks are off, use the nudge buttons, ÷2 / ×2, or tap along with **T**.
5. Adjust the **Scene**, **Reactions** (what reacts to what, and how strongly) and **Finish** panels.
6. Pick an **Output** format and click **Export video**. The MP4 downloads when it's done.

Presets save the look and reactions (not the song) in your browser, so a whole release can share one style.

## Notes

- Everything runs in your browser. Songs never leave your computer.
- Rendering is frame by frame, so exports are smooth even if the live preview stutters.
- Chrome on Mac and Windows encodes AAC audio. Where AAC isn't available, the app falls back to Opus and says so.
- Spotify Canvas exports are silent, 3–8 seconds, 9:16 at 608×1080.

## Running it locally

No build step. Serve the folder with any static server, for example:

```
python3 -m http.server 8000
```

then open http://localhost:8000.

## Project layout

| Path | What it does |
|---|---|
| `js/audio.js` | Decoding, beat/tempo/hit/drop detection, demo track |
| `js/signals.js` | Turns analysis into reactive values at any moment |
| `js/scene.js` | The 3D scene (three.js), deterministic per frame |
| `js/post.js` | Bloom, color split, glitch, grain, scanlines, vignette |
| `js/export.js` | Frame-by-frame MP4 export (mediabunny) |
| `js/formats.js` | Social media output presets and safe zones |
| `js/main.js` | Interface, playback, timeline, presets |
| `vendor/` | three.js r170 and mediabunny, bundled so the site has no runtime dependencies |

## Roadmap

1. ~~Core: upload, beat detection, vaporwave scene, reactions, export~~
2. Looks: style switcher (neon edges, chrome, flat low-poly, retro low-res) and more finishing effects
3. Assets: pull CC0 models from Poly Haven / Poly Pizza, auto-simplify and repaint them in the palette
4. Prompt to scene: describe a scene and generate it
5. Extras: song title and lyric overlays, more scene types
