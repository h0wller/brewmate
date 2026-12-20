export type RegistryModel = { id: string; label: string; roles: string[] }
export type RegistrySnapshot = { sourceVersion: string; models: RegistryModel[] }

export function parseEquipmentRegistry(raw: unknown): RegistrySnapshot
export function parseEquipmentSeed(raw: unknown): RegistrySnapshot
