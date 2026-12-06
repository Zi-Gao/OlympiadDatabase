export function BrandIcon({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect
        x="2"
        y="2"
        width="60"
        height="60"
        rx="14"
        className="fill-[#09090b] dark:fill-[#fafafa]"
      />
      <g className="fill-[#fafafa] dark:fill-[#09090b]">
        <polygon points="40.15,17.52 51.40,25.70 49.04,32.98 33.96,22.02" />
        <polygon points="48.29,35.28 43.99,48.50 36.33,48.50 42.09,30.78" />
        <polygon points="33.92,48.50 20.01,48.50 17.64,41.22 36.28,41.22" />
        <polygon points="16.90,38.92 12.60,25.70 18.79,21.20 24.55,38.92" />
        <polygon points="20.75,19.77 32.00,11.60 38.19,16.10 23.11,27.06" />
      </g>
    </svg>
  );
}
