const svg = { viewBox: "0 0 48 48", "aria-hidden": true, className: "icon" } as const;

export const RotateIcon = () => (
  <svg {...svg}>
    <path d="M39 24a15 15 0 1 1-5-11.2M35 4v10H25" />
  </svg>
);
export const SoundIcon = ({ muted }: { muted: boolean }) => (
  <svg {...svg}>
    <path d="M7 18h8l11-9v30l-11-9H7z" fill="currentColor" />
    <path d={muted ? "M33 18l10 12M43 18L33 30" : "M33 17q5 7 0 14M38 11q10 13 0 26"} />
  </svg>
);
export const ExitIcon = () => (
  <svg {...svg}>
    <path d="M40 24H10M22 11L9 24l13 13" />
  </svg>
);
export const StampIcon = () => (
  <svg {...svg}>
    <path d="M8 10h32v23H24l-9 8v-8H8z" />
    <path d="M18 18v2M30 18v2M18 25q6 5 12 0" />
  </svg>
);
export const PlayIcon = () => (
  <svg {...svg}>
    <path d="M17 11l20 13-20 13z" fill="currentColor" />
  </svg>
);
