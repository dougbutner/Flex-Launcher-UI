export function RainTimes({
  n,
  disabled,
  onBump,
}: {
  n: number;
  disabled?: boolean;
  onBump: () => void;
}) {
  return (
    <button
      type="button"
      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-input bg-transparent text-xs font-bold text-foreground hover:border-accent/60 hover:bg-accent/10 hover:text-accent disabled:pointer-events-none disabled:opacity-40"
      disabled={disabled}
      aria-label={`Rain ${n} ${n === 1 ? "time" : "times"}`}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onBump();
      }}
    >
      {n}
    </button>
  );
}
