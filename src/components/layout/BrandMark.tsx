interface BrandMarkProps {
  size?: number
  className?: string
}

export function BrandMark({ size = 28, className = '' }: BrandMarkProps) {
  return (
    /* eslint-disable-next-line @next/next/no-img-element */
    <img
      src="/icon.svg"
      alt="DayDock"
      width={size}
      height={size}
      decoding="async"
      className={`shrink-0 select-none ${className}`.trim()}
      style={{ width: size, height: size }}
    />
  )
}
