interface NexGPTLogoProps {
  size?: number;
  className?: string;
}

export function NexGPTLogo({ size = 24, className = '' }: NexGPTLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <rect
        x="1"
        y="1"
        width="30"
        height="30"
        rx="8"
        fill="var(--text-primary)"
      />
      <path
        d="M10 22.5V9.5H12.75V22.5H10Z"
        fill="var(--bg-main)"
      />
      <path
        d="M19.25 22.5V9.5H22V22.5H19.25Z"
        fill="var(--bg-main)"
      />
      <path
        d="M10.2 9.5H13.3L21.8 22.5H18.7L10.2 9.5Z"
        fill="var(--accent)"
      />
    </svg>
  );
}
