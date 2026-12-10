import type {
  PreviewData,
  PreviewFeature,
  PreviewStats,
} from "./preview-format";

/**
 * Turns G-code into a compact toolpath preview (extrusion moves only),
 * grouped by feature type (walls, infill, support, ...) and layer.
 *
 * Works with OrcaSlicer / Bambu Studio / PrusaSlicer style comments
 * ("; FEATURE: Support" or ";TYPE:Support"). Layers are derived from the Z
 * height of extrusions, so it does not depend on layer change markers.
 */

export interface ParseOptions {
  /** Upper bound for the number of emitted line segments. */
  maxSegments: number;
  bed?: Array<[number, number]>;
}

const DEFAULT_FEATURE = "Custom";
const LAYER_EPSILON = 0.005;
const ARC_STEP_RADIANS = Math.PI / 18;

type SegmentSink = (
  feature: string,
  layer: number,
  x1: number,
  y1: number,
  z1: number,
  x2: number,
  y2: number,
  z2: number,
) => void;

interface WalkResult {
  layerZ: number[];
  stats: PreviewStats;
}

function parseNumber(value: string): number {
  return Number.parseFloat(value.replace(",", "."));
}

function parseStatsComment(comment: string, stats: PreviewStats) {
  let match: RegExpMatchArray | null;
  if (
    (match = comment.match(
      /estimated printing time \(normal mode\)\s*=\s*(.+)/i,
    )) ||
    (match = comment.match(/total estimated time:\s*([^;]+)/i))
  ) {
    stats.printTime = match[1].trim();
  } else if (
    (match = comment.match(/total filament used \[g\]\s*=\s*([\d.,]+)/i)) ||
    (match = comment.match(/^\s*filament used \[g\]\s*=\s*([\d.,]+)/i)) ||
    (match = comment.match(/total filament weight \[g\]\s*:\s*([\d.,]+)/i))
  ) {
    stats.filamentGrams = parseNumber(match[1]);
  } else if (
    (match = comment.match(/^\s*filament used \[mm\]\s*=\s*([\d.,]+)/i)) ||
    (match = comment.match(/total filament length \[mm\]\s*:\s*([\d.,]+)/i))
  ) {
    stats.filamentMillimeters = parseNumber(match[1]);
  } else if (
    (match = comment.match(/total layers? (?:count|number)\s*[:=]\s*(\d+)/i))
  ) {
    stats.layerCount = Number.parseInt(match[1], 10);
  }
}

function parseFeatureComment(comment: string): string | null {
  // "; FEATURE: Outer wall"  (Orca / Bambu)  or ";TYPE:External perimeter"
  const match = comment.match(/^\s*(?:FEATURE|TYPE)\s*:\s*(.+?)\s*$/);
  return match ? match[1] : null;
}

