// Pure module-pack id helpers shared by the registry, layout store and tests.
// No DOM or Node dependencies: safe for the pure layout layer.

export const BUILTIN_PACK_ID = 'builtin';

export interface EditorIdLike {
  id: string;
  packId?: string;
}

/**
 * Canonical internal id: `<packId>/<localId>`. Legacy plain ids belong to the
 * built-in pack (`note` -> `builtin/note`).
 */
export function qualifiedEditorId(id: string): string {
  const slash = id.indexOf('/');
  if (slash > 0 && slash < id.length - 1) return id;
  return `${BUILTIN_PACK_ID}/${id}`;
}

/**
 * Stored id used in layouts, dropdown values and per-module settings keys.
 * Built-ins stay plain for backward compatibility; other packs are qualified.
 */
export function storedEditorId(id: string): string {
  const qualified = qualifiedEditorId(id);
  const prefix = `${BUILTIN_PACK_ID}/`;
  return qualified.startsWith(prefix) ? qualified.slice(prefix.length) : qualified;
}

export function editorPackId(def: Pick<EditorIdLike, 'packId'>): string {
  return def.packId ?? BUILTIN_PACK_ID;
}

/** Stored id for a module definition. */
export function editorRef(def: EditorIdLike): string {
  return storedEditorId(`${editorPackId(def)}/${def.id}`);
}
