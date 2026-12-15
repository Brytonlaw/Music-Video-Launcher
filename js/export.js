// Frame-by-frame MP4 export (H.264 video + AAC audio when the browser supports it).
import {
  Output, Mp4OutputFormat, BufferTarget, CanvasSource, AudioBufferSource,
  QUALITY_HIGH, QUALITY_VERY_HIGH, getFirstEncodableVideoCodec, getFirstEncodableAudioCodec,
} from '../vendor/mediabunny.min.mjs';

// Cut the clip out of the song, resample to 48 kHz and add tiny fades so it doesn't click.
export async function sliceAudio(buffer, start, length, fadeOut = 0.35) {
  const sr = 48000;
  const ctx = new OfflineAudioContext(2, Math.ceil(length * sr), sr);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, 0);
  g.gain.linearRampToValueAtTime(1, 0.01);
  g.gain.setValueAtTime(1, Math.max(0.02, length - fadeOut));
  g.gain.linearRampToValueAtTime(0, length);
  src.connect(g).connect(ctx.destination);
  src.start(0, start, length);
  return await ctx.startRendering();
}

export async function exportVideo({ canvas, width, height, fps, duration, renderFrame, audio, quality, onProgress, signal }) {
  const videoCodec = await getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { width, height });
  if (!videoCodec) throw new Error('This browser cannot encode video. Please use the latest Chrome or Edge.');
  const q = quality === 'max' ? QUALITY_VERY_HIGH : QUALITY_HIGH;
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const video = new CanvasSource(canvas, { codec: videoCodec, quality: q, keyFrameInterval: 1 });
  output.addVideoTrack(video, { frameRate: fps });

  let audioSource = null, audioCodec = null;
  if (audio) {
    audioCodec = await getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: 2, sampleRate: 48000 });
    if (audioCodec) {
      audioSource = new AudioBufferSource({ codec: audioCodec, quality: QUALITY_HIGH });
      output.addAudioTrack(audioSource);
    }
  }

  await output.start();
  const total = Math.max(1, Math.round(duration * fps));
  try {
    for (let i = 0; i < total; i++) {
      if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
      renderFrame(i / fps);
      await video.add(i / fps, 1 / fps);
      onProgress?.((i + 1) / total);
      if (i % 4 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    if (audioSource) await audioSource.add(audio);
    await output.finalize();
  } catch (e) {
    try { await output.cancel(); } catch {}
    throw e;
  }
  return {
    blob: new Blob([output.target.buffer], { type: 'video/mp4' }),
    videoCodec,
    audioCodec,
  };
}
