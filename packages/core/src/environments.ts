export const ENVIRONMENT_IDS = [
  "warehouse",
  "workshop",
  "garage",
  "autoservice",
  "office",
  "classroom",
  "archive",
  "production",
] as const;

export type EnvironmentId = (typeof ENVIRONMENT_IDS)[number];

export type EnvironmentPreset = {
  id: EnvironmentId;
  label: string;
  description: string;
  prompt: string;
};

export const ENVIRONMENTS: Record<EnvironmentId, EnvironmentPreset> = {
  warehouse: {
    id: "warehouse",
    label: "Склад / архив",
    description: "Бетонный пол, высокие стены, колонны, ворота, промышленный свет.",
    prompt:
      "Бетонный пол, высокие стены, металлические колонны, ворота, аккуратные коммуникации под потолком, промышленные потолочные светильники, нейтральный холодный свет.",
  },
  workshop: {
    id: "workshop",
    label: "Производственный цех",
    description: "Бетон с разметкой, металлические фермы, промышленное освещение.",
    prompt:
      "Бетонный пол с разметкой, металлические фермы и трубы под потолком, высокие стены, окна, промышленные потолочные светильники, естественный дневной свет из окон.",
  },
  garage: {
    id: "garage",
    label: "Гараж / мастерская",
    description: "Бетон, ворота, лампы, рабочая зона без лишнего декора.",
    prompt:
      "Бетонный пол, металлические стены, секционные ворота, потолочные лампы, аккуратная рабочая зона, естественный свет из ворот.",
  },
  autoservice: {
    id: "autoservice",
    label: "Автосервис / СТО",
    description: "Маслостойкий пол, ворота, подъёмник, промышленный свет.",
    prompt:
      "Маслостойкий бетонный пол, ворота, металлические стены, подъёмник в глубине, промышленные светильники, потолок с коммуникациями.",
  },
  office: {
    id: "office",
    label: "Офис / лаборатория",
    description: "Светлые стены, ровный пол, окна, мягкий дневной свет.",
    prompt:
      "Светлые стены, ровный пол с плиткой или ламинатом, подвесной потолок, большие окна, мягкий дневной свет, аккуратные коммуникации.",
  },
  classroom: {
    id: "classroom",
    label: "Учебный класс / мастерская",
    description: "Светлые стены, линолеум, окна, потолочные светильники.",
    prompt:
      "Светлые стены, линолеум на полу, окна с дневным светом, подвесной или окрашенный потолок, потолочные светильники, аккуратные коммуникации.",
  },
  archive: {
    id: "archive",
    label: "Архив / серверная",
    description: "Ровный пол, стеллажи в глубине, потолок, лампы.",
    prompt:
      "Ровный пол, светлые стены, потолок с лампами, стеллажи в глубине кадра, минимум декора, нейтральный свет.",
  },
  production: {
    id: "production",
    label: "Монтажный участок",
    description: "Просторный цех, бетон, металл, естественный свет.",
    prompt:
      "Просторное помещение с бетонным полом, металлическими колоннами, высоким потолком, окнами и промышленным освещением.",
  },
};

export const ENVIRONMENT_LIST: EnvironmentPreset[] = ENVIRONMENT_IDS.map((id) => ENVIRONMENTS[id]);

export function getEnvironment(id: string | null | undefined): EnvironmentPreset {
  if (id && id in ENVIRONMENTS) return ENVIRONMENTS[id as EnvironmentId];
  return ENVIRONMENTS.workshop;
}
