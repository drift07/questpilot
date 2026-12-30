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

  await new Promise<void>((resolve, reject) => {
    video.onloadedmetadata = () => resolve();
    video.onerror = () => reject(new Error('Browser could not decode this video format.'));
  });

  const durationSec = Math.max(1, video.duration || 60);
  const count = Math.max(2, Math.min(10, frameCount));
  const canvas = document.createElement('canvas');
  const maxW = 640;
  const scale = Math.min(1, maxW / Math.max(video.videoWidth || 1280, 1));
  canvas.width = Math.max(160, Math.round((video.videoWidth || 1280) * scale));
  canvas.height = Math.max(90, Math.round((video.videoHeight || 720) * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable.');

  const frames: SampledKeyframe[] = [];

  for (let i = 0; i < count; i++) {
    const ratio = (i + 0.5) / count;
    const targetSec = Math.min(durationSec - 0.2, Math.max(0.2, durationSec * ratio));

    await new Promise<void>((resolve) => {
      const onSeeked = () => {
        video.removeEventListener('seeked', onSeeked);
        resolve();
      };
      video.addEventListener('seeked', onSeeked);
      video.currentTime = targetSec;
    });

    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.6);
    const imageBase64 = dataUrl.split(',')[1] || '';
    if (imageBase64) {
      frames.push({ timestampSec: Math.round(targetSec), imageBase64 });
    }
    onProgress?.(Math.round(((i + 1) / count) * 100));
  }

  return { frames, objectUrl, durationSec };
}
