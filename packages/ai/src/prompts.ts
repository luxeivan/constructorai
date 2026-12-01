import type { EnvironmentPreset, SelectionItem, WizardAnswers } from "@werstakoff/core";

export const CLEAN_ROOM_PROMPT = [
  "Отредактируй фотографию помещения.",
  "Удали всю мебель, стеллажи, верстаки, шкафы, столы, коробки, инструменты, мусор, людей, животных, провода и любые посторонние предметы.",
  "Оставь только архитектуру: стены, пол, потолок, окна, двери, колонны и инженерные коммуникации.",
  "Не меняй ракурс, перспективу, освещение и геометрию помещения. Ничего не добавляй.",
  "Результат — пустое помещение, фотореализм, естественный свет.",
].join(" ");

export type RenderProduct = {
  name: string;
  article: string;
  dimensions: string;
  qty: number;
  color?: string | null;
  placement?: string;
};

export function buildRenderPrompt(input: {
  products: RenderProduct[];
  layoutHint: string;
  roomType?: string | null;
  colorHint?: string | null;
}): string {
  const lines = input.products.map(
    (product, index) =>
      `${index + 1}. ${product.name} (арт. ${product.article}), габариты ${product.dimensions}, количество ${product.qty}${
        product.color ? `, цвет ${product.color}` : ""
      }${product.placement ? `, размещение: ${product.placement}` : ""}`,
  );

  return [
    "Фотореалистичная визуализация помещения с металлической мебелью.",
    "Сохрани точную геометрию, ракурс, перспективу, освещение, окна и двери с исходной фотографии.",
    input.roomType ? `Тип помещения: ${input.roomType}.` : "",
    "Размести строго перечисленные товары, не добавляй ничего другого:",
    ...lines,
    input.layoutHint ? `Схема расстановки: ${input.layoutHint}.` : "",
    input.colorHint ? `Цветовая гамма: ${input.colorHint}.` : "",
    "Мебель должна стоять устойчиво на полу, масштаб реалистичный, тени согласованы с освещением.",
    "Без людей, без текста, без логотипов и водяных знаков.",
  ]
    .filter(Boolean)
    .join(" ");
}

export const FINAL_RENDER_PROMPT = [
  "Детализируй это изображение до разрешения 4K.",
  "Полностью сохрани композицию, расстановку мебели, ракурс, перспективу, освещение и цвета.",
  "Повысь резкость и детализацию металла, пола и стен. Фотореализм.",
  "Не добавляй и не убирай предметы, не меняй планировку, без текста и водяных знаков.",
].join(" ");

export const SELECTION_SYSTEM_PROMPT = [
  "Ты — инженер по подбору металлической мебели для производственных помещений.",
  "Тебе дан список товаров-кандидатов и ответы клиента.",
  "Выбери товары, которые лучше всего закрывают потребности и помещаются в помещение.",
  "Не придумывай товары: используй только variantId из списка.",
  "Верни строго JSON: {\"items\":[{\"variantId\":\"...\",\"qty\":1,\"reason\":\"кратко\"}],\"summary\":\"1-2 предложения\"}.",
].join(" ");

export function buildSelectionUserPrompt(input: {
  answers: WizardAnswers;
  room: { wallLengthMm: number; widthMm: number; heightMm: number; hasWindow: boolean; hasDoor: boolean; features: string };
  candidates: Array<{
    variantId: string;
    name: string;
    article: string;
    category: string;
    priceRub: number;
    dimensions: string;
    shelfLoadKg: number | null;
  }>;
  budgetRub: number | null;
}): string {
  return JSON.stringify(
    {
      room: input.room,
      answers: input.answers,
      budgetRub: input.budgetRub,
      candidates: input.candidates,
    },
    null,
    2,
  );
}

export const CORRECTION_SYSTEM_PROMPT = [
  "Ты обновляешь состав заказа металлической мебели по правке клиента.",
  "Тебе дан текущий состав и список доступных товаров-кандидатов.",
  "Верни строго JSON: {\"items\":[{\"variantId\":\"...\",\"qty\":1}],\"layoutHint\":\"как расставить\",\"explanation\":\"что изменено\"}.",
  "Верни полный итоговый состав заказа. Меняй только то, о чём просит клиент, остальные позиции сохраняй без изменений.",
  "Используй только variantId из списка. Если правка не про состав, верни текущий состав без изменений.",
].join(" ");

export function buildCorrectionUserPrompt(input: {
  correction: string;
  current: SelectionItem[];
  candidates: Array<{ variantId: string; name: string; article: string; priceRub: number; dimensions: string }>;
  layoutHint?: string | null;
}): string {
  return JSON.stringify(
    {
      correction: input.correction,
      current: input.current.map((item) => ({
        variantId: item.variantId,
        name: item.name,
        qty: item.qty,
      })),
      candidates: input.candidates,
      currentLayout: input.layoutHint ?? null,
    },
    null,
    2,
  );
}

