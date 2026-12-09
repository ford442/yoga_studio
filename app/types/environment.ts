export type EnvironmentId =
  | 'none'
  | 'zendo-dawn'
  | 'temple-dawn'
  | 'forest-shafts'
  | 'candle-altar'
  | 'mist-mandala'
  | 'cosmic-bokeh'
  | 'lotus-water'
  | 'stone-wabi'
  | 'twilight-sky'
  | 'void-nearblack'
  | 'linen-veil';

export type EnvironmentOverride = EnvironmentId | 'auto';

export interface Environment {
  id: EnvironmentId;
  label: string;
  emoji: string;
  /** Static asset under public/backgrounds/ */
  imageSrc?: string;
  /** CSS gradient fallback when no image */
  gradientCss?: string;
  /** Photo layer opacity (0.3–0.7) */
  opacity: number;
  /**
   * Blend of the theme/chakra tint and colour grade onto the photo. The photo
   * itself is drawn `normal` over the near-black base (any other mode against
   * black just yields black); the scene canvas then screen-blends over it.
   */
  blendMode: 'normal' | 'multiply' | 'soft-light' | 'overlay';
  /** Gentle Ken Burns drift */
  kenBurns?: boolean;
  /** Tint overlay follows theme (0=Cosmic, 1=Golden, 2=Ocean, 3=…) */
  tintByTheme?: boolean;
  /** Tint overlay follows breath chakra phase */
  tintByChakra?: boolean;
  /** Mean Rec.709 luminance from manifest.json (0..1) for future auto-exposure. */
  averageLuminance?: number;
  /**
   * Colour temperature of the plate's mean colour, (r − b) / max(r, g, b):
   * −1 cool/blue .. +1 warm/amber. Drives the colour grade in
   * `app/lib/visualComposition.ts`. Required for every plate but `none`.
   */
  warmth?: number;
}
