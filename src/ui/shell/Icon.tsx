const paths = {
  cup: 'M3 6h14v7a6 6 0 0 1-6 6H9a6 6 0 0 1-6-6ZM17 8h2a3 3 0 0 1 0 6h-2M3 22h15',
  grinder: 'M5 8h14l-2 6H7zM7 14v7h10v-7M12 8V4h7M19 3v2M11 17h2',
  lens: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6M8 9h.1M12 11h.1',
  scan: 'M3 8V4h5M16 4h5v4M3 16v4h5M16 20h5v-4M3 12h18',

  bean: 'M6 6C11 1 17 1 20 4S23 13 18 18 7 23 4 20 1 11 6 6ZM4 20C6 11 18 13 20 4',
  water: 'M12 2C10 6 5 11 5 15a7 7 0 0 0 14 0c0-4-5-9-7-13ZM8.5 15a4 4 0 0 0 3 3.5',
  heat: 'M9 14V5a3 3 0 0 1 6 0v9a5 5 0 1 1-6 0ZM12 10v8M18 5h2M18 9h2',
  clock: 'M21 13a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 8v5l3 2M10 1h4',
  sliders: 'M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10M7 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0M13 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0M7 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  settings: 'M10 2h4l.7 2.4 2 .9 2.4-.7 2 3.5-1.8 1.8v4.2l1.8 1.8-2 3.5-2.4-.7-2 .9L14 22h-4l-.7-2.4-2-.9-2.4.7-2-3.5 1.8-1.8V10L3 8.1l2-3.5 2.3.7 2-.9ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
  plus: 'M5 12h14M12 5v14',
  arrow: 'M4 12h16m-7-7 7 7-7 7',
  down: 'M6 9l6 6 6-6',
  chat: 'M20 13a8 8 0 0 1-8 8H3l2-4A9 9 0 0 1 11 3M18 2l1.3 4.7L24 8l-4.7 1.3L18 14l-1.3-4.7L12 8l4.7-1.3Z',
}

export function Icon({ name, size = 20 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  )
}
