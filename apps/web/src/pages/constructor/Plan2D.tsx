import { useRef } from "react";
import type { Camera, LayoutItem } from "../../api";
import { doorZone, footprint, itemProblem, type DimsMap, type RoomState } from "./types";

type Props = {
  room: RoomState;
  items: LayoutItem[];
  dims: DimsMap;
  cameras: Camera[];
  activeCamera: Camera | null;
  selectedId: string | null;
  mode: "select" | "camera";
  zoom: number;
  onSelect: (id: string | null) => void;
  onDragStartItem: () => void;
  onMoveItem: (id: string, xMm: number, yMm: number) => void;
  onDropVariant: (variantId: string, xMm: number, yMm: number) => void;
  onPlaceCamera: (xMm: number, yMm: number) => void;
  onSelectCamera: (id: string) => void;
  onMoveCamera: (id: string, xMm: number, yMm: number) => void;
  onRotateCamera: (id: string, yawDeg: number) => void;
};

export function Plan2D(props: Props) {
  const { room, items, dims, cameras, activeCamera, selectedId, mode, zoom } = props;
  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<
    | { kind: "item"; id: string; offsetX: number; offsetY: number; startX: number; startY: number }
    | { kind: "camera"; id: string; offsetX: number; offsetY: number }
    | { kind: "rotate"; id: string }
    | null
  >(null);

  function point(event: { clientX: number; clientY: number }): { x: number; y: number } {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const pt = svg.createSVGPoint();
    pt.x = event.clientX;
    pt.y = event.clientY;
    const transformed = pt.matrixTransform(svg.getScreenCTM()!.inverse());
    return { x: transformed.x, y: transformed.y };
  }

  function snap(value: number): number {
    return Math.round(value / 10) * 10;
  }

  function handleItemDown(event: React.PointerEvent, item: LayoutItem) {
    event.stopPropagation();
    props.onSelect(item.id);
    const p = point(event);
    dragRef.current = {
      kind: "item",
      id: item.id,
      offsetX: p.x - item.xMm,
      offsetY: p.y - item.yMm,
      startX: item.xMm,
      startY: item.yMm,
    };
    props.onDragStartItem();
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
  }

  function handleMove(event: React.PointerEvent) {
    const drag = dragRef.current;
    if (!drag) return;
    const p = point(event);

    if (drag.kind === "camera") {
      const x = Math.min(Math.max(0, snap(p.x - drag.offsetX)), room.widthMm);
      const y = Math.min(Math.max(0, snap(p.y - drag.offsetY)), room.depthMm);
      props.onMoveCamera(drag.id, x, y);
      return;
    }

    if (drag.kind === "rotate") {
      const camera = cameras.find((row) => row.id === drag.id);
      if (!camera) return;
      const angle = (Math.atan2(p.x - camera.xMm, -(p.y - camera.yMm)) * 180) / Math.PI;
      props.onRotateCamera(drag.id, Math.round(angle));
      return;
    }

    const item = items.find((row) => row.id === drag.id);
    const variant = item ? dims.get(item.variantId) : null;
    if (!item || !variant) return;
    const size = footprint(item, variant);
    const x = Math.min(Math.max(0, snap(p.x - drag.offsetX)), room.widthMm - size.w);
    const y = Math.min(Math.max(0, snap(p.y - drag.offsetY)), room.depthMm - size.d);
    props.onMoveItem(item.id, x, y);
  }

  function handleUp() {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    if (drag.kind !== "item") return;
    const item = items.find((row) => row.id === drag.id);
    if (!item) return;
    const problem = itemProblem(item, items, room, dims);
    if (problem) props.onMoveItem(item.id, drag.startX, drag.startY);
  }

  function handleCameraDown(event: React.PointerEvent, camera: Camera) {
    event.stopPropagation();
    props.onSelectCamera(camera.id);
    const p = point(event);
    dragRef.current = {
      kind: "camera",
      id: camera.id,
      offsetX: p.x - camera.xMm,
      offsetY: p.y - camera.yMm,
    };
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
  }

  function handleRotateDown(event: React.PointerEvent, camera: Camera) {
    event.stopPropagation();
    props.onSelectCamera(camera.id);
    dragRef.current = { kind: "rotate", id: camera.id };
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
  }

  function handleDrop(event: React.DragEvent) {
    event.preventDefault();
    const variantId = event.dataTransfer.getData("text/variant");
    if (!variantId) return;
    const p = point(event);
    props.onDropVariant(variantId, Math.max(0, snap(p.x)), Math.max(0, snap(p.y)));
  }

  const pad = 350;
  const doorZones = room.openings
    .map((opening) => doorZone(room, opening))
    .filter((zone): zone is { x: number; y: number; w: number; d: number } => Boolean(zone));

  return (
    <div className="overflow-auto rounded-xl border border-neutral-200 bg-neutral-50">
      <svg
        ref={svgRef}
        viewBox={`${-pad} ${-pad} ${room.widthMm + pad * 2} ${room.depthMm + pad * 2}`}
        className="touch-none select-none"
        style={{ width: `${zoom * 100}%`, minWidth: zoom > 1 ? "100%" : undefined, display: "block" }}
        onPointerMove={handleMove}
        onPointerUp={handleUp}
        onPointerCancel={handleUp}
        onDragOver={(event) => event.preventDefault()}
        onDrop={handleDrop}
        onPointerDown={(event) => {
          if (mode === "camera") {
            const p = point(event);
            props.onPlaceCamera(snap(p.x), snap(p.y));
          } else {
            props.onSelect(null);
          }
        }}
      >
        <defs>
          <pattern id="grid10" width="100" height="100" patternUnits="userSpaceOnUse">
            <path d="M 100 0 L 0 0 0 100" fill="none" stroke="#e5e7eb" strokeWidth="6" />
          </pattern>
          <pattern id="grid100" width="1000" height="1000" patternUnits="userSpaceOnUse">
            <rect width="1000" height="1000" fill="url(#grid10)" />
            <path d="M 1000 0 L 0 0 0 1000" fill="none" stroke="#d1d5db" strokeWidth="12" />
          </pattern>
        </defs>

        <rect x="0" y="0" width={room.widthMm} height={room.depthMm} fill="#ffffff" />
        <rect x="0" y="0" width={room.widthMm} height={room.depthMm} fill="url(#grid100)" />
        <rect x="0" y="0" width={room.widthMm} height={room.depthMm} fill="none" stroke="#374151" strokeWidth="60" />

        {doorZones.map((zone, index) => (
          <rect
            key={index}
            x={zone.x}
            y={zone.y}
            width={zone.w}
            height={zone.d}
            fill="#fef3c7"
            stroke="#f59e0b"
            strokeWidth="12"
            strokeDasharray="40 30"
          />
        ))}

        {room.openings.map((opening) => {
          const thickness = 90;
          if (opening.type === "door") {
            if (opening.wall === "south" || opening.wall === "north") {
              const y = opening.wall === "south" ? room.depthMm : 0;
              return (
                <rect
                  key={opening.id}
                  x={opening.offsetMm}
                  y={y - thickness / 2}
                  width={opening.widthMm}
                  height={thickness}
                  fill="#ffffff"
                  stroke="#111827"
                  strokeWidth="10"
                />
              );
            }
            const x = opening.wall === "west" ? 0 : room.widthMm;
            return (
              <rect
                key={opening.id}
                x={x - thickness / 2}
                y={opening.offsetMm}
                width={thickness}
                height={opening.widthMm}
                fill="#ffffff"
                stroke="#111827"
                strokeWidth="10"
              />
            );
          }
          const stroke = "#2563eb";
          if (opening.wall === "south" || opening.wall === "north") {
            const y = opening.wall === "south" ? room.depthMm : 0;
            return (
              <line
                key={opening.id}
                x1={opening.offsetMm}
                x2={opening.offsetMm + opening.widthMm}
                y1={y}
                y2={y}
                stroke={stroke}
                strokeWidth="40"
              />
            );
          }
          const x = opening.wall === "west" ? 0 : room.widthMm;
          return (
            <line
              key={opening.id}
              x1={x}
              x2={x}
              y1={opening.offsetMm}
              y2={opening.offsetMm + opening.widthMm}
              stroke={stroke}
              strokeWidth="40"
            />
          );
        })}

        {items.map((item) => {
          const variant = dims.get(item.variantId);
          if (!variant) return null;
          const size = footprint(item, variant);
          const problem = itemProblem(item, items, room, dims);
          const selected = item.id === selectedId;
          return (
            <g
              key={item.id}
              transform={`translate(${item.xMm} ${item.yMm})`}
              onPointerDown={(event) => handleItemDown(event, item)}
              className="cursor-move"
            >
              <rect
                width={size.w}
                height={size.d}
                fill={item.color}
                fillOpacity={0.82}
                stroke={problem ? "#dc2626" : selected ? "#111827" : "#ffffff"}
                strokeWidth={selected ? 26 : 14}
              />
              <text
                x={size.w / 2}
                y={size.d / 2}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={Math.max(130, Math.min(size.w, size.d) * 0.42)}
                fontWeight="700"
                fill="#ffffff"
              >
                {item.label}
              </text>
            </g>
          );
        })}

        {cameras.map((camera) => {
          const active = camera.id === activeCamera?.id;
          const yaw = (camera.yawDeg * Math.PI) / 180;
          const half = (camera.fovDeg * Math.PI) / 360;
          const length = 2600;
          const left = yaw - half;
          const right = yaw + half;
          const points = [
            `${camera.xMm},${camera.yMm}`,
            `${camera.xMm + Math.sin(left) * length},${camera.yMm - Math.cos(left) * length}`,
            `${camera.xMm + Math.sin(right) * length},${camera.yMm - Math.cos(right) * length}`,
          ].join(" ");
          const handleX = Math.min(Math.max(150, camera.xMm + Math.sin(yaw) * 700), room.widthMm - 150);
          const handleY = Math.min(Math.max(150, camera.yMm - Math.cos(yaw) * 700), room.depthMm - 150);
          return (
            <g key={camera.id}>
              <polygon
                points={points}
                fill={active ? "#e62460" : "#94a3b8"}
                fillOpacity={0.18}
                pointerEvents="none"
              />
              <circle
                cx={camera.xMm}
                cy={camera.yMm}
                r={active ? 180 : 140}
                fill={active ? "#e62460" : "#64748b"}
                stroke="#ffffff"
                strokeWidth="22"
                onPointerDown={(event) => handleCameraDown(event, camera)}
                className="cursor-move"
                data-camera-body={camera.id}
              />
              <line
                x1={camera.xMm}
                y1={camera.yMm}
                x2={camera.xMm + Math.sin(yaw) * 900}
                y2={camera.yMm - Math.cos(yaw) * 900}
                stroke="#ffffff"
                strokeWidth="26"
                pointerEvents="none"
              />
              <circle
                cx={handleX}
                cy={handleY}
                r={110}
                fill="#ffffff"
                stroke={active ? "#e62460" : "#64748b"}
                strokeWidth="28"
                onPointerDown={(event) => handleRotateDown(event, camera)}
                className="cursor-grab"
                data-camera-rotate={camera.id}
              />
            </g>
          );
        })}
      </svg>
    </div>
  );
}
