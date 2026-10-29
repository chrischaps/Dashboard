import {
  IMAGE_MAX_BYTES,
  IMAGE_TYPES,
  UPLOAD_PATH,
  formatBytes,
  type SkillInput,
  type Upload,
} from '@signal/shared';
import { signalFetch } from '../../token';

// Pictures for a skill's `images` input (#104). Each is uploaded on its own as soon as it's
// added, so the run's request carries only the ids signald answered with.

/** Why a file can't be added before it's sent, or null when it can. signald checks again. */
export function refuseImage(file: Pick<File, 'type' | 'size'>, input: SkillInput): string | null {
  if (!(file.type in IMAGE_TYPES)) return 'only PNG, JPEG, GIF or WebP';
  const limit = input.maxBytes ?? IMAGE_MAX_BYTES;
  if (file.size > limit) return `${formatBytes(file.size)}, over the ${formatBytes(limit)} limit`;
  return null;
}

/** POSTs one picture; resolves to what signald kept, or throws with what it said. */
export async function uploadImage(file: File): Promise<Upload> {
  const form = new FormData();
  form.append('file', file, file.name || 'pasted.png');
  const res = await signalFetch(UPLOAD_PATH, { method: 'POST', body: form });
  const body = (await res.json().catch(() => ({}))) as Partial<Upload> & { error?: string };
  if (!res.ok || !body.id) throw new Error(body.error ?? `signald said ${res.status}`);
  return body as Upload;
}

/** The image files among what was pasted or dropped. */
export function imageFiles(list: DataTransfer | null): File[] {
  if (!list) return [];
  return [...list.files].filter((f) => f.type.startsWith('image/'));
}

/** A picture already uploaded, as a draft keeps it (#107): its id, and enough to show it. */
export interface KeptImage {
  id: string;
  name: string;
  /** `1366 × 768`. */
  size: string;
  /** A small JPEG data URL; signald never serves uploads back, so this is what a reload shows. */
  thumb?: string;
}

/** The longest side of a kept thumbnail, in pixels: a few KB each in local storage. */
const THUMB_SIDE = 240;

/** A small JPEG of an image file, or null where the browser can't draw one (tests). */
export async function thumbOf(file: Blob): Promise<string | null> {
  try {
    if (typeof createImageBitmap !== 'function') return null;
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, THUMB_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    return canvas.toDataURL('image/jpeg', 0.72);
  } catch {
    return null;
  }
}
