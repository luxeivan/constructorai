import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ENVIRONMENT_LIST } from "@werstakoff/core";
import { api, type Camera, type CatalogVariant, type LayoutItem } from "../api";
import { Scene3D, type Scene3DHandle, type SceneItem } from "./constructor/Scene3D";
import { Plan2D } from "./constructor/Plan2D";
import {
  PALETTE,
  defaultCamera,
  defaultRoom,
  footprint,
  aisleWarnings,
  itemProblem,
  nextSpot,
  uid,
  type DimsMap,
  type Opening,
  type RoomState,
} from "./constructor/types";

const STATUS_LABELS: Record<string, string> = {
  editor: "Редактор расстановки",
  rendering: "Генерируем изображение",
  review: "Выберите вариант",
  finalizing: "Готовим 4K и PDF",
  done: "Заказ готов",
  failed: "Ошибка",
};

function money(value: number): string {
  return `${value.toLocaleString("ru-RU")} ₽`;
}

export function ConstructorPage() {
  const { id = "" } = useParams();
  const queryClient = useQueryClient();
  const projectQuery = useQuery({
    queryKey: ["project", id],
    queryFn: () => api.project(id),
    enabled: Boolean(id),
    refetchInterval: (query) => (query.state.data?.project.status === "rendering" ? 2500 : false),
  });
  const detail = projectQuery.data;

  const [room, setRoom] = useState<RoomState>(defaultRoom);
  const [items, setItems] = useState<LayoutItem[]>([]);
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [activeCameraId, setActiveCameraId] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [planMode, setPlanMode] = useState<"select" | "camera">("select");
  const [zoom, setZoom] = useState(1);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [page, setPage] = useState(1);
  const [onlySized, setOnlySized] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [show3d, setShow3d] = useState(true);
  const [showDebug, setShowDebug] = useState(true);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [useRoomPhoto, setUseRoomPhoto] = useState(false);
  const [past, setPast] = useState<LayoutItem[][]>([]);
  const [future, setFuture] = useState<LayoutItem[][]>([]);
  const initialized = useRef<string | null>(null);
  const sceneRef = useRef<Scene3DHandle>(null);

  const debugQuery = useQuery({
    queryKey: ["project-debug", id],
    queryFn: () => api.projectDebug(id),
    enabled: Boolean(id) && showDebug,
    refetchInterval: detail?.project.status === "rendering" ? 5000 : false,
  });

  useEffect(() => {
    if (!detail || initialized.current === detail.project.id) return;
    initialized.current = detail.project.id;
    const features = (detail.room?.featuresJson ?? null) as { openings?: Opening[]; environmentId?: string } | null;
    const savedEnvironment = detail.room?.roomType ?? features?.environmentId ?? "";
    const environmentId = ENVIRONMENT_LIST.some((environment) => environment.id === savedEnvironment)
      ? (savedEnvironment as RoomState["environmentId"])
      : "";
    const nextRoom: RoomState = detail.room?.widthMm && detail.room.wallLengthMm && detail.room.heightMm
      ? {
          environmentId,
          widthMm: detail.room.widthMm,
          depthMm: detail.room.wallLengthMm,
          heightMm: detail.room.heightMm,
          openings: features?.openings ?? defaultRoom().openings,
        }
      : { ...defaultRoom(), environmentId };
    setRoom(nextRoom);
    const layout = detail.selection?.layout;
    setItems(layout?.items ?? []);
    const nextCameras = layout?.cameras?.length ? layout.cameras : [defaultCamera(nextRoom)];
    setCameras(nextCameras);
    setActiveCameraId(layout?.activeCameraId ?? nextCameras[0]!.id);
    setPhotoUrl(detail.photos.find((photo) => photo.kind === "original")?.url ?? null);
  }, [detail]);

  const categories = useQuery({ queryKey: ["catalog-categories"], queryFn: api.catalog.categories });
  const catalog = useQuery({
    queryKey: ["catalog", search, category, onlySized, page],
    queryFn: () => api.catalog.variants({ search, category, dimensions: onlySized, page, limit: 100 }),
  });

  useEffect(() => setPage(1), [search, category, onlySized]);

  const dims = useMemo(() => {
    const map: DimsMap = new Map();
    for (const item of detail?.selection?.items ?? []) {
      if (item.widthMm && item.depthMm && item.heightMm) {
        map.set(item.variantId, {
          wMm: item.widthMm,
          dMm: item.depthMm,
          hMm: item.heightMm,
          name: item.name,
          priceRub: item.unitPriceRub,
          modelId: "",
          imageUrl: item.imageUrl,
        });
      }
    }
    for (const variant of catalog.data?.variants ?? []) {
      if (!variant.widthMm || !variant.depthMm || !variant.heightMm) continue;
      map.set(variant.id, {
        wMm: variant.widthMm,
        dMm: variant.depthMm,
        hMm: variant.heightMm,
        name: variant.name,
        priceRub: variant.priceRub,
        modelId: variant.modelId,
        imageUrl: variant.imageUrl,
      });
    }
    return map;
  }, [detail, catalog.data]);

  const activeCamera = cameras.find((camera) => camera.id === activeCameraId) ?? cameras[0] ?? null;
  const selected = items.find((item) => item.id === selectedId) ?? null;
  const problems = items
    .map((item) => itemProblem(item, items, room, dims))
    .filter((problem): problem is string => Boolean(problem));
  const totalRub = items.reduce((sum, item) => sum + (dims.get(item.variantId)?.priceRub ?? 0), 0);
  const aisles = aisleWarnings(items, room, dims);
  const sceneItems: SceneItem[] = items.flatMap((item) => {
    const variant = dims.get(item.variantId);
    if (!variant) return [];
    const size = footprint(item, variant);
    return [{ ...item, wMm: size.w, dMm: size.d, hMm: variant.hMm }];
  });
  const previews = detail?.renders.filter((render) => render.kind === "preview") ?? [];
  const finalRender = detail?.renders.find((render) => render.kind === "final") ?? null;

  function pushHistory() {
    setPast((value) => [...value.slice(-29), items]);
    setFuture([]);
  }

  function undo() {
    if (past.length === 0) return;
    const previous = past[past.length - 1]!;
    setFuture((value) => [items, ...value]);
    setPast((value) => value.slice(0, -1));
    setItems(previous);
  }

  function redo() {
    if (future.length === 0) return;
    const next = future[0]!;
    setPast((value) => [...value, items]);
    setFuture((value) => value.slice(1));
    setItems(next);
  }

  function moveItem(itemId: string, xMm: number, yMm: number) {
    setItems((value) => value.map((item) => (item.id === itemId ? { ...item, xMm, yMm } : item)));
  }

  function addVariant(variant: CatalogVariant, at?: { x: number; y: number }) {
    if (!variant.widthMm || !variant.depthMm || !variant.heightMm) {
      setMessage("У товара не заданы габариты — его нельзя поставить на план.");
      return;
    }
    const existing = items.find((item) => dims.get(item.variantId)?.modelId === variant.modelId);
    const label = existing?.label ?? Math.max(0, ...items.map((item) => item.label)) + 1;
    const color = existing?.color ?? PALETTE[(label - 1) % PALETTE.length]!;
    const spot = at ?? nextSpot(dims.get(variant.id) ?? {
      wMm: variant.widthMm,
      dMm: variant.depthMm,
      hMm: variant.heightMm,
      name: variant.name,
      priceRub: variant.priceRub,
      modelId: variant.modelId,
      imageUrl: variant.imageUrl,
    }, items, room, dims, 0);
    if (!spot) {
      setMessage("Нет свободного места. Уменьшите количество или увеличьте помещение.");
      return;
    }
    const position = "xMm" in spot ? spot : { xMm: spot.x, yMm: spot.y };
    const item: LayoutItem = {
      id: uid(),
      variantId: variant.id,
      xMm: Math.round(position.xMm / 10) * 10,
      yMm: Math.round(position.yMm / 10) * 10,
      rotation: 0,
      color,
      label,
    };
    if (at) {
      const testDims = new Map(dims);
      testDims.set(variant.id, {
        wMm: variant.widthMm,
        dMm: variant.depthMm,
        hMm: variant.heightMm,
        name: variant.name,
        priceRub: variant.priceRub,
        modelId: variant.modelId,
        imageUrl: variant.imageUrl,
      });
      const problem = itemProblem(item, items, room, testDims);
      if (problem) {
        setMessage(problem);
        return;
      }
    }
    pushHistory();
    setItems((value) => [...value, item]);
    setSelectedId(item.id);
    setMessage(null);
    setPlanMode("select");
  }

  function rotateSelected() {
    if (!selected) return;
    pushHistory();
    setItems((value) =>
      value.map((item) => (item.id === selected.id ? { ...item, rotation: item.rotation === 90 ? 0 : 90 } : item)),
    );
  }

  function duplicateSelected() {
    if (!selected) return;
    pushHistory();
    setItems((value) => [...value, { ...selected, id: uid(), xMm: selected.xMm + 200, yMm: selected.yMm + 200 }]);
  }

  function deleteSelected() {
    if (!selected) return;
    pushHistory();
    setItems((value) => value.filter((item) => item.id !== selected.id));
    setSelectedId(null);
  }

  function updateCamera(patch: Partial<Camera>) {
    if (!activeCamera) return;
    setCameras((value) => value.map((camera) => (camera.id === activeCamera.id ? { ...camera, ...patch } : camera)));
  }

  function addCamera() {
    const camera = defaultCamera(room);
    setCameras((value) => [...value, camera]);
    setActiveCameraId(camera.id);
  }

  function addOpening(type: "door" | "window") {
    const opening: Opening = {
      id: uid(),
      type,
      wall: "north",
      offsetMm: 500,
      widthMm: type === "door" ? 900 : 1200,
      heightMm: type === "door" ? 2000 : 1200,
      sillMm: type === "window" ? 900 : undefined,
    };
    setRoom((value) => ({ ...value, openings: [...value.openings, opening] }));
  }

  async function save(): Promise<boolean> {
    if (!room.environmentId) {
      setMessage("Выберите тип помещения — это обязательно.");
      return false;
    }
    if (items.length === 0) {
      setMessage("Добавьте хотя бы один товар.");
      return false;
    }
    if (problems.length > 0) {
      setMessage(problems[0]!);
      return false;
    }
    if (!activeCamera) {
      setMessage("Добавьте камеру.");
      return false;
    }
    setBusy(true);
    setMessage(null);
    try {
      await api.saveRoom(id, { ...room, widthMm: Math.round(room.widthMm), depthMm: Math.round(room.depthMm), heightMm: Math.round(room.heightMm) });
      await api.saveLayout(id, { items, cameras, activeCameraId: activeCamera.id });
      await queryClient.invalidateQueries({ queryKey: ["project", id] });
      return true;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось сохранить расстановку");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleRender() {
    if (!activeCamera) {
      setMessage("Добавьте камеру.");
      return;
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const reference = sceneRef.current?.capture();
    if (!reference) {
      setMessage("Не удалось получить 3D-референс. Подождите, пока сцена загрузится.");
      return;
    }
    const saved = await save();
    if (!saved) return;
    setBusy(true);
    try {
      await api.renderConstructor(id, {
        cameraId: activeCamera.id,
        referenceDataUrl: reference,
        useRoomPhoto: useRoomPhoto && Boolean(photoUrl),
      });
      setMessage("Генерация запущена. Обычно это занимает 2–4 минуты.");
      await queryClient.invalidateQueries({ queryKey: ["project", id] });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось запустить генерацию");
    } finally {
      setBusy(false);
    }
  }

  async function handleApprove(renderId: string) {
    setBusy(true);
    try {
      await api.approve(id, renderId);
      await queryClient.invalidateQueries({ queryKey: ["project", id] });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось утвердить вариант");
    } finally {
      setBusy(false);
    }
  }

  async function handleFinalize() {
    setBusy(true);
    try {
      await api.finalize(id);
      await queryClient.invalidateQueries({ queryKey: ["project", id] });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось запустить финал");
    } finally {
      setBusy(false);
    }
  }

  if (projectQuery.isLoading) return <div className="p-10 text-neutral-500">Загружаем проект…</div>;
  if (projectQuery.isError || !detail) {
    return <div className="p-10 text-red-600">Проект не найден или недоступен.</div>;
  }

  const status = detail.project.status;

  return (
    <div className="mx-auto max-w-[1600px] px-3 py-5 sm:px-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link to="/account" className="text-sm text-neutral-500 hover:text-brand">
            ← Мои проекты
          </Link>
          <h1 className="mt-1 text-2xl font-bold">Конструктор расстановки</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="badge bg-brand/10 text-brand">{STATUS_LABELS[status] ?? status}</span>
          <span className="text-sm text-neutral-500">{money(totalRub)} · {items.length} поз.</span>
          <button type="button" className="btn-ghost" onClick={() => void save()} disabled={busy}>
            Сохранить
          </button>
          <button type="button" className="btn-primary" onClick={() => void handleRender()} disabled={busy || status === "rendering" || status === "finalizing" || status === "done"}>
            {status === "rendering" ? "Генерируем…" : "Сгенерировать визуализацию"}
          </button>
        </div>
      </div>

      {message ? <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{message}</div> : null}
      {detail.project.error ? <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{detail.project.error}</div> : null}
      {status === "rendering" ? (
        <div className="mb-4 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900">
          Генерируем фотореалистичное изображение. Можно подождать здесь — страница обновится сама.
        </div>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-[290px_minmax(0,1fr)_330px]">
        <aside className="card max-h-[820px] overflow-auto p-4">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="font-semibold">Каталог</h2>
            <span className="text-xs text-neutral-500">{catalog.data?.total ?? "…"} товаров</span>
          </div>
          <input className="input mt-3" placeholder="Поиск товара" value={search} onChange={(event) => setSearch(event.target.value)} />
          <label className="mt-2 flex items-center gap-2 text-xs text-neutral-600">
            <input type="checkbox" checked={onlySized} onChange={(event) => setOnlySized(event.target.checked)} />
            Только с габаритами
          </label>
          <select className="input mt-2" value={category} onChange={(event) => setCategory(event.target.value)}>
            <option value="">Все категории</option>
            {categories.data?.categories.map((row) => (
              <option key={row.id} value={row.slug}>{row.name}</option>
            ))}
          </select>
          <div className="mt-3 space-y-2">
            {catalog.data?.variants.map((variant) => (
              <div
                key={variant.id}
                draggable={variant.hasDimensions}
                onDragStart={(event) => {
                  if (variant.hasDimensions) event.dataTransfer.setData("text/variant", variant.id);
                }}
                className="flex gap-2 rounded-xl border border-neutral-200 p-2 hover:border-brand"
              >
                <div className="h-14 w-14 shrink-0 overflow-hidden rounded-lg bg-neutral-100">
                  {variant.imageUrl ? <img src={variant.imageUrl} alt="" className="h-full w-full object-contain" /> : null}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 text-xs font-medium">{variant.name}</p>
                  <p className="mt-0.5 text-[11px] text-neutral-500">
                    {variant.hasDimensions ? `${variant.widthMm}×${variant.depthMm}×${variant.heightMm} мм` : "размеры по запросу"}
                  </p>
                  <div className="mt-1 flex items-center justify-between gap-1">
                    <span className="text-xs font-semibold">{money(variant.priceRub)}</span>
                    <button
                      type="button"
                      className="rounded bg-brand px-2 py-1 text-[11px] font-semibold text-white disabled:bg-neutral-300"
                      disabled={!variant.hasDimensions}
                      onClick={() => addVariant(variant)}
                    >
                      +
                    </button>
                  </div>
                </div>
              </div>
            ))}
            {catalog.isLoading ? <p className="text-sm text-neutral-500">Загружаем…</p> : null}
            {catalog.data?.variants.length === 0 ? <p className="text-sm text-neutral-500">Ничего не найдено.</p> : null}
          </div>
          <div className="mt-3 flex items-center justify-between text-sm">
            <button type="button" className="btn-ghost px-2 py-1" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>←</button>
            <span className="text-neutral-500">{page} / {Math.max(1, Math.ceil((catalog.data?.total ?? 0) / 100))}</span>
            <button type="button" className="btn-ghost px-2 py-1" disabled={page >= Math.ceil((catalog.data?.total ?? 0) / 100)} onClick={() => setPage((value) => value + 1)}>→</button>
          </div>
        </aside>

        <section className="space-y-4">
          <div className="card p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="font-semibold">2D-план</h2>
                <span className="text-xs text-neutral-500">{room.widthMm}×{room.depthMm} мм</span>
              </div>
              <div className="flex flex-wrap gap-1">
                <button type="button" className={planMode === "select" ? "btn-primary px-2 py-1" : "btn-ghost px-2 py-1"} onClick={() => setPlanMode("select")}>Выбор</button>
                <button type="button" className={planMode === "camera" ? "btn-primary px-2 py-1" : "btn-ghost px-2 py-1"} onClick={() => setPlanMode("camera")}>Камера</button>
                <button type="button" className="btn-ghost px-2 py-1" onClick={undo} disabled={past.length === 0}>↶</button>
                <button type="button" className="btn-ghost px-2 py-1" onClick={redo} disabled={future.length === 0}>↷</button>
                <button type="button" className="btn-ghost px-2 py-1" onClick={() => setZoom((value) => Math.max(0.6, value - 0.2))}>−</button>
                <button type="button" className="btn-ghost px-2 py-1" onClick={() => setZoom((value) => Math.min(2.4, value + 0.2))}>+</button>
              </div>
            </div>
            <Plan2D
              room={room}
              items={items}
              dims={dims}
              cameras={cameras}
              activeCamera={activeCamera}
              selectedId={selectedId}
              mode={planMode}
              zoom={zoom}
              onSelect={setSelectedId}
              onDragStartItem={pushHistory}
              onMoveItem={moveItem}
              onDropVariant={(variantId, x, y) => {
                const variant = catalog.data?.variants.find((row) => row.id === variantId);
                if (variant) addVariant(variant, { x, y });
              }}
              onPlaceCamera={(x, y) => { updateCamera({ xMm: x, yMm: y }); setPlanMode("select"); }}
              onSelectCamera={setActiveCameraId}
              onMoveCamera={(cameraId, x, y) => {
                setCameras((value) => value.map((camera) => (camera.id === cameraId ? { ...camera, xMm: x, yMm: y } : camera)));
              }}
              onRotateCamera={(cameraId, yawDeg) => {
                setCameras((value) => value.map((camera) => (camera.id === cameraId ? { ...camera, yawDeg } : camera)));
              }}
            />
            <div className="mt-2 flex flex-wrap gap-2 text-xs text-neutral-500">
              <span>Сетка 10 мм</span>
              <span>·</span>
              <span>Перетащите товар из каталога</span>
              {problems.length > 0 ? <span className="font-medium text-red-600">· {problems.length} конфликт(ов)</span> : null}
              {aisles.length > 0 ? <span className="font-medium text-amber-600">· {aisles.length} проход(ов) &lt; 800 мм</span> : null}
            </div>
          </div>

          <div className="card p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-semibold">3D-каркас — референс для AI</h2>
                <p className="mt-1 text-xs text-neutral-500">Именно этот кадр уходит в нейросеть вместе с промптом и фото товаров.</p>
              </div>
              <label className="flex items-center gap-2 text-xs text-neutral-600">
                <input type="checkbox" checked={show3d} onChange={(event) => setShow3d(event.target.checked)} />
                Показывать сцену
              </label>
            </div>
            <div className={show3d ? "mt-3 overflow-hidden rounded-xl border border-neutral-200 bg-neutral-100" : "pointer-events-none fixed -left-[10000px] top-0 h-[800px] w-[1200px] overflow-hidden opacity-0"} aria-hidden={!show3d}>
              {activeCamera ? <Scene3D ref={sceneRef} room={room} items={sceneItems} camera={activeCamera} /> : <p className="p-4 text-sm text-neutral-500">Нет камеры.</p>}
            </div>
            {!show3d ? <p className="mt-2 text-xs text-neutral-500">Сцена скрыта, но кадр всё равно будет отправлен в AI.</p> : null}
          </div>

          {showDebug ? (
            <div className="card p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="font-semibold">Отладка AI</h2>
                  <p className="mt-1 text-xs text-neutral-500">Что реально улетает в нейросеть: промпт, 3D-кадр, фото-референсы товаров и результаты.</p>
                </div>
                <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => void queryClient.invalidateQueries({ queryKey: ["project-debug", id] })}>
                  Обновить
                </button>
              </div>
              {debugQuery.isLoading ? <p className="mt-3 text-sm text-neutral-500">Загружаем данные отладки…</p> : null}
              {debugQuery.isError ? <p className="mt-3 text-sm text-red-600">Не удалось загрузить данные отладки.</p> : null}
              {debugQuery.data ? (
                <div className="mt-3 space-y-4">
                  <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-3 text-xs text-neutral-700">
                    <p><span className="font-semibold">Окружение:</span> {debugQuery.data.environment.label} ({debugQuery.data.environment.id})</p>
                    <p className="mt-1">{debugQuery.data.environment.prompt}</p>
                    {debugQuery.data.camera ? (
                      <p className="mt-1">
                        <span className="font-semibold">Камера:</span> X {debugQuery.data.camera.xMm} мм · Y {debugQuery.data.camera.yMm} мм · {debugQuery.data.camera.yawDeg}° · высота {debugQuery.data.camera.heightMm} мм · FOV {debugQuery.data.camera.fovDeg}°
                      </p>
                    ) : null}
                  </div>

                  <div className="grid gap-3 md:grid-cols-3">
                    <figure className="rounded-xl border border-neutral-200 p-2">
                      {debugQuery.data.reference?.url ? <img src={debugQuery.data.reference.url} alt="3D-референс" className="w-full rounded-lg bg-neutral-100" /> : <div className="flex h-36 items-center justify-center rounded-lg bg-neutral-100 text-xs text-neutral-500">3D-кадр появится после генерации</div>}
                      <figcaption className="mt-2 text-xs text-neutral-500">3D-кадр, отправленный в AI последним.</figcaption>
                    </figure>
                    <figure className="rounded-xl border border-neutral-200 p-2">
                      {debugQuery.data.roomPhoto?.url ? <img src={debugQuery.data.roomPhoto.url} alt="Фото помещения" className="w-full rounded-lg bg-neutral-100 object-contain" /> : <div className="flex h-36 items-center justify-center rounded-lg bg-neutral-100 px-2 text-center text-xs text-neutral-500">Фото помещения не приложено — AI строит окружение по пресету</div>}
                      <figcaption className="mt-2 text-xs text-neutral-500">Фото помещения (опционально).</figcaption>
                    </figure>
                    <div className="rounded-xl border border-neutral-200 p-3 text-xs text-neutral-600">
                      <p className="font-semibold text-neutral-900">Как читать отладку</p>
                      <p className="mt-1">В промпт уходят: размеры помещения, позиция камеры, список товаров с номерами, стороной кадра и расстоянием, тип окружения и фото товаров.</p>
                      <p className="mt-2">Если на 3D-кадре куб стоит не там — ошибка в плане или камере. Если куб на месте, а товар стоит иначе — ошибка в промпте или модели.</p>
                    </div>
                  </div>

                  {debugQuery.data.passes.length === 0 ? (
                    <p className="text-sm text-neutral-500">Генераций ещё не было. Сначала нажмите «Сгенерировать визуализацию».</p>
                  ) : null}

                  {debugQuery.data.passes.map((pass) => (
                    <details key={pass.passIndex} open className="rounded-xl border border-neutral-200 p-3">
                      <summary className="cursor-pointer text-sm font-semibold">Проход {pass.passIndex + 1}</summary>
                      <div className="mt-3 grid gap-3 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <h3 className="text-xs font-semibold uppercase tracking-wide text-neutral-500">Промпт</h3>
                            <button type="button" className="text-[11px] text-brand underline" onClick={() => void navigator.clipboard.writeText(pass.prompt ?? "")}>Копировать</button>
                          </div>
                          <pre className="mt-1 max-h-80 overflow-auto whitespace-pre-wrap rounded-lg bg-neutral-950 p-3 text-[11px] leading-relaxed text-neutral-100">{pass.prompt ?? "Промпт не сохранён"}</pre>
                        </div>
                        <div className="space-y-3">
                          <div>
                            <h3 className="text-xs font-semibold uppercase tracking-wide text-neutral-500">Фото товаров ({pass.productRefs.length})</h3>
                            <div className="mt-1 grid grid-cols-2 gap-2">
                              {pass.productRefs.map((ref) => (
                                <figure key={ref.variantId} className="rounded-lg border border-neutral-200 p-1">
                                  {ref.imageUrl ? <img src={ref.imageUrl} alt={ref.name} className="h-20 w-full rounded object-contain" /> : null}
                                  <figcaption className="mt-1 line-clamp-2 text-[10px] text-neutral-500">{ref.name}<br />{ref.article}</figcaption>
                                </figure>
                              ))}
                              {pass.productRefs.length === 0 ? <p className="text-xs text-neutral-500">Фото товаров нет.</p> : null}
                            </div>
                          </div>
                          <div>
                            <h3 className="text-xs font-semibold uppercase tracking-wide text-neutral-500">Результат нейросети</h3>
                            {pass.render.url ? <img src={pass.render.url} alt={`Проход ${pass.passIndex + 1}`} className="mt-1 w-full rounded-lg" /> : null}
                            <p className="mt-1 text-[11px] text-neutral-500">{pass.render.model ?? "модель"} · {pass.render.costRub.toFixed(2)} ₽{pass.render.rawUrl ? <a href={pass.render.rawUrl} target="_blank" rel="noreferrer" className="ml-2 text-brand underline">raw без водомарки</a> : null}</p>
                          </div>
                        </div>
                      </div>
                    </details>
                  ))}

                  <details className="rounded-xl border border-neutral-200 p-3">
                    <summary className="cursor-pointer text-xs font-semibold text-neutral-600">JSON расстановки и задач worker</summary>
                    <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded-lg bg-neutral-100 p-3 text-[10px] text-neutral-700">{JSON.stringify({ layout: debugQuery.data.selection?.layout, jobs: debugQuery.data.jobs }, null, 2)}</pre>
                  </details>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="flex justify-end">
            <button type="button" className="text-xs text-neutral-500 underline" onClick={() => setShowDebug((value) => !value)}>
              {showDebug ? "Скрыть отладку AI" : "Показать отладку AI"}
            </button>
          </div>

          <div className="grid gap-4">
            <div className="card p-4">
              <h2 className="font-semibold">Камера</h2>
              {activeCamera ? (
                <div className="mt-3 space-y-2">
                  <div className="flex gap-2">
                    <select className="input" value={activeCamera.id} onChange={(event) => setActiveCameraId(event.target.value)}>
                      {cameras.map((camera, index) => <option key={camera.id} value={camera.id}>Камера {index + 1}</option>)}
                    </select>
                    <button type="button" className="btn-ghost px-2" onClick={addCamera}>+</button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-xs text-neutral-500">X, мм<input className="input mt-1" type="number" value={activeCamera.xMm} onChange={(event) => updateCamera({ xMm: Number(event.target.value) })} /></label>
                    <label className="text-xs text-neutral-500">Y, мм<input className="input mt-1" type="number" value={activeCamera.yMm} onChange={(event) => updateCamera({ yMm: Number(event.target.value) })} /></label>
                    <label className="text-xs text-neutral-500">Поворот, °<input className="input mt-1" type="number" value={activeCamera.yawDeg} onChange={(event) => updateCamera({ yawDeg: Number(event.target.value) })} /></label>
                    <label className="text-xs text-neutral-500">Высота, мм<input className="input mt-1" type="number" value={activeCamera.heightMm} onChange={(event) => updateCamera({ heightMm: Number(event.target.value) })} /></label>
                  </div>
                  <label className="block text-xs text-neutral-500">Угол обзора {activeCamera.fovDeg}°<input className="mt-1 w-full" type="range" min={40} max={100} value={activeCamera.fovDeg} onChange={(event) => updateCamera({ fovDeg: Number(event.target.value) })} /></label>
                  <p className="text-xs text-neutral-500">Камеру можно перетаскивать по плану, а белой точкой — поворачивать. Или нажмите «Камера» и кликните по плану.</p>
                </div>
              ) : <p className="mt-2 text-sm text-neutral-500">Нет камеры.</p>}
              <div className="mt-4 border-t border-neutral-200 pt-3">
                <h3 className="text-sm font-semibold">Помещение</h3>
                <label className="mt-2 block text-xs text-neutral-500">
                  Тип помещения <span className="text-accent">*</span>
                  <select
                    className={`input mt-1 ${room.environmentId ? "" : "border-red-300"}`}
                    value={room.environmentId}
                    onChange={(event) => setRoom((value) => ({ ...value, environmentId: event.target.value as RoomState["environmentId"] }))}
                  >
                    <option value="">Выберите окружение</option>
                    {ENVIRONMENT_LIST.map((environment) => (
                      <option key={environment.id} value={environment.id}>{environment.label}</option>
                    ))}
                  </select>
                </label>
                {room.environmentId ? (
                  <p className="mt-1 text-[11px] text-neutral-500">
                    {ENVIRONMENT_LIST.find((environment) => environment.id === room.environmentId)?.description}
                  </p>
                ) : (
                  <p className="mt-1 text-[11px] text-red-600">Без типа помещения генерация недоступна.</p>
                )}
                <div className="mt-2 grid grid-cols-3 gap-2">
                  <label className="text-xs text-neutral-500">Ширина<input className="input mt-1" type="number" value={room.widthMm} onChange={(event) => setRoom((value) => ({ ...value, widthMm: Number(event.target.value) }))} /></label>
                  <label className="text-xs text-neutral-500">Глубина<input className="input mt-1" type="number" value={room.depthMm} onChange={(event) => setRoom((value) => ({ ...value, depthMm: Number(event.target.value) }))} /></label>
                  <label className="text-xs text-neutral-500">Высота<input className="input mt-1" type="number" value={room.heightMm} onChange={(event) => setRoom((value) => ({ ...value, heightMm: Number(event.target.value) }))} /></label>
                </div>
                <div className="mt-2 flex gap-2">
                  <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => addOpening("door")}>+ дверь</button>
                  <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => addOpening("window")}>+ окно</button>
                </div>
                <div className="mt-3 border-t border-neutral-200 pt-3">
                  <h3 className="text-sm font-semibold">Фото помещения</h3>
                  <p className="mt-1 text-[11px] text-neutral-500">Опционально. Используем как референс освещения, если ракурс совпадает с камерой.</p>
                  <input
                    type="file"
                    accept="image/*"
                    className="mt-2 block w-full text-xs"
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (!file) return;
                      void api.uploadPhoto(id, file)
                        .then((result) => {
                          if (result.photo?.url) {
                            setPhotoUrl(result.photo.url);
                            setUseRoomPhoto(true);
                            setMessage("Фото загружено.");
                          }
                        })
                        .catch((error: unknown) => setMessage(error instanceof Error ? error.message : "Не удалось загрузить фото"));
                    }}
                  />
                  {photoUrl ? (
                    <div className="mt-2 flex items-center gap-2">
                      <img src={photoUrl} alt="Фото помещения" className="h-14 w-20 rounded object-cover" />
                      <label className="flex items-center gap-1 text-xs text-neutral-700">
                        <input type="checkbox" checked={useRoomPhoto} onChange={(event) => setUseRoomPhoto(event.target.checked)} />
                        Использовать в генерации
                      </label>
                    </div>
                  ) : null}
                </div>
                {room.openings.map((opening) => (
                  <div key={opening.id} className="mt-2 rounded-lg border border-neutral-200 p-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-medium">{opening.type === "door" ? "Дверь" : "Окно"}</span>
                      <button type="button" className="text-red-600" onClick={() => setRoom((value) => ({ ...value, openings: value.openings.filter((row) => row.id !== opening.id) }))}>удалить</button>
                    </div>
                    <div className="mt-1 grid grid-cols-2 gap-1">
                      <select className="input px-2 py-1" value={opening.wall} onChange={(event) => setRoom((value) => ({ ...value, openings: value.openings.map((row) => row.id === opening.id ? { ...row, wall: event.target.value as Opening["wall"] } : row) }))}>
                        <option value="north">север</option><option value="south">юг</option><option value="west">запад</option><option value="east">восток</option>
                      </select>
                      <input className="input px-2 py-1" type="number" value={opening.widthMm} onChange={(event) => setRoom((value) => ({ ...value, openings: value.openings.map((row) => row.id === opening.id ? { ...row, widthMm: Number(event.target.value) } : row) }))} />
                      <input className="input px-2 py-1" type="number" value={opening.offsetMm} onChange={(event) => setRoom((value) => ({ ...value, openings: value.openings.map((row) => row.id === opening.id ? { ...row, offsetMm: Number(event.target.value) } : row) }))} />
                      <input className="input px-2 py-1" type="number" value={opening.heightMm} onChange={(event) => setRoom((value) => ({ ...value, openings: value.openings.map((row) => row.id === opening.id ? { ...row, heightMm: Number(event.target.value) } : row) }))} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {previews.length > 0 || finalRender ? (
            <div className="card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-semibold">Результаты генерации</h2>
                <div className="flex gap-2">
                  <button type="button" className="btn-ghost" onClick={() => void handleRender()} disabled={busy || status === "rendering"}>Ещё варианты</button>
                  <button type="button" className="btn-accent" onClick={() => void handleFinalize()} disabled={busy || !previews.some((render) => render.approved) || status === "finalizing"}>Финал 4K + PDF</button>
                </div>
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {previews.map((render) => (
                  <div key={render.id} className={`overflow-hidden rounded-xl border-2 ${render.approved ? "border-brand" : "border-neutral-200"}`}>
                    {render.url ? <img src={render.url} alt={`Вариант ${render.variantIndex + 1}`} className="w-full" /> : null}
                    <div className="flex items-center justify-between gap-2 p-2 text-xs">
                      <span>Проход {render.variantIndex + 1}</span>
                      <button type="button" className={render.approved ? "font-semibold text-brand" : "btn-ghost px-2 py-1"} onClick={() => void handleApprove(render.id)}>
                        {render.approved ? "Утверждён" : "Утвердить"}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              {finalRender?.url ? (
                <div className="mt-4 rounded-xl border border-green-200 bg-green-50 p-3">
                  <p className="font-semibold text-green-900">Финальное изображение 4K готово</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <a href={finalRender.url} target="_blank" rel="noreferrer" className="btn-primary">Скачать 4K</a>
                    {detail.order?.pdfUrl ? <a href={detail.order.pdfUrl} target="_blank" rel="noreferrer" className="btn-ghost">Скачать PDF</a> : null}
                    {detail.order ? <span className="self-center text-sm text-green-900">Заказ {detail.order.number} · {money(detail.order.totalRub)}</span> : null}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </section>

        <aside className="space-y-4">
          <div className="card p-4">
            <h2 className="font-semibold">Выбранный товар</h2>
            {selected ? (
              <div className="mt-3 space-y-2 text-sm">
                <p className="font-medium">{dims.get(selected.variantId)?.name ?? "Товар"}</p>
                <p className="text-neutral-500">Куб №{selected.label} · {selected.rotation}°</p>
                <p className="text-neutral-500">X {selected.xMm} мм · Y {selected.yMm} мм</p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button type="button" className="btn-ghost px-2 py-1" onClick={rotateSelected}>Повернуть</button>
                  <button type="button" className="btn-ghost px-2 py-1" onClick={duplicateSelected}>Дублировать</button>
                  <button type="button" className="btn-ghost px-2 py-1 text-red-600" onClick={deleteSelected}>Удалить</button>
                </div>
              </div>
            ) : <p className="mt-2 text-sm text-neutral-500">Кликните по товару на плане.</p>}
          </div>

          <div className="card p-4">
            <h2 className="font-semibold">Состав</h2>
            <div className="mt-3 max-h-72 space-y-2 overflow-auto text-sm">
              {items.map((item) => (
                <button key={item.id} type="button" className={`flex w-full items-start gap-2 rounded-lg p-2 text-left ${item.id === selectedId ? "bg-brand/10" : "hover:bg-neutral-50"}`} onClick={() => setSelectedId(item.id)}>
                  <span className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white" style={{ backgroundColor: item.color }}>{item.label}</span>
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 block text-xs font-medium">{dims.get(item.variantId)?.name ?? item.variantId}</span>
                    <span className="text-[11px] text-neutral-500">{money(dims.get(item.variantId)?.priceRub ?? 0)}</span>
                  </span>
                </button>
              ))}
              {items.length === 0 ? <p className="text-neutral-500">Пока пусто.</p> : null}
            </div>
            <div className="mt-3 flex items-center justify-between border-t border-neutral-200 pt-3 text-sm font-semibold">
              <span>Итого</span><span>{money(totalRub)}</span>
            </div>
            {detail.order ? <p className="mt-2 text-xs text-green-700">Заказ {detail.order.number} создан.</p> : null}
          </div>
        </aside>
      </div>
    </div>
  );
}
