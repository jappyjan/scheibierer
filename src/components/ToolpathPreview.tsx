"use client";

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { Eye, EyeOff, Layers, Minus, Plus, RotateCcw } from "lucide-react";
import { decodePreview, type PreviewData } from "@/lib/preview-format";
import type { SlicedPlate } from "@/types/printer";

interface ToolpathPreviewProps {
  jobId: string;
  plates: SlicedPlate[];
}

const FEATURE_COLORS: Record<string, string> = {
  "outer wall": "#ff7d38",
  "inner wall": "#ffe74d",
  "overhang wall": "#1f4fff",
  "sparse infill": "#b03029",
  "internal solid infill": "#9654cc",
  "solid infill": "#9654cc",
  "top surface": "#f0303a",
  "bottom surface": "#6680ff",
  bridge: "#4d80ba",
  "internal bridge": "#7aa6d6",
  "gap infill": "#e6e6e6",
  skirt: "#00876e",
  brim: "#00876e",
  support: "#22c55e",
  "support interface": "#15803d",
  "support transition": "#166534",
  "prime tower": "#b3e3ab",
  ironing: "#ff8c69",
  custom: "#5e9ea0",
};

function colorFor(name: string) {
  return FEATURE_COLORS[name.toLowerCase()] ?? "#9ca3af";
}

function isSupportFeature(name: string) {
  return /support/i.test(name);
}

