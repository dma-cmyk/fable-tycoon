import type { PublicState } from '../../core/engine';
import type {} from '../../core/types';
import { h } from '../dom';
import { displayPlayerName, formatOkuCompactShort } from '../format';
import { resolvePlayerChartColors } from '../playerChartColors';
import {
  historyRoundLabels,
  pointIndexForRound,
  yearMonthOfRound,
  type ChronicleKind,
} from '../assetChronicle';

/** チャートに渡す 1 点（`assetHistory` の 1 ラウンド、または最終資産）。 */
export interface AssetChartPoint {
  index: number;
  round: number;
  totals: number[];
  /** 同じ月の現金（席順）。旧セーブ・旧ホストの月は null。 */
  cash?: Array<number | null>;
  final?: boolean;
}

/** 内訳の 1 帯。`from` から `to` までを塗る（負の現金は 0 の下へ）。 */
export interface AssetBreakdownBand {
  kind: 'property' | 'cash' | 'debt';
  from: number;
  to: number;
}

/** 総資産と現金から、物件（時価）・現金・借金の帯を決める。 */
export function assetBreakdownBands(total: number, cash: number): AssetBreakdownBand[] {
  const property = total - cash;
  const bands: AssetBreakdownBand[] = [{ kind: 'property', from: 0, to: property }];
  if (cash >= 0) bands.push({ kind: 'cash', from: property, to: total });
  else bands.push({ kind: 'debt', from: cash, to: 0 });
  return bands;
}

export interface AssetScale {
  min: number;
  max: number;
  step: number;
  tickCount: number;
}

/** Y 軸の目盛り。総資産と（内訳表示なら）現金の両方が入る範囲を返す。 */
export function computeAssetScale(values: readonly number[], targetIntervals: number): AssetScale {
  const finite = values.filter((value) => Number.isFinite(value));
  let min = Math.min(0, ...finite);
  let max = Math.max(1, ...finite);
  if (max - min < 10) max = min + 10;
  const step = niceStep((max - min) / Math.max(1, targetIntervals));
  min = Math.floor(min / step) * step;
  max = Math.ceil(max / step) * step;
  if (max <= min) max = min + step;
  return { min, max, step, tickCount: Math.max(1, Math.round((max - min) / step)) };
}

export function assetXAt(index: number, pointCount: number, padLeft: number, plotW: number): number {
  return padLeft + (pointCount <= 1 ? plotW / 2 : (index / (pointCount - 1)) * plotW);
}

export function assetYAt(value: number, scale: AssetScale, padTop: number, plotH: number): number {
  return padTop + plotH - ((value - scale.min) / (scale.max - scale.min)) * plotH;
}

/** この記録に内訳（現金）が 1 点でもあるか。 */
export function hasAssetBreakdown(state: PublicState): boolean {
  return (state.cashHistory ?? []).some((row) => row.some((value) => typeof value === 'number' && Number.isFinite(value)));
}

/** 線の上に置く印。`pointIndex` は `AssetChartPoint.index`。 */
export interface AssetChartMarker {
  id: string;
  pointIndex: number;
  kind: ChronicleKind;
  playerIds?: readonly number[];
  /** 印が指す出来事の月（間引きで点の月とずれることがある）。 */
  round?: number;
}

export interface AssetChartSelection {
  pointIndex: number;
  markerId: string | null;
  point: AssetChartPoint;
  pinned: boolean;
  source: 'hover' | 'pick' | 'api';
}

export interface AssetChartOptions {
  canvas: HTMLCanvasElement;
  state: PublicState;
  finalAssets?: number[];
  markers?: readonly AssetChartMarker[];
  /** ログの記録が始まったラウンド（それ以前は印が無い）。 */
  recordedFromRound?: number | null;
  /** この席の現金・物件を積み上げで塗る。null なら総資産の線だけ。 */
  breakdownPlayerId?: number | null;
  onSelect?: (selection: AssetChartSelection | null) => void;
  /** 幅が変わったとき（印の数を選び直すため）。 */
  onResize?: () => void;
}

export interface AssetChartHandle {
  redraw(): void;
  setMarkers(markers: readonly AssetChartMarker[]): void;
  setSelection(pointIndex: number | null, markerId?: string | null): void;
  setBreakdown(playerId: number | null): void;
  selection(): { pointIndex: number | null; markerId: string | null };
  markerPositions(): Array<{ id: string; x: number; y: number }>;
  destroy(): void;
}

