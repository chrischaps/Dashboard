import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { IMAGES_MAX, TEXT_MAX_LENGTH, type SkillInput } from '@signal/shared';
import { imageFiles, refuseImage, thumbOf, uploadImage, type KeptImage } from './uploads';

// The two inputs a request needs (#104): paragraphs, and pictures.

/** A `text` input: a textarea that grows with what's written, and a count near the limit. */
export function TextField({
  id,
  input,
  value,
  placeholder,
  onChange,
}: {
  id: string;
  input: SkillInput;
  value: string;
  /** A quiet line in the empty field (#107's pane). */
  placeholder?: string;
  onChange: (v: string) => void;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  const max = input.maxLength ?? TEXT_MAX_LENGTH;
  // Grow to fit: reset, then take the content's height (the CSS caps it and scrolls past that).
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [value]);
  const near = value.length > max * 0.8;
  return (
    <>
      <textarea
        id={id}
        ref={area}
        className="run-text"
        rows={4}
        required={input.required}
        maxLength={max}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={`${id}-count`}
      />
      <span id={`${id}-count`} className="run-count label" data-near={near || undefined}>
        {value.length.toLocaleString()} / {max.toLocaleString()}
      </span>
    </>
  );
}

interface Picked {
  key: number;
  name: string;
  /** An object URL of the file itself: the thumbnail never round-trips through signald. */
  url: string;
  state: 'uploading' | 'kept' | 'refused';
  id?: string;
  size?: string;
  error?: string;
  /** A small JPEG of it, kept so a saved draft can show it again after a reload (#107). */
  thumb?: string;
}

/**
 * An `images` input: paste (Ctrl V anywhere in the form), drop or pick, each uploaded at once
 * and shown as a thumbnail with a remove button. Its value is the ids of the ones kept;
 * `onBusy` says while any is still on its way, so the run can't start without it.
 */
export function ImagesField({
  id,
  input,
  takesPaste,
  initial,
  onChange,
  onKept,
  onBusy,
}: {
  id: string;
  input: SkillInput;
  /** The first images field takes what's pasted into the form. */
  takesPaste: boolean;
  /** Pictures already uploaded, from a saved draft (#107): shown by their kept thumbnails. */
  initial?: KeptImage[];
  onChange: (ids: string[]) => void;
  /** The kept pictures in full, for a draft to save. */
  onKept?: (kept: KeptImage[]) => void;
  onBusy: (busy: boolean) => void;
}) {
  const max = input.max ?? IMAGES_MAX;
  // Restored pictures take keys 0…n-1; added ones count on from there.
  const nextKey = useRef(initial?.length ?? 0);
  const [picked, setPicked] = useState<Picked[]>(() =>
    (initial ?? []).map((k, key) => ({
      key,
      name: k.name,
      url: k.thumb ?? '',
      state: 'kept',
      id: k.id,
      size: k.size,
      thumb: k.thumb,
    })),
  );
  const [over, setOver] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const urls = useRef(new Set<string>());

  const kept = picked.filter((p) => p.state === 'kept').map((p) => p.id!);
  const busy = picked.some((p) => p.state === 'uploading');
  const keptKey = kept.join(',');
  useEffect(() => onChange(keptKey ? keptKey.split(',') : []), [keptKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => onBusy(busy), [busy]); // eslint-disable-line react-hooks/exhaustive-deps
  const keptFull = picked
    .filter((p) => p.state === 'kept')
    .map((p): KeptImage => ({ id: p.id!, name: p.name, size: p.size ?? '', thumb: p.thumb }));
  const keptFullKey = JSON.stringify(keptFull.map((k) => [k.id, !!k.thumb]));
  useEffect(() => onKept?.(keptFull), [keptFullKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);

  const update = (key: number, patch: Partial<Picked>) =>
    setPicked((all) => all.map((p) => (p.key === key ? { ...p, ...patch } : p)));

  const add = (files: File[]) => {
    setNote(null);
    const room = max - picked.filter((p) => p.state !== 'refused').length;
    if (files.length > room)
      setNote(`${input.label} takes ${max}; ${files.length - Math.max(room, 0)} left out`);
    for (const file of files.slice(0, Math.max(room, 0))) {
      const key = nextKey.current++;
      const url = URL.createObjectURL(file);
      urls.current.add(url);
      const refused = refuseImage(file, input);
      setPicked((all) => [
        ...all,
        {
          key,
          url,
          name: file.name || 'pasted image',
          state: refused ? 'refused' : 'uploading',
          error: refused ?? undefined,
        },
      ]);
      if (refused) continue;
      uploadImage(file).then(
        (u) => {
          update(key, { state: 'kept', id: u.id, size: `${u.width} × ${u.height}` });
          if (onKept) void thumbOf(file).then((thumb) => thumb && update(key, { thumb }));
        },
        (e: unknown) =>
          update(key, { state: 'refused', error: e instanceof Error ? e.message : String(e) }),
      );
    }
  };

  const remove = (p: Picked) => {
    URL.revokeObjectURL(p.url);
    urls.current.delete(p.url);
    setPicked((all) => all.filter((q) => q.key !== p.key));
    setNote(null);
  };

  // Ctrl V a screenshot: the clipboard's image goes here, text pastes as usual.
  const addRef = useRef(add);
  useEffect(() => {
    addRef.current = add;
  });
  useEffect(() => {
    if (!takesPaste) return;
    const onPaste = (e: ClipboardEvent) => {
      const files = imageFiles(e.clipboardData);
      if (files.length === 0) return;
      e.preventDefault();
      addRef.current(files);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [takesPaste]);

  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    add(imageFiles(e.dataTransfer));
  };

  const full = picked.filter((p) => p.state !== 'refused').length >= max;
  return (
    <div
      className="run-images"
      data-over={over || undefined}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={drop}
    >
      {picked.length > 0 && (
        <ul className="run-thumbs" aria-label={`${input.label}, added`}>
          {picked.map((p) => (
            <li key={p.key} className="run-thumb" data-state={p.state}>
              {p.url ? <img src={p.url} alt={p.name} /> : <span className="run-thumb-none" />}
              <span className="run-thumb-say label" title={p.error}>
                {p.state === 'uploading' ? 'uploading…' : p.state === 'kept' ? p.size : p.error}
              </span>
              <button
                type="button"
                className="run-thumb-x"
                aria-label={`Remove ${p.name}`}
                onClick={() => remove(p)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {!full && (
        <button
          id={id}
          type="button"
          className="run-images-add"
          onClick={() => picker.current?.click()}
        >
          <span>
            {takesPaste ? 'paste a screenshot, ' : ''}drop images here, or <u>choose</u>
          </span>
          <span className="label">PNG · JPEG · GIF · WebP, up to {max}</span>
        </button>
      )}
      <input
        ref={picker}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        multiple
        hidden
        onChange={(e) => {
          add([...(e.target.files ?? [])]);
          e.target.value = '';
        }}
      />
      {note && <p className="run-images-note label">{note}</p>}
    </div>
  );
}
