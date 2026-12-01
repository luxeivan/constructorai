import type { EnvironmentId } from "@werstakoff/core";
import type { Camera, LayoutItem } from "../../api";

export type WallSide = "north" | "south" | "east" | "west";

export type Opening = {
  id: string;
  type: "door" | "window";
  wall: WallSide;
  offsetMm: number;
  widthMm: number;
  heightMm: number;
  sillMm?: number;
};

export type RoomState = {
  environmentId: EnvironmentId | "";
  widthMm: number;
  depthMm: number;
  heightMm: number;
  openings: Opening[];
};

export type VariantDims = {
  wMm: number;
  dMm: number;
  hMm: number;
  name: string;
  priceRub: number;
  modelId: string;
  imageUrl: string | null;
};

export type DimsMap = Map<string, VariantDims>;

export const PALETTE = [
  "#e11d48",
  "#2563eb",
  "#16a34a",
  "#f59e0b",
  "#7c3aed",
  "#0891b2",
  "#db2777",
  "#65a30d",
  "#ea580c",
  "#4f46e5",
  "#0d9488",
  "#b91c1c",
];

export function uid(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function footprint(item: LayoutItem, dims: VariantDims): { w: number; d: number } {
  return item.rotation === 90 ? { w: dims.dMm, d: dims.wMm } : { w: dims.wMm, d: dims.dMm };
}

function rectsOverlap(
  a: { x: number; y: number; w: number; d: number },
  b: { x: number; y: number; w: number; d: number },
  gap = 0,
): boolean {
  return a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.d + gap && a.y + a.d + gap > b.y;
}

export function doorZone(room: RoomState, opening: Opening): { x: number; y: number; w: number; d: number } | null {
  if (opening.type !== "door") return null;
  const depth = 600;
  if (opening.wall === "south") return { x: opening.offsetMm, y: room.depthMm - depth, w: opening.widthMm, d: depth };
  if (opening.wall === "north") return { x: opening.offsetMm, y: 0, w: opening.widthMm, d: depth };
  if (opening.wall === "west") return { x: 0, y: opening.offsetMm, w: depth, d: opening.widthMm };
  return { x: room.widthMm - depth, y: opening.offsetMm, w: depth, d: opening.widthMm };
}

export function itemProblem(
  item: LayoutItem,
  items: LayoutItem[],
  room: RoomState,
  dims: DimsMap,
): string | null {
  const variant = dims.get(item.variantId);
  if (!variant) return "Нет габаритов товара";
  const size = footprint(item, variant);
  if (item.xMm < 0 || item.yMm < 0 || item.xMm + size.w > room.widthMm || item.yMm + size.d > room.depthMm) {
    return "Товар выходит за границы помещения";
  }
  for (const opening of room.openings) {
    const zone = doorZone(room, opening);
    if (zone && rectsOverlap({ x: item.xMm, y: item.yMm, ...size }, zone)) {
      return "Товар перекрывает дверь: нужно 600 мм";
    }
  }
  for (const other of items) {
    if (other.id === item.id) continue;
    const otherVariant = dims.get(other.variantId);
    if (!otherVariant) continue;
    const otherSize = footprint(other, otherVariant);
    if (rectsOverlap({ x: item.xMm, y: item.yMm, ...size }, { x: other.xMm, y: other.yMm, ...otherSize }, -10)) {
      return "Товары пересекаются";
    }
  }
  return null;
}

export function nextSpot(
  variant: VariantDims,
  items: LayoutItem[],
  room: RoomState,
  dims: DimsMap,
  rotation: 0 | 90,
): { xMm: number; yMm: number } | null {
  const size = rotation === 90 ? { w: variant.dMm, d: variant.wMm } : { w: variant.wMm, d: variant.dMm };
  const step = 100;
  const testDims = new Map(dims);
  testDims.set("__candidate", variant);
  for (let y = 100; y + size.d <= room.depthMm; y += step) {
    for (let x = 100; x + size.w <= room.widthMm; x += step) {
      const candidate: LayoutItem = {
        id: "__candidate",
        variantId: "__candidate",
        xMm: x,
        yMm: y,
        rotation,
        color: "#000000",
        label: 1,
      };
      const problem = itemProblem(candidate, items, room, testDims);
      if (!problem) return { xMm: x, yMm: y };
    }
  }
  return null;
}

export function defaultRoom(): RoomState {
  return {
    environmentId: "",
    widthMm: 6000,
    depthMm: 4000,
    heightMm: 3000,
    openings: [
      { id: uid(), type: "door", wall: "south", offsetMm: 1000, widthMm: 900, heightMm: 2000 },
    ],
  };
}

export function defaultCamera(room: RoomState): Camera {
  return {
    id: uid(),
    xMm: Math.round(room.widthMm / 2),
    yMm: Math.round(room.depthMm - 400),
    yawDeg: 0,
    heightMm: 1600,
    fovDeg: 60,
  };
}

export function aisleWarnings(items: LayoutItem[], room: RoomState, dims: DimsMap, minMm = 800): string[] {
  const warnings: string[] = [];
  const rects = items.map((item) => {
    const variant = dims.get(item.variantId);
    if (!variant) return null;
    const size = footprint(item, variant);
    return { item, x: item.xMm, y: item.yMm, w: size.w, d: size.d };
  }).filter((rect): rect is NonNullable<typeof rect> => Boolean(rect));
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      const a = rects[i]!;
      const b = rects[j]!;
      const verticalOverlap = Math.min(a.y + a.d, b.y + b.d) - Math.max(a.y, b.y);
      const horizontalOverlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const horizontalGap = Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w));
      const verticalGap = Math.max(a.y - (b.y + b.d), b.y - (a.y + a.d));
      if (verticalOverlap > 0 && horizontalGap > 0 && horizontalGap < minMm) {
        warnings.push(`Проход между позициями ${a.item.label} и ${b.item.label}: ${horizontalGap} мм`);
      } else if (horizontalOverlap > 0 && verticalGap > 0 && verticalGap < minMm) {
        warnings.push(`Проход между позициями ${a.item.label} и ${b.item.label}: ${verticalGap} мм`);
      }
    }
  }
  return warnings;
}