const FONT = "'Noto Sans JP', 'M PLUS Rounded 1c', system-ui, sans-serif";

const KIND_VAR: Readonly<Record<ChronicleKind, string>> = {
  event: '--terra',
  monopoly: '--mustard-3',
  buyout: '--sea-2',
  piper: '--verm-2',
  skill: '--green-2',
  goal: '--mustard',
  swing: '--ink-3',
  rank: '--ink-0',
};

const KIND_FALLBACK: Readonly<Record<ChronicleKind, string>> = {
  event: '#c4623f',
  monopoly: '#8a6210',
  buyout: '#2c7474',
  piper: '#9c2a1d',
  skill: '#5c7a3a',
  goal: '#d9a62e',
  swing: '#57442f',
  rank: '#241a12',
};

const KIND_GLYPH: Readonly<Record<ChronicleKind, string>> = {
  event: '事',
  monopoly: '独',
  buyout: '買',
  piper: '取',
  skill: '技',
  goal: '到',
  swing: '動',
  rank: '位',
};

function cssVar(el: HTMLElement, name: string, fallback: string): string {
  try {
    if (typeof getComputedStyle !== 'function') return fallback;
    const value = getComputedStyle(el).getPropertyValue(name).trim();
    return value || fallback;
  } catch {
    return fallback;
  }
}

export function buildAssetChartPoints(state: PublicState, finalAssets?: number[]): AssetChartPoint[] {
  const history = state.assetHistory;
  const labels = historyRoundLabels(state.round, history.length);
  const cashRow = (index: number): Array<number | null> | undefined => {
    const row = state.cashHistory?.[index];
    return row?.map((value) => (typeof value === 'number' && Number.isFinite(value) ? value : null));
  };
  const points: AssetChartPoint[] = history.map((totals, index) => ({
    index,
    round: labels[index] ?? index,
    totals: totals.slice(),
    cash: cashRow(index),
  }));
  if (finalAssets && finalAssets.length > 0) {
    const last = points[points.length - 1];
    const finalCash = state.cashHistory ? state.players.map((player) => player.cash) : undefined;
    const totalsChanged =
      !last || finalAssets.some((value, index) => Math.abs((last.totals[index] ?? 0) - value) > 0.5);
    const cashChanged =
      !last ||
      (finalCash !== undefined &&
        finalCash.some((value, index) => Math.abs((last.cash?.[index] ?? value) - value) > 0.5));
    if (totalsChanged || cashChanged) {
      points.push({
        index: points.length,
        round: last?.round ?? 0,
        totals: finalAssets.slice(),
        cash: finalCash,
        final: true,
      });
    }
  }
  return points;
}

