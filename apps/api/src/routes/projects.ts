import { Router } from "express";
import multer from "multer";
import { AppError, CONSTRUCTOR_MAX_PASSES, CONSTRUCTOR_MAX_REFS, constructorLayoutSchema, constructorRoomSchema, correctionSchema, getEnvironment, projectChannel, roomDimensionsSchema, validateWizardAnswers, wizardAnswersSchema } from "@werstakoff/core";
import { prisma } from "@werstakoff/db";
import { createSubscriber, enqueueAiJob } from "@werstakoff/queue";
import { deleteObject } from "@werstakoff/storage";
import { currentUser, requireUser } from "../auth.js";
import { normalizePhoto, saveBuffer } from "../files.js";

export const projectsRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 1 },
});

async function getProject(projectId: string, userId: string) {
  const project = await prisma.project.findFirst({
    where: { id: projectId, userId, deletedAt: null },
  });
  if (!project) throw AppError.notFound("Проект не найден");
  return project;
}

function fileUrl(fileId: string | null | undefined): string | null {
  return fileId ? `/api/files/${fileId}` : null;
}

projectsRouter.use(requireUser);

projectsRouter.get("/", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const projects = await prisma.project.findMany({
      where: { userId: user.id, deletedAt: null },
      orderBy: { createdAt: "desc" },
      include: {
        photos: { where: { kind: "original" }, include: { file: true }, take: 1 },
        renders: { where: { kind: "preview" }, orderBy: { createdAt: "desc" }, take: 1, include: { file: true } },
        orders: { orderBy: { createdAt: "desc" }, take: 1 },
      },
    });

    res.json({
      projects: projects.map((project) => ({
        id: project.id,
        title: project.title,
        status: project.status,
        error: project.error,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
        coverUrl: fileUrl(project.photos[0]?.fileId),
        previewUrl: fileUrl(project.renders[0]?.fileId),
        orderId: project.orders[0]?.id ?? null,
      })),
    });
  } catch (error) {
    next(error);
  }
});

projectsRouter.post("/", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const mode = req.body?.mode === "classic" ? "classic" : "constructor";
    const project = await prisma.project.create({
      data: {
        userId: user.id,
        title: `Проект от ${new Date().toLocaleDateString("ru-RU")}`,
        mode,
        status: mode === "constructor" ? "editor" : "draft",
      },
    });
    res.status(201).json({ project: { id: project.id, status: project.status, mode: project.mode } });
  } catch (error) {
    next(error);
  }
});

projectsRouter.put("/:id/room", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const project = await getProject(String(req.params.id), user.id);
    const data = constructorRoomSchema.parse(req.body);
    if (!data.openings.some((opening) => opening.type === "door")) {
      throw AppError.badRequest("Добавьте хотя бы одну дверь");
    }
    const hasDoor = data.openings.some((opening) => opening.type === "door");
    const hasWindow = data.openings.some((opening) => opening.type === "window");
    const payload = {
      roomType: data.environmentId,
      wallLengthMm: data.depthMm,
      widthMm: data.widthMm,
      heightMm: data.heightMm,
      hasDoor,
      hasWindow,
      featuresJson: { constructor: true, environmentId: data.environmentId, openings: data.openings },
      confirmedByUser: true,
    };

    const room = await prisma.projectRoom.upsert({
      where: { projectId: project.id },
      update: payload,
      create: { projectId: project.id, ...payload },
    });

    if (project.status === "draft" || project.status === "failed") {
      await prisma.project.update({ where: { id: project.id }, data: { status: "editor", error: null } });
    }
    res.json({ room });
  } catch (error) {
    next(error);
  }
});

