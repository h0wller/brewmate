import { Component, lazy, Suspense, type ReactNode } from 'react'

const VisionBench = lazy(() => import('./VisionBench').then(module => ({ default: module.VisionBench })))

class BenchLoadBoundary extends Component<{ children: ReactNode; onBack: () => void }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() { return { failed: true } }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <section role="alert">
        <h1>Не удалось открыть AI Test Bench</h1>
        <p>Вернись в лабораторию. Если ошибка сохраняется, обнови приложение после завершения активного заваривания.</p>
        <button type="button" className="btn" onClick={this.props.onBack}>Вернуться в лабораторию</button>
      </section>
    )
  }
}

export function LazyVisionBench({ onBack }: { onBack: () => void }) {
  return (
    <BenchLoadBoundary onBack={onBack}>
      <Suspense fallback={<div role="status">Загрузка AI Test Bench…</div>}>
        <VisionBench />
      </Suspense>
    </BenchLoadBoundary>
  )
}
