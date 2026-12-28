export function mountLivingEnso(anchor: () => HTMLElement | null, instanceId: string, dock: () => HTMLElement | null): {
  update(key: string, stay?: boolean): void
  dispose(): void
}
