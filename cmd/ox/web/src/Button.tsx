import { ChevronLeft, type LucideIcon } from "lucide-react";
import type { ButtonHTMLAttributes } from "react";
import styles from "./Button.module.css";
import { classNames } from "./classNames.ts";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement>;

// Button is a text button.
export function Button({
  type = "button",
  className,
  variant,
  ...props
}: ButtonProps & { variant?: "prominent" | "destructive" }) {
  return <button type={type} className={classNames(styles.button, variant && styles[variant], className)} {...props} />;
}

// IconButton is named by label, which also describes any visible badge.
export function IconButton({
  icon: Icon,
  label,
  badge = 0,
  type = "button",
  className,
  ...props
}: Omit<ButtonProps, "children"> & { icon: LucideIcon; label: string; badge?: number }) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={classNames(styles.iconButton, className)}
      {...props}
    >
      <Icon aria-hidden />
      {badge > 0 && (
        <span aria-hidden className={styles.badge}>
          {badge}
        </span>
      )}
    </button>
  );
}

// BackButton leads a header.
export function BackButton({ onClick }: { onClick: () => void }) {
  return <IconButton icon={ChevronLeft} label="Back" onClick={onClick} />;
}
