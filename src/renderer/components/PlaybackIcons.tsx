export function PlayIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" fill="currentColor">
      <path d="M4.5 4.65c0-1.73 1.88-2.8 3.37-1.92l9.02 5.35a2.23 2.23 0 0 1 0 3.84l-9.02 5.35a2.23 2.23 0 0 1-3.37-1.92Z" />
    </svg>
  );
}

export function ShuffleIcon({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M2 15h1.4C9 15 10 5 15.5 5H18m-2.6-2.6L18 5l-2.6 2.6" />
      <path d="M2 5h1.4c2 0 3.4 1.2 4.6 2.7m4 4.6c1.2 1.5 2.4 2.7 4 2.7h2m-2.6-2.6L18 15l-2.6 2.6" />
    </svg>
  );
}
