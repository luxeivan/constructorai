import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import * as THREE from "three";
import type { Camera, LayoutItem } from "../../api";
import type { RoomState } from "./types";

export type SceneItem = LayoutItem & { wMm: number; dMm: number; hMm: number };

export type Scene3DHandle = { capture: () => string };

type Props = {
  room: RoomState;
  items: SceneItem[];
  camera: Camera;
};

function labelTexture(text: string, color: string): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(64, 64, 58, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 7;
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 58px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 64, 68);
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

export const Scene3D = forwardRef<Scene3DHandle, Props>(function Scene3D({ room, items, camera }, ref) {
  const containerRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);

  useImperativeHandle(ref, () => ({
    capture: () => {
      const renderer = rendererRef.current;
      const scene = sceneRef.current;
      const cam = cameraRef.current;
      if (!renderer || !scene || !cam) return "";
      renderer.render(scene, cam);
      return renderer.domElement.toDataURL("image/png");
    },
  }));

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setSize(1200, 800, false);
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "auto";
    renderer.domElement.style.display = "block";
    container.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#d9dde3");
    const cam = new THREE.PerspectiveCamera(60, 1.5, 10, 100000);
    rendererRef.current = renderer;
    sceneRef.current = scene;
    cameraRef.current = cam;
    return () => {
      renderer.dispose();
      renderer.domElement.remove();
      rendererRef.current = null;
      sceneRef.current = null;
      cameraRef.current = null;
    };
  }, []);

  useEffect(() => {
    const scene = sceneRef.current;
    const cam = cameraRef.current;
    const renderer = rendererRef.current;
    if (!scene || !cam || !renderer) return;

    scene.clear();
    scene.add(new THREE.AmbientLight(0xffffff, 1.5));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(room.widthMm * 0.3, room.heightMm * 2, room.depthMm * 0.2);
    scene.add(sun);

    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(room.widthMm, room.depthMm),
      new THREE.MeshStandardMaterial({ color: "#c4c8ce", roughness: 0.95 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(room.widthMm / 2, 0, room.depthMm / 2);
    scene.add(floor);

    const grid = new THREE.GridHelper(Math.max(room.widthMm, room.depthMm), 40, 0x9aa0a8, 0xb7bcc3);
    grid.position.set(room.widthMm / 2, 1, room.depthMm / 2);
    scene.add(grid);

    const ceiling = new THREE.Mesh(
      new THREE.PlaneGeometry(room.widthMm, room.depthMm),
      new THREE.MeshStandardMaterial({ color: "#e8eaed", roughness: 1, side: THREE.DoubleSide }),
    );
    ceiling.rotation.x = Math.PI / 2;
    ceiling.position.set(room.widthMm / 2, room.heightMm, room.depthMm / 2);
    scene.add(ceiling);

    const wallMat = new THREE.MeshStandardMaterial({ color: "#f1f2f4", roughness: 0.9, side: THREE.DoubleSide });
    const thickness = 120;
    const height = room.heightMm;
    const addWall = (x: number, z: number, w: number, d: number, h = height, y = h / 2) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallMat);
      mesh.position.set(x, y, z);
      scene.add(mesh);
    };

    const addWallWithGaps = (
      side: "north" | "south" | "west" | "east",
      length: number,
      x: number,
      z: number,
      horizontal: boolean,
    ) => {
      const doors = room.openings.filter((opening) => opening.wall === side && opening.type === "door");
      if (doors.length === 0) {
        addWall(x, z, horizontal ? length : thickness, horizontal ? thickness : length);
        return;
      }
      let cursor = 0;
      for (const door of doors.sort((a, b) => a.offsetMm - b.offsetMm)) {
        const start = Math.max(cursor, door.offsetMm);
        const end = Math.min(length, door.offsetMm + door.widthMm);
        if (start > cursor) {
          const seg = start - cursor;
          addWall(
            horizontal ? x - length / 2 + cursor + seg / 2 : x,
            horizontal ? z : z - length / 2 + cursor + seg / 2,
            horizontal ? seg : thickness,
            horizontal ? thickness : seg,
          );
        }
        const lintelH = height - (door.heightMm ?? 2000);
        if (lintelH > 0) {
          addWall(
            horizontal ? x - length / 2 + (start + end) / 2 : x,
            horizontal ? z : z - length / 2 + (start + end) / 2,
            horizontal ? Math.max(0, end - start) : thickness,
            horizontal ? thickness : Math.max(0, end - start),
            lintelH,
            height - lintelH / 2,
          );
        }
        cursor = end;
      }
      if (cursor < length) {
        const seg = length - cursor;
        addWall(
          horizontal ? x - length / 2 + cursor + seg / 2 : x,
          horizontal ? z : z - length / 2 + cursor + seg / 2,
          horizontal ? seg : thickness,
          horizontal ? thickness : seg,
        );
      }
    };

    addWallWithGaps("north", room.widthMm, room.widthMm / 2, -thickness / 2, true);
    addWallWithGaps("south", room.widthMm, room.widthMm / 2, room.depthMm + thickness / 2, true);
    addWallWithGaps("west", room.depthMm, -thickness / 2, room.depthMm / 2, false);
    addWallWithGaps("east", room.depthMm, room.widthMm + thickness / 2, room.depthMm / 2, false);

    for (const opening of room.openings) {
      if (opening.type !== "window") continue;
      const plane = new THREE.Mesh(
        new THREE.PlaneGeometry(opening.widthMm, opening.heightMm ?? 1200),
        new THREE.MeshBasicMaterial({ color: "#8ec5ff", transparent: true, opacity: 0.85 }),
      );
      const sill = opening.sillMm ?? 900;
      const y = sill + (opening.heightMm ?? 1200) / 2;
      if (opening.wall === "north") {
        plane.position.set(opening.offsetMm + opening.widthMm / 2, y, 20);
      } else if (opening.wall === "south") {
        plane.position.set(opening.offsetMm + opening.widthMm / 2, y, room.depthMm - 20);
        plane.rotation.y = Math.PI;
      } else if (opening.wall === "west") {
        plane.position.set(20, y, opening.offsetMm + opening.widthMm / 2);
        plane.rotation.y = Math.PI / 2;
      } else {
        plane.position.set(room.widthMm - 20, y, opening.offsetMm + opening.widthMm / 2);
        plane.rotation.y = -Math.PI / 2;
      }
      scene.add(plane);
    }

    for (const item of items) {
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(item.wMm, item.hMm, item.dMm),
        new THREE.MeshStandardMaterial({ color: item.color, roughness: 0.55, metalness: 0.15 }),
      );
      box.position.set(item.xMm + item.wMm / 2, item.hMm / 2, item.yMm + item.dMm / 2);
      scene.add(box);
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(box.geometry),
        new THREE.LineBasicMaterial({ color: "#1f2937", transparent: true, opacity: 0.55 }),
      );
      edges.position.copy(box.position);
      scene.add(edges);

      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: labelTexture(String(item.label), item.color), depthTest: false }),
      );
      sprite.position.set(item.xMm + item.wMm / 2, item.hMm + 350, item.yMm + item.dMm / 2);
      sprite.scale.set(520, 520, 1);
      scene.add(sprite);
    }

    cam.fov = camera.fovDeg;
    cam.aspect = 1.5;
    cam.updateProjectionMatrix();
    cam.position.set(camera.xMm, camera.heightMm, camera.yMm);
    const yaw = (camera.yawDeg * Math.PI) / 180;
    cam.lookAt(camera.xMm + Math.sin(yaw) * 3000, 750, camera.yMm - Math.cos(yaw) * 3000);
    renderer.render(scene, cam);
  }, [room, items, camera]);

  return <div ref={containerRef} className="overflow-hidden rounded-xl border border-neutral-200 bg-neutral-200" />;
});
