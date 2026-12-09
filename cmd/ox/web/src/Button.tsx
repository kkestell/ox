import type { LucideIcon } from "lucide-react";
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

// IconButton is a button showing only an icon, named by label.
export function IconButton({
  icon: Icon,
  label,
  type = "button",
  className,
  variant,
  ...props
}: Omit<ButtonProps, "children"> & { icon: LucideIcon; label: string; variant?: "header" }) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={classNames(styles.iconButton, variant && styles[variant], className)}
      {...props}
    >
      <Icon aria-hidden />
    </button>
  );
}
