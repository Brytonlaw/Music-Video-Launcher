// Output presets for social platforms. Safe zones are fractions of the frame that
// app buttons and captions usually cover.
export const FORMATS = [
  {
    id: 'vertical', name: 'TikTok · Reels · Shorts · Stories', ratio: '9:16', w: 1080, h: 1920,
    min: 3, max: 60, def: 15, audio: true,
    safe: { top: 0.13, bottom: 0.22, left: 0.04, right: 0.15 },
  },
  {
    id: 'feed', name: 'Instagram / Facebook feed', ratio: '4:5', w: 1080, h: 1350,
    min: 3, max: 60, def: 15, audio: true,
    safe: { top: 0.06, bottom: 0.1, left: 0.04, right: 0.04 },
  },
  {
    id: 'square', name: 'Square post', ratio: '1:1', w: 1080, h: 1080,
    min: 3, max: 60, def: 15, audio: true,
    safe: { top: 0.05, bottom: 0.08, left: 0.04, right: 0.04 },
  },
  {
    id: 'landscape', name: 'YouTube · X · landscape', ratio: '16:9', w: 1920, h: 1080,
    min: 3, max: 60, def: 20, audio: true,
    safe: { top: 0.05, bottom: 0.14, left: 0.04, right: 0.04 },
  },
  {
    id: 'canvas', name: 'Spotify Canvas (loop, no audio)', ratio: '9:16', w: 608, h: 1080,
    min: 3, max: 8, def: 8, audio: false,
    safe: { top: 0.18, bottom: 0.3, left: 0.05, right: 0.05 },
  },
];

export const formatById = (id) => FORMATS.find((f) => f.id === id) || FORMATS[0];
