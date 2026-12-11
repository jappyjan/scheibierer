import { posix } from "node:path";
import { UnsafeInputError } from "./paths";
import {
  InvalidZipError,
  listZipEntries,
  readZipEntry,
  type ZipEntry,
} from "./zip";

/**
 * Extracts the printable geometry of a 3MF file as plain binary STL meshes,
 * one per build item. Everything else (printer, process and filament
 * settings, plates, colors) is ignored, so a 3MF from any application
 * behaves exactly like an STL upload.
 *
 * Supported: 3MF core spec, the production extension (components in other
 * model files, used by Bambu Studio / OrcaSlicer) and the part types written
 * by Bambu Studio / OrcaSlicer / PrusaSlicer. Modifiers, negative volumes and
 * support blockers/enforcers are dropped instead of being printed as solids.
 */

export interface ExtractedMesh {
  /** Binary STL. */
  stl: Buffer;
  triangles: number;
}

export interface Extract3mfLimits {
  maxTriangles: number;
  maxModelBytes: number;
}

const DEFAULT_LIMITS: Extract3mfLimits = {
  maxTriangles: 5_000_000,
  maxModelBytes: 512 * 1024 * 1024,
};

const MAX_COMPONENT_DEPTH = 16;
const TOUCH_TOLERANCE_MM = 0.01;
const DEFAULT_MODEL_PATH = "3D/3dmodel.model";
const MODEL_RELATIONSHIP = "/3dmodel";

const UNIT_SCALE: Record<string, number> = {
  micron: 0.001,
  millimeter: 1,
  centimeter: 10,
  inch: 25.4,
  foot: 304.8,
  meter: 1000,
};

/** Row-major 3MF affine transform: m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32. */
type Transform = number[];
const IDENTITY: Transform = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

interface Component {
  objectId: string;
  path: string | null;
  transform: Transform;
}

interface ModelObject {
  vertices: number[];
  triangles: number[];
  components: Component[];
}

interface BuildItem {
  objectId: string;
  path: string | null;
  transform: Transform;
}

interface ParsedModel {
  scale: number;
  objects: Map<string, ModelObject>;
  items: BuildItem[];
}

function invalid(message: string): never {
  throw new UnsafeInputError(`The .3mf file is invalid: ${message}`);
}

function parseTransform(value: string | undefined): Transform {
  if (!value) return IDENTITY;
  const numbers = value.trim().split(/\s+/).map(Number);
  if (numbers.length !== 12 || numbers.some((n) => !Number.isFinite(n))) {
    invalid("bad transform");
  }
  return numbers;
}

/** Transform applying `inner` first, then `outer`. */
function compose(inner: Transform, outer: Transform): Transform {
  const r: Transform = new Array(12);
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 3; col++) {
      let sum = row === 3 ? outer[9 + col] : 0;
      for (let k = 0; k < 3; k++)
        sum += inner[row * 3 + k] * outer[k * 3 + col];
      r[row * 3 + col] = sum;
    }
  }
  return r;
}

function determinant(t: Transform): number {
  return (
    t[0] * (t[4] * t[8] - t[5] * t[7]) -
    t[1] * (t[3] * t[8] - t[5] * t[6]) +
    t[2] * (t[3] * t[7] - t[4] * t[6])
  );
}

