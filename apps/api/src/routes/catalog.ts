import { Router } from "express";
import { prisma } from "@werstakoff/db";
import { requireUser } from "../auth.js";

export const catalogRouter = Router();

catalogRouter.use(requireUser);

catalogRouter.get("/categories", async (_req, res, next) => {
  try {
    const categories = await prisma.catalogCategory.findMany({
      where: { isActive: true },
      orderBy: [{ sort: "asc" }, { name: "asc" }],
      select: { id: true, slug: true, name: true, parentId: true },
    });
    res.json({ categories });
  } catch (error) {
    next(error);
  }
});

catalogRouter.get("/variants", async (req, res, next) => {
  try {
    const search = String(req.query.search ?? "").trim();
    const category = String(req.query.category ?? "").trim();
    const onlySized = req.query.dimensions !== "0";
    const limit = Math.min(Math.max(Number(req.query.limit ?? 60), 1), 200);
    const page = Math.max(Number(req.query.page ?? 1), 1);

    const where = {
      isActive: true,
      priceRub: { gt: 0 },
      ...(onlySized
        ? { widthMm: { not: null }, depthMm: { not: null }, heightMm: { not: null } }
        : {}),
      ...(category
        ? {
            model: {
              category: {
                OR: [{ id: category }, { slug: category }],
              },
            },
          }
        : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: "insensitive" as const } },
              { article: { contains: search, mode: "insensitive" as const } },
              { model: { name: { contains: search, mode: "insensitive" as const } } },
            ],
          }
        : {}),
    };

    const [total, variants] = await Promise.all([
      prisma.catalogVariant.count({ where }),
      prisma.catalogVariant.findMany({
        where,
        orderBy: [{ model: { name: "asc" } }, { priceRub: "asc" }],
        skip: (page - 1) * limit,
        take: limit,
        include: { model: { include: { category: true } } },
      }),
    ]);

    res.json({
      total,
      page,
      limit,
      variants: variants.map((variant) => ({
        id: variant.id,
        modelId: variant.modelId,
        name: variant.name,
        article: variant.article,
        priceRub: variant.priceRub,
        widthMm: variant.widthMm,
        depthMm: variant.depthMm,
        heightMm: variant.heightMm,
        hasDimensions: Boolean(variant.widthMm && variant.depthMm && variant.heightMm),
        color: variant.color,
        modelName: variant.model.name,
        category: variant.model.category.name,
        categorySlug: variant.model.category.slug,
        imageUrl: variant.imageFileId ? `/api/files/${variant.imageFileId}` : null,
      })),
    });
  } catch (error) {
    next(error);
  }
});