projectsRouter.put("/:id/layout", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const project = await getProject(String(req.params.id), user.id);
    const data = constructorLayoutSchema.parse(req.body);

    const room = await prisma.projectRoom.findUnique({ where: { projectId: project.id } });
    if (!room || !room.widthMm || !room.wallLengthMm || !room.heightMm) {
      throw AppError.badRequest("Сначала задайте размеры помещения");
    }
    if (data.items.length === 0) throw AppError.badRequest("Добавьте хотя бы один товар на план");
    if (!data.cameras.some((camera) => camera.id === data.activeCameraId)) {
      throw AppError.badRequest("Активная камера не найдена");
    }

    const variantIds = [...new Set(data.items.map((item) => item.variantId))];
    const variants = await prisma.catalogVariant.findMany({
      where: { id: { in: variantIds }, isActive: true, priceRub: { gt: 0 } },
      include: { model: true },
    });
    if (variants.length !== variantIds.length) {
      throw AppError.badRequest("Часть товаров недоступна. Обновите каталог.");
    }
    const byId = new Map(variants.map((variant) => [variant.id, variant]));

    for (const item of data.items) {
      const variant = byId.get(item.variantId);
      if (!variant) throw AppError.badRequest("Товар не найден");
      if (!variant.widthMm || !variant.depthMm || !variant.heightMm) {
        throw AppError.badRequest(`У товара «${variant.name}» не заданы габариты`);
      }
      const rotated = item.rotation === 90;
      const width = rotated ? variant.depthMm : variant.widthMm;
      const depth = rotated ? variant.widthMm : variant.depthMm;
      if (item.xMm + width > room.widthMm || item.yMm + depth > room.wallLengthMm) {
        throw AppError.badRequest(`Товар «${variant.name}» выходит за границы помещения`);
      }
      if (variant.heightMm > room.heightMm) {
        throw AppError.badRequest(`Товар «${variant.name}» выше потолка`);
      }
    }

    const rects = data.items.map((item) => {
      const variant = byId.get(item.variantId)!;
      const rotated = item.rotation === 90;
      return {
        id: item.id,
        name: variant.name,
        x: item.xMm,
        y: item.yMm,
        w: rotated ? variant.depthMm! : variant.widthMm!,
        d: rotated ? variant.widthMm! : variant.depthMm!,
      };
    });
    const overlaps = (a: { x: number; y: number; w: number; d: number }, b: { x: number; y: number; w: number; d: number }) =>
      a.x < b.x + b.w - 10 && a.x + a.w - 10 > b.x && a.y < b.y + b.d - 10 && a.y + a.d - 10 > b.y;
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        if (overlaps(rects[i]!, rects[j]!)) {
          throw AppError.badRequest(`Товары «${rects[i]!.name}» и «${rects[j]!.name}» пересекаются`);
        }
      }
    }

    const features = room.featuresJson as { openings?: Array<{ type: string; wall: string; offsetMm: number; widthMm: number }> } | null;
    for (const opening of features?.openings ?? []) {
      if (opening.type !== "door") continue;
      const depth = 600;
      const zone =
        opening.wall === "south"
          ? { x: opening.offsetMm, y: room.wallLengthMm - depth, w: opening.widthMm, d: depth }
          : opening.wall === "north"
            ? { x: opening.offsetMm, y: 0, w: opening.widthMm, d: depth }
            : opening.wall === "west"
              ? { x: 0, y: opening.offsetMm, w: depth, d: opening.widthMm }
              : { x: room.widthMm - depth, y: opening.offsetMm, w: depth, d: opening.widthMm };
      for (const rect of rects) {
        if (overlaps(rect, zone)) {
          throw AppError.badRequest(`Товар «${rect.name}» перекрывает дверь: нужно 600 мм`);
        }
      }
    }

    let totalRub = 0;
    for (const item of data.items) {
      const variant = byId.get(item.variantId);
      if (variant) totalRub += variant.priceRub;
    }

    const last = await prisma.projectSelection.findFirst({
      where: { projectId: project.id },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    const version = (last?.version ?? 0) + 1;

    const selection = await prisma.projectSelection.create({
      data: {
        projectId: project.id,
        version,
        reason: version === 1 ? "initial" : "correction",
        totalRub,
        layoutJson: {
          ...data,
          schema: "constructor-v1",
          room: { widthMm: room.widthMm, depthMm: room.wallLengthMm, heightMm: room.heightMm },
        },
        items: {
          create: data.items.map((item) => {
            const variant = byId.get(item.variantId)!;
            return {
              variantId: item.variantId,
              qty: 1,
              unitPriceRub: variant.priceRub,
              positionJson: {
                xMm: item.xMm,
                yMm: item.yMm,
                rotation: item.rotation,
                color: item.color,
                label: item.label,
              },
            };
          }),
        },
      },
    });

    await prisma.project.update({ where: { id: project.id }, data: { status: "editor", error: null } });
    res.json({ selection: { id: selection.id, version: selection.version, totalRub: selection.totalRub } });
  } catch (error) {
    next(error);
  }
});