const TAG = /<([^>]*)>/g;
const ATTRIBUTE = /([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function localName(name: string): string {
  const colon = name.lastIndexOf(":");
  return colon === -1 ? name : name.slice(colon + 1);
}

function parseAttributes(source: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const match of source.matchAll(ATTRIBUTE)) {
    attributes[localName(match[1])] = match[2] ?? match[3] ?? "";
  }
  return attributes;
}

/** Streams over the tags of an XML document (no text content needed). */
function* tags(xml: string) {
  for (const match of xml.matchAll(TAG)) {
    const body = match[1];
    if (body.startsWith("?") || body.startsWith("!")) continue;
    const closing = body.startsWith("/");
    const trimmed = closing ? body.slice(1) : body;
    const nameEnd = trimmed.search(/[\s/]|$/);
    yield {
      name: localName(trimmed.slice(0, nameEnd)),
      closing,
      selfClosing: body.endsWith("/"),
      attributes: closing ? "" : trimmed.slice(nameEnd),
    };
  }
}

function normalizePath(path: string, from = ""): string {
  const joined = path.startsWith("/")
    ? path
    : posix.join(posix.dirname(from), path);
  const normalized = posix.normalize(joined).replace(/^\/+/, "");
  if (normalized.startsWith("..")) invalid("bad part path");
  return normalized;
}

function parseModel(xml: string): ParsedModel {
  const objects = new Map<string, ModelObject>();
  const items: BuildItem[] = [];
  let scale = 1;
  let current: ModelObject | null = null;

  for (const tag of tags(xml)) {
    if (tag.closing) {
      if (tag.name === "object") current = null;
      continue;
    }
    switch (tag.name) {
      case "model": {
        const unit = parseAttributes(tag.attributes).unit ?? "millimeter";
        scale = UNIT_SCALE[unit] ?? invalid(`unknown unit "${unit}"`);
        break;
      }
      case "object": {
        const { id, type } = parseAttributes(tag.attributes);
        if (!id) invalid("object without id");
        current = { vertices: [], triangles: [], components: [] };
        // "support" and "other" objects are not printed as model geometry.
        if (!type || type === "model" || type === "solidsupport") {
          objects.set(id, current);
        }
        if (tag.selfClosing) current = null;
        break;
      }
      case "vertex": {
        if (!current) break;
        const { x, y, z } = parseAttributes(tag.attributes);
        const xyz = [Number(x), Number(y), Number(z)];
        if (xyz.some((n) => !Number.isFinite(n))) invalid("bad vertex");
        current.vertices.push(xyz[0], xyz[1], xyz[2]);
        break;
      }
      case "triangle": {
        if (!current) break;
        const { v1, v2, v3 } = parseAttributes(tag.attributes);
        const indices = [Number(v1), Number(v2), Number(v3)];
        if (indices.some((n) => !Number.isInteger(n) || n < 0)) {
          invalid("bad triangle");
        }
        current.triangles.push(indices[0], indices[1], indices[2]);
        break;
      }
      case "component": {
        if (!current) break;
        const attributes = parseAttributes(tag.attributes);
        if (!attributes.objectid) invalid("component without object");
        current.components.push({
          objectId: attributes.objectid,
          path: attributes.path ?? null,
          transform: parseTransform(attributes.transform),
        });
        break;
      }
      case "item": {
        const attributes = parseAttributes(tag.attributes);
        if (!attributes.objectid) invalid("build item without object");
        if (attributes.printable === "0") break;
        items.push({
          objectId: attributes.objectid,
          path: attributes.path ?? null,
          transform: parseTransform(attributes.transform),
        });
        break;
      }
    }
  }
  return { scale, objects, items };
}

/**
 * Parts that must not be printed, from the slicer specific metadata.
 * Bambu Studio / OrcaSlicer: <object id><part id subtype> where the part id
 * is the component's object id. PrusaSlicer: triangle ranges per volume.
 */
interface PartFilter {
  excludedComponents: Map<string, Set<string>>;
  excludedTriangleRanges: Map<string, [number, number][]>;
}

function parsePartFilter(
  bambuConfig: string | null,
  prusaConfig: string | null,
): PartFilter {
  const filter: PartFilter = {
    excludedComponents: new Map(),
    excludedTriangleRanges: new Map(),
  };

  if (bambuConfig) {
    let objectId: string | null = null;
    for (const tag of tags(bambuConfig)) {
      if (tag.closing) {
        if (tag.name === "object") objectId = null;
        continue;
      }
      if (tag.name === "object") {
        objectId = parseAttributes(tag.attributes).id ?? null;
      } else if (tag.name === "part" && objectId) {
        const { id, subtype } = parseAttributes(tag.attributes);
        if (id && subtype && subtype !== "normal_part") {
          const set = filter.excludedComponents.get(objectId) ?? new Set();
          set.add(id);
          filter.excludedComponents.set(objectId, set);
        }
      }
    }
  }

  if (prusaConfig) {
    let objectId: string | null = null;
    let volume: { first: number; last: number; excluded: boolean } | null =
      null;
    for (const tag of tags(prusaConfig)) {
      if (tag.closing) {
        if (tag.name === "volume" && volume && objectId && volume.excluded) {
          const ranges = filter.excludedTriangleRanges.get(objectId) ?? [];
          ranges.push([volume.first, volume.last]);
          filter.excludedTriangleRanges.set(objectId, ranges);
        }
        if (tag.name === "volume") volume = null;
        if (tag.name === "object") objectId = null;
        continue;
      }
      const attributes = parseAttributes(tag.attributes);
      if (tag.name === "object") {
        objectId = attributes.id ?? null;
      } else if (tag.name === "volume") {
        volume = {
          first: Number(attributes.firstid),
          last: Number(attributes.lastid),
          excluded: false,
        };
      } else if (tag.name === "metadata" && volume) {
        const { key, value } = attributes;
        if (
          (key === "modifier" && value === "1") ||
          (key === "volume_type" && value !== "ModelPart")
        ) {
          volume.excluded = true;
        }
      }
    }
  }
  return filter;
}

class MeshWriter {
  private chunks: Buffer[] = [];
  private readonly maxTriangles: number;
  triangles = 0;
  readonly min = [Infinity, Infinity, Infinity];
  readonly max = [-Infinity, -Infinity, -Infinity];

  constructor(maxTriangles: number) {
    this.maxTriangles = maxTriangles;
  }

  add(object: ModelObject, transform: Transform, excluded: [number, number][]) {
    const { vertices, triangles } = object;
    const vertexCount = vertices.length / 3;
    const flip = determinant(transform) < 0;
    const t = transform;
    const count = triangles.length / 3;
    const buffer = Buffer.alloc(count * 50);
    let written = 0;
    const point = (index: number, offset: number) => {
      if (index >= vertexCount) invalid("triangle references missing vertex");
      const x = vertices[index * 3];
      const y = vertices[index * 3 + 1];
      const z = vertices[index * 3 + 2];
      const out = [
        x * t[0] + y * t[3] + z * t[6] + t[9],
        x * t[1] + y * t[4] + z * t[7] + t[10],
        x * t[2] + y * t[5] + z * t[8] + t[11],
      ];
      for (let axis = 0; axis < 3; axis++) {
        buffer.writeFloatLE(out[axis], offset + axis * 4);
        if (out[axis] < this.min[axis]) this.min[axis] = out[axis];
        if (out[axis] > this.max[axis]) this.max[axis] = out[axis];
      }
    };
    for (let i = 0; i < count; i++) {
      if (excluded.some(([first, last]) => i >= first && i <= last)) continue;
      if (++this.triangles > this.maxTriangles) {
        throw new UnsafeInputError("The .3mf file has too many triangles");
      }
      const base = written * 50;
      // Normal stays zero: slicers recompute it from the vertex order.
      const a = triangles[i * 3];
      const b = triangles[i * 3 + 1];
      const c = triangles[i * 3 + 2];
      point(a, base + 12);
      point(flip ? c : b, base + 24);
      point(flip ? b : c, base + 36);
      written++;
    }
    this.chunks.push(buffer.subarray(0, written * 50));
  }

  touches(other: MeshWriter): boolean {
    for (let axis = 0; axis < 3; axis++) {
      if (
        this.min[axis] > other.max[axis] + TOUCH_TOLERANCE_MM ||
        other.min[axis] > this.max[axis] + TOUCH_TOLERANCE_MM
      ) {
        return false;
      }
    }
    return true;
  }

  static toStl(writers: MeshWriter[]): ExtractedMesh {
    const triangles = writers.reduce((sum, w) => sum + w.triangles, 0);
    const header = Buffer.alloc(84);
    header.write("scheibierer 3mf export", 0, "ascii");
    header.writeUInt32LE(triangles, 80);
    return {
      stl: Buffer.concat([header, ...writers.flatMap((w) => w.chunks)]),
      triangles,
    };
  }
}

/**
 * Build items whose bounding boxes touch or overlap belong together (color
 * inlays, assemblies) and stay one object at their relative position.
 * Separate items become separate objects.
 */
function groupTouching(writers: MeshWriter[]): MeshWriter[][] {
  const parent = writers.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  for (let i = 0; i < writers.length; i++) {
    for (let j = i + 1; j < writers.length; j++) {
      if (writers[i].touches(writers[j])) parent[find(j)] = find(i);
    }
  }
  const groups = new Map<number, MeshWriter[]>();
  writers.forEach((writer, i) => {
    const root = find(i);
    groups.set(root, [...(groups.get(root) ?? []), writer]);
  });
  return [...groups.values()];
}

export function extract3mfMeshes(
  archive: Buffer,
  limits: Extract3mfLimits = DEFAULT_LIMITS,
): ExtractedMesh[] {
  let entries: ZipEntry[];
  try {
    entries = listZipEntries(archive);
  } catch {
    invalid("not a ZIP archive");
  }
  const byName = new Map(
    entries.map((entry) => [
      entry.name.replace(/^\/+/, "").toLowerCase(),
      entry,
    ]),
  );
  const readText = (path: string): string | null => {
    const entry = byName.get(path.toLowerCase());
    if (!entry) return null;
    try {
      return readZipEntry(archive, entry, limits.maxModelBytes).toString(
        "utf8",
      );
    } catch (error) {
      if (error instanceof InvalidZipError || error instanceof RangeError) {
        invalid(`cannot read ${path}`);
      }
      throw error;
    }
  };

  let rootPath = DEFAULT_MODEL_PATH;
  const rels = readText("_rels/.rels");
  if (rels) {
    for (const tag of tags(rels)) {
      if (tag.name !== "Relationship") continue;
      const { Type, Target } = parseAttributes(tag.attributes);
      if (Type?.endsWith(MODEL_RELATIONSHIP) && Target) {
        rootPath = normalizePath(Target);
        break;
      }
    }
  }

  const models = new Map<string, ParsedModel>();
  const loadModel = (path: string): ParsedModel => {
    const key = path.toLowerCase();
    const cached = models.get(key);
    if (cached) return cached;
    const xml = readText(path);
    if (xml === null) invalid(`missing model part ${path}`);
    const model = parseModel(xml);
    models.set(key, model);
    return model;
  };

  const root = loadModel(rootPath);
  const filter = parsePartFilter(
    readText("Metadata/model_settings.config"),
    readText("Metadata/Slic3r_PE_model.config"),
  );

  const writers: MeshWriter[] = [];
  let totalTriangles = 0;

  const collect = (
    writer: MeshWriter,
    modelPath: string,
    objectId: string,
    transform: Transform,
    depth: number,
    isTopLevel: boolean,
  ) => {
    if (depth > MAX_COMPONENT_DEPTH) invalid("components nested too deeply");
    const model = loadModel(modelPath);
    const object = model.objects.get(objectId);
    if (!object) return;
    const excludedParts = isTopLevel
      ? filter.excludedComponents.get(objectId)
      : undefined;
    const excludedRanges =
      isTopLevel && modelPath === rootPath
        ? (filter.excludedTriangleRanges.get(objectId) ?? [])
        : [];
    if (object.triangles.length > 0) {
      writer.add(object, transform, excludedRanges);
    }
    for (const component of object.components) {
      if (excludedParts?.has(component.objectId)) continue;
      const path = component.path
        ? normalizePath(component.path, modelPath)
        : modelPath;
      collect(
        writer,
        path,
        component.objectId,
        compose(component.transform, transform),
        depth + 1,
        false,
      );
    }
  };

  const scale = root.scale;
  const unitTransform: Transform = [
    scale,
    0,
    0,
    0,
    scale,
    0,
    0,
    0,
    scale,
    0,
    0,
    0,
  ];
  for (const item of root.items) {
    const writer = new MeshWriter(limits.maxTriangles - totalTriangles);
    const path = item.path ? normalizePath(item.path, rootPath) : rootPath;
    collect(
      writer,
      path,
      item.objectId,
      compose(item.transform, unitTransform),
      0,
      true,
    );
    totalTriangles += writer.triangles;
    if (writer.triangles > 0) writers.push(writer);
  }
  return groupTouching(writers).map((group) => MeshWriter.toStl(group));
}