export const WATERMARK_OPACITY = 0.35;

export type ConstructorProduct = {
  boxNumber: number;
  name: string;
  article: string;
  dimensions: string;
  color: string;
  position: string;
  viewSide: "слева" | "справа" | "по центру";
  viewDepth: "ближе" | "дальше" | "средняя глубина";
  distanceMm: number;
  lateralMm: number;
  screenPercent: number;
  hasReference: boolean;
  referenceIndex?: number;
};

export function buildConstructorPrompt(input: {
  products: ConstructorProduct[];
  room: { widthMm: number; depthMm: number; heightMm: number };
  camera: { xMm: number; yMm: number; yawDeg: number; heightMm: number; fovDeg: number };
  passIndex: number;
  passCount: number;
  environment?: EnvironmentPreset;
  hasRoomPhoto?: boolean;
}): string {
  const lines = input.products.map(
    (product) =>
      `- куб №${product.boxNumber}, цвет ${product.color}: ${product.name} (арт. ${product.article}), габариты ${product.dimensions}; на кадре — ${product.viewSide}, примерно ${product.screenPercent}% ширины кадра от левого края, ${product.viewDepth}, ${(product.distanceMm / 1000).toFixed(1)} м от камеры; план: ${product.position}${product.referenceIndex ? `, фото-референс №${product.referenceIndex}` : ""}`,
  );

  const references = input.products
    .filter((product) => product.referenceIndex)
    .map((product) => `№${product.referenceIndex} — куб №${product.boxNumber}`)
    .join(", ");
  const leftToRight = [...input.products]
    .sort((a, b) => a.lateralMm - b.lateralMm)
    .map((product) => `№${product.boxNumber}`)
    .join(", ");

  return [
    "На изображении — схематичная 3D-сцена помещения с цветными кубами.",
    "Замени каждый цветной куб на соответствующий товар из списка, сохранив его точное положение, размеры, ориентацию и высоту.",
    input.environment ? `Тип помещения: ${input.environment.label}. ${input.environment.prompt}` : "",
    "Результат — фотореалистичный готовый интерьер, а не схема и не пустая серая студия. Обязательно дострой потолок, пол, стены, освещение, окна или ворота, тени и реальные материалы.",
    "Изображение должно выглядеть как профессиональная интерьерная фотография: объёмный свет, тени, отражения, текстуры металла и пола.",
    input.hasRoomPhoto
      ? "Фотография помещения приложена: используй её архитектуру, отделку, освещение и ракурс, но сохрани камеру и расстановку из 3D-референса."
      : "Фотография помещения не приложена: создай реалистичное окружение по описанию типа помещения выше.",
    "Не добавляй другую мебель и оборудование, которых нет в списке товаров; окружение — только архитектура и отделка.",
    "Сохрани перспективу, камеру, геометрию помещения, пол, стены и проёмы без изменений.",
    "Слева и справа считаются от камеры, то есть от зрителя. Не зеркаль изображение: куб, который на референсе слева, должен остаться слева, куб справа — справа. Не меняй объекты местами.",
    `Порядок объектов на кадре слева направо: ${leftToRight}. Это жёсткое требование к композиции.`,
    "Каждый куб превращается ровно в один товар. Не соединяй соседние кубы, не добавляй вторые столешницы, отростки, дополнительные секции, полки, подставки и любые детали, которых нет на фото-референсе товара.",
    "Если товар угловой или Г-образный, сохрани его форму и ориентацию так, как он стоит в кубе; не разворачивай и не приставляй к нему вторую часть.",
    "Не переставляй объекты, не добавляй товары, которых нет в списке, не убирай кубы.",
    input.hasRoomPhoto
      ? `Второе изображение — фотография помещения для освещения. Далее фото товаров по номерам: ${references}.`
      : `Фото товаров приложены после изображения сцены по номерам: ${references}.`, 
    `Помещение: ${input.room.widthMm}×${input.room.depthMm} мм, высота ${input.room.heightMm} мм.`,
    `Камера: ${input.camera.xMm},${input.camera.yMm} мм, поворот ${input.camera.yawDeg}°, высота ${input.camera.heightMm} мм, FOV ${input.camera.fovDeg}°.`,
    `Проход ${input.passIndex + 1} из ${input.passCount}. В этом проходе фото-референсы: ${references || "нет"}.`,

    "Стиль: фотореализм, промышленный интерьер, естественный свет, металл и нейтральные поверхности.",
    "Без людей, текста, логотипов и водяных знаков.",
    "Товары:",
    ...lines,
  ]
    .filter(Boolean)
    .join(" ");
}