projectsRouter.delete("/:id", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const project = await getProject(String(req.params.id), user.id);

    const photos = await prisma.projectPhoto.findMany({ where: { projectId: project.id }, include: { file: true } });
    const renders = await prisma.projectRender.findMany({ where: { projectId: project.id }, include: { file: true } });
    const files = [...photos.map((photo) => photo.file), ...renders.map((render) => render.file)];
    const hasOrders = (await prisma.order.count({ where: { projectId: project.id } })) > 0;

    if (hasOrders) {
      await prisma.projectRender.deleteMany({ where: { projectId: project.id } });
      await prisma.projectPhoto.deleteMany({ where: { projectId: project.id } });
      await prisma.correction.deleteMany({ where: { projectId: project.id } });
      await prisma.projectSelection.deleteMany({ where: { projectId: project.id } });
      await prisma.projectRoom.deleteMany({ where: { projectId: project.id } });
      await prisma.wizardAnswer.deleteMany({ where: { projectId: project.id } });
      await prisma.project.update({
        where: { id: project.id },
        data: { title: "Удалён по запросу", status: "deleted", deletedAt: new Date() },
      });
    } else {
      await prisma.project.delete({ where: { id: project.id } });
    }

    for (const file of files) {
      await deleteObject(file.key).catch(() => undefined);
      await prisma.fileObject.delete({ where: { id: file.id } }).catch(() => undefined);
    }

    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

projectsRouter.get("/:id/debug", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const project = await getProject(String(req.params.id), user.id);

    const full = await prisma.project.findUnique({
      where: { id: project.id },
      include: {
        room: true,
        photos: { where: { kind: { in: ["reference", "original"] } }, orderBy: { createdAt: "desc" }, take: 20 },
        selections: {
          orderBy: { version: "desc" },
          take: 1,
          include: {
            items: { include: { variant: { include: { imageFile: true, model: true } } } },
          },
        },
        renders: { where: { kind: "preview" }, orderBy: { createdAt: "desc" }, take: 12 },
        aiJobs: { where: { type: "render-constructor" }, orderBy: { createdAt: "desc" }, take: 5 },
      },
    });
    if (!full) throw AppError.notFound("Проект не найден");

    const selection = full.selections[0];
    const referencePhoto = full.photos.find((photo) => photo.kind === "reference");
    const originalPhoto = full.photos.find((photo) => photo.kind === "original");
    const layout = selection?.layoutJson as {
      items?: unknown[];
      cameras?: Array<{ id: string; xMm: number; yMm: number; yawDeg: number; heightMm: number; fovDeg: number }>;
      activeCameraId?: string;
    } | null;
    const roomFeatures = full.room?.featuresJson as { environmentId?: string } | null;
    const environment = getEnvironment(full.room?.roomType ?? roomFeatures?.environmentId);

    const latestByPass = new Map<number, (typeof full.renders)[number]>();
    for (const render of full.renders) {
      if (selection && render.selectionId && render.selectionId !== selection.id) continue;
      const meta = render.metaJson as { passIndex?: number } | null;
      const passIndex = Number(meta?.passIndex ?? render.variantIndex);
      if (!latestByPass.has(passIndex)) latestByPass.set(passIndex, render);
    }
    const renderRows = [...latestByPass.entries()].sort(([a], [b]) => a - b);
    const latestMeta = renderRows[0]?.[1]?.metaJson as { cameraId?: string } | null;
    const camera =
      layout?.cameras?.find((item) => item.id === latestMeta?.cameraId) ??
      layout?.cameras?.find((item) => item.id === layout.activeCameraId) ??
      layout?.cameras?.[0] ??
      null;

    const refIds = new Set<string>();
    for (const [, render] of renderRows) {
      const meta = render.metaJson as { refVariantIds?: string[] } | null;
      for (const id of meta?.refVariantIds ?? []) refIds.add(id);
    }
    const variants = refIds.size
      ? await prisma.catalogVariant.findMany({
          where: { id: { in: [...refIds] } },
          include: { imageFile: true, model: true },
        })
      : [];
    const variantMap = new Map(variants.map((variant) => [variant.id, variant]));

    const rawFileIds = renderRows
      .map(([, render]) => (render.metaJson as { rawFileId?: string } | null)?.rawFileId)
      .filter((id): id is string => Boolean(id));
    const rawFiles = rawFileIds.length
      ? await prisma.fileObject.findMany({ where: { id: { in: rawFileIds } } })
      : [];
    const rawFileMap = new Map(rawFiles.map((file) => [file.id, file]));

    res.json({
      project: { id: full.id, status: full.status, error: full.error },
      room: full.room,
      environment,
      selection: selection ? { id: selection.id, version: selection.version, layout } : null,
      camera,
      reference: referencePhoto
        ? { url: fileUrl(referencePhoto.fileId), createdAt: referencePhoto.createdAt }
        : null,
      roomPhoto: originalPhoto
        ? { url: fileUrl(originalPhoto.fileId), createdAt: originalPhoto.createdAt }
        : null,
      passes: renderRows.map(([passIndex, render]) => {
        const meta = render.metaJson as { refVariantIds?: string[]; rawFileId?: string; cameraId?: string } | null;
        const rawFile = meta?.rawFileId ? rawFileMap.get(meta.rawFileId) : undefined;
        return {
          passIndex,
          cameraId: meta?.cameraId ?? null,
          prompt: render.prompt,
          productRefs: (meta?.refVariantIds ?? []).flatMap((variantId) => {
            const variant = variantMap.get(variantId);
            if (!variant) return [];
            return [{
              variantId,
              name: variant.name,
              article: variant.article,
              modelName: variant.model.name,
              imageUrl: fileUrl(variant.imageFileId),
            }];
          }),
          render: {
            id: render.id,
            url: fileUrl(render.fileId),
            rawUrl: rawFile ? fileUrl(rawFile.id) : null,
            model: render.model,
            costRub: render.costRub,
            createdAt: render.createdAt,
            meta: render.metaJson,
          },
        };
      }),
      jobs: full.aiJobs.map((job) => ({
        id: job.id,
        status: job.status,
        attempts: job.attempts,
        error: job.error,
        payload: job.payloadJson,
        result: job.resultJson,
        createdAt: job.createdAt,
        finishedAt: job.finishedAt,
      })),
    });
  } catch (error) {
    next(error);
  }
});

