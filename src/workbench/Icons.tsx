const paths = {
  folder: "M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v2M3 8h7l2 2h9l-2 9H4L2 8z",
  paper: "M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h6",
  book: "M3 5c4-1 6 0 9 2 3-2 5-3 9-2v14c-4-1-6 0-9 2-3-2-5-3-9-2z M12 7v14",
  code: "m8 7-5 5 5 5 m8-10 5 5-5 5 m-3-13-2 16",
  form: "M5 3h14v18H5z M8 7h8 M8 11h2 M12 11h4 M8 15h2 M12 15h4",
  shield: "m12 3 8 3v6c0 4-4 7-8 9-4-2-8-5-8-9V6z m-4 9 3 3 5-6",
  settings: "M4 6h9m4 0h3M4 12h3m4 0h9M4 18h11m4 0h1 M13 3v6 M7 9v6 M15 15v6",
  sun: "M12 2v2m0 16v2M2 12h2m16 0h2M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2 M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0",
  moon: "M20 14A8.5 8.5 0 0 1 10 4a8.5 8.5 0 1 0 10 10z",
  export: "M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5",
  chevron: "m7 10 5 5 5-5",
  arrow: "m9 5 7 7-7 7",
  check: "m4 12 5 5L20 6",
  close: "m6 6 12 12M18 6 6 18",
  menu: "M3 6h18M3 12h18M3 18h18",
  refresh: "M20 9a8 8 0 1 0 0 7m0-12v5h-5",
  alert: "m12 3 10 17H2z M12 9v5m0 2v1",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 7v6l4 2",
  grid: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  search: "M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0m-2 5 6 6",
} as const;

export type IconName = keyof typeof paths;
export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

export function BrandMark() {
  return <svg aria-hidden="true" className="sr-mark" width="34" height="34" viewBox="0 0 34 34" fill="none">
    <rect width="34" height="34" rx="7" fill="currentColor" />
    <path d="M9 10h11l5 5v10H9z" fill="none" stroke="white" strokeWidth="1.6" />
    <path d="M14 7h8l5 5M20 10v6h5M12 19h9m-9 3h6" stroke="white" strokeWidth="1.5" strokeLinejoin="round" />
  </svg>;
}