/** Walks all extrusion moves of the G-code and reports them to `sink`. */
function walk(gcode: string, sink: SegmentSink): WalkResult {
  let x = 0;
  let y = 0;
  let z = 0;
  let e = 0;
  let absoluteXYZ = true;
  let absoluteE = true;
  let feature = DEFAULT_FEATURE;
  const layerZ: number[] = [];
  let currentLayerZ = -Infinity;
  const stats: PreviewStats = {};

  const length = gcode.length;
  let lineStart = 0;
  while (lineStart < length) {
    let lineEnd = gcode.indexOf("\n", lineStart);
    if (lineEnd === -1) lineEnd = length;
    const first = gcode.charCodeAt(lineStart);

    // Fast skip for empty lines
    if (lineEnd === lineStart || first === 13) {
      lineStart = lineEnd + 1;
      continue;
    }

    const line = gcode.substring(lineStart, lineEnd);
    lineStart = lineEnd + 1;

    const commentIndex = line.indexOf(";");
    if (commentIndex !== -1) {
      const comment = line.substring(commentIndex + 1);
      const featureName = parseFeatureComment(comment);
      if (featureName) {
        feature = featureName;
      } else if (commentIndex === 0 && comment.length < 200) {
        parseStatsComment(comment, stats);
      }
    }

    const code = (
      commentIndex === -1 ? line : line.substring(0, commentIndex)
    ).trim();
    if (code.length < 2) continue;

    const letter = code.charCodeAt(0) & ~32; // upper case
    if (letter !== 71 /* G */ && letter !== 77 /* M */) continue;

    const words = code.split(/\s+/);
    const command = words[0].toUpperCase();

    if (letter === 77) {
      if (command === "M82") absoluteE = true;
      else if (command === "M83") absoluteE = false;
      continue;
    }

    switch (command) {
      case "G90":
        absoluteXYZ = true;
        absoluteE = true;
        continue;
      case "G91":
        absoluteXYZ = false;
        absoluteE = false;
        continue;
      case "G92": {
        for (let i = 1; i < words.length; i++) {
          const axis = words[i].charCodeAt(0) & ~32;
          const value = Number.parseFloat(words[i].substring(1));
          if (Number.isNaN(value)) continue;
          if (axis === 88) x = value;
          else if (axis === 89) y = value;
          else if (axis === 90) z = value;
          else if (axis === 69) e = value;
        }
        continue;
      }
      case "G0":
      case "G1":
      case "G00":
      case "G01":
      case "G2":
      case "G3":
      case "G02":
      case "G03":
        break;
      default:
        continue;
    }

    let nx: number | null = null;
    let ny: number | null = null;
    let nz: number | null = null;
    let ne: number | null = null;
    let ci = 0;
    let cj = 0;
    for (let i = 1; i < words.length; i++) {
      const word = words[i];
      const axis = word.charCodeAt(0) & ~32;
      const value = Number.parseFloat(word.substring(1));
      if (Number.isNaN(value)) continue;
      switch (axis) {
        case 88:
          nx = value;
          break; // X
        case 89:
          ny = value;
          break; // Y
        case 90:
          nz = value;
          break; // Z
        case 69:
          ne = value;
          break; // E
        case 73:
          ci = value;
          break; // I
        case 74:
          cj = value;
          break; // J
      }
    }

    const tx = nx === null ? x : absoluteXYZ ? nx : x + nx;
    const ty = ny === null ? y : absoluteXYZ ? ny : y + ny;
    const tz = nz === null ? z : absoluteXYZ ? nz : z + nz;
    let extruded = 0;
    if (ne !== null) {
      extruded = absoluteE ? ne - e : ne;
      e = absoluteE ? ne : e + ne;
    }

    const movesXY = tx !== x || ty !== y;
    if (extruded > 0 && movesXY) {
      if (tz > currentLayerZ + LAYER_EPSILON) {
        currentLayerZ = tz;
        layerZ.push(tz);
      }
      const layer = layerZ.length - 1;

      const isArc = command.endsWith("2") || command.endsWith("3");
      if (isArc && (ci !== 0 || cj !== 0)) {
        const clockwise = command.endsWith("2");
        const cx = x + ci;
        const cy = y + cj;
        const radius = Math.hypot(x - cx, y - cy);
        const startAngle = Math.atan2(y - cy, x - cx);
        let endAngle = Math.atan2(ty - cy, tx - cx);
        let sweep = endAngle - startAngle;
        if (clockwise && sweep >= 0) sweep -= Math.PI * 2;
        if (!clockwise && sweep <= 0) sweep += Math.PI * 2;
        endAngle = startAngle + sweep;
        const steps = Math.max(
          2,
          Math.ceil(Math.abs(sweep) / ARC_STEP_RADIANS),
        );
        let px = x;
        let py = y;
        let pz = z;
        for (let s = 1; s <= steps; s++) {
          const t = s / steps;
          const angle = startAngle + sweep * t;
          const qx = s === steps ? tx : cx + radius * Math.cos(angle);
          const qy = s === steps ? ty : cy + radius * Math.sin(angle);
          const qz = z + (tz - z) * t;
          sink(feature, layer, px, py, pz, qx, qy, qz);
          px = qx;
          py = qy;
          pz = qz;
        }
      } else {
        sink(feature, layer, x, y, z, tx, ty, tz);
      }
    }

    x = tx;
    y = ty;
    z = tz;
  }

  return { layerZ, stats };
}

