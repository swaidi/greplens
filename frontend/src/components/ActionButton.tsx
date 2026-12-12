import { forwardRef, useEffect, useRef, useState, type ButtonHTMLAttributes, type MouseEvent } from "react";

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick"> & {
  onClick?: (e: MouseEvent<HTMLButtonElement>) => unknown;
};

/**
 * A button for actions that take a moment. When its click handler returns a
 * promise, the button shows a spinner, is disabled and ignores further clicks
 * until the promise settles (success or failure). Synchronous handlers behave
 * exactly like a plain <button>.
 */
export const ActionButton = forwardRef<HTMLButtonElement, Props>(function ActionButton(
  { onClick, disabled, className, ...rest }, ref,
) {
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const handle = (e: MouseEvent<HTMLButtonElement>) => {
    if (running.current) { e.preventDefault(); return; }
    const result = onClick?.(e);
    if (result && typeof (result as PromiseLike<unknown>).then === "function") {
      running.current = true;
      setBusy(true);
      const done = () => { running.current = false; if (alive.current) setBusy(false); };
      // Re-throw so a failure is still reported exactly as before.
      (result as PromiseLike<unknown>).then(done, (err: unknown) => { done(); throw err; });
    }
  };

  return (
    <button ref={ref} {...rest} className={busy ? `${className ?? ""} is-busy`.trim() : className}
      disabled={disabled || busy} aria-busy={busy || undefined} onClick={handle} />
  );
});
