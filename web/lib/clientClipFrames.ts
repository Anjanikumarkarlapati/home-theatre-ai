/**
 * Pure client-side video keyframe extractor using HTML5 `<video>` + `<canvas>`.
 * Samples 4–5 evenly-spaced compressed JPEG keyframes directly in the browser so
 * raw user video files NEVER leave the device (zero video storage, fast payload).
 */

export interface ExtractedClipFrame {
  imageBase64: string;
  mimeType: "image/jpeg";
}

export const MAX_CLIENT_VIDEO_BYTES = 45 * 1024 * 1024; // 45 MB local file safety cap

export const ALLOWED_CLIENT_VIDEO_MIMES = new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/x-m4v",
]);

export function isSupportedClipVideoFile(file: File): boolean {
  const mime = (file.type || "").toLowerCase().split(";")[0]?.trim() || "";
  if (ALLOWED_CLIENT_VIDEO_MIMES.has(mime)) return true;
  return /\.(mp4|webm|mov|m4v)$/i.test(file.name || "");
}

export async function extractKeyframesFromVideoFile(
  file: File,
  options?: { maxFrames?: number; maxWidth?: number; quality?: number }
): Promise<ExtractedClipFrame[]> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    throw new Error("Video frame extraction requires a browser environment.");
  }
  if (file.size > MAX_CLIENT_VIDEO_BYTES) {
    throw new Error("Video clip is too large (max 45 MB). Try a shorter clip or a screenshot.");
  }

  const maxFrames = Math.max(1, Math.min(6, options?.maxFrames ?? 4));
  const maxWidth = Math.max(320, Math.min(1024, options?.maxWidth ?? 720));
  const quality = Math.max(0.5, Math.min(0.9, options?.quality ?? 0.78));

  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = objectUrl;

  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error("Timed out loading video clip.")), 8000);
      video.onloadedmetadata = () => {
        window.clearTimeout(timeout);
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error("Could not decode this video format in browser. Try MP4/WebM or a screenshot."));
      };
    });

    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
    const sampleFractions =
      maxFrames === 1
        ? [0.25]
        : Array.from({ length: maxFrames }, (_, idx) => {
            // Sample across 10%..88% to avoid black intro/outro fades
            return 0.1 + (0.78 * idx) / (maxFrames - 1);
          });

    const sourceWidth = video.videoWidth || 640;
    const sourceHeight = video.videoHeight || 360;
    const scale = sourceWidth > maxWidth ? maxWidth / sourceWidth : 1;
    const targetW = Math.max(160, Math.round(sourceWidth * scale));
    const targetH = Math.max(90, Math.round(sourceHeight * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context unavailable.");

    const frames: ExtractedClipFrame[] = [];
    for (const frac of sampleFractions) {
      const targetTime = Math.min(Math.max(0.05, duration * frac), Math.max(0.05, duration - 0.05));
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 1800);
        const onSeeked = () => {
          window.clearTimeout(timer);
          video.removeEventListener("seeked", onSeeked);
          resolve();
        };
        video.addEventListener("seeked", onSeeked, { once: true });
        try {
          video.currentTime = targetTime;
        } catch {
          window.clearTimeout(timer);
          resolve();
        }
      });

      ctx.drawImage(video, 0, 0, targetW, targetH);
      const dataUrl = canvas.toDataURL("image/jpeg", quality);
      const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] || "" : "";
      if (base64.length > 200) {
        frames.push({ imageBase64: base64, mimeType: "image/jpeg" });
      }
    }

    if (frames.length === 0) {
      throw new Error("Could not extract any readable frames from that video.");
    }
    return frames;
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(objectUrl);
  }
}