class GrowableUint16 {
  data = new Uint16Array(6 * 1024);
  length = 0;
  push6(a: number, b: number, c: number, d: number, e: number, f: number) {
    if (this.length + 6 > this.data.length) {
      const next = new Uint16Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    const data = this.data;
    const i = this.length;
    data[i] = a;
    data[i + 1] = b;
    data[i + 2] = c;
    data[i + 3] = d;
    data[i + 4] = e;
    data[i + 5] = f;
    this.length = i + 6;
  }
}

export function parseGcodePreview(
  gcode: string,
  options: ParseOptions,
): PreviewData {
  // Pass 1: bounding box, segment count and total length.
  let count = 0;
  let totalLength = 0;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const first = walk(gcode, (_f, _l, x1, y1, z1, x2, y2, z2) => {
    count++;
    totalLength += Math.hypot(x2 - x1, y2 - y1);
    if (x1 < min[0]) min[0] = x1;
    if (y1 < min[1]) min[1] = y1;
    if (z1 < min[2]) min[2] = z1;
    if (x1 > max[0]) max[0] = x1;
    if (y1 > max[1]) max[1] = y1;
    if (z1 > max[2]) max[2] = z1;
    if (x2 < min[0]) min[0] = x2;
    if (y2 < min[1]) min[1] = y2;
    if (z2 < min[2]) min[2] = z2;
    if (x2 > max[0]) max[0] = x2;
    if (y2 > max[1]) max[1] = y2;
    if (z2 > max[2]) max[2] = z2;
  });

  if (count === 0) {
    return {
      header: {
        version: 1,
        origin: [0, 0, 0],
        scale: [1, 1, 1],
        bboxMin: [0, 0, 0],
        bboxMax: [0, 0, 0],
        layerZ: [],
        features: [],
        stats: first.stats,
        bed: options.bed,
        simplified: false,
        sourceSegmentCount: 0,
      },
      features: [],
    };
  }

  const scale: [number, number, number] = [0, 1, 2].map((axis) => {
    const range = max[axis] - min[axis];
    return range > 0 ? range / 65535 : 1;
  }) as [number, number, number];
  const q = (value: number, axis: number) =>
    Math.max(0, Math.min(65535, Math.round((value - min[axis]) / scale[axis])));

  const maxSegments = Math.max(1000, options.maxSegments);
  let minLength = count > maxSegments ? totalLength / maxSegments : 0;

  // Pass 2 (repeated with coarser simplification if needed)
  for (let attempt = 0; ; attempt++) {
    const features = new Map<
      string,
      { buffer: GrowableUint16; count: number; layerEnds: number[] }
    >();
    let emitted = 0;
    let overBudget = false;

    // Polyline simplification state
    let chainFeature = "";
    let chainLayer = -1;
    let lastX = NaN;
    let lastY = NaN;
    let lastZ = NaN;
    let anchorX = 0;
    let anchorY = 0;
    let anchorZ = 0;
    let pending = false;

    const emit = (
      feature: string,
      layer: number,
      x1: number,
      y1: number,
      z1: number,
      x2: number,
      y2: number,
      z2: number,
    ) => {
      if (emitted >= maxSegments) {
        overBudget = true;
        return;
      }
      let entry = features.get(feature);
      if (!entry) {
        entry = { buffer: new GrowableUint16(), count: 0, layerEnds: [] };
        features.set(feature, entry);
      }
      while (entry.layerEnds.length < layer) entry.layerEnds.push(entry.count);
      entry.buffer.push6(
        q(x1, 0),
        q(y1, 1),
        q(z1, 2),
        q(x2, 0),
        q(y2, 1),
        q(z2, 2),
      );
      entry.count++;
      emitted++;
    };

    const flush = () => {
      if (pending) {
        emit(
          chainFeature,
          chainLayer,
          anchorX,
          anchorY,
          anchorZ,
          lastX,
          lastY,
          lastZ,
        );
        pending = false;
      }
    };

    const second = walk(gcode, (feature, layer, x1, y1, z1, x2, y2, z2) => {
      if (minLength === 0) {
        emit(feature, layer, x1, y1, z1, x2, y2, z2);
        return;
      }
      const continuous =
        feature === chainFeature &&
        layer === chainLayer &&
        x1 === lastX &&
        y1 === lastY &&
        z1 === lastZ;
      if (!continuous) {
        flush();
        chainFeature = feature;
        chainLayer = layer;
        anchorX = x1;
        anchorY = y1;
        anchorZ = z1;
      }
      lastX = x2;
      lastY = y2;
      lastZ = z2;
      if (Math.hypot(x2 - anchorX, y2 - anchorY) >= minLength) {
        emit(feature, layer, anchorX, anchorY, anchorZ, x2, y2, z2);
        anchorX = x2;
        anchorY = y2;
        anchorZ = z2;
        pending = false;
      } else {
        pending = true;
      }
    });
    flush();

    if (overBudget && attempt < 4) {
      minLength = minLength === 0 ? totalLength / maxSegments : minLength * 2;
      continue;
    }

    const layerCount = second.layerZ.length;
    const resultFeatures: PreviewFeature[] = [...features.entries()].map(
      ([name, entry]) => {
        while (entry.layerEnds.length < layerCount)
          entry.layerEnds.push(entry.count);
        return {
          name,
          segmentCount: entry.count,
          layerEnds: entry.layerEnds,
          positions: entry.buffer.data.subarray(0, entry.count * 6),
        };
      },
    );

    return {
      header: {
        version: 1,
        origin: [min[0], min[1], min[2]],
        scale,
        bboxMin: min,
        bboxMax: max,
        layerZ: second.layerZ.map((value) => Math.round(value * 1000) / 1000),
        features: resultFeatures.map(({ name, segmentCount, layerEnds }) => ({
          name,
          segmentCount,
          layerEnds,
        })),
        stats: {
          ...second.stats,
          layerCount: second.stats.layerCount ?? layerCount,
        },
        bed: options.bed,
        simplified: minLength > 0 || overBudget,
        sourceSegmentCount: count,
      },
      features: resultFeatures,
    };
  }
}