projectsRouter.get("/:id", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const project = await getProject(String(req.params.id), user.id);

    const full = await prisma.project.findUnique({
      where: { id: project.id },
      include: {
        photos: { include: { file: true }, orderBy: { createdAt: "asc" } },
        room: true,
        answers: true,
        selections: {
          orderBy: { version: "desc" },
          take: 1,
          include: {
            items: {
              include: {
                variant: { include: { model: { include: { category: true } }, imageFile: true } },
              },
            },
          },
        },
        renders: { include: { file: true }, orderBy: { createdAt: "desc" } },
        corrections: { orderBy: { createdAt: "desc" } },
        orders: { orderBy: { createdAt: "desc" }, include: { items: true, pdfFile: true } },
      },
    });

    if (!full) throw AppError.notFound("Проект не найден");

    const selection = full.selections[0];
    res.json({
      project: {
        id: full.id,
        title: full.title,
        mode: full.mode,
        status: full.status,
        error: full.error,
        createdAt: full.createdAt,
        updatedAt: full.updatedAt,
      },
      photos: full.photos.map((photo) => ({
        id: photo.id,
        kind: photo.kind,
        url: fileUrl(photo.fileId),
        width: photo.width,
        height: photo.height,
      })),
      room: full.room,
      answers: Object.fromEntries(
        full.answers.map((answer) => [answer.questionKey, answer.answerJson]),
      ),
      selection: selection
        ? {
            id: selection.id,
            version: selection.version,
            totalRub: selection.totalRub,
            layout: selection.layoutJson,
            items: selection.items.map((item) => ({
              id: item.id,
              variantId: item.variantId,
              qty: item.qty,
              unitPriceRub: item.unitPriceRub,
              totalRub: item.unitPriceRub * item.qty,
              name: item.variant.name,
              article: item.variant.article,
              category: item.variant.model.category.name,
              widthMm: item.variant.widthMm,
              depthMm: item.variant.depthMm,
              heightMm: item.variant.heightMm,
              imageUrl: fileUrl(item.variant.imageFileId),
            })),
          }
        : null,
      renders: [
        ...full.renders
          .filter((render) => render.kind === "preview")
          .filter((render) => !render.selectionId || render.selectionId === selection?.id)
          .filter((render, index, list) => list.findIndex((item) => item.variantIndex === render.variantIndex) === index)
          .map((render) => ({
            id: render.id,
            kind: render.kind,
            variantIndex: render.variantIndex,
            meta: render.metaJson,
            url: fileUrl(render.fileId),
            approved: render.approved,
            createdAt: render.createdAt,
          })),
        ...full.renders
          .filter((render) => render.kind === "final")
          .filter((render) => !render.selectionId || render.selectionId === selection?.id)
          .slice(0, 1)
          .map((render) => ({
            id: render.id,
            kind: render.kind,
            variantIndex: render.variantIndex,
            url: fileUrl(render.fileId),
            approved: render.approved,
            createdAt: render.createdAt,
          })),
      ],
      corrections: full.corrections.map((correction) => ({
        id: correction.id,
        text: correction.text,
        createdAt: correction.createdAt,
      })),
      order: full.orders[0]
        ? {
            id: full.orders[0].id,
            number: full.orders[0].number,
            totalRub: full.orders[0].totalRub,
            pdfUrl: fileUrl(full.orders[0].pdfFileId),
            items: full.orders[0].items,
          }
        : null,
    });
  } catch (error) {
    next(error);
  }
});

