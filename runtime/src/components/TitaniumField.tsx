/** Decorative brushed-titanium backdrop with one slow wave. Drawn by CSS transforms only: no script runs per frame. */
export function TitaniumField({ active = false, className = '' }: { active?: boolean; className?: string }) {
  return <div className={`titanium-field ${className}`.trim()} data-active={active} aria-hidden="true"><i/><i/></div>;
}
