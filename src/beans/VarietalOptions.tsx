import coffeejsonVarietals from './coffeejsonVarietals.json'

const suggestions = coffeejsonVarietals.varieties.flatMap(({ name, aliases }) => [name, ...aliases])

export function VarietalOptions({ id }: { id: string }) {
  return <datalist id={id}>
    {suggestions.map(value => <option key={value} value={value} />)}
  </datalist>
}