/** Smaller previews for phones / low memory devices. */
function segmentBudget() {
  if (typeof window === "undefined") return 400_000;
  const coarse = window.matchMedia?.("(pointer: coarse)").matches ?? false;
  const memory =
    (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
  if (coarse || memory <= 2) return 350_000;
  if (memory <= 4) return 800_000;
  return 1_500_000;
}

function isWebGLAvailable() {
  try {
    const canvas = document.createElement("canvas");
    return !!(canvas.getContext("webgl2") ?? canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

interface Viewer {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  root: THREE.Group;
  toolpaths: Map<string, THREE.LineSegments>;
  render: () => void;
  dispose: () => void;
}

function disposeObject(object: THREE.Object3D) {
  object.traverse((child) => {
    const mesh = child as THREE.Mesh;
    mesh.geometry?.dispose();
    const material = mesh.material as
      THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(material)) material.forEach((m) => m.dispose());
    else material?.dispose();
  });
}

function createViewer(container: HTMLDivElement): Viewer {
  const renderer = new THREE.WebGLRenderer({
    antialias: window.devicePixelRatio < 2,
    powerPreference: "high-performance",
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(0xf3f4f6);
  renderer.domElement.style.touchAction = "none";
  renderer.domElement.style.display = "block";
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.5, 5000);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.screenSpacePanning = true;
  controls.zoomToCursor = true;

  // Slicer coordinates are Z-up; three.js is Y-up.
  const root = new THREE.Group();
  root.rotation.x = -Math.PI / 2;
  scene.add(root);

  let frame = 0;
  const render = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      renderer.render(scene, camera);
    });
  };
  controls.addEventListener("change", render);

  const resize = () => {
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (width === 0 || height === 0) return;
    renderer.setSize(width, height, false);
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    render();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();

  return {
    renderer,
    scene,
    camera,
    controls,
    root,
    toolpaths: new Map(),
    render,
    dispose: () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
      controls.dispose();
      disposeObject(scene);
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}

function buildBed(bed: Array<[number, number]>) {
  const group = new THREE.Group();
  const xs = bed.map(([x]) => x);
  const ys = bed.map(([, y]) => y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);

  const plate = new THREE.Mesh(
    new THREE.PlaneGeometry(maxX - minX, maxY - minY),
    new THREE.MeshBasicMaterial({ color: 0xd1d5db, side: THREE.DoubleSide }),
  );
  plate.position.set((minX + maxX) / 2, (minY + maxY) / 2, -0.05);
  group.add(plate);

  const gridPoints: number[] = [];
  for (let x = Math.ceil(minX / 10) * 10; x <= maxX; x += 10) {
    gridPoints.push(x, minY, 0, x, maxY, 0);
  }
  for (let y = Math.ceil(minY / 10) * 10; y <= maxY; y += 10) {
    gridPoints.push(minX, y, 0, maxX, y, 0);
  }
  const grid = new THREE.LineSegments(
    new THREE.BufferGeometry().setAttribute(
      "position",
      new THREE.Float32BufferAttribute(gridPoints, 3),
    ),
    new THREE.LineBasicMaterial({ color: 0xb6bcc6 }),
  );
  group.add(grid);

  const outline = new THREE.LineLoop(
    new THREE.BufferGeometry().setAttribute(
      "position",
      new THREE.Float32BufferAttribute(
        bed.flatMap(([x, y]) => [x, y, 0.01]),
        3,
      ),
    ),
    new THREE.LineBasicMaterial({ color: 0x6b7280 }),
  );
  group.add(outline);
  return group;
}

function fitCamera(viewer: Viewer, data: PreviewData) {
  const { header } = data;
  const { bboxMin: min, bboxMax: max } = header;
  const bed = header.bed;
  const bedSize = bed
    ? Math.max(
        Math.max(...bed.map((p) => p[0])) - Math.min(...bed.map((p) => p[0])),
        Math.max(...bed.map((p) => p[1])) - Math.min(...bed.map((p) => p[1])),
      )
    : Infinity;

  // Frame the printed objects (with some of the bed around them for context),
  // so small parts are not lost on a large bed, especially on phones.
  const target = new THREE.Vector3(
    (min[0] + max[0]) / 2,
    (min[1] + max[1]) / 2,
    (min[2] + max[2]) / 3,
  ).applyMatrix4(viewer.root.matrixWorld);
  const objectSize = Math.max(
    max[0] - min[0],
    max[1] - min[1],
    max[2] - min[2],
  );
  const size = Math.min(Math.max(objectSize * 1.4, 40), bedSize);
  const distance = size / (2 * Math.tan((viewer.camera.fov * Math.PI) / 360));
  const portrait = viewer.camera.aspect < 1 ? 1 / viewer.camera.aspect : 1;
  viewer.camera.position
    .copy(target)
    .add(
      new THREE.Vector3(0, 0.75, 1)
        .normalize()
        .multiplyScalar(distance * 1.1 * portrait),
    );
  const far =
    Math.max(distance, bedSize === Infinity ? distance : bedSize) * 20;
  viewer.camera.near = Math.max(0.1, distance / 200);
  viewer.camera.far = far;
  viewer.camera.updateProjectionMatrix();
  viewer.controls.target.copy(target);
  viewer.controls.update();
}

export default function ToolpathPreview({
  jobId,
  plates,
}: ToolpathPreviewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Viewer | null>(null);
  const [plateIndex, setPlateIndex] = useState(plates[0]?.index ?? 1);
  const [loaded, setLoaded] = useState<{
    key: string;
    data: PreviewData | null;
    error: string | null;
  } | null>(null);
  const [webglSupported] = useState(isWebGLAvailable);
  const [layerSelection, setLayer] = useState<{
    key: string;
    layer: number;
  } | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());

  const requestKey = `${jobId}/${plateIndex}`;
  const isCurrent = loaded?.key === requestKey;
  const data = isCurrent ? loaded.data : null;
  const isLoading = webglSupported && !isCurrent;
  const error = !webglSupported
    ? "3D-Vorschau wird nicht unterstützt | 3D preview not supported (WebGL)"
    : isCurrent
      ? loaded.error
      : null;
  const lastLayer = Math.max(0, (data?.header.layerZ.length ?? 1) - 1);
  const layer =
    layerSelection?.key === requestKey
      ? Math.min(layerSelection.layer, lastLayer)
      : lastLayer;
  const selectLayer = useCallback(
    (update: number | ((current: number) => number)) =>
      setLayer({
        key: requestKey,
        layer: typeof update === "function" ? update(layer) : update,
      }),
    [requestKey, layer],
  );

  // Viewer lifecycle
  useEffect(() => {
    if (!containerRef.current || !webglSupported) return;
    const viewer = createViewer(containerRef.current);
    viewerRef.current = viewer;
    return () => {
      viewer.dispose();
      viewerRef.current = null;
    };
  }, [webglSupported]);

  // Load preview data
  useEffect(() => {
    if (!webglSupported) return;
    const controller = new AbortController();
    const key = `${jobId}/${plateIndex}`;
    const url = `/api/jobs/${encodeURIComponent(jobId)}/plates/${plateIndex}/preview?max=${segmentBudget()}`;
    fetch(url, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          const body = await response.json().catch(() => null);
          throw new Error(body?.error ?? `HTTP ${response.status}`);
        }
        return decodePreview(await response.arrayBuffer());
      })
      .then((preview) => setLoaded({ key, data: preview, error: null }))
      .catch((e: Error) => {
        if (e.name !== "AbortError")
          setLoaded({ key, data: null, error: e.message });
      });
    return () => controller.abort();
  }, [jobId, plateIndex, webglSupported]);

  // Build scene objects
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !data) return;

    viewer.root.updateMatrixWorld(true);
    const content = new THREE.Group();
    if (data.header.bed) content.add(buildBed(data.header.bed));

    const [ox, oy, oz] = data.header.origin;
    const [sx, sy, sz] = data.header.scale;
    viewer.toolpaths.clear();
    for (const feature of data.features) {
      if (feature.segmentCount === 0) continue;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute(
        "position",
        new THREE.BufferAttribute(feature.positions, 3),
      );
      const lines = new THREE.LineSegments(
        geometry,
        new THREE.LineBasicMaterial({ color: colorFor(feature.name) }),
      );
      lines.position.set(ox, oy, oz);
      lines.scale.set(sx, sy, sz);
      content.add(lines);
      viewer.toolpaths.set(feature.name, lines);
    }

    viewer.root.add(content);
    fitCamera(viewer, data);
    viewer.render();

    return () => {
      viewer.root.remove(content);
      disposeObject(content);
      viewer.toolpaths.clear();
    };
  }, [data]);

  // Layer slider + visibility
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !data) return;
    for (const feature of data.features) {
      const lines = viewer.toolpaths.get(feature.name);
      if (!lines) continue;
      const end = feature.layerEnds[layer] ?? feature.segmentCount;
      lines.geometry.setDrawRange(0, end * 2);
      lines.visible = !hidden.has(feature.name);
    }
    viewer.render();
  }, [data, layer, hidden]);

  const resetView = useCallback(() => {
    const viewer = viewerRef.current;
    if (viewer && data) {
      fitCamera(viewer, data);
      viewer.render();
    }
  }, [data]);

  const toggleFeature = (name: string) =>
    setHidden((current) => {
      const next = new Set(current);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  const supportNames = useMemo(
    () =>
      data?.features
        .filter((f) => isSupportFeature(f.name))
        .map((f) => f.name) ?? [],
    [data],
  );
  const supportsHidden =
    supportNames.length > 0 && supportNames.every((n) => hidden.has(n));
  const toggleSupports = () =>
    setHidden((current) => {
      const next = new Set(current);
      for (const name of supportNames) {
        if (supportsHidden) next.delete(name);
        else next.add(name);
      }
      return next;
    });

  const layerCount = data?.header.layerZ.length ?? 0;
  const stats = data?.header.stats;

  return (
    <div className="space-y-3">
      {plates.length > 1 && (
        <div className="flex gap-2 overflow-x-auto pb-1" role="tablist">
          {plates.map((plate) => (
            <button
              key={plate.index}
              type="button"
              role="tab"
              aria-selected={plate.index === plateIndex}
              onClick={() => setPlateIndex(plate.index)}
              className={`shrink-0 rounded-full px-4 py-2 text-sm font-medium ${
                plate.index === plateIndex
                  ? "bg-blue-600 text-white"
                  : "bg-gray-100 text-gray-700"
              }`}
            >
              Platte | {plate.label}
            </button>
          ))}
        </div>
      )}

      <div className="relative h-[55vh] min-h-[280px] w-full overflow-hidden rounded-lg bg-gray-100 sm:h-[480px]">
        <div ref={containerRef} className="absolute inset-0" />
        {isLoading && (
          <div className="absolute inset-0 flex items-center justify-center bg-gray-100/70 text-sm text-gray-600">
            Lade Vorschau | Loading preview…
          </div>
        )}
        {error && (
          <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-red-600">
            {error}
          </div>
        )}
        <button
          type="button"
          onClick={resetView}
          className="absolute right-2 top-2 flex h-10 w-10 items-center justify-center rounded-full bg-white/90 text-gray-700 shadow"
          aria-label="Ansicht zurücksetzen | Reset view"
        >
          <RotateCcw className="h-5 w-5" />
        </button>
        {data?.header.simplified && (
          <span className="pointer-events-none absolute bottom-2 left-2 rounded bg-white/80 px-2 py-1 text-[11px] text-gray-500">
            vereinfacht | simplified
          </span>
        )}
      </div>

      {stats && (
        <dl className="grid grid-cols-3 gap-2 text-center text-sm">
          <div className="rounded-md bg-gray-50 p-2">
            <dt className="text-xs text-gray-500">Druckzeit | Time</dt>
            <dd className="font-semibold text-gray-900">
              {stats.printTime ?? "–"}
            </dd>
          </div>
          <div className="rounded-md bg-gray-50 p-2">
            <dt className="text-xs text-gray-500">Filament</dt>
            <dd className="font-semibold text-gray-900">
              {stats.filamentGrams !== undefined
                ? `${stats.filamentGrams.toFixed(1)} g`
                : stats.filamentMillimeters !== undefined
                  ? `${(stats.filamentMillimeters / 1000).toFixed(2)} m`
                  : "–"}
            </dd>
          </div>
          <div className="rounded-md bg-gray-50 p-2">
            <dt className="text-xs text-gray-500">Schichten | Layers</dt>
            <dd className="font-semibold text-gray-900">{layerCount || "–"}</dd>
          </div>
        </dl>
      )}

      {layerCount > 0 && (
        <div className="flex items-center gap-2">
          <Layers className="h-5 w-5 shrink-0 text-gray-500" />
          <button
            type="button"
            onClick={() => selectLayer((l) => Math.max(0, l - 1))}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-gray-300"
            aria-label="Schicht runter | Layer down"
          >
            <Minus className="h-4 w-4" />
          </button>
          <input
            type="range"
            min={0}
            max={layerCount - 1}
            value={layer}
            onChange={(e) => selectLayer(Number(e.target.value))}
            className="h-10 min-w-0 flex-1 accent-blue-600"
            aria-label="Schicht | Layer"
          />
          <button
            type="button"
            onClick={() => selectLayer((l) => Math.min(layerCount - 1, l + 1))}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-gray-300"
            aria-label="Schicht hoch | Layer up"
          >
            <Plus className="h-4 w-4" />
          </button>
          <span className="w-24 shrink-0 text-right text-xs tabular-nums text-gray-600">
            {layer + 1}/{layerCount}
            <br />
            {data?.header.layerZ[layer]?.toFixed(2)} mm
          </span>
        </div>
      )}

      {data && data.features.length > 0 && (
        <div className="space-y-2">
          {supportNames.length > 0 ? (
            <button
              type="button"
              onClick={toggleSupports}
              className="flex items-center gap-2 rounded-md bg-green-50 px-3 py-2 text-sm font-medium text-green-800"
            >
              {supportsHidden ? (
                <EyeOff className="h-4 w-4" />
              ) : (
                <Eye className="h-4 w-4" />
              )}
              Stützen | Supports{" "}
              {supportsHidden ? "einblenden | show" : "ausblenden | hide"}
            </button>
          ) : (
            <p className="text-xs text-gray-500">
              Keine Stützstrukturen | No supports generated
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {data.features
              .filter((feature) => feature.segmentCount > 0)
              .map((feature) => {
                const isHidden = hidden.has(feature.name);
                return (
                  <button
                    key={feature.name}
                    type="button"
                    onClick={() => toggleFeature(feature.name)}
                    aria-pressed={!isHidden}
                    className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs ${
                      isHidden
                        ? "border-gray-200 text-gray-400 line-through"
                        : "border-gray-300 text-gray-700"
                    }`}
                  >
                    <span
                      className="h-3 w-3 rounded-full"
                      style={{
                        backgroundColor: colorFor(feature.name),
                        opacity: isHidden ? 0.3 : 1,
                      }}
                    />
                    {feature.name}
                  </button>
                );
              })}
          </div>
        </div>
      )}
    </div>
  );
}