projectsRouter.post("/:id/photo", upload.single("photo"), async (req, res, next) => {
  try {
    const user = currentUser(req);
    const project = await getProject(String(req.params.id), user.id);
    if (!req.file) throw AppError.badRequest("Загрузите фотографию помещения");
    if (!req.file.mimetype.startsWith("image/")) {
      throw AppError.badRequest("Поддерживаются только изображения");
    }

    let normalized: { buffer: Buffer; mime: string; ext: string };
    try {
      normalized = await normalizePhoto(req.file.buffer);
    } catch {
      throw AppError.badRequest("Не удалось прочитать изображение. Загрузите JPG или PNG.");
    }

    const file = await saveBuffer(`projects/${project.id}`, normalized.buffer, normalized.mime, normalized.ext);
    await prisma.projectPhoto.deleteMany({ where: { projectId: project.id, kind: "original" } });
    await prisma.projectPhoto.create({
      data: {
        projectId: project.id,
        kind: "original",
        fileId: file.id,
        width: file.width,
        height: file.height,
      },
    });

    if (project.mode === "constructor") {
      res.status(201).json({ photo: { id: file.id, url: fileUrl(file.id) } });
      return;
    }

    await prisma.project.update({
      where: { id: project.id },
      data: { status: "validating", error: null },
    });
    await enqueueAiJob({ type: "validate-photo", projectId: project.id });

    res.status(202).json({ status: "validating" });
  } catch (error) {
    next(error);
  }
});

projectsRouter.post("/:id/dimensions", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const project = await getProject(String(req.params.id), user.id);
    const data = roomDimensionsSchema.parse(req.body);

    await prisma.projectRoom.upsert({
      where: { projectId: project.id },
      update: {
        wallLengthMm: data.wallLengthMm,
        widthMm: data.widthMm,
        heightMm: data.heightMm,
        hasWindow: data.hasWindow,
        hasDoor: data.hasDoor,
        featuresJson: { features: data.features },
        confirmedByUser: true,
      },
      create: {
        projectId: project.id,
        wallLengthMm: data.wallLengthMm,
        widthMm: data.widthMm,
        heightMm: data.heightMm,
        hasWindow: data.hasWindow,
        hasDoor: data.hasDoor,
        featuresJson: { features: data.features },
        confirmedByUser: true,
      },
    });

    await prisma.project.update({ where: { id: project.id }, data: { status: "wizard" } });
    res.json({ status: "wizard" });
  } catch (error) {
    next(error);
  }
});

