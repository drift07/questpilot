export interface SampledKeyframe {
  timestampSec: number;
  imageBase64: string;
}

/**
 * Hardware-accelerated sparse keyframe sampler.
 * Seeks to N evenly spaced points in a local video file and grabs lightweight 640x360 JPEGs
 * without transcoding or uploading gigabytes of video—keeping local CPU usage minimal.
 */
export async function sampleLocalVideoKeyframes(
  file: File,
  frameCount = 6,
  onProgress?: (pct: number) => void,
): Promise<{ frames: SampledKeyframe[]; objectUrl: string; durationSec: number }> {
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.src = objectUrl;
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';

  const canvas = document.createElement('canvas');

  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error('Browser could not decode this video format.'));
    });

    const durationSec = Math.max(1, Number.isFinite(video.duration) ? video.duration : 60);
    const count = Math.max(2, Math.min(10, frameCount));
    const scale = Math.min(1, 640 / Math.max(video.videoWidth || 1280, 1));
    canvas.width = Math.max(160, Math.round((video.videoWidth || 1280) * scale));
    canvas.height = Math.max(90, Math.round((video.videoHeight || 720) * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable.');

    const frames: SampledKeyframe[] = [];
    for (let i = 0; i < count; i++) {
      const targetSec = Math.min(durationSec - 0.2, Math.max(0.2, (durationSec * (i + 0.5)) / count));
      await seekTo(video, targetSec);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const imageBase64 = canvas.toDataURL('image/jpeg', 0.6).split(',')[1] || '';
      if (imageBase64) {
        frames.push({ timestampSec: Math.round(targetSec), imageBase64 });
      }
      onProgress?.(Math.round(((i + 1) / count) * 100));
    }
    return { frames, objectUrl, durationSec };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  } finally {
    // Frees the hardware decoder and frame memory now instead of at the next garbage collection.
    video.onerror = null;
    video.removeAttribute('src');
    video.load();
    canvas.width = 0;
  }
}

function seekTo(video: HTMLVideoElement, seconds: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const settle = (finish: () => void) => {
      window.clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      finish();
    };
    const onSeeked = () => settle(resolve);
    const timer = window.setTimeout(
      () => settle(() => reject(new Error('This video took too long to seek. Try an MP4 file.'))),
      15_000,
    );
    video.addEventListener('seeked', onSeeked);
    video.currentTime = seconds;
  });
}
