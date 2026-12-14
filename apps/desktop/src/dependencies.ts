import { invoke } from "@tauri-apps/api/core";

// Contrato do catálogo de dependências (backend Rust):
// - list_nova_dependency_catalog: itens já ordenados por tamanho (desc).
// - install_nova_dependency / delete_nova_dependency: progresso e erros da
//   instalação aparecem na fila existente (nova_dependency_queue_status).
export type DependencyCatalogItem = {
  id: string;
  name: string;
  description: string;
  category: string;
  installed: boolean;
  partial: boolean;
  diskUsageBytes: number;
  estimatedBytes: number | null;
  downloadable: boolean;
  deletable: boolean;
  lastModifiedAt: number | null; // epoch em segundos
  note: string | null;
};

export type DependencyCatalog = {
  root: string;
  totalBytes: number;
  freeBytes: number | null;
  items: DependencyCatalogItem[];
};

export type DeleteDependencyResult = { freedBytes: number };

export function listDependencyCatalog(): Promise<DependencyCatalog> {
  return invoke<DependencyCatalog>("list_nova_dependency_catalog");
}

export function installDependency(dependencyId: string): Promise<unknown> {
  return invoke("install_nova_dependency", { dependencyId });
}

export function deleteDependency(dependencyId: string): Promise<DeleteDependencyResult> {
  return invoke<DeleteDependencyResult>("delete_nova_dependency", { dependencyId });
}
