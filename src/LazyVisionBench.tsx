import { Component, useEffect, useState, type ComponentType, type ReactNode } from 'react'

type LoadState = { status: 'loading' } | { status: 'ready'; View: ComponentType } | { status: 'failed' }

function BenchLoadError({ onBack }: { onBack: () => void }) {
  return (
    <section role="alert">
      <h1>Не удалось открыть AI Test Bench</h1>
      <p>Вернись в лабораторию. Если ошибка сохраняется, обнови приложение после завершения активного заваривания.</p>
      <button type="button" className="btn" onClick={onBack}>Вернуться в лабораторию</button>
    </section>
  )
}

class BenchLoadBoundary extends Component<{ children: ReactNode; onBack: () => void }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() { return { failed: true } }

  render() {
    return this.state.failed ? <BenchLoadError onBack={this.props.onBack} /> : this.props.children
  }
}

export function LazyVisionBench({ onBack }: { onBack: () => void }) {
  const [load, setLoad] = useState<LoadState>({ status: 'loading' })

  useEffect(() => {
    let active = true
    void import('./VisionBench').then(
      module => { if (active) setLoad({ status: 'ready', View: module.VisionBench }) },
      () => { if (active) setLoad({ status: 'failed' }) },
    )
    return () => { active = false }
  }, [])

  if (load.status === 'loading') return <div role="status">Загрузка AI Test Bench…</div>
  if (load.status === 'failed') return <BenchLoadError onBack={onBack} />
  const View = load.View
  return <BenchLoadBoundary onBack={onBack}><View /></BenchLoadBoundary>
}
