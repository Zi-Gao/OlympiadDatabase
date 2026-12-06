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
        <polygon points="40.15,19.47 51.40,27.65 49.04,34.93 33.96,23.97" />
        <polygon points="48.29,37.23 43.99,50.45 36.33,50.45 42.09,32.73" />
        <polygon points="33.92,50.45 20.01,50.45 17.64,43.17 36.28,43.17" />
        <polygon points="16.90,40.87 12.60,27.65 18.79,23.15 24.55,40.87" />
        <polygon points="20.75,21.72 32.00,13.55 38.19,18.05 23.11,29.01" />
      </g>
    </svg>
  );
}
