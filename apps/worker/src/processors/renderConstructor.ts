import { editConstructorScene, type ConstructorProduct } from "@werstakoff/ai";
import { getEnvironment } from "@werstakoff/core";
import { prisma } from "@werstakoff/db";
import { publishProjectEvent } from "@werstakoff/queue";
import { applyWatermark, readFileById, readPhoto, saveBuffer, setStatus, smallJpeg, toDataUrl } from "../lib.js";

type Camera = {
  id: string;
  xMm: number;
  yMm: number;
  yawDeg: number;
  heightMm: number;
  fovDeg: number;
};

type LayoutItem = {
  id: string;
  variantId: string;
  xMm: number;
  yMm: number;
  rotation: number;
  color?: string;
  label?: number;
};

export async function processRenderConstructor(input: {
  projectId: string;
  selectionId: string;
  cameraId: string;
  referenceFileId: string;
  useRoomPhoto?: boolean;
  environmentId?: string;
  passes: Array<{ passIndex: number; refVariantIds: string[] }>;
}): Promise<void> {
  const { projectId, selectionId, cameraId, referenceFileId, useRoomPhoto, environmentId, passes } = input;

  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { status: true } });
  if (!project || project.status === "done" || project.status === "finalizing") return;

  const [selection, room, reference] = await Promise.all([
    prisma.projectSelection.findUnique({
      where: { id: selectionId },
      include: { items: { include: { variant: true } } },
    }),
    prisma.projectRoom.findUnique({ where: { projectId } }),
    readFileById(referenceFileId),
  ]);
  if (!selection) throw new Error("Расстановка не найдена");
  if (!room?.widthMm || !room.wallLengthMm || !room.heightMm) throw new Error("Не заданы размеры помещения");

  const layout = selection.layoutJson as {
    cameras?: Camera[];
    items?: LayoutItem[];
  } | null;
  const camera = layout?.cameras?.find((item) => item.id === cameraId);
  if (!camera) throw new Error("Камера не найдена");
  const environment = getEnvironment(environmentId ?? room.roomType);

  const layoutItems = layout?.items ?? [];
  const byVariant = new Map(selection.items.map((item) => [item.variantId, item]));
  const yawRad = (camera.yawDeg * Math.PI) / 180;
  const forwardX = Math.sin(yawRad);
  const forwardY = -Math.cos(yawRad);
  const rightX = Math.cos(yawRad);
  const rightY = Math.sin(yawRad);

  const baseImage = { type: "base64" as const, data: toDataUrl(reference.buffer, reference.mime) };
  let roomPhoto: { type: "base64"; data: string } | undefined;
  if (useRoomPhoto) {
    try {
      const photo = await readPhoto(projectId, "original");
      const small = await smallJpeg(photo.buffer, 900);
      roomPhoto = { type: "base64", data: toDataUrl(small.buffer, small.mime) };
    } catch {
      roomPhoto = undefined;
    }
  }
  const errors: string[] = [];
  let saved = 0;

  for (const pass of passes) {
    try {
      const refVariants = await prisma.catalogVariant.findMany({
        where: { id: { in: pass.refVariantIds }, imageFileId: { not: null } },
        include: { imageFile: true },
      });
      const refPartByModel = new Map<string, { type: "base64"; data: string }>();
      for (const variant of refVariants) {
        if (!variant.imageFile || refPartByModel.has(variant.modelId)) continue;
        try {
          const image = await readFileById(variant.imageFileId!);
          const small = await smallJpeg(image.buffer, 420);
          refPartByModel.set(variant.modelId, { type: "base64", data: toDataUrl(small.buffer, small.mime) });
        } catch {
          // референс товара недоступен — работаем по описанию
        }
      }

      const productImages: Array<{ type: "base64"; data: string }> = [];
      const referenceSlots = new Map<string, number>();
      const products: ConstructorProduct[] = layoutItems.map((layoutItem) => {
        const item = byVariant.get(layoutItem.variantId);
        const variant = item?.variant;
        const dims =
          variant?.widthMm && variant.depthMm && variant.heightMm
            ? `${variant.widthMm}×${variant.depthMm}×${variant.heightMm}`
            : "по запросу";
        const rotated = layoutItem.rotation === 90;
        const width = variant?.widthMm && variant.depthMm ? (rotated ? variant.depthMm : variant.widthMm) : 0;
        const depth = variant?.widthMm && variant.depthMm ? (rotated ? variant.widthMm : variant.depthMm) : 0;
        const centerX = layoutItem.xMm + width / 2;
        const centerY = layoutItem.yMm + depth / 2;
        const dx = centerX - camera.xMm;
        const dy = centerY - camera.yMm;
        const lateral = dx * rightX + dy * rightY;
        const forwardDepth = dx * forwardX + dy * forwardY;
        const distance = Math.hypot(dx, dy);
        const halfWidth = Math.max(1, forwardDepth) * Math.tan((camera.fovDeg * Math.PI) / 360);
        const screenPercent = Math.min(98, Math.max(2, Math.round((0.5 + lateral / (2 * halfWidth)) * 100)));
        const viewSide = Math.abs(lateral) < 250 ? "по центру" : lateral < 0 ? "слева" : "справа";
        const viewDepth = distance < 2000 ? "ближе" : distance < 4000 ? "средняя глубина" : "дальше";
        let referenceIndex: number | undefined;
        const refPart = variant ? refPartByModel.get(variant.modelId) : undefined;
        if (variant && refPart) {
          const existingSlot = referenceSlots.get(variant.modelId);
          if (existingSlot) {
            referenceIndex = existingSlot;
          } else if (productImages.length < 8) {
            referenceIndex = productImages.length + 1;
            referenceSlots.set(variant.modelId, referenceIndex);
            productImages.push(refPart);
          }
        }
        return {
          boxNumber: layoutItem.label ?? 1,
          name: variant?.name ?? "Товар",
          article: variant?.article ?? "",
          dimensions: dims,
          color: layoutItem.color ?? "#888888",
          position: `x=${layoutItem.xMm} мм, y=${layoutItem.yMm} мм, поворот ${layoutItem.rotation}°`,
          viewSide,
          viewDepth,
          distanceMm: Math.round(distance),
          lateralMm: Math.round(lateral),
          screenPercent,
          hasReference: Boolean(referenceIndex),
          referenceIndex,
        };
      });

      const result = await editConstructorScene({
        projectId,
        baseImage,
        roomPhoto,
        productImages,
        products,
        room: { widthMm: room.widthMm, depthMm: room.wallLengthMm, heightMm: room.heightMm },
        camera,
        environment,
        passIndex: pass.passIndex,
        passCount: passes.length,
        aspectRatio: "3:2",
      });

      const rawFile = await saveBuffer(`projects/${projectId}/renders/raw`, result.buffer, "image/jpeg", "jpg");
      await prisma.projectPhoto.create({
        data: {
          projectId,
          kind: "preview_raw",
          fileId: rawFile.id,
          width: rawFile.width,
          height: rawFile.height,
        },
      });
      const watermarked = await applyWatermark(result.buffer);
      const file = await saveBuffer(`projects/${projectId}/renders`, watermarked, "image/jpeg", "jpg");
      await prisma.projectRender.create({
        data: {
          projectId,
          selectionId,
          kind: "preview",
          variantIndex: pass.passIndex,
          fileId: file.id,
          prompt: result.prompt,
          model: "google/gemini-nano-banana-2.1",
          costRub: result.costRub,
          metaJson: {
            cameraId,
            passIndex: pass.passIndex,
            passCount: passes.length,
            refVariantIds: pass.refVariantIds,
            rawFileId: rawFile.id,
            referenceFileId,
          },
        },
      });
      saved += 1;
      await publishProjectEvent(projectId, {
        status: "rendering",
        message: `Готов вариант ${saved} из ${passes.length}`,
        payload: { passIndex: pass.passIndex },
      });
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
      console.error(`[constructor render ${projectId}] pass ${pass.passIndex}:`, error);
    }
  }

  if (saved === 0) {
    throw new Error(errors[0] ?? "Не удалось сгенерировать изображение");
  }

  const latest = await prisma.project.findUnique({ where: { id: projectId }, select: { status: true } });
  if (latest && latest.status !== "done" && latest.status !== "finalizing") {
    await setStatus(projectId, "review", errors.length ? `Часть проходов не удалась: ${errors[0]}` : null);
  }
}
