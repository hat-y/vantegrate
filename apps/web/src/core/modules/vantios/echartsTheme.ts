import * as echarts from 'echarts/core';
import { BarChart, LineChart, PieChart } from 'echarts/charts';
import {
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';

let registered = false;

export function ensureEChartsRegistered(): typeof echarts {
  if (!registered) {
    echarts.use([
      BarChart,
      LineChart,
      PieChart,
      GridComponent,
      TooltipComponent,
      LegendComponent,
      TitleComponent,
      CanvasRenderer,
    ]);
    registered = true;
  }
  return echarts;
}

export interface ChartPalette {
  primary: string;
  primaryStrong: string;
  secondary: string;
  info: string;
  success: string;
  warning: string;
  textMain: string;
  textMuted: string;
  borderSubtle: string;
  borderStrong: string;
  surface: string;
}

function cssVar(styles: CSSStyleDeclaration | null, name: string, fallback: string): string {
  const value = styles?.getPropertyValue(name).trim();
  return value || fallback;
}

/**
 * Reads semantic design tokens from CSS custom properties at runtime so ECharts instances honor
 * tenant theme overrides with zero hardcoded color values in TS/TSX source.
 */
export function readChartPalette(): ChartPalette {
  const styles =
    typeof window !== 'undefined' && typeof getComputedStyle === 'function'
      ? getComputedStyle(document.documentElement)
      : null;

  return {
    primary: cssVar(styles, '--color-primary', 'Highlight'),
    primaryStrong: cssVar(styles, '--color-primary-strong', 'CanvasText'),
    secondary: cssVar(styles, '--color-secondary', 'Mark'),
    info: cssVar(styles, '--color-status-info', 'Highlight'),
    success: cssVar(styles, '--color-status-success', 'CanvasText'),
    warning: cssVar(styles, '--color-status-warning', 'Mark'),
    textMain: cssVar(styles, '--color-text-main', 'CanvasText'),
    textMuted: cssVar(styles, '--color-text-muted', 'GrayText'),
    borderSubtle: cssVar(styles, '--color-border-subtle', 'GrayText'),
    borderStrong: cssVar(styles, '--color-border-strong', 'GrayText'),
    surface: cssVar(styles, '--color-surface', 'Canvas'),
  };
}