projectsRouter.post("/:id/wizard", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const project = await getProject(String(req.params.id), user.id);
    const answers = wizardAnswersSchema.parse(req.body);
    const errors = validateWizardAnswers(answers);
    if (errors.length > 0) throw AppError.validation(errors[0]!, errors);

    for (const [key, value] of Object.entries(answers)) {
      await prisma.wizardAnswer.upsert({
        where: { projectId_questionKey: { projectId: project.id, questionKey: key } },
        update: { answerJson: value as object },
        create: { projectId: project.id, questionKey: key, answerJson: value as object },
      });
    }

    await prisma.project.update({ where: { id: project.id }, data: { status: "selecting" } });
    await enqueueAiJob({ type: "select", projectId: project.id });
    res.status(202).json({ status: "selecting" });
  } catch (error) {
    next(error);
  }
});

projectsRouter.post("/:id/select", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const project = await getProject(String(req.params.id), user.id);
    await prisma.project.update({ where: { id: project.id }, data: { status: "selecting", error: null } });
    await enqueueAiJob({ type: "select", projectId: project.id });
    res.status(202).json({ status: "selecting" });
  } catch (error) {
    next(error);
  }
});

projectsRouter.post("/:id/render", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const project = await getProject(String(req.params.id), user.id);
    const selection = await prisma.projectSelection.findFirst({
      where: { projectId: project.id },
      orderBy: { version: "desc" },
      include: { items: true },
    });
    if (!selection) throw AppError.badRequest("Сначала подберите мебель");

    if (project.mode === "constructor") {
      if (project.status === "done" || project.status === "finalizing") {
        throw AppError.badRequest("Заказ уже готов. Создайте новый проект, чтобы изменить расстановку.");
      }
      if (project.status === "rendering") throw AppError.badRequest("Генерация уже идёт");
      const cameraId = String(req.body?.cameraId ?? "");
      const reference = String(req.body?.referenceDataUrl ?? "");
      if (!cameraId) throw AppError.badRequest("Выберите камеру");
      const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(reference);
      if (!match) throw AppError.badRequest("Не удалось получить 3D-референс. Попробуйте ещё раз.");

      const layout = selection.layoutJson as { cameras?: Array<{ id: string }> } | null;
      if (!layout?.cameras?.some((camera) => camera.id === cameraId)) {
        throw AppError.badRequest("Камера не найдена в сохранённой расстановке");
      }

      const room = await prisma.projectRoom.findUnique({ where: { projectId: project.id } });
      const roomFeatures = room?.featuresJson as { environmentId?: string } | null;
      const environmentId = room?.roomType ?? roomFeatures?.environmentId ?? "workshop";

      const buffer = Buffer.from(match[1]!, "base64");
      if (buffer.length > 8 * 1024 * 1024) throw AppError.badRequest("3D-референс слишком большой");
      const file = await saveBuffer(`projects/${project.id}/references`, buffer, "image/png", "png");
      await prisma.projectPhoto.create({
        data: {
          projectId: project.id,
          kind: "reference",
          fileId: file.id,
          width: file.width,
          height: file.height,
        },
      });

      const variantIds = [...new Set(selection.items.map((item) => item.variantId))];
      const variants = await prisma.catalogVariant.findMany({
        where: { id: { in: variantIds } },
        select: { id: true, modelId: true, imageFileId: true },
      });
      const modelOrder: string[] = [];
      const refByModel = new Map<string, string>();
      for (const variant of variants) {
        if (!refByModel.has(variant.modelId)) {
          modelOrder.push(variant.modelId);
          if (variant.imageFileId) refByModel.set(variant.modelId, variant.id);
        }
      }
      const withRefs = modelOrder.filter((modelId) => refByModel.has(modelId));
      const groups: string[][] = [];
      for (let index = 0; index < withRefs.length; index += CONSTRUCTOR_MAX_REFS) {
        const chunk = withRefs.slice(index, index + CONSTRUCTOR_MAX_REFS);
        groups.push(chunk.map((modelId) => refByModel.get(modelId)!));
        if (groups.length >= CONSTRUCTOR_MAX_PASSES) break;
      }
      if (groups.length === 0) groups.push([]);

      await prisma.projectRender.deleteMany({
        where: { projectId: project.id, selectionId: selection.id, kind: "preview" },
      });
      await prisma.project.update({ where: { id: project.id }, data: { status: "rendering", error: null } });
      await enqueueAiJob({
        type: "render-constructor",
        projectId: project.id,
        selectionId: selection.id,
        cameraId,
        referenceFileId: file.id,
        useRoomPhoto: Boolean(req.body?.useRoomPhoto),
        environmentId,
        passes: groups.map((refVariantIds, passIndex) => ({ passIndex, refVariantIds })),
      });
      res.status(202).json({ status: "rendering", passes: groups.length });
      return;
    }

    await prisma.project.update({ where: { id: project.id }, data: { status: "rendering", error: null } });
    await enqueueAiJob({
      type: "render",
      projectId: project.id,
      selectionId: selection.id,
      variantCount: 3,
      reason: "initial",
    });
    res.status(202).json({ status: "rendering" });
  } catch (error) {
    next(error);
  }
});

