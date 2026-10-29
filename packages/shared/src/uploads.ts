// --- #104: long text and pictures as skill inputs -----------------------------------------
//
// A request is paragraphs and screenshots. A skill's `text` input takes the paragraphs and its
// `images` input the pictures (`SkillInput`). The form uploads each picture first, through
// `POST /api/uploads` (multipart, token required), and sends the run only the ids it got back.
// signald keeps the file as `~/.signal/uploads/<sha256>.<ext>`, a name it chose, and hands the
// run absolute paths, so the agent can Read them.

/** Where the UI uploads a picture (token required): `multipart/form-data`, the file as `file`. */
export const UPLOAD_PATH = '/api/uploads';

/** The pictures an upload may be, by what their bytes say, never by their name. */
export const IMAGE_TYPES = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
} as const;
export type ImageType = keyof typeof IMAGE_TYPES;

/** The most bytes one picture may be, and the default for an `images` input's `maxBytes`. */
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
/** How many pictures an `images` input takes when it doesn't say. */
export const IMAGES_MAX = 4;
/** How long a `text` input may be when it doesn't say, and the longest it may ask for. */
export const TEXT_MAX_LENGTH = 20_000;
export const TEXT_MAX_LENGTH_CAP = 100_000;

/** Response of `POST /api/uploads`: 201, or 200 when the same bytes were already there. */
export interface Upload {
  /** `<sha256>.<ext>`, the file's name; a run's `images` input lists these. */
  id: string;
  /** Absolute, with `/`. */
  path: string;
  type: ImageType;
  bytes: number;
  width: number;
  height: number;
}

/** An upload id as signald makes them: 64 hex digits and the type's extension. */
export const UPLOAD_ID = /^[0-9a-f]{64}\.(png|jpg|gif|webp)$/;

/** `5 MB`, `840 KB`: a size the way the limits are written. */
export function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${+(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} bytes`;
}
