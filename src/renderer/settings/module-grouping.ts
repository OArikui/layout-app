// Module picker grouping setting (`ui.moduleGrouping`). Pure helpers.

export const MODULE_GROUPING_KEY = 'ui.moduleGrouping';

export const MODULE_GROUPING_VALUES = ['auto', 'flat', 'by-pack'] as const;
export type ModuleGrouping = (typeof MODULE_GROUPING_VALUES)[number];
export type EffectiveModuleGrouping = 'flat' | 'by-pack';

export function coerceModuleGrouping(value: unknown): ModuleGrouping {
  return typeof value === 'string' && (MODULE_GROUPING_VALUES as readonly string[]).includes(value)
    ? (value as ModuleGrouping)
    : 'auto';
}

/** `auto` groups only when more than one pack is registered. */
export function effectiveModuleGrouping(
  value: unknown,
  registeredPackCount: number,
): EffectiveModuleGrouping {
  const mode = coerceModuleGrouping(value);
  if (mode === 'flat') return 'flat';
  if (mode === 'by-pack') return 'by-pack';
  return registeredPackCount > 1 ? 'by-pack' : 'flat';
}