projectsRouter.post("/:id/corrections", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const project = await getProject(String(req.params.id), user.id);
    const data = correctionSchema.parse(req.body);

    const approved = await prisma.projectRender.findFirst({
      where: { projectId: project.id, kind: "preview", approved: true },
      orderBy: { createdAt: "desc" },
    });
    const correction = await prisma.correction.create({
      data: { projectId: project.id, renderId: approved?.id ?? null, text: data.text },
    });

    await prisma.project.update({ where: { id: project.id }, data: { status: "rendering", error: null } });
    await enqueueAiJob({ type: "correct", projectId: project.id, correctionId: correction.id });
    res.status(202).json({ status: "rendering", correctionId: correction.id });
  } catch (error) {
    next(error);
  }
});

projectsRouter.post("/:id/approve", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const project = await getProject(String(req.params.id), user.id);
    const renderId = String(req.body?.renderId ?? "");
    if (!renderId) throw AppError.badRequest("Выберите вариант");

    const render = await prisma.projectRender.findFirst({
      where: { id: renderId, projectId: project.id, kind: "preview" },
    });
    if (!render) throw AppError.notFound("Вариант не найден");

    await prisma.projectRender.updateMany({
      where: { projectId: project.id, kind: "preview" },
      data: { approved: false },
    });
    await prisma.projectRender.update({ where: { id: render.id }, data: { approved: true } });

    if (project.mode === "constructor") {
      await prisma.project.update({ where: { id: project.id }, data: { status: "review", error: null } });
      res.json({ status: "review", renderId: render.id });
      return;
    }

    await prisma.project.update({ where: { id: project.id }, data: { status: "finalizing", error: null } });
    await enqueueAiJob({ type: "finalize", projectId: project.id, renderId: render.id });

    res.status(202).json({ status: "finalizing" });
  } catch (error) {
    next(error);
  }
});

projectsRouter.post("/:id/finalize", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const project = await getProject(String(req.params.id), user.id);
    if (project.status === "done") throw AppError.badRequest("Заказ уже готов");
    if (project.status === "finalizing") throw AppError.badRequest("Финал уже готовится");
    const renderId = req.body?.renderId ? String(req.body.renderId) : "";
    const render = await prisma.projectRender.findFirst({
      where: {
        projectId: project.id,
        kind: "preview",
        ...(renderId ? { id: renderId } : { approved: true }),
      },
      orderBy: { createdAt: "desc" },
    });
    if (!render) throw AppError.badRequest("Сначала утвердите вариант");
    if (!render.approved) {
      await prisma.projectRender.updateMany({ where: { projectId: project.id, kind: "preview" }, data: { approved: false } });
      await prisma.projectRender.update({ where: { id: render.id }, data: { approved: true } });
    }
    await prisma.project.update({ where: { id: project.id }, data: { status: "finalizing", error: null } });
    await enqueueAiJob({ type: "finalize", projectId: project.id, renderId: render.id });
    res.status(202).json({ status: "finalizing" });
  } catch (error) {
    next(error);
  }
});

projectsRouter.get("/:id/events", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const project = await getProject(String(req.params.id), user.id);

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write(`data: ${JSON.stringify({ status: project.status, error: project.error })}\n\n`);

    const subscriber = createSubscriber();
    await subscriber.subscribe(projectChannel(project.id));
    subscriber.on("message", (_channel, message) => {
      res.write(`data: ${message}\n\n`);
    });

    const keepAlive = setInterval(() => res.write(": ping\n\n"), 15_000);
    req.on("close", () => {
      clearInterval(keepAlive);
      void subscriber.quit();
    });
  } catch (error) {
    next(error);
  }
});
