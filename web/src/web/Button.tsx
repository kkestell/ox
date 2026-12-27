import type { LucideIcon } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import styles from "./Button.module.css";
import { classNames } from "./classNames";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement>;

/** A text button. */
export function Button({
  type = "button",
  className,
  variant,
  ...props
}: ButtonProps & { variant?: "prominent" | "destructive" }) {
  return (
    <button
      type={type}
      className={classNames(
        styles.button,
        variant && styles[variant],
        className,
      )}
      {...props}
    />
  );
}

/** A button that shows only an icon, named by `label`. */
export function IconButton({
  icon: Icon,
  badge = 0,
  label,
  type = "button",
  className,
  ...props
}: Omit<ButtonProps, "children"> & {
  icon: LucideIcon;
  label: string;
  badge?: number;
}) {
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

/** Icon buttons side by side in a header. A phone draws one shape around them. */
export function HeaderButtons({
  className,
  children,
}: {
  className?: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className={classNames(styles.headerButtons, className)}>
      {children}
    </div>
  );
}
