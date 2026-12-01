import { useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { ProjectPage } from "./Project";
import { ConstructorPage } from "./Constructor";

export function ProjectSwitch() {
  const { id = "" } = useParams();
  const project = useQuery({
    queryKey: ["project-mode", id],
    queryFn: () => api.project(id),
    enabled: Boolean(id),
    staleTime: 30_000,
  });

  if (project.isLoading) return <div className="p-10 text-neutral-500">Загружаем проект…</div>;
  if (project.isError || !project.data) return <div className="p-10 text-red-600">Проект не найден.</div>;

  if (project.data.project.mode === "constructor") return <ConstructorPage />;
  return <ProjectPage />;
}