/** Draws one line per player over the assetHistory rounds. Pure canvas 2D, DPR aware. */
export function createAssetChart(options: AssetChartOptions): AssetChartHandle {
  const { canvas, state } = options;
  let markers = options.markers ? [...options.markers] : [];
  let recordedFromRound = options.recordedFromRound ?? null;
  let breakdownPlayerId = options.breakdownPlayerId ?? null;
  let points = buildAssetChartPoints(state, options.finalAssets);
  let valuesByPlayer: number[][] = state.players.map((_, playerIndex) =>
    points.map((point) => point.totals[playerIndex] ?? 0),
  );
  let cashByPlayer: Array<Array<number | null>> = state.players.map((_, playerIndex) =>
    points.map((point) => point.cash?.[playerIndex] ?? null),
  );
  let colors = resolvePlayerChartColors(state.players);
  let pinnedPoint: number | null = null;
  let pinnedMarker: string | null = null;
  let hoverPoint: number | null = null;
  let hoverMarkerId: string | null = null;
  let lastNotified = '';
  let destroyed = false;
  let positions: Array<{ id: string; x: number; y: number }> = [];
  let layout: {
    padLeft: number;
    padTop: number;
    padBottom: number;
    plotW: number;
    plotH: number;
    cssWidth: number;
    cssHeight: number;
    pointCount: number;
    xAt: (index: number) => number;
    yAt: (value: number) => number;
  } | null = null;

  const palette = () => ({
    paper: cssVar(canvas, '--paper-0', '#f7efdd'),
    ink: cssVar(canvas, '--ink', '#2b2118'),
    ink4: cssVar(canvas, '--ink-4', '#75624a'),
    rule: cssVar(canvas, '--rule-faint', 'rgba(43,33,24,0.16)'),
    ruleSoft: cssVar(canvas, '--rule-soft', 'rgba(43,33,24,0.34)'),
    mustard: cssVar(canvas, '--mustard-2', '#b07f17'),
  });

  const markerById = (id: string | null): AssetChartMarker | null =>
    id === null ? null : markers.find((marker) => marker.id === id) ?? null;

  const effective = (): { pointIndex: number | null; markerId: string | null; pinned: boolean } => {
    if (hoverMarkerId !== null) return { pointIndex: hoverPoint, markerId: hoverMarkerId, pinned: false };
    if (hoverPoint !== null) return { pointIndex: hoverPoint, markerId: null, pinned: false };
    return { pointIndex: pinnedPoint, markerId: pinnedMarker, pinned: true };
  };

  const notify = (source: 'hover' | 'pick' | 'api'): void => {
    if (!options.onSelect) return;
    const current = effective();
    const key = `${current.pointIndex ?? ''}:${current.markerId ?? ''}:${current.pinned}`;
    if (key === lastNotified) return;
    lastNotified = key;
    if (current.pointIndex === null || !points[current.pointIndex]) {
      options.onSelect(null);
      return;
    }
    options.onSelect({
      pointIndex: current.pointIndex,
      markerId: current.markerId,
      point: points[current.pointIndex],
      pinned: current.pinned,
      source,
    });
  };

  const draw = (): void => {
    if (destroyed) return;
    const rect = canvas.getBoundingClientRect();
    const cssWidth = Math.max(240, Math.round(rect.width || 560));
    const cssHeight = Math.max(110, Math.round(rect.height || 190));
    const dpr = Math.min(3, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
    if (canvas.width !== Math.round(cssWidth * dpr) || canvas.height !== Math.round(cssHeight * dpr)) {
      canvas.width = Math.round(cssWidth * dpr);
      canvas.height = Math.round(cssHeight * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);
    const paint = palette();
    const kindColors = new Map<ChronicleKind, string>();
    ctx.fillStyle = paint.paper;
    ctx.fillRect(0, 0, cssWidth, cssHeight);

    if (points.length === 0) {
      ctx.fillStyle = paint.ink4;
      ctx.font = `600 13px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('まだ資産推移がありません', cssWidth / 2, cssHeight / 2);
      layout = null;
      positions = [];
      return;
    }

    const allValues = points.flatMap((point) => point.totals);
    const breakdownIndex =
      breakdownPlayerId === null ? null : state.players.findIndex((player) => player.id === breakdownPlayerId);
    if (breakdownIndex !== null && breakdownIndex >= 0) {
      points.forEach((point) => {
        const cash = point.cash?.[breakdownIndex];
        if (typeof cash !== 'number') return;
        allValues.push(cash, (point.totals[breakdownIndex] ?? 0) - cash);
      });
    }
    let min = Math.min(0, ...allValues);
    let max = Math.max(1, ...allValues);
    if (max - min < 10) max = min + 10;

    const padTop = 18;
    const padBottom = 30;
    const padRight = 12;

    // Y tick intervals first: the label width decides the left gutter.
    const roughPlotH = Math.max(48, cssHeight - padTop - padBottom);
    const targetIntervals = Math.max(4, Math.min(9, Math.round(roughPlotH / 26)));
    const scale = computeAssetScale(allValues, targetIntervals);
    min = scale.min;
    max = scale.max;
    const step = scale.step;
    const tickCount = scale.tickCount;

    ctx.font = `600 10px ${FONT}`;
    let labelWidth = 0;
    for (let i = 0; i <= tickCount; i += 1) {
      labelWidth = Math.max(labelWidth, ctx.measureText(formatOkuCompactShort(min + i * step)).width);
    }
    const padLeft = Math.max(44, Math.min(cssWidth * 0.3, Math.ceil(labelWidth) + 12));
    const plotW = Math.max(60, cssWidth - padLeft - padRight);
    const plotH = Math.max(30, cssHeight - padTop - padBottom);
    const pointCount = points.length;
    const xAt = (index: number): number => assetXAt(index, pointCount, padLeft, plotW);
    const yAt = (value: number): number => assetYAt(value, scale, padTop, plotH);
    layout = { padLeft, padTop, padBottom, plotW, plotH, cssWidth, cssHeight, pointCount, xAt, yAt };

    // Grid + Y labels
    ctx.strokeStyle = paint.rule;
    ctx.lineWidth = 1;
    ctx.fillStyle = paint.ink4;
    ctx.font = `600 10px ${FONT}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= tickCount; i += 1) {
      const value = min + i * step;
      const y = yAt(value);
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(cssWidth - padRight, y);
      ctx.stroke();
      ctx.fillText(formatOkuCompactShort(value), padLeft - 7, y);
    }

    const lastRound = points[pointCount - 1].round;
    const rounds = points.map((point) => point.round);

    // Year grid lines + labels. Quarters get a small tick on the axis.
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const totalYears = Math.max(1, Math.floor(lastRound / 12) + 1);
    const labelEvery = Math.max(1, Math.ceil(totalYears / Math.max(2, Math.floor(plotW / 58))));
    for (let year = 1; year <= totalYears; year += 1) {
      const target = (year - 1) * 12;
      if (target > lastRound) break;
      const index = pointIndexForRound(rounds, target);
      const x = xAt(index);
      ctx.strokeStyle = paint.rule;
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, padTop + plotH);
      ctx.stroke();
      ctx.fillStyle = paint.ink4;
      if ((year - 1) % labelEvery === 0 || year === totalYears) {
        ctx.fillText(`${year}年目`, x + (year === 1 ? 2 : -10), cssHeight - padBottom + 6);
      }
    }
    ctx.strokeStyle = paint.ruleSoft;
    for (let round = 0; round <= lastRound; round += 3) {
      const index = pointIndexForRound(rounds, round);
      const x = xAt(index);
      ctx.beginPath();
      ctx.moveTo(x, cssHeight - padBottom);
      ctx.lineTo(x, cssHeight - padBottom + 4);
      ctx.stroke();
    }

    // Breakdown fills: property from 0 up, cash from property up, debt below 0.
    if (breakdownIndex !== null && breakdownIndex >= 0) {
      const cashValues = cashByPlayer[breakdownIndex] ?? [];
      interface BandPoint { x: number; from: number; to: number }
      const fillBand = (run: BandPoint[], color: string, alpha: number): void => {
        if (run.length < 2) return;
        ctx.beginPath();
        ctx.moveTo(run[0].x, yAt(run[0].from));
        for (const point of run) ctx.lineTo(point.x, yAt(point.from));
        for (let i = run.length - 1; i >= 0; i -= 1) ctx.lineTo(run[i].x, yAt(run[i].to));
        ctx.closePath();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = color;
        ctx.fill();
        ctx.globalAlpha = 1;
      };
      const bandStyle = {
        property: { color: cssVar(canvas, '--green-2', '#5c7a3a'), alpha: 0.2 },
        cash: { color: cssVar(canvas, '--mustard-2', '#b07f17'), alpha: 0.32 },
        debt: { color: cssVar(canvas, '--verm-2', '#9c2a1d'), alpha: 0.36 },
      } as const;
      (Object.keys(bandStyle) as Array<keyof typeof bandStyle>).forEach((kind) => {
        let run: BandPoint[] = [];
        const flush = (): void => {
          fillBand(run, bandStyle[kind].color, bandStyle[kind].alpha);
          run = [];
        };
        points.forEach((point, index) => {
          const cash = cashValues[index];
          if (typeof cash !== 'number') {
            flush();
            return;
          }
          const band = assetBreakdownBands(point.totals[breakdownIndex] ?? 0, cash).find((entry) => entry.kind === kind);
          if (!band) {
            flush();
            return;
          }
          run.push({ x: xAt(index), from: band.from, to: band.to });
        });
        flush();
      });
      // The line between cash and property.
      let boundary: BandPoint[] = [];
      const flushBoundary = (): void => {
        if (boundary.length > 1) {
          ctx.strokeStyle = bandStyle.property.color;
          ctx.globalAlpha = 0.55;
          ctx.lineWidth = 1;
          ctx.beginPath();
          boundary.forEach((point, index) => {
            if (index === 0) ctx.moveTo(point.x, yAt(point.to));
            else ctx.lineTo(point.x, yAt(point.to));
          });
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
        boundary = [];
      };
      points.forEach((point, index) => {
        const cash = cashValues[index];
        if (typeof cash !== 'number') {
          flushBoundary();
          return;
        }
        boundary.push({ x: xAt(index), from: 0, to: (point.totals[breakdownIndex] ?? 0) - cash });
      });
      flushBoundary();
    }

    // Zero line
    if (min < 0 && max > 0) {
      const y0 = yAt(0);
      ctx.strokeStyle = paint.mustard;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(padLeft, y0);
      ctx.lineTo(cssWidth - padRight, y0);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // "recorded from" divider: left of it the log has no events (history still has totals).
    if (recordedFromRound !== null && recordedFromRound > 0) {
      const index = pointIndexForRound(rounds, recordedFromRound);
      const x = xAt(index);
      ctx.strokeStyle = paint.ruleSoft;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, padTop + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = paint.ink4;
      ctx.font = `600 9px ${FONT}`;
      const text = '記録はここから';
      const width = ctx.measureText(text).width;
      ctx.textAlign = x + width + 6 < cssWidth ? 'left' : 'right';
      ctx.fillText(text, ctx.textAlign === 'left' ? x + 4 : x - 4, padTop + 2);
    }

    // Lines. In breakdown mode the other players stay as faint context and the selected
    // player's total sits on top of their stack.
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const lineOrder = state.players.map((_player, index) => index);
    if (breakdownIndex !== null && breakdownIndex >= 0) {
      lineOrder.sort((a, b) => (a === breakdownIndex ? 1 : 0) - (b === breakdownIndex ? 1 : 0));
    }
    lineOrder.forEach((playerIndex) => {
      const values = valuesByPlayer[playerIndex];
      if (!values || values.length === 0) return;
      const color = colors[playerIndex];
      const contextLine = breakdownIndex !== null && breakdownIndex >= 0 && playerIndex !== breakdownIndex;
      ctx.globalAlpha = contextLine ? 0.3 : 1;
      ctx.strokeStyle = color;
      ctx.lineWidth = contextLine ? 1.4 : 3.2;
      ctx.beginPath();
      values.forEach((value, index) => {
        const x = xAt(index);
        const y = yAt(value);
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();

      if (!contextLine) {
        // Small dots every point: makes the line tappable and the month readable.
        ctx.fillStyle = color;
        const radius = pointCount > 90 ? 1.2 : 1.9;
        for (let index = 0; index < values.length; index += 1) {
          ctx.beginPath();
          ctx.arc(xAt(index), yAt(values[index]), radius, 0, Math.PI * 2);
          ctx.fill();
        }

        const lastIndex = values.length - 1;
        const lx = xAt(lastIndex);
        const ly = yAt(values[lastIndex]);
        ctx.beginPath();
        ctx.fillStyle = paint.paper;
        ctx.arc(lx, ly, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.6;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    });

    // Markers: small ink dots sitting just above the involved player's line.
    positions = [];
    const grouped = new Map<number, AssetChartMarker[]>();
    for (const marker of markers) {
      const index = Math.max(0, Math.min(pointCount - 1, marker.pointIndex));
      const list = grouped.get(index);
      if (list) list.push(marker);
      else grouped.set(index, [marker]);
    }
    const selected = effective();
    for (const [pointIndex, list] of grouped) {
      list.sort((a, b) => (b.kind === 'rank' ? 1 : 0) - (a.kind === 'rank' ? 1 : 0));
      list.forEach((marker, order) => {
        const playerIndex = marker.playerIds?.[0] ?? points[pointIndex].totals.indexOf(Math.max(...points[pointIndex].totals));
        const value = valuesByPlayer[playerIndex]?.[pointIndex] ?? 0;
        const baseY = yAt(value);
        const offsetX = list.length <= 1 ? 0 : (order - (list.length - 1) / 2) * 11;
        const offsetY = -8 - (order % 2) * 7;
        const x = xAt(pointIndex) + offsetX;
        const y = Math.max(padTop + 7, baseY + offsetY);
        positions.push({ id: marker.id, x, y });

        const isSelected = selected.markerId === marker.id;
        const isHovered = hoverMarkerId === marker.id;
        let color = kindColors.get(marker.kind);
        if (!color) {
          color = cssVar(canvas, KIND_VAR[marker.kind], KIND_FALLBACK[marker.kind]);
          kindColors.set(marker.kind, color);
        }

        ctx.strokeStyle = color;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(x, y + 4);
        ctx.lineTo(x, baseY);
        ctx.stroke();

        if (isSelected || isHovered) {
          const radius = isSelected ? 9 : 6.5;
          ctx.beginPath();
          ctx.fillStyle = color;
          ctx.arc(x, y, radius, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = paint.paper;
          ctx.lineWidth = 1.6;
          ctx.stroke();
          if (isSelected) {
            ctx.fillStyle = paint.paper;
            ctx.font = `700 9px ${FONT}`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(KIND_GLYPH[marker.kind], x, y + 0.5);
            ctx.textBaseline = 'alphabetic';
          }
        } else {
          ctx.beginPath();
          ctx.fillStyle = color;
          ctx.arc(x, y, 5.1, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = paint.paper;
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
      });
    }

    // Selected / hovered month: vertical guide and a dot on every line.
    if (selected.pointIndex !== null && points[selected.pointIndex]) {
      const index = selected.pointIndex;
      const x = xAt(index);
      ctx.strokeStyle = paint.ruleSoft;
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, padTop + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
      state.players.forEach((_player, playerIndex) => {
        const value = valuesByPlayer[playerIndex]?.[index];
        if (value === undefined) return;
        ctx.beginPath();
        ctx.fillStyle = paint.paper;
        ctx.arc(x, yAt(value), 4.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = colors[playerIndex];
        ctx.lineWidth = 2.4;
        ctx.stroke();
      });

      if (selected.markerId !== null) {
        const marker = markerById(selected.markerId);
        const point = points[index];
        if (marker && point) {
          const { year, month } = yearMonthOfRound(marker.round ?? point.round);
          const label = `${year}年目 ${month}月`;
          ctx.font = `700 9.5px ${FONT}`;
          const textWidth = ctx.measureText(label).width + 10;
          const boxX = Math.min(cssWidth - textWidth - 4, Math.max(padLeft, x - textWidth / 2));
          const boxY = Math.max(1, padTop - 15);
          ctx.fillStyle = paint.paper;
          ctx.fillRect(boxX, boxY, textWidth, 13);
          ctx.strokeStyle = paint.ruleSoft;
          ctx.lineWidth = 1;
          ctx.strokeRect(boxX + 0.5, boxY + 0.5, textWidth - 1, 12);
          ctx.fillStyle = paint.ink;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, boxX + textWidth / 2, boxY + 7);
          ctx.textBaseline = 'alphabetic';
        }
      }
    }

    // Expose marker centres to the probe (QA builds only; stripped from Pages).
    if (typeof __QA_HOOKS__ !== 'undefined' && __QA_HOOKS__) {
      const handle = { positions: () => positions.map((entry) => ({ ...entry })) };
      Object.defineProperty(canvas, '__fableAssetChart', { value: handle, configurable: true });
    }
  };

  const nearestMarker = (x: number, y: number, radius: number): AssetChartMarker | null => {
    let best: AssetChartMarker | null = null;
    let bestDistance = radius;
    for (const entry of positions) {
      const distance = Math.hypot(entry.x - x, entry.y - y);
      if (distance <= bestDistance) {
        bestDistance = distance;
        best = markerById(entry.id);
      }
    }
    return best;
  };

  const nearestPoint = (x: number): number => {
    if (!layout) return 0;
    const ratio = (x - layout.padLeft) / layout.plotW;
    return Math.max(0, Math.min(layout.pointCount - 1, Math.round(ratio * (layout.pointCount - 1))));
  };

  const localPoint = (event: PointerEvent): { x: number; y: number } => {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') return;
    const { x, y } = localPoint(event);
    const marker = nearestMarker(x, y, 16);
    if (marker) {
      hoverMarkerId = marker.id;
      hoverPoint = marker.pointIndex;
    } else {
      hoverMarkerId = null;
      hoverPoint = layout && x >= layout.padLeft - 8 && x <= layout.padLeft + layout.plotW + 8 ? nearestPoint(x) : null;
    }
    draw();
    notify('hover');
  };

  const onPointerDown = (event: PointerEvent): void => {
    const { x, y } = localPoint(event);
    const marker = nearestMarker(x, y, 22);
    if (marker) {
      pinnedMarker = marker.id;
      pinnedPoint = marker.pointIndex;
    } else if (layout && x >= layout.padLeft - 10 && x <= layout.padLeft + layout.plotW + 10) {
      pinnedMarker = null;
      pinnedPoint = nearestPoint(x);
    } else {
      return;
    }
    hoverMarkerId = null;
    hoverPoint = null;
    draw();
    notify('pick');
  };

  const onPointerLeave = (): void => {
    hoverMarkerId = null;
    hoverPoint = null;
    draw();
    notify('hover');
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!layout) return;
    const current = pinnedPoint ?? 0;
    if (event.key === 'ArrowLeft') {
      pinnedPoint = Math.max(0, current - 1);
    } else if (event.key === 'ArrowRight') {
      pinnedPoint = Math.min(layout.pointCount - 1, current + 1);
    } else if (event.key === 'Home') {
      pinnedPoint = 0;
    } else if (event.key === 'End') {
      pinnedPoint = layout.pointCount - 1;
    } else {
      return;
    }
    event.preventDefault();
    pinnedMarker = null;
    draw();
    notify('pick');
  };

  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointerleave', onPointerLeave);
  canvas.addEventListener('keydown', onKeyDown);

  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(() => {
      refreshSeries();
      draw();
      options.onResize?.();
    });
    resizeObserver.observe(canvas);
  }

  function refreshSeries(): void {
    if (destroyed) return;
    points = buildAssetChartPoints(state, options.finalAssets);
    valuesByPlayer = state.players.map((_, playerIndex) => points.map((point) => point.totals[playerIndex] ?? 0));
    cashByPlayer = state.players.map((_, playerIndex) => points.map((point) => point.cash?.[playerIndex] ?? null));
    colors = resolvePlayerChartColors(state.players);
  }

  refreshSeries();
  draw();
  // A modal / flex layout may give the canvas its width a frame later.
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(draw);

  return {
    redraw() {
      refreshSeries();
      draw();
    },
    setMarkers(next) {
      markers = [...next];
      if (pinnedMarker !== null && !markers.some((marker) => marker.id === pinnedMarker)) {
        pinnedMarker = null;
      }
      draw();
    },
    setSelection(pointIndex, markerId = null) {
      pinnedPoint = pointIndex;
      pinnedMarker = pointIndex === null ? null : markerId;
      hoverPoint = null;
      hoverMarkerId = null;
      draw();
      notify('api');
    },
    setBreakdown(playerId) {
      breakdownPlayerId = playerId;
      draw();
    },
    selection() {
      return { pointIndex: pinnedPoint, markerId: pinnedMarker };
    },
    markerPositions() {
      return positions.map((entry) => ({ ...entry }));
    },
    destroy() {
      destroyed = true;
      resizeObserver?.disconnect();
      resizeObserver = null;
      // The unit-test DOM stub implements addEventListener but not remove; a real canvas has both.
      if (typeof canvas.removeEventListener === 'function') {
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointerleave', onPointerLeave);
        canvas.removeEventListener('keydown', onKeyDown);
      }
    },
  };
}

function niceStep(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const normalized = raw / magnitude;
  const nice = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return nice * magnitude;
}

export function assetLegend(state: PublicState): HTMLElement {
  const legend = h('div', { class: 'asset-legend' });
  const colors = resolvePlayerChartColors(state.players);
  state.players.forEach((player, index) => {
    legend.append(
      h(
        'span',
        { class: 'asset-legend-item' },
        h('span', { class: 'asset-legend-dot', attrs: { style: `background:${colors[index]}` } }),
        h('span', { text: displayPlayerName(player) }),
      ),
    );
  });
  return legend;
}

/** 内訳表示の凡例（現金・物件・借金）。紙のテーマの色だけを使う。 */
export function assetBreakdownLegend(): HTMLElement {
  const item = (color: string, label: string): HTMLElement =>
    h(
      'span',
      { class: 'asset-legend-item' },
      h('span', { class: 'asset-legend-swatch', attrs: { style: `background:${color}` } }),
      h('span', { text: label }),
    );
  return h(
    'div',
    { class: 'asset-breakdown-legend', attrs: { 'aria-label': '現金と物件の内訳の凡例' } },
    item('var(--mustard-2)', '現金'),
    item('var(--green-2)', '物件（時価）'),
    item('var(--verm-2)', '借金'),
  );
}
