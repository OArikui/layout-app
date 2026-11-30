export const PALETTE_ROLES = [
  'base', 'surface', 'header', 'outline', 'text', 'textDim',
  'highlight', 'active', 'danger', 'warning', 'success',
] as const;

export type PaletteRole = (typeof PALETTE_ROLES)[number];
export type Palette = Record<PaletteRole, string>;

export const DEFAULT_PALETTE: Palette = {
  base: '#303030',
  surface: '#3d3d3d',
  header: '#303030',
  outline: '#1d1d1d',
  text: '#e6e6e6',
  textDim: '#9d9d9d',
  highlight: '#4772b3',
  active: '#5680c2',
  danger: '#d4524a',
  warning: '#e0a030',
  success: '#5aa469',
};

export const DARK_CONTRAST_PALETTE: Palette = {
  base: '#1a1a1a',
  surface: '#262626',
  header: '#1a1a1a',
  outline: '#000000',
  text: '#ffffff',
  textDim: '#b3b3b3',
  highlight: '#4772b3',
  active: '#5680c2',
  danger: '#d4524a',
  warning: '#e0a030',
  success: '#5aa469',
};
